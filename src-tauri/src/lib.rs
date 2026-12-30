pub mod binaries;
pub mod config;
pub mod hasher;
pub mod mpv_ipc;
pub mod sync_engine;
pub mod ws_client;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use nobar_protocol::{
    ClientMessage, FileIdentity, MediaItem, MediaSourceKind, PlaybackAction, PlaybackState,
    PlayerReadiness, ServerMessage,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tokio::sync::{mpsc, RwLock};
use tracing::warn;

use crate::binaries::{detect_binaries, BinaryReport};
use crate::config::{default_config_path, load_config_from, save_config_to, AppConfig};
use crate::hasher::compute_partial_file_identity;
use crate::mpv_ipc::{MpvLocalEvent, MpvManager, MpvSnapshot};
use crate::sync_engine::{ClockEstimator, DriftController, DriftDecision, SyncTelemetry};
use crate::ws_client::{now_epoch_ms, WsConnection};

#[derive(Clone, Debug)]
struct SessionResumeInfo {
    server_url: String,
    room_code: Option<String>,
    nickname: String,
    password: Option<String>,
}

#[derive(Clone)]
pub struct DesktopState {
    pub config_path: PathBuf,
    pub config: Arc<RwLock<AppConfig>>,
    pub ws: WsConnection,
    pub mpv: Arc<MpvManager>,
    pub clock: Arc<RwLock<ClockEstimator>>,
    pub drift: Arc<RwLock<DriftController>>,
    pub playback: Arc<RwLock<Option<PlaybackState>>>,
    pub your_peer_id: Arc<RwLock<Option<String>>>,
    pub host_id: Arc<RwLock<Option<String>>>,
    pub host_only_control: Arc<RwLock<bool>>,
    pub local_file_identity: Arc<RwLock<Option<FileIdentity>>>,
    pub local_media_path: Arc<RwLock<Option<String>>>,
    last_session: Arc<RwLock<Option<SessionResumeInfo>>>,
    reconnecting: Arc<std::sync::atomic::AtomicBool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionEvent {
    connected: bool,
    status: String,
    attempt: Option<u32>,
    reason: Option<String>,
}

fn local_bin_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .resource_dir()
        .ok()
        .map(|d| d.join("bin"))
        .or_else(|| std::env::current_exe().ok()?.parent().map(|p| p.join("bin")))
}

async fn apply_playback_state_to_mpv(
    state: &DesktopState,
    app: &AppHandle,
    playback: &PlaybackState,
) {
    let mpv_connected = state.mpv.is_connected().await;
    if !mpv_connected {
        return;
    }

    let server_now = state
        .clock
        .read()
        .await
        .estimated_server_now_ms(now_epoch_ms());
    let target = playback.target_position_at(server_now);
    let snap = state.mpv.snapshot().await;

    if (snap.time_pos - target).abs() > 1.2 {
        let _ = state.mpv.seek_absolute_remote(target).await;
    }
    if snap.paused == playback.is_playing {
        let _ = state.mpv.set_pause_remote(!playback.is_playing).await;
    }
    state.drift.write().await.reset();
    let _ = app.emit("nobar://mpv-state", state.mpv.snapshot().await);
}

fn spawn_background_loops(app: AppHandle, state: DesktopState, mut mpv_rx: mpsc::UnboundedReceiver<MpvLocalEvent>) {
    // Handle events coming from managed mpv IPC
    let app_mpv = app.clone();
    let state_mpv = state.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(ev) = mpv_rx.recv().await {
            match ev {
                MpvLocalEvent::Connected => {
                    let _ = state_mpv
                        .ws
                        .send(ClientMessage::UpdatePeerState {
                            mic_enabled: None,
                            cam_enabled: None,
                            screen_sharing: None,
                            player_status: Some(PlayerReadiness::Ready),
                            buffering: Some(false),
                            file_identity: None,
                            rtt_ms: None,
                        })
                        .await;
                }
                MpvLocalEvent::Disconnected => {
                    let _ = state_mpv
                        .ws
                        .send(ClientMessage::UpdatePeerState {
                            mic_enabled: None,
                            cam_enabled: None,
                            screen_sharing: None,
                            player_status: Some(PlayerReadiness::Idle),
                            buffering: Some(false),
                            file_identity: None,
                            rtt_ms: None,
                        })
                        .await;
                }
                MpvLocalEvent::BufferingChanged(buffering) => {
                    let _ = state_mpv
                        .ws
                        .send(ClientMessage::UpdatePeerState {
                            mic_enabled: None,
                            cam_enabled: None,
                            screen_sharing: None,
                            player_status: Some(if buffering {
                                PlayerReadiness::Buffering
                            } else {
                                PlayerReadiness::Ready
                            }),
                            buffering: Some(buffering),
                            file_identity: None,
                            rtt_ms: None,
                        })
                        .await;
                }
                MpvLocalEvent::LocalPauseChanged(paused) => {
                    let can_send = can_local_control(&state_mpv).await;
                    if can_send {
                        let rev = state_mpv.playback.read().await.as_ref().map(|p| p.revision);
                        let pos = state_mpv.mpv.snapshot().await.time_pos;
                        let cmd = if paused {
                            PlaybackAction::Pause { position_secs: pos }
                        } else {
                            PlaybackAction::Play { position_secs: pos }
                        };
                        let _ = state_mpv
                            .ws
                            .send(ClientMessage::PlaybackCommand {
                                expected_revision: rev,
                                command: cmd,
                            })
                            .await;
                    }
                }
                MpvLocalEvent::LocalSeek(pos) => {
                    if can_local_control(&state_mpv).await {
                        let rev = state_mpv.playback.read().await.as_ref().map(|p| p.revision);
                        let _ = state_mpv
                            .ws
                            .send(ClientMessage::PlaybackCommand {
                                expected_revision: rev,
                                command: PlaybackAction::Seek { position_secs: pos },
                            })
                            .await;
                    }
                }
                MpvLocalEvent::DurationChanged(dur) => {
                    let mut id_guard = state_mpv.local_file_identity.write().await;
                    if let Some(id) = id_guard.as_mut() {
                        id.duration_secs = Some(dur);
                        let updated = id.clone();
                        let _ = state_mpv
                            .ws
                            .send(ClientMessage::UpdatePeerState {
                                mic_enabled: None,
                                cam_enabled: None,
                                screen_sharing: None,
                                player_status: None,
                                buffering: None,
                                file_identity: Some(Some(updated)),
                                rtt_ms: None,
                            })
                            .await;
                    }
                }
                MpvLocalEvent::PlaybackError(err_msg) => {
                    let _ = app_mpv.emit("nobar://mpv-state", state_mpv.mpv.snapshot().await);
                    let _ = app_mpv.emit(
                        "nobar://server-message",
                        ServerMessage::Error {
                            code: nobar_protocol::ErrorCode::InternalError,
                            message: err_msg,
                        },
                    );
                }
                MpvLocalEvent::MediaTitleChanged(_)
                | MpvLocalEvent::EofReached(_)
                | MpvLocalEvent::PositionUpdated(_)
                | MpvLocalEvent::SpeedUpdated(_) => {}
            }
            let _ = app_mpv.emit("nobar://mpv-state", state_mpv.mpv.snapshot().await);
        }
    });

    // Periodic clock ping + drift correction loop
    let app_sync = app;
    let state_sync = state;
    tauri::async_runtime::spawn(async move {
        let mut ping_tick = tokio::time::interval(Duration::from_secs(5));
        let mut drift_tick = tokio::time::interval(Duration::from_secs(1));
        loop {
            tokio::select! {
                _ = ping_tick.tick() => {
                    if state_sync.ws.is_connected().await {
                        let _ = state_sync.ws.send(ClientMessage::ClockPing {
                            client_sent_ms: now_epoch_ms(),
                        }).await;
                    }
                }
                _ = drift_tick.tick() => {
                    let Some(playback) = state_sync.playback.read().await.clone() else {
                        continue;
                    };
                    let snap = state_sync.mpv.snapshot().await;
                    let client_now = now_epoch_ms();
                    let (offset_ms, rtt_ms, server_now) = {
                        let clock = state_sync.clock.read().await;
                        (clock.offset_ms, clock.rtt_ms, clock.estimated_server_now_ms(client_now))
                    };
                    let (decision, mut telemetry): (DriftDecision, SyncTelemetry) = state_sync
                        .drift
                        .write()
                        .await
                        .evaluate(&playback, server_now, client_now, snap.time_pos, snap.buffering);
                    telemetry.rtt_ms = rtt_ms;
                    telemetry.clock_offset_ms = offset_ms;

                    if snap.connected {
                        match decision {
                            DriftDecision::Hold => {}
                            DriftDecision::SetSpeed(speed) => {
                                let _ = state_sync.mpv.set_speed_remote(speed).await;
                            }
                            DriftDecision::HardSeek { target_secs } => {
                                let _ = state_sync.mpv.seek_absolute_remote(target_secs).await;
                                let _ = state_sync.mpv.set_speed_remote(1.0).await;
                            }
                        }
                    }

                    let _ = app_sync.emit("nobar://telemetry", telemetry);
                }
            }
        }
    });
}

