use std::collections::HashMap;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use nobar_protocol::{
    compute_media_match, is_safe_media_url, ChatKind, ChatMessage, ClientMessage, ErrorCode,
    IceServerConfig, MediaItem, MediaSourceKind, PeerInfo, PlaybackAction, PlaybackState,
    PlayerReadiness, RoomSnapshot, ServerMessage, MAX_CHAT_MESSAGE_LEN, MAX_NICKNAME_LEN,
    MAX_ROOM_PARTICIPANTS,
};
use rand::Rng;
use tokio::sync::{mpsc, RwLock};
use tracing::{debug, info, warn};
use uuid::Uuid;

pub type PeerTx = mpsc::UnboundedSender<ServerMessage>;

#[derive(Debug)]
struct PasswordHash {
    salt: String,
    digest_hex: String,
}

impl PasswordHash {
    fn from_plain(password: &str) -> Self {
        let salt = Uuid::new_v4().to_string();
        let digest_hex = Self::compute(&salt, password);
        Self { salt, digest_hex }
    }

    fn compute(salt: &str, password: &str) -> String {
        let mut hasher = blake3::Hasher::new();
        hasher.update(salt.as_bytes());
        hasher.update(b":");
        hasher.update(password.as_bytes());
        hasher.finalize().to_hex().to_string()
    }

    fn verify(&self, password: &str) -> bool {
        let candidate = Self::compute(&self.salt, password);
        constant_time_eq(self.digest_hex.as_bytes(), candidate.as_bytes())
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug)]
struct ConnectedPeer {
    info: PeerInfo,
    tx: PeerTx,
}

#[derive(Debug)]
struct Room {
    code: String,
    password: Option<PasswordHash>,
    host_id: String,
    host_only_control: bool,
    peers: HashMap<String, ConnectedPeer>,
    join_order: Vec<String>,
    playback: PlaybackState,
    queue: Vec<MediaItem>,
}

impl Room {
    fn new(code: String, password: Option<String>, host_peer: ConnectedPeer) -> Self {
        let host_id = host_peer.info.id.clone();
        let mut peers = HashMap::new();
        peers.insert(host_id.clone(), host_peer);
        Self {
            code,
            password: password
                .filter(|p| !p.trim().is_empty())
                .map(|p| PasswordHash::from_plain(&p)),
            host_id: host_id.clone(),
            host_only_control: false,
            peers,
            join_order: vec![host_id],
            playback: PlaybackState::default(),
            queue: Vec::new(),
        }
    }

    fn snapshot_for(&self, peer_id: &str, ice_servers: &[IceServerConfig]) -> RoomSnapshot {
        let peers = self
            .join_order
            .iter()
            .filter_map(|id| self.peers.get(id).map(|p| p.info.clone()))
            .collect();
        RoomSnapshot {
            room_code: self.code.clone(),
            host_id: self.host_id.clone(),
            host_only_control: self.host_only_control,
            has_password: self.password.is_some(),
            your_peer_id: peer_id.to_string(),
            peers,
            playback: self.playback.clone(),
            queue: self.queue.clone(),
            ice_servers: ice_servers.to_vec(),
        }
    }

    fn broadcast(&self, msg: &ServerMessage, exclude_peer_id: Option<&str>) {
        for (id, peer) in &self.peers {
            if exclude_peer_id == Some(id.as_str()) {
                continue;
            }
            let _ = peer.tx.send(msg.clone());
        }
    }

    fn broadcast_system_chat(&self, text: impl Into<String>) {
        let msg = ServerMessage::ChatBroadcast {
            message: ChatMessage {
                id: Uuid::new_v4().to_string(),
                kind: ChatKind::System,
                sender_id: None,
                sender_nickname: None,
                text: text.into(),
                server_time_ms: now_epoch_ms(),
            },
        };
        self.broadcast(&msg, None);
    }

    fn can_control(&self, peer_id: &str) -> bool {
        !self.host_only_control || self.host_id == peer_id
    }

    fn recompute_all_media_matches(&mut self) -> Vec<PeerInfo> {
        let reference = self
            .playback
            .media
            .as_ref()
            .and_then(|m| m.file_identity.as_ref())
            .cloned();
        let mut changed = Vec::new();
        for peer in self.peers.values_mut() {
            let new_status = compute_media_match(reference.as_ref(), peer.info.file_identity.as_ref());
            if peer.info.media_match != new_status {
                peer.info.media_match = new_status;
                changed.push(peer.info.clone());
            }
        }
        changed
    }
}

#[derive(Debug)]
struct InnerState {
    rooms: HashMap<String, Room>,
    peer_to_room: HashMap<String, String>,
}

#[derive(Clone, Debug)]
pub struct AppState {
    inner: Arc<RwLock<InnerState>>,
    ice_servers: Arc<Vec<IceServerConfig>>,
}

