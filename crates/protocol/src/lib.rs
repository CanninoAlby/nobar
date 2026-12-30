use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_ROOM_PARTICIPANTS: usize = 8;
pub const MAX_CHAT_MESSAGE_LEN: usize = 1000;
pub const MAX_NICKNAME_LEN: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    RoomNotFound,
    InvalidPassword,
    NicknameTaken,
    RoomFull,
    Unauthorized,
    InvalidMessage,
    PeerNotFound,
    StaleRevision,
    InternalError,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IceServerConfig {
    pub urls: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

impl IceServerConfig {
    pub fn default_public_stun() -> Vec<Self> {
        vec![
            Self {
                urls: vec!["stun:stun.l.google.com:19302".to_string()],
                username: None,
                credential: None,
            },
            Self {
                urls: vec!["stun:stun.cloudflare.com:3478".to_string()],
                username: None,
                credential: None,
            },
        ]
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileIdentity {
    pub file_name: String,
    pub file_size: u64,
    pub partial_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaSourceKind {
    LocalFile,
    Url,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: String,
    pub title: String,
    pub kind: MediaSourceKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_identity: Option<FileIdentity>,
    pub added_by: String,
    pub added_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<MediaItem>,
    pub is_playing: bool,
    pub position_secs: f64,
    pub anchor_server_time_ms: i64,
    pub revision: u64,
}

impl Default for PlaybackState {
    fn default() -> Self {
        Self {
            media: None,
            is_playing: false,
            position_secs: 0.0,
            anchor_server_time_ms: 0,
            revision: 0,
        }
    }
}

impl PlaybackState {
    pub fn target_position_at(&self, server_now_ms: i64) -> f64 {
        if self.is_playing {
            let elapsed_ms = (server_now_ms - self.anchor_server_time_ms).max(0);
            (self.position_secs + (elapsed_ms as f64 / 1000.0)).max(0.0)
        } else {
            self.position_secs.max(0.0)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlayerReadiness {
    Disconnected,
    Idle,
    Loading,
    Ready,
    Buffering,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaMatchStatus {
    Unknown,
    Matched,
    Mismatch,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerInfo {
    pub id: String,
    pub nickname: String,
    pub is_host: bool,
    pub joined_at_ms: i64,
    pub mic_enabled: bool,
    pub cam_enabled: bool,
    pub screen_sharing: bool,
    pub player_status: PlayerReadiness,
    pub buffering: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_identity: Option<FileIdentity>,
    pub media_match: MediaMatchStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtt_ms: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSnapshot {
    pub room_code: String,
    pub host_id: String,
    pub host_only_control: bool,
    pub has_password: bool,
    pub your_peer_id: String,
    pub peers: Vec<PeerInfo>,
    pub playback: PlaybackState,
    pub queue: Vec<MediaItem>,
    pub ice_servers: Vec<IceServerConfig>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatKind {
    User,
    System,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub kind: ChatKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sender_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sender_nickname: Option<String>,
    pub text: String,
    pub server_time_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "signalType", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum WebRtcSignal {
    Offer {
        sdp: String,
    },
    Answer {
        sdp: String,
    },
    IceCandidate {
        candidate: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sdp_mid: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sdp_m_line_index: Option<u16>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum PlaybackAction {
    Play {
        position_secs: f64,
    },
    Pause {
        position_secs: f64,
    },
    Seek {
        position_secs: f64,
    },
    SetMedia {
        media: MediaItem,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum ClientMessage {
    CreateRoom {
        nickname: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        password: Option<String>,
    },
    JoinRoom {
        room_code: String,
        nickname: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        password: Option<String>,
    },
    LeaveRoom,
    SetHostOnlyControl {
        enabled: bool,
    },
    ClockPing {
        client_sent_ms: i64,
    },
    PlaybackCommand {
        expected_revision: Option<u64>,
        command: PlaybackAction,
    },
    UpdatePeerState {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mic_enabled: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cam_enabled: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        screen_sharing: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        player_status: Option<PlayerReadiness>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        buffering: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        file_identity: Option<Option<FileIdentity>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rtt_ms: Option<u32>,
    },
    SendChat {
        text: String,
    },
    QueueAdd {
        title: String,
        kind: MediaSourceKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        file_identity: Option<FileIdentity>,
    },
    QueueRemove {
        item_id: String,
    },
    QueueReorder {
        ordered_ids: Vec<String>,
    },
    QueuePlay {
        item_id: String,
    },
    WebRtcSignal {
        target_peer_id: String,
        signal: WebRtcSignal,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum ServerMessage {
    RoomSnapshot {
        snapshot: RoomSnapshot,
    },
    PeerJoined {
        peer: PeerInfo,
    },
    PeerLeft {
        peer_id: String,
        nickname: String,
    },
    PeerUpdated {
        peer: PeerInfo,
    },
    HostChanged {
        host_id: String,
    },
    ControlModeChanged {
        host_only_control: bool,
    },
    ClockPong {
        client_sent_ms: i64,
        server_time_ms: i64,
    },
    PlaybackUpdated {
        playback: PlaybackState,
        actor_peer_id: String,
    },
    ChatBroadcast {
        message: ChatMessage,
    },
    QueueUpdated {
        queue: Vec<MediaItem>,
    },
    WebRtcSignal {
        from_peer_id: String,
        signal: WebRtcSignal,
    },
    Error {
        code: ErrorCode,
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum EphemeralPeerMessage {
    Typing { is_typing: bool },
    Reaction { code: String },
    Ping { sent_ms: i64 },
    Pong { sent_ms: i64 },
}

pub fn compute_media_match(
    reference: Option<&FileIdentity>,
    candidate: Option<&FileIdentity>,
) -> MediaMatchStatus {
    let (Some(ref_id), Some(cand_id)) = (reference, candidate) else {
        return MediaMatchStatus::Unknown;
    };

    if ref_id.file_size == cand_id.file_size && ref_id.partial_hash == cand_id.partial_hash {
        if let (Some(rd), Some(cd)) = (ref_id.duration_secs, cand_id.duration_secs) {
            if (rd - cd).abs() > 2.0 {
                return MediaMatchStatus::Mismatch;
            }
        }
        MediaMatchStatus::Matched
    } else {
        MediaMatchStatus::Mismatch
    }
}

pub fn is_safe_media_url(url: &str) -> bool {
    let trimmed = url.trim();
    trimmed.starts_with("http://") || trimmed.starts_with("https://")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_file_identity(hash: &str, size: u64, duration: Option<f64>) -> FileIdentity {
        FileIdentity {
            file_name: "movie.mkv".to_string(),
            file_size: size,
            partial_hash: hash.to_string(),
            duration_secs: duration,
        }
    }

    fn sample_media() -> MediaItem {
        MediaItem {
            id: "media-1".to_string(),
            title: "Demo Movie".to_string(),
            kind: MediaSourceKind::LocalFile,
            url: None,
            file_identity: Some(sample_file_identity("abc123", 1024, Some(120.0))),
            added_by: "peer-1".to_string(),
            added_at_ms: 1000,
        }
    }

    fn sample_peer() -> PeerInfo {
        PeerInfo {
            id: "peer-1".to_string(),
            nickname: "Alice".to_string(),
            is_host: true,
            joined_at_ms: 1000,
            mic_enabled: false,
            cam_enabled: false,
            screen_sharing: false,
            player_status: PlayerReadiness::Ready,
            buffering: false,
            file_identity: Some(sample_file_identity("abc123", 1024, Some(120.0))),
            media_match: MediaMatchStatus::Matched,
            rtt_ms: Some(25),
        }
    }

    #[test]
    fn client_messages_round_trip_json() {
        let messages = vec![
            ClientMessage::CreateRoom {
                nickname: "Alice".to_string(),
                password: Some("secret".to_string()),
            },
            ClientMessage::JoinRoom {
                room_code: "ABCD12".to_string(),
                nickname: "Bob".to_string(),
                password: None,
            },
            ClientMessage::LeaveRoom,
            ClientMessage::SetHostOnlyControl { enabled: true },
            ClientMessage::ClockPing {
                client_sent_ms: 42_000,
            },
            ClientMessage::PlaybackCommand {
                expected_revision: Some(3),
                command: PlaybackAction::Play {
                    position_secs: 12.5,
                },
            },
            ClientMessage::PlaybackCommand {
                expected_revision: None,
                command: PlaybackAction::Pause {
                    position_secs: 12.5,
                },
            },
            ClientMessage::PlaybackCommand {
                expected_revision: Some(4),
                command: PlaybackAction::Seek {
                    position_secs: 99.0,
                },
            },
            ClientMessage::PlaybackCommand {
                expected_revision: None,
                command: PlaybackAction::SetMedia {
                    media: sample_media(),
                },
            },
            ClientMessage::UpdatePeerState {
                mic_enabled: Some(true),
                cam_enabled: Some(false),
                screen_sharing: Some(false),
                player_status: Some(PlayerReadiness::Buffering),
                buffering: Some(true),
                file_identity: Some(Some(sample_file_identity("abc", 10, None))),
                rtt_ms: Some(34),
            },
            ClientMessage::SendChat {
                text: "halo".to_string(),
            },
            ClientMessage::QueueAdd {
                title: "Trailer".to_string(),
                kind: MediaSourceKind::Url,
                url: Some("https://example.com/video.mp4".to_string()),
                file_identity: None,
            },
            ClientMessage::QueueRemove {
                item_id: "q-1".to_string(),
            },
            ClientMessage::QueueReorder {
                ordered_ids: vec!["q-2".to_string(), "q-1".to_string()],
            },
            ClientMessage::QueuePlay {
                item_id: "q-2".to_string(),
            },
            ClientMessage::WebRtcSignal {
                target_peer_id: "peer-2".to_string(),
                signal: WebRtcSignal::Offer {
                    sdp: "v=0".to_string(),
                },
            },
            ClientMessage::WebRtcSignal {
                target_peer_id: "peer-2".to_string(),
                signal: WebRtcSignal::Answer {
                    sdp: "v=0".to_string(),
                },
            },
            ClientMessage::WebRtcSignal {
                target_peer_id: "peer-2".to_string(),
                signal: WebRtcSignal::IceCandidate {
                    candidate: "candidate:1".to_string(),
                    sdp_mid: Some("0".to_string()),
                    sdp_m_line_index: Some(0),
                },
            },
        ];

        for msg in messages {
            let json = serde_json::to_string(&msg).expect("serialize ClientMessage");
            let decoded: ClientMessage =
                serde_json::from_str(&json).expect("deserialize ClientMessage");
            assert_eq!(msg, decoded);
        }
    }

    #[test]
    fn server_messages_round_trip_json() {
        let playback = PlaybackState {
            media: Some(sample_media()),
            is_playing: true,
            position_secs: 50.0,
            anchor_server_time_ms: 1_000_000,
            revision: 7,
        };
        let messages = vec![
            ServerMessage::RoomSnapshot {
                snapshot: RoomSnapshot {
                    room_code: "XYZ789".to_string(),
                    host_id: "peer-1".to_string(),
                    host_only_control: false,
                    has_password: true,
                    your_peer_id: "peer-1".to_string(),
                    peers: vec![sample_peer()],
                    playback: playback.clone(),
                    queue: vec![sample_media()],
                    ice_servers: IceServerConfig::default_public_stun(),
                },
            },
            ServerMessage::PeerJoined {
                peer: sample_peer(),
            },
            ServerMessage::PeerLeft {
                peer_id: "peer-2".to_string(),
                nickname: "Bob".to_string(),
            },
            ServerMessage::PeerUpdated {
                peer: sample_peer(),
            },
            ServerMessage::HostChanged {
                host_id: "peer-2".to_string(),
            },
            ServerMessage::ControlModeChanged {
                host_only_control: true,
            },
            ServerMessage::ClockPong {
                client_sent_ms: 100,
                server_time_ms: 150,
            },
            ServerMessage::PlaybackUpdated {
                playback,
                actor_peer_id: "peer-1".to_string(),
            },
            ServerMessage::ChatBroadcast {
                message: ChatMessage {
                    id: "c-1".to_string(),
                    kind: ChatKind::User,
                    sender_id: Some("peer-1".to_string()),
                    sender_nickname: Some("Alice".to_string()),
                    text: "ready".to_string(),
                    server_time_ms: 1234,
                },
            },
            ServerMessage::QueueUpdated {
                queue: vec![sample_media()],
            },
            ServerMessage::WebRtcSignal {
                from_peer_id: "peer-1".to_string(),
                signal: WebRtcSignal::IceCandidate {
                    candidate: "cand".to_string(),
                    sdp_mid: None,
                    sdp_m_line_index: Some(1),
                },
            },
            ServerMessage::Error {
                code: ErrorCode::Unauthorized,
                message: "host only".to_string(),
            },
        ];

        for msg in messages {
            let json = serde_json::to_string(&msg).expect("serialize ServerMessage");
            let decoded: ServerMessage =
                serde_json::from_str(&json).expect("deserialize ServerMessage");
            assert_eq!(msg, decoded);
        }
    }

    #[test]
    fn playback_target_position_advances_only_when_playing() {
        let playing = PlaybackState {
            media: None,
            is_playing: true,
            position_secs: 10.0,
            anchor_server_time_ms: 5_000,
            revision: 1,
        };
        assert!((playing.target_position_at(7_500) - 12.5).abs() < 1e-6);

        let paused = PlaybackState {
            is_playing: false,
            ..playing
        };
        assert!((paused.target_position_at(9_000) - 10.0).abs() < 1e-6);
    }

    #[test]
    fn media_match_checks_size_hash_and_duration() {
        let a = sample_file_identity("h1", 1000, Some(60.0));
        let b = sample_file_identity("h1", 1000, Some(61.0));
        let c = sample_file_identity("h1", 1000, Some(70.0));
        let d = sample_file_identity("h2", 1000, Some(60.0));

        assert_eq!(compute_media_match(Some(&a), Some(&b)), MediaMatchStatus::Matched);
        assert_eq!(compute_media_match(Some(&a), Some(&c)), MediaMatchStatus::Mismatch);
        assert_eq!(compute_media_match(Some(&a), Some(&d)), MediaMatchStatus::Mismatch);
        assert_eq!(compute_media_match(None, Some(&a)), MediaMatchStatus::Unknown);
    }

    #[test]
    fn safe_media_url_accepts_only_http_https() {
        assert!(is_safe_media_url("https://example.com/a.mp4"));
        assert!(is_safe_media_url("http://localhost:8080/a.m3u8"));
        assert!(!is_safe_media_url("file:///C:/secret.mkv"));
        assert!(!is_safe_media_url("javascript:alert(1)"));
    }
}