async fn can_local_control(state: &DesktopState) -> bool {
    let host_only = *state.host_only_control.read().await;
    if !host_only {
        return true;
    }
    let me = state.your_peer_id.read().await.clone();
    let host = state.host_id.read().await.clone();
    me.is_some() && me == host
}

fn spawn_ws_inbound_handler(
    app: AppHandle,
    state: DesktopState,
    mut rx: mpsc::UnboundedReceiver<ServerMessage>,
) {
    tauri::async_runtime::spawn(async move {
        while let Some(msg) = rx.recv().await {
            match &msg {
                ServerMessage::ClockPong {
                    client_sent_ms,
                    server_time_ms,
                } => {
                    let recv_ms = now_epoch_ms();
                    let rtt = {
                        let mut clock = state.clock.write().await;
                        clock.record_pong(*client_sent_ms, *server_time_ms, recv_ms);
                        clock.rtt_ms
                    };
                    if let Some(rtt_ms) = rtt {
                        let _ = state
                            .ws
                            .send(ClientMessage::UpdatePeerState {
                                mic_enabled: None,
                                cam_enabled: None,
                                screen_sharing: None,
                                player_status: None,
                                buffering: None,
                                file_identity: None,
                                rtt_ms: Some(rtt_ms),
                            })
                            .await;
                    }
                }
                ServerMessage::RoomSnapshot { snapshot } => {
                    *state.your_peer_id.write().await = Some(snapshot.your_peer_id.clone());
                    *state.host_id.write().await = Some(snapshot.host_id.clone());
                    *state.host_only_control.write().await = snapshot.host_only_control;
                    *state.playback.write().await = Some(snapshot.playback.clone());
                    if let Some(sess) = state.last_session.write().await.as_mut() {
                        sess.room_code = Some(snapshot.room_code.clone());
                    }
                    state.drift.write().await.reset();
                    // Burst 5 clock pings right after joining for fast accurate offset
                    for _ in 0..5 {
                        let _ = state
                            .ws
                            .send(ClientMessage::ClockPing {
                                client_sent_ms: now_epoch_ms(),
                            })
                            .await;
                    }
                    if let Some(url) = snapshot
                        .playback
                        .media
                        .as_ref()
                        .and_then(|m| m.url.clone())
                    {
                        if state.mpv.is_connected().await {
                            let _ = state.mpv.load_media(&url).await;
                        }
                    }
                    apply_playback_state_to_mpv(&state, &app, &snapshot.playback).await;
                }
                ServerMessage::HostChanged { host_id } => {
                    *state.host_id.write().await = Some(host_id.clone());
                }
                ServerMessage::ControlModeChanged { host_only_control } => {
                    *state.host_only_control.write().await = *host_only_control;
                }
                ServerMessage::PlaybackUpdated { playback, .. } => {
                    let prev_media_id = state
                        .playback
                        .read()
                        .await
                        .as_ref()
                        .and_then(|p| p.media.as_ref().map(|m| m.id.clone()));
                    let next_media_id = playback.media.as_ref().map(|m| m.id.clone());
                    *state.playback.write().await = Some(playback.clone());

                    if prev_media_id != next_media_id {
                        if let Some(url) = playback.media.as_ref().and_then(|m| m.url.clone()) {
                            if state.mpv.is_connected().await {
                                let _ = state.mpv.load_media(&url).await;
                            }
                        }
                    }
                    apply_playback_state_to_mpv(&state, &app, playback).await;
                }
                _ => {}
            }
            let _ = app.emit("nobar://server-message", msg);
        }
    });
}