impl AppState {
    pub fn new(ice_servers: Vec<IceServerConfig>) -> Self {
        Self {
            inner: Arc::new(RwLock::new(InnerState {
                rooms: HashMap::new(),
                peer_to_room: HashMap::new(),
            })),
            ice_servers: Arc::new(ice_servers),
        }
    }

    pub async fn room_count(&self) -> usize {
        self.inner.read().await.rooms.len()
    }

    pub async fn handle_message(&self, peer_id: &str, tx: &PeerTx, msg: ClientMessage) {
        match msg {
            ClientMessage::CreateRoom { nickname, password } => {
                self.create_room(peer_id, tx, nickname, password).await;
            }
            ClientMessage::JoinRoom {
                room_code,
                nickname,
                password,
            } => {
                self.join_room(peer_id, tx, room_code, nickname, password)
                    .await;
            }
            ClientMessage::LeaveRoom => {
                self.leave_room(peer_id).await;
            }
            ClientMessage::SetHostOnlyControl { enabled } => {
                self.set_host_only_control(peer_id, tx, enabled).await;
            }
            ClientMessage::ClockPing { client_sent_ms } => {
                let _ = tx.send(ServerMessage::ClockPong {
                    client_sent_ms,
                    server_time_ms: now_epoch_ms(),
                });
            }
            ClientMessage::PlaybackCommand {
                expected_revision,
                command,
            } => {
                self.handle_playback_command(peer_id, tx, expected_revision, command)
                    .await;
            }
            ClientMessage::UpdatePeerState {
                mic_enabled,
                cam_enabled,
                screen_sharing,
                player_status,
                buffering,
                file_identity,
                rtt_ms,
            } => {
                self.update_peer_state(
                    peer_id,
                    mic_enabled,
                    cam_enabled,
                    screen_sharing,
                    player_status,
                    buffering,
                    file_identity,
                    rtt_ms,
                )
                .await;
            }
            ClientMessage::SendChat { text } => {
                self.handle_chat(peer_id, tx, text).await;
            }
            ClientMessage::QueueAdd {
                title,
                kind,
                url,
                file_identity,
            } => {
                self.handle_queue_add(peer_id, tx, title, kind, url, file_identity)
                    .await;
            }
            ClientMessage::QueueRemove { item_id } => {
                self.handle_queue_remove(peer_id, tx, item_id).await;
            }
            ClientMessage::QueueReorder { ordered_ids } => {
                self.handle_queue_reorder(peer_id, tx, ordered_ids).await;
            }
            ClientMessage::QueuePlay { item_id } => {
                self.handle_queue_play(peer_id, tx, item_id).await;
            }
            ClientMessage::WebRtcSignal {
                target_peer_id,
                signal,
            } => {
                self.handle_webrtc_signal(peer_id, tx, target_peer_id, signal)
                    .await;
            }
        }
    }

    async fn create_room(
        &self,
        peer_id: &str,
        tx: &PeerTx,
        nickname: String,
        password: Option<String>,
    ) {
        let Some(clean_nick) = validate_nickname(&nickname) else {
            send_error(
                tx,
                ErrorCode::InvalidMessage,
                format!("Display name must be 1 to {MAX_NICKNAME_LEN} characters."),
            );
            return;
        };

        self.leave_room(peer_id).await;

        let mut guard = self.inner.write().await;
        let code = generate_unique_room_code(&guard.rooms);
        let peer_info = new_peer_info(peer_id, clean_nick, true);
        let room = Room::new(
            code.clone(),
            password,
            ConnectedPeer {
                info: peer_info,
                tx: tx.clone(),
            },
        );
        let snapshot = room.snapshot_for(peer_id, &self.ice_servers);
        guard.rooms.insert(code.clone(), room);
        guard.peer_to_room.insert(peer_id.to_string(), code.clone());
        drop(guard);

        let _ = tx.send(ServerMessage::RoomSnapshot { snapshot });
        info!(room_code = %code, peer_id = %peer_id, "room created");
    }

    async fn join_room(
        &self,
        peer_id: &str,
        tx: &PeerTx,
        room_code: String,
        nickname: String,
        password: Option<String>,
    ) {
        let normalized_code = room_code.trim().to_uppercase();
        let Some(clean_nick) = validate_nickname(&nickname) else {
            send_error(
                tx,
                ErrorCode::InvalidMessage,
                format!("Display name must be 1 to {MAX_NICKNAME_LEN} characters."),
            );
            return;
        };

        self.leave_room(peer_id).await;

        let mut guard = self.inner.write().await;
        let Some(room) = guard.rooms.get_mut(&normalized_code) else {
            send_error(
                tx,
                ErrorCode::RoomNotFound,
                "We couldn't find that room code. Double-check the 6 characters and try again.",
            );
            return;
        };

        if let Some(hash) = &room.password {
            let supplied = password.unwrap_or_default();
            if !hash.verify(&supplied) {
                send_error(
                    tx,
                    ErrorCode::InvalidPassword,
                    "That room password isn't right. Please try again.",
                );
                return;
            }
        }

        if room.peers.len() >= MAX_ROOM_PARTICIPANTS {
            send_error(
                tx,
                ErrorCode::RoomFull,
                format!("This room is full (up to {MAX_ROOM_PARTICIPANTS} people)."),
            );
            return;
        }

        let nick_lower = clean_nick.to_lowercase();
        let nick_taken = room
            .peers
            .values()
            .any(|p| p.info.nickname.to_lowercase() == nick_lower);
        if nick_taken {
            send_error(
                tx,
                ErrorCode::NicknameTaken,
                "Someone in this room is already using that name. Pick another one.",
            );
            return;
        }

        let peer_info = new_peer_info(peer_id, clean_nick.clone(), false);
        room.peers.insert(
            peer_id.to_string(),
            ConnectedPeer {
                info: peer_info.clone(),
                tx: tx.clone(),
            },
        );
        room.join_order.push(peer_id.to_string());
        let snapshot = room.snapshot_for(peer_id, &self.ice_servers);
        let _ = tx.send(ServerMessage::RoomSnapshot { snapshot });
        room.broadcast(&ServerMessage::PeerJoined { peer: peer_info }, Some(peer_id));
        room.broadcast_system_chat(format!("{clean_nick} joined the room."));
        guard
            .peer_to_room
            .insert(peer_id.to_string(), normalized_code.clone());
        drop(guard);

        info!(room_code = %normalized_code, peer_id = %peer_id, "peer joined room");
    }

    pub async fn leave_room(&self, peer_id: &str) {
        let mut guard = self.inner.write().await;
        let Some(room_code) = guard.peer_to_room.remove(peer_id) else {
            return;
        };

        let mut remove_room = false;
        if let Some(room) = guard.rooms.get_mut(&room_code) {
            let removed = room.peers.remove(peer_id);
            room.join_order.retain(|id| id != peer_id);

            if let Some(peer) = removed {
                let nick = peer.info.nickname;
                if room.peers.is_empty() {
                    remove_room = true;
                } else {
                    room.broadcast(
                        &ServerMessage::PeerLeft {
                            peer_id: peer_id.to_string(),
                            nickname: nick.clone(),
                        },
                        None,
                    );
                    room.broadcast_system_chat(format!("{nick} left the room."));

                    if room.host_id == peer_id {
                        if let Some(new_host_id) = room.join_order.first().cloned() {
                            room.host_id = new_host_id.clone();
                            let mut new_host_nick = None;
                            if let Some(new_host) = room.peers.get_mut(&new_host_id) {
                                new_host.info.is_host = true;
                                new_host_nick = Some(new_host.info.nickname.clone());
                                let updated = new_host.info.clone();
                                room.broadcast(
                                    &ServerMessage::PeerUpdated { peer: updated },
                                    None,
                                );
                            }
                            room.broadcast(
                                &ServerMessage::HostChanged {
                                    host_id: new_host_id,
                                },
                                None,
                            );
                            if let Some(name) = new_host_nick {
                                room.broadcast_system_chat(format!(
                                    "{name} is now the host."
                                ));
                            }
                        }
                    }
                }
            }
        }

        if remove_room {
            guard.rooms.remove(&room_code);
            info!(room_code = %room_code, "room removed (empty)");
        }
    }

    async fn set_host_only_control(&self, peer_id: &str, tx: &PeerTx, enabled: bool) {
        let mut guard = self.inner.write().await;
        let Some(room) = room_for_peer_mut(&mut guard, peer_id) else {
            send_error(tx, ErrorCode::RoomNotFound, "You aren't in a room yet.");
            return;
        };

        if room.host_id != peer_id {
            send_error(
                tx,
                ErrorCode::Unauthorized,
                "Only the host can change who controls playback.",
            );
            return;
        }

        room.host_only_control = enabled;
        room.broadcast(
            &ServerMessage::ControlModeChanged {
                host_only_control: enabled,
            },
            None,
        );
        let label = if enabled {
            "Only the host can control playback now."
        } else {
            "Everyone can control playback now."
        };
        room.broadcast_system_chat(label);
    }