#[tauri::command]
async fn get_config(state: State<'_, DesktopState>) -> Result<AppConfig, String> {
    Ok(state.config.read().await.clone())
}

#[tauri::command]
async fn save_config(
    app: AppHandle,
    state: State<'_, DesktopState>,
    config: AppConfig,
) -> Result<(AppConfig, BinaryReport), String> {
    let saved = save_config_to(&state.config_path, &config).map_err(|e| e.to_string())?;
    *state.config.write().await = saved.clone();
    let bin_dir = local_bin_dir(&app);
    let report = detect_binaries(&saved, bin_dir.as_deref());
    Ok((saved, report))
}

#[tauri::command]
async fn check_binaries(
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<BinaryReport, String> {
    let cfg = state.config.read().await.clone();
    let bin_dir = local_bin_dir(&app);
    Ok(detect_binaries(&cfg, bin_dir.as_deref()))
}

#[tauri::command]
async fn connect_and_create_room(
    app: AppHandle,
    state: State<'_, DesktopState>,
    server_url: String,
    nickname: String,
    password: Option<String>,
) -> Result<(), String> {
    let clean_url = server_url.trim().to_string();
    *state.last_session.write().await = Some(SessionResumeInfo {
        server_url: clean_url.clone(),
        room_code: None,
        nickname: nickname.clone(),
        password: password.clone(),
    });
    connect_ws(&app, &state, &clean_url).await?;
    state
        .ws
        .send(ClientMessage::CreateRoom { nickname, password })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn connect_and_join_room(
    app: AppHandle,
    state: State<'_, DesktopState>,
    server_url: String,
    room_code: String,
    nickname: String,
    password: Option<String>,
) -> Result<(), String> {
    let clean_url = server_url.trim().to_string();
    *state.last_session.write().await = Some(SessionResumeInfo {
        server_url: clean_url.clone(),
        room_code: Some(room_code.clone()),
        nickname: nickname.clone(),
        password: password.clone(),
    });
    connect_ws(&app, &state, &clean_url).await?;
    state
        .ws
        .send(ClientMessage::JoinRoom {
            room_code,
            nickname,
            password,
        })
        .await
        .map_err(|e| e.to_string())
}

async fn connect_ws(app: &AppHandle, state: &DesktopState, server_url: &str) -> Result<(), String> {
    let (inbound_tx, inbound_rx) = mpsc::unbounded_channel();
    spawn_ws_inbound_handler(app.clone(), state.clone(), inbound_rx);
    let app_disc = app.clone();
    let state_disc = state.clone();
    state
        .ws
        .connect(server_url.trim(), inbound_tx, move || {
            schedule_reconnect(app_disc, state_disc);
        })
        .await
        .map_err(|e| e.to_string())?;
    let _ = app.emit(
        "nobar://connection",
        ConnectionEvent {
            connected: true,
            status: "connected".to_string(),
            attempt: None,
            reason: None,
        },
    );
    Ok(())
}

fn schedule_reconnect(app: AppHandle, state: DesktopState) {
    tauri::async_runtime::spawn(Box::pin(attempt_reconnect(app, state)));
}

async fn attempt_reconnect(app: AppHandle, state: DesktopState) {
    use std::sync::atomic::Ordering;
    if state
        .reconnecting
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    const BACKOFF_SECS: [u64; 5] = [1, 2, 4, 8, 12];
    let session = state.last_session.read().await.clone();

    if let Some(sess) = session {
        if let Some(room_code) = sess.room_code.clone() {
            for (idx, wait_s) in BACKOFF_SECS.iter().enumerate() {
                let attempt = (idx + 1) as u32;
                let _ = app.emit(
                    "nobar://connection",
                    ConnectionEvent {
                        connected: false,
                        status: "reconnecting".to_string(),
                        attempt: Some(attempt),
                        reason: Some(format!(
                            "Connection lost. Reconnecting ({attempt}/{})...",
                            BACKOFF_SECS.len()
                        )),
                    },
                );
                tokio::time::sleep(Duration::from_secs(*wait_s)).await;

                // Stop retrying if the user explicitly left the room during backoff
                if state.last_session.read().await.is_none() {
                    state.reconnecting.store(false, Ordering::SeqCst);
                    return;
                }

                let (inbound_tx, inbound_rx) = mpsc::unbounded_channel();
                spawn_ws_inbound_handler(app.clone(), state.clone(), inbound_rx);
                let app_retry = app.clone();
                let state_retry = state.clone();
                if state
                    .ws
                    .connect(&sess.server_url, inbound_tx, move || {
                        schedule_reconnect(app_retry, state_retry);
                    })
                    .await
                    .is_ok()
                {
                    let _ = state
                        .ws
                        .send(ClientMessage::JoinRoom {
                            room_code: room_code.clone(),
                            nickname: sess.nickname.clone(),
                            password: sess.password.clone(),
                        })
                        .await;
                    let _ = app.emit(
                        "nobar://connection",
                        ConnectionEvent {
                            connected: true,
                            status: "connected".to_string(),
                            attempt: None,
                            reason: None,
                        },
                    );
                    state.reconnecting.store(false, Ordering::SeqCst);
                    return;
                }
            }
        }
    }

    *state.last_session.write().await = None;
    *state.playback.write().await = None;
    *state.your_peer_id.write().await = None;
    *state.host_id.write().await = None;
    state.reconnecting.store(false, Ordering::SeqCst);
    let _ = app.emit(
        "nobar://connection",
        ConnectionEvent {
            connected: false,
            status: "disconnected".to_string(),
            attempt: None,
            reason: Some(
                "Lost connection to the room server and couldn't reconnect. Please check your internet and rejoin.".to_string(),
            ),
        },
    );
}

#[tauri::command]
async fn send_client_message(
    state: State<'_, DesktopState>,
    message: ClientMessage,
) -> Result<(), String> {
    state.ws.send(message).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn disconnect_room(app: AppHandle, state: State<'_, DesktopState>) -> Result<(), String> {
    *state.last_session.write().await = None;
    let _ = state.ws.send(ClientMessage::LeaveRoom).await;
    state.ws.disconnect().await;
    *state.playback.write().await = None;
    *state.your_peer_id.write().await = None;
    *state.host_id.write().await = None;
    let _ = app.emit(
        "nobar://connection",
        ConnectionEvent {
            connected: false,
            status: "disconnected".to_string(),
            attempt: None,
            reason: None,
        },
    );
    Ok(())
}

#[tauri::command]
async fn launch_mpv(app: AppHandle, state: State<'_, DesktopState>) -> Result<MpvSnapshot, String> {
    let cfg = state.config.read().await.clone();
    let bin_dir = local_bin_dir(&app);
    let report = detect_binaries(&cfg, bin_dir.as_deref());
    let mpv_path = report.mpv.path.ok_or_else(|| {
        "The video player (mpv) isn't installed yet. Open Settings to set it up.".to_string()
    })?;
    state
        .mpv
        .launch(std::path::Path::new(&mpv_path), report.ytdlp.path.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    Ok(state.mpv.snapshot().await)
}

#[tauri::command]
async fn set_mpv_ontop(state: State<'_, DesktopState>, ontop: bool) -> Result<MpvSnapshot, String> {
    state.mpv.set_ontop(ontop).await.map_err(|e| e.to_string())?;
    Ok(state.mpv.snapshot().await)
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !nobar_protocol::is_safe_media_url(trimmed) {
        return Err("Only http:// and https:// links can be opened.".to_string());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Could not open your browser: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Opening external links is currently configured for Windows.".to_string())
    }
}

#[tauri::command]
async fn close_mpv(state: State<'_, DesktopState>) -> Result<(), String> {
    state.mpv.shutdown().await;
    Ok(())
}

#[tauri::command]
async fn get_mpv_state(state: State<'_, DesktopState>) -> Result<MpvSnapshot, String> {
    Ok(state.mpv.snapshot().await)
}

#[tauri::command]
async fn load_local_media(
    app: AppHandle,
    state: State<'_, DesktopState>,
    path: String,
    broadcast_to_room: bool,
) -> Result<FileIdentity, String> {
    let file_identity = compute_partial_file_identity(&path, None)
        .await
        .map_err(|e| e.to_string())?;
    *state.local_file_identity.write().await = Some(file_identity.clone());
    *state.local_media_path.write().await = Some(path.clone());

    if !state.mpv.is_connected().await {
        launch_mpv(app.clone(), state.clone()).await?;
    }
    state.mpv.load_media(&path).await.map_err(|e| e.to_string())?;

    let _ = state
        .ws
        .send(ClientMessage::UpdatePeerState {
            mic_enabled: None,
            cam_enabled: None,
            screen_sharing: None,
            player_status: Some(PlayerReadiness::Ready),
            buffering: Some(false),
            file_identity: Some(Some(file_identity.clone())),
            rtt_ms: None,
        })
        .await;

    if broadcast_to_room && state.ws.is_connected().await {
        let rev = state.playback.read().await.as_ref().map(|p| p.revision);
        let title = file_identity.file_name.clone();
        let peer_id = state
            .your_peer_id
            .read()
            .await
            .clone()
            .unwrap_or_else(|| "local".to_string());
        let media = MediaItem {
            id: uuid::Uuid::new_v4().to_string(),
            title,
            kind: MediaSourceKind::LocalFile,
            url: None,
            file_identity: Some(file_identity.clone()),
            added_by: peer_id,
            added_at_ms: now_epoch_ms(),
        };
        let _ = state
            .ws
            .send(ClientMessage::PlaybackCommand {
                expected_revision: rev,
                command: PlaybackAction::SetMedia { media },
            })
            .await;
    }

    let _ = app.emit("nobar://mpv-state", state.mpv.snapshot().await);
    Ok(file_identity)
}

#[tauri::command]
async fn load_url_media(
    app: AppHandle,
    state: State<'_, DesktopState>,
    url: String,
    title: Option<String>,
    broadcast_to_room: bool,
) -> Result<(), String> {
    let trimmed = url.trim().to_string();
    if !nobar_protocol::is_safe_media_url(&trimmed) {
        return Err("Please enter a video link starting with http:// or https://.".to_string());
    }

    let cfg = state.config.read().await.clone();
    let bin_dir = local_bin_dir(&app);
    let report = detect_binaries(&cfg, bin_dir.as_deref());
    let likely_web_page = trimmed.contains("youtube.com")
        || trimmed.contains("youtu.be")
        || trimmed.contains("twitch.tv")
        || trimmed.contains("vimeo.com")
        || trimmed.contains("dailymotion.com")
        || trimmed.contains("bilibili.com");
    if likely_web_page && !report.ytdlp.available {
        return Err(
            "This site needs web video support (yt-dlp). Install it in Settings > Advanced, or share your screen instead.".to_string(),
        );
    }

    if !state.mpv.is_connected().await {
        launch_mpv(app.clone(), state.clone()).await?;
    }
    state
        .mpv
        .load_media(&trimmed)
        .await
        .map_err(|e| e.to_string())?;

    if broadcast_to_room && state.ws.is_connected().await {
        let rev = state.playback.read().await.as_ref().map(|p| p.revision);
        let peer_id = state
            .your_peer_id
            .read()
            .await
            .clone()
            .unwrap_or_else(|| "local".to_string());
        let media = MediaItem {
            id: uuid::Uuid::new_v4().to_string(),
            title: title
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| trimmed.clone()),
            kind: MediaSourceKind::Url,
            url: Some(trimmed),
            file_identity: None,
            added_by: peer_id,
            added_at_ms: now_epoch_ms(),
        };
        let _ = state
            .ws
            .send(ClientMessage::PlaybackCommand {
                expected_revision: rev,
                command: PlaybackAction::SetMedia { media },
            })
            .await;
    }

    let _ = app.emit("nobar://mpv-state", state.mpv.snapshot().await);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config_path = default_config_path();
    let initial_config = match load_config_from(&config_path) {
        Ok(cfg) => cfg,
        Err(err) => {
            warn!("failed to load config ({err}); using default");
            AppConfig::default()
        }
    };

    let (mpv_tx, mpv_rx) = mpsc::unbounded_channel();
    let state = DesktopState {
        config_path,
        config: Arc::new(RwLock::new(initial_config)),
        ws: WsConnection::new(),
        mpv: Arc::new(MpvManager::new(mpv_tx)),
        clock: Arc::new(RwLock::new(ClockEstimator::new())),
        drift: Arc::new(RwLock::new(DriftController::new())),
        playback: Arc::new(RwLock::new(None)),
        your_peer_id: Arc::new(RwLock::new(None)),
        host_id: Arc::new(RwLock::new(None)),
        host_only_control: Arc::new(RwLock::new(false)),
        local_file_identity: Arc::new(RwLock::new(None)),
        local_media_path: Arc::new(RwLock::new(None)),
        last_session: Arc::new(RwLock::new(None)),
        reconnecting: Arc::new(std::sync::atomic::AtomicBool::new(false)),
    };

    let state_for_setup = state.clone();
    let state_for_exit = state.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .setup(move |app| {
            spawn_background_loops(app.handle().clone(), state_for_setup.clone(), mpv_rx);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            check_binaries,
            connect_and_create_room,
            connect_and_join_room,
            send_client_message,
            disconnect_room,
            launch_mpv,
            close_mpv,
            get_mpv_state,
            set_mpv_ontop,
            open_external_url,
            load_local_media,
            load_url_media,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Nobar Tauri application")
        .run(move |_app, event| {
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
                let mpv = state_for_exit.mpv.clone();
                tauri::async_runtime::block_on(async move {
                    mpv.shutdown().await;
                });
            }
        });
}