    async fn handle_playback_command(
        &self,
        peer_id: &str,
        tx: &PeerTx,
        expected_revision: Option<u64>,
        command: PlaybackAction,
    ) {
        let mut guard = self.inner.write().await;
        let Some(room) = room_for_peer_mut(&mut guard, peer_id) else {
            send_error(tx, ErrorCode::RoomNotFound, "You aren't in a room yet.");
            return;
        };

        if !room.can_control(peer_id) {
            let current = room.playback.clone();
            send_error(
                tx,
                ErrorCode::Unauthorized,
                "Only the host can control playback right now.",
            );
            let _ = tx.send(ServerMessage::PlaybackUpdated {
                playback: current,
                actor_peer_id: room.host_id.clone(),
            });
            return;
        }

        if let Some(expected) = expected_revision {
            if expected < room.playback.revision {
                let current = room.playback.clone();
                send_error(
                    tx,
                    ErrorCode::StaleRevision,
                    "Someone just changed playback. Catching you up.",
                );
                let _ = tx.send(ServerMessage::PlaybackUpdated {
                    playback: current,
                    actor_peer_id: room.host_id.clone(),
                });
                return;
            }
        }

        let now = now_epoch_ms();
        let mut media_notice: Option<String> = None;
        let mut recompute_matches = false;

        match command {
            PlaybackAction::Play { position_secs } => {
                room.playback.is_playing = true;
                room.playback.position_secs = position_secs.max(0.0);
                room.playback.anchor_server_time_ms = now;
            }
            PlaybackAction::Pause { position_secs } => {
                room.playback.is_playing = false;
                room.playback.position_secs = position_secs.max(0.0);
                room.playback.anchor_server_time_ms = now;
            }
            PlaybackAction::Seek { position_secs } => {
                room.playback.position_secs = position_secs.max(0.0);
                room.playback.anchor_server_time_ms = now;
            }
            PlaybackAction::SetMedia { mut media } => {
                if media.kind == MediaSourceKind::Url {
                    let valid = media.url.as_deref().is_some_and(is_safe_media_url);
                    if !valid {
                        send_error(
                            tx,
                            ErrorCode::InvalidMessage,
                            "Please enter a video link starting with http:// or https://.",
                        );
                        return;
                    }
                }
                media.added_at_ms = now;
                media_notice = Some(format!("Now playing: {}", media.title));
                room.playback.media = Some(media);
                room.playback.is_playing = false;
                room.playback.position_secs = 0.0;
                room.playback.anchor_server_time_ms = now;
                recompute_matches = true;
            }
        }

        room.playback.revision = room.playback.revision.saturating_add(1);
        let playback = room.playback.clone();
        room.broadcast(
            &ServerMessage::PlaybackUpdated {
                playback,
                actor_peer_id: peer_id.to_string(),
            },
            None,
        );

        if recompute_matches {
            let changed = room.recompute_all_media_matches();
            for peer in changed {
                room.broadcast(&ServerMessage::PeerUpdated { peer }, None);
            }
        }
        if let Some(notice) = media_notice {
            room.broadcast_system_chat(notice);
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn update_peer_state(
        &self,
        peer_id: &str,
        mic_enabled: Option<bool>,
        cam_enabled: Option<bool>,
        screen_sharing: Option<bool>,
        player_status: Option<PlayerReadiness>,
        buffering: Option<bool>,
        file_identity: Option<Option<nobar_protocol::FileIdentity>>,
        rtt_ms: Option<u32>,
    ) {
        let mut guard = self.inner.write().await;
        let Some(room) = room_for_peer_mut(&mut guard, peer_id) else {
            return;
        };

        let ref_identity = room
            .playback
            .media
            .as_ref()
            .and_then(|m| m.file_identity.as_ref())
            .cloned();

        let Some(peer) = room.peers.get_mut(peer_id) else {
            return;
        };

        if let Some(v) = mic_enabled {
            peer.info.mic_enabled = v;
        }
        if let Some(v) = cam_enabled {
            peer.info.cam_enabled = v;
        }
        if let Some(v) = screen_sharing {
            peer.info.screen_sharing = v;
        }
        if let Some(v) = player_status {
            peer.info.player_status = v;
        }
        if let Some(v) = buffering {
            peer.info.buffering = v;
        }
        if let Some(v) = file_identity {
            peer.info.file_identity = v;
            peer.info.media_match =
                compute_media_match(ref_identity.as_ref(), peer.info.file_identity.as_ref());
        }
        if let Some(v) = rtt_ms {
            peer.info.rtt_ms = Some(v);
        }

        let updated = peer.info.clone();
        room.broadcast(&ServerMessage::PeerUpdated { peer: updated }, None);
    }

    async fn handle_chat(&self, peer_id: &str, tx: &PeerTx, text: String) {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            send_error(tx, ErrorCode::InvalidMessage, "Message cannot be empty.");
            return;
        }
        if trimmed.chars().count() > MAX_CHAT_MESSAGE_LEN {
            send_error(
                tx,
                ErrorCode::InvalidMessage,
                format!("Messages can be up to {MAX_CHAT_MESSAGE_LEN} characters."),
            );
            return;
        }

        let mut guard = self.inner.write().await;
        let Some(room) = room_for_peer_mut(&mut guard, peer_id) else {
            send_error(tx, ErrorCode::RoomNotFound, "You aren't in a room yet.");
            return;
        };
        let Some(sender) = room.peers.get(peer_id) else {
            return;
        };

        let message = ChatMessage {
            id: Uuid::new_v4().to_string(),
            kind: ChatKind::User,
            sender_id: Some(peer_id.to_string()),
            sender_nickname: Some(sender.info.nickname.clone()),
            text: trimmed.to_string(),
            server_time_ms: now_epoch_ms(),
        };
        room.broadcast(&ServerMessage::ChatBroadcast { message }, None);
    }

    async fn handle_queue_add(
        &self,
        peer_id: &str,
        tx: &PeerTx,
        title: String,
        kind: MediaSourceKind,
        url: Option<String>,
        file_identity: Option<nobar_protocol::FileIdentity>,
    ) {
        let clean_title = title.trim();
        if clean_title.is_empty() {
            send_error(tx, ErrorCode::InvalidMessage, "Please add a title for this item.");
            return;
        }
        if kind == MediaSourceKind::Url && !url.as_deref().is_some_and(is_safe_media_url) {
            send_error(
                tx,
                ErrorCode::InvalidMessage,
                "Please enter a video link starting with http:// or https://.",
            );
            return;
        }

        let mut guard = self.inner.write().await;
        let Some(room) = room_for_peer_mut(&mut guard, peer_id) else {
            send_error(tx, ErrorCode::RoomNotFound, "You aren't in a room yet.");
            return;
        };
        if !room.can_control(peer_id) {
            send_error(
                tx,
                ErrorCode::Unauthorized,
                "Only the host can control playback right now.",
            );
            return;
        }

        let item = MediaItem {
            id: Uuid::new_v4().to_string(),
            title: clean_title.to_string(),
            kind,
            url: url.map(|u| u.trim().to_string()),
            file_identity,
            added_by: peer_id.to_string(),
            added_at_ms: now_epoch_ms(),
        };
        room.queue.push(item);
        let queue = room.queue.clone();
        room.broadcast(&ServerMessage::QueueUpdated { queue }, None);
    }

    async fn handle_queue_remove(&self, peer_id: &str, tx: &PeerTx, item_id: String) {
        let mut guard = self.inner.write().await;
        let Some(room) = room_for_peer_mut(&mut guard, peer_id) else {
            send_error(tx, ErrorCode::RoomNotFound, "You aren't in a room yet.");
            return;
        };
        if !room.can_control(peer_id) {
            send_error(
                tx,
                ErrorCode::Unauthorized,
                "Only the host can control playback right now.",
            );
            return;
        }
        room.queue.retain(|item| item.id != item_id);
        let queue = room.queue.clone();
        room.broadcast(&ServerMessage::QueueUpdated { queue }, None);
    }

    async fn handle_queue_reorder(&self, peer_id: &str, tx: &PeerTx, ordered_ids: Vec<String>) {
        let mut guard = self.inner.write().await;
        let Some(room) = room_for_peer_mut(&mut guard, peer_id) else {
            send_error(tx, ErrorCode::RoomNotFound, "You aren't in a room yet.");
            return;
        };
        if !room.can_control(peer_id) {
            send_error(
                tx,
                ErrorCode::Unauthorized,
                "Only the host can control playback right now.",
            );
            return;
        }

        let mut remaining: HashMap<String, MediaItem> =
            room.queue.drain(..).map(|i| (i.id.clone(), i)).collect();
        let mut new_queue = Vec::with_capacity(remaining.len());
        for id in ordered_ids {
            if let Some(item) = remaining.remove(&id) {
                new_queue.push(item);
            }
        }
        // Append any items omitted from ordered_ids in deterministic order
        for (_, item) in remaining {
            new_queue.push(item);
        }
        room.queue = new_queue;
        let queue = room.queue.clone();
        room.broadcast(&ServerMessage::QueueUpdated { queue }, None);
    }

    async fn handle_queue_play(&self, peer_id: &str, tx: &PeerTx, item_id: String) {
        let mut guard = self.inner.write().await;
        let Some(room) = room_for_peer_mut(&mut guard, peer_id) else {
            send_error(tx, ErrorCode::RoomNotFound, "You aren't in a room yet.");
            return;
        };
        if !room.can_control(peer_id) {
            send_error(
                tx,
                ErrorCode::Unauthorized,
                "Only the host can control playback right now.",
            );
            return;
        }

        let Some(pos) = room.queue.iter().position(|item| item.id == item_id) else {
            send_error(tx, ErrorCode::InvalidMessage, "That item is no longer in the queue.");
            return;
        };

        let media = room.queue.remove(pos);
        let title = media.title.clone();
        let now = now_epoch_ms();
        room.playback.media = Some(media);
        room.playback.is_playing = false;
        room.playback.position_secs = 0.0;
        room.playback.anchor_server_time_ms = now;
        room.playback.revision = room.playback.revision.saturating_add(1);

        let playback = room.playback.clone();
        let queue = room.queue.clone();
        let changed = room.recompute_all_media_matches();
        room.broadcast(&ServerMessage::QueueUpdated { queue }, None);
        room.broadcast(
            &ServerMessage::PlaybackUpdated {
                playback,
                actor_peer_id: peer_id.to_string(),
            },
            None,
        );
        for peer in changed {
            room.broadcast(&ServerMessage::PeerUpdated { peer }, None);
        }
        room.broadcast_system_chat(format!("Playing next from queue: {title}"));
    }

    async fn handle_webrtc_signal(
        &self,
        peer_id: &str,
        tx: &PeerTx,
        target_peer_id: String,
        signal: nobar_protocol::WebRtcSignal,
    ) {
        let guard = self.inner.read().await;
        let Some(room_code) = guard.peer_to_room.get(peer_id) else {
            send_error(tx, ErrorCode::RoomNotFound, "You aren't in a room yet.");
            return;
        };
        let Some(room) = guard.rooms.get(room_code) else {
            return;
        };
        let Some(target) = room.peers.get(&target_peer_id) else {
            send_error(
                tx,
                ErrorCode::PeerNotFound,
                "That person has already left the room.",
            );
            return;
        };

        let _ = target.tx.send(ServerMessage::WebRtcSignal {
            from_peer_id: peer_id.to_string(),
            signal,
        });
    }
}

fn room_for_peer_mut<'a>(inner: &'a mut InnerState, peer_id: &str) -> Option<&'a mut Room> {
    let code = inner.peer_to_room.get(peer_id)?;
    inner.rooms.get_mut(code)
}

fn new_peer_info(peer_id: &str, nickname: String, is_host: bool) -> PeerInfo {
    PeerInfo {
        id: peer_id.to_string(),
        nickname,
        is_host,
        joined_at_ms: now_epoch_ms(),
        mic_enabled: false,
        cam_enabled: false,
        screen_sharing: false,
        player_status: PlayerReadiness::Idle,
        buffering: false,
        file_identity: None,
        media_match: MediaMatchStatus::Unknown,
        rtt_ms: None,
    }
}

use nobar_protocol::MediaMatchStatus;

fn validate_nickname(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let len = trimmed.chars().count();
    if len == 0 || len > MAX_NICKNAME_LEN {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn generate_unique_room_code(existing: &HashMap<String, Room>) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut rng = rand::rng();
    loop {
        let code: String = (0..6)
            .map(|_| {
                let idx = rng.random_range(0..ALPHABET.len());
                ALPHABET[idx] as char
            })
            .collect();
        if !existing.contains_key(&code) {
            return code;
        }
    }
}

fn send_error(tx: &PeerTx, code: ErrorCode, message: impl Into<String>) {
    let _ = tx.send(ServerMessage::Error {
        code,
        message: message.into(),
    });
}

pub fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn load_ice_servers_from_env() -> Vec<IceServerConfig> {
    match std::env::var("NOBAR_ICE_SERVERS_JSON") {
        Ok(raw) if !raw.trim().is_empty() => match serde_json::from_str::<Vec<IceServerConfig>>(&raw)
        {
            Ok(list) if !list.is_empty() => list,
            Ok(_) => IceServerConfig::default_public_stun(),
            Err(err) => {
                warn!("Invalid NOBAR_ICE_SERVERS_JSON ({err}); falling back to default public STUN");
                IceServerConfig::default_public_stun()
            }
        },
        _ => IceServerConfig::default_public_stun(),
    }
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health_handler))
        .route("/ws", get(ws_handler))
        .with_state(state)
}

async fn health_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "rooms": state.room_count().await,
        "serverTimeMs": now_epoch_ms(),
    }))
}

async fn ws_handler(ws: WebSocketUpgrade, State(state): State<AppState>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(socket: WebSocket, state: AppState) {
    let peer_id = Uuid::new_v4().to_string();
    let (mut ws_sender, mut ws_receiver) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<ServerMessage>();

    let writer = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            let Ok(text) = serde_json::to_string(&msg) else {
                continue;
            };
            if ws_sender.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
    });

    debug!(peer_id = %peer_id, "websocket connected");

    while let Some(frame) = ws_receiver.next().await {
        match frame {
            Ok(Message::Text(text)) => match serde_json::from_str::<ClientMessage>(&text) {
                Ok(parsed) => {
                    state.handle_message(&peer_id, &tx, parsed).await;
                }
                Err(err) => {
                    warn!(peer_id = %peer_id, "invalid client message: {err}");
                    send_error(
                        &tx,
                        ErrorCode::InvalidMessage,
                        "That action could not be understood. Please update Nobar and try again.",
                    );
                }
            },
            Ok(Message::Close(_)) => break,
            Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => {}
            Ok(Message::Binary(_)) => {
                send_error(
                    &tx,
                    ErrorCode::InvalidMessage,
                    "Unsupported message format received.",
                );
            }
            Err(err) => {
                debug!(peer_id = %peer_id, "websocket error: {err}");
                break;
            }
        }
    }

    state.leave_room(&peer_id).await;
    drop(tx);
    let _ = writer.await;
    debug!(peer_id = %peer_id, "websocket disconnected");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_state() -> AppState {
        AppState::new(IceServerConfig::default_public_stun())
    }

    fn drain_all(rx: &mut mpsc::UnboundedReceiver<ServerMessage>) -> Vec<ServerMessage> {
        let mut out = Vec::new();
        while let Ok(msg) = rx.try_recv() {
            out.push(msg);
        }
        out
    }

    #[tokio::test]
    async fn room_create_join_password_capacity_and_host_transfer() {
        let state = test_state();
        let (tx1, mut rx1) = mpsc::unbounded_channel();
        state
            .handle_message(
                "p1",
                &tx1,
                ClientMessage::CreateRoom {
                    nickname: "Alice".to_string(),
                    password: Some("rahasia".to_string()),
                },
            )
            .await;

        let snapshot = match rx1.recv().await.unwrap() {
            ServerMessage::RoomSnapshot { snapshot } => snapshot,
            other => panic!("expected RoomSnapshot, got {other:?}"),
        };
        assert_eq!(snapshot.host_id, "p1");
        assert!(snapshot.has_password);
        let code = snapshot.room_code.clone();

        // Wrong password rejected
        let (tx2, mut rx2) = mpsc::unbounded_channel();
        state
            .handle_message(
                "p2",
                &tx2,
                ClientMessage::JoinRoom {
                    room_code: code.clone(),
                    nickname: "Bob".to_string(),
                    password: Some("salah".to_string()),
                },
            )
            .await;
        assert!(matches!(
            rx2.recv().await.unwrap(),
            ServerMessage::Error {
                code: ErrorCode::InvalidPassword,
                ..
            }
        ));

        // Duplicate nickname rejected
        state
            .handle_message(
                "p2",
                &tx2,
                ClientMessage::JoinRoom {
                    room_code: code.clone(),
                    nickname: "alice".to_string(),
                    password: Some("rahasia".to_string()),
                },
            )
            .await;
        assert!(matches!(
            rx2.recv().await.unwrap(),
            ServerMessage::Error {
                code: ErrorCode::NicknameTaken,
                ..
            }
        ));

        // Valid join
        state
            .handle_message(
                "p2",
                &tx2,
                ClientMessage::JoinRoom {
                    room_code: code.clone(),
                    nickname: "Bob".to_string(),
                    password: Some("rahasia".to_string()),
                },
            )
            .await;
        assert!(matches!(
            rx2.recv().await.unwrap(),
            ServerMessage::RoomSnapshot { .. }
        ));

        // Fill up to cap (MAX_ROOM_PARTICIPANTS = 8)
        let mut extra_rxs = Vec::new();
        for i in 3..=MAX_ROOM_PARTICIPANTS {
            let (tx, rx) = mpsc::unbounded_channel();
            state
                .handle_message(
                    &format!("p{i}"),
                    &tx,
                    ClientMessage::JoinRoom {
                        room_code: code.clone(),
                        nickname: format!("User{i}"),
                        password: Some("rahasia".to_string()),
                    },
                )
                .await;
            extra_rxs.push((format!("p{i}"), tx, rx));
        }
        let (tx_overflow, mut rx_overflow) = mpsc::unbounded_channel();
        state
            .handle_message(
                "p99",
                &tx_overflow,
                ClientMessage::JoinRoom {
                    room_code: code.clone(),
                    nickname: "Overflow".to_string(),
                    password: Some("rahasia".to_string()),
                },
            )
            .await;
        assert!(matches!(
            rx_overflow.recv().await.unwrap(),
            ServerMessage::Error {
                code: ErrorCode::RoomFull,
                ..
            }
        ));

        // Host leaves -> Bob promoted
        state.leave_room("p1").await;
        let bob_msgs = drain_all(&mut rx2);
        assert!(bob_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::HostChanged { host_id } if host_id == "p2"
        )));

        // Everyone leaves -> room deleted
        state.leave_room("p2").await;
        for (id, _, _) in extra_rxs {
            state.leave_room(&id).await;
        }
        assert_eq!(state.room_count().await, 0);
    }

    #[tokio::test]
    async fn host_only_control_guards_playback_and_queue() {
        let state = test_state();
        let (tx1, mut rx1) = mpsc::unbounded_channel();
        let (tx2, mut rx2) = mpsc::unbounded_channel();

        state
            .handle_message(
                "h1",
                &tx1,
                ClientMessage::CreateRoom {
                    nickname: "Host".to_string(),
                    password: None,
                },
            )
            .await;
        let code = match rx1.recv().await.unwrap() {
            ServerMessage::RoomSnapshot { snapshot } => snapshot.room_code,
            other => panic!("unexpected {other:?}"),
        };

        state
            .handle_message(
                "g1",
                &tx2,
                ClientMessage::JoinRoom {
                    room_code: code,
                    nickname: "Guest".to_string(),
                    password: None,
                },
            )
            .await;
        let _ = drain_all(&mut rx2);

        // Guest cannot toggle host-only
        state
            .handle_message("g1", &tx2, ClientMessage::SetHostOnlyControl { enabled: true })
            .await;
        assert!(matches!(
            rx2.recv().await.unwrap(),
            ServerMessage::Error {
                code: ErrorCode::Unauthorized,
                ..
            }
        ));

        // Host enables host-only
        state
            .handle_message("h1", &tx1, ClientMessage::SetHostOnlyControl { enabled: true })
            .await;
        let _ = drain_all(&mut rx2);

        // Guest playback denied and gets authoritative resync
        state
            .handle_message(
                "g1",
                &tx2,
                ClientMessage::PlaybackCommand {
                    expected_revision: Some(0),
                    command: PlaybackAction::Play {
                        position_secs: 42.0,
                    },
                },
            )
            .await;
        let guest_msgs = drain_all(&mut rx2);
        assert!(guest_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::Error {
                code: ErrorCode::Unauthorized,
                ..
            }
        )));
        assert!(guest_msgs.iter().any(|m| matches!(
            m,
            ServerMessage::PlaybackUpdated { playback, .. } if !playback.is_playing && playback.revision == 0
        )));

        // Guest queue add denied
        state
            .handle_message(
                "g1",
                &tx2,
                ClientMessage::QueueAdd {
                    title: "Video".to_string(),
                    kind: MediaSourceKind::Url,
                    url: Some("https://example.com/v.mp4".to_string()),
                    file_identity: None,
                },
            )
            .await;
        assert!(matches!(
            rx2.recv().await.unwrap(),
            ServerMessage::Error {
                code: ErrorCode::Unauthorized,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn chat_validation_and_webrtc_signal_relay() {
        let state = test_state();
        let (tx1, mut rx1) = mpsc::unbounded_channel();
        let (tx2, mut rx2) = mpsc::unbounded_channel();

        state
            .handle_message(
                "a",
                &tx1,
                ClientMessage::CreateRoom {
                    nickname: "Alice".to_string(),
                    password: None,
                },
            )
            .await;
        let code = match rx1.recv().await.unwrap() {
            ServerMessage::RoomSnapshot { snapshot } => snapshot.room_code,
            other => panic!("unexpected {other:?}"),
        };
        state
            .handle_message(
                "b",
                &tx2,
                ClientMessage::JoinRoom {
                    room_code: code,
                    nickname: "Bob".to_string(),
                    password: None,
                },
            )
            .await;
        let _ = drain_all(&mut rx1);
        let _ = drain_all(&mut rx2);

        // Empty chat rejected
        state
            .handle_message(
                "a",
                &tx1,
                ClientMessage::SendChat {
                    text: "   ".to_string(),
                },
            )
            .await;
        assert!(matches!(
            rx1.recv().await.unwrap(),
            ServerMessage::Error {
                code: ErrorCode::InvalidMessage,
                ..
            }
        ));

        // Relay offer verbatim to peer b
        state
            .handle_message(
                "a",
                &tx1,
                ClientMessage::WebRtcSignal {
                    target_peer_id: "b".to_string(),
                    signal: nobar_protocol::WebRtcSignal::Offer {
                        sdp: "v=0\r\no=- 1 2".to_string(),
                    },
                },
            )
            .await;
        match rx2.recv().await.unwrap() {
            ServerMessage::WebRtcSignal {
                from_peer_id,
                signal: nobar_protocol::WebRtcSignal::Offer { sdp },
            } => {
                assert_eq!(from_peer_id, "a");
                assert_eq!(sdp, "v=0\r\no=- 1 2");
            }
            other => panic!("expected relayed Offer, got {other:?}"),
        }

        // Missing target peer returns PeerNotFound
        state
            .handle_message(
                "a",
                &tx1,
                ClientMessage::WebRtcSignal {
                    target_peer_id: "ghost".to_string(),
                    signal: nobar_protocol::WebRtcSignal::Answer {
                        sdp: "v=0".to_string(),
                    },
                },
            )
            .await;
        assert!(matches!(
            rx1.recv().await.unwrap(),
            ServerMessage::Error {
                code: ErrorCode::PeerNotFound,
                ..
            }
        ));
    }
}
