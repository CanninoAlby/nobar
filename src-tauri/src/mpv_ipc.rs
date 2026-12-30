use std::collections::VecDeque;
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, Mutex, RwLock};
use tracing::{debug, info, warn};
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum MpvError {
    #[error("Could not talk to the video window: {0}")]
    Io(#[from] std::io::Error),
    #[error("The video window took too long to open. Please try again.")]
    ConnectTimeout,
    #[error("Could not read response from the video window.")]
    Json(#[from] serde_json::Error),
    #[error("The video window is not open yet.")]
    NotConnected,
    #[error("Could not start the video player: {0}")]
    Spawn(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvSnapshot {
    pub connected: bool,
    pub paused: bool,
    pub time_pos: f64,
    pub duration: Option<f64>,
    pub speed: f64,
    pub buffering: bool,
    pub eof_reached: bool,
    pub media_title: Option<String>,
    pub ontop: bool,
    pub last_error: Option<String>,
}

impl Default for MpvSnapshot {
    fn default() -> Self {
        Self {
            connected: false,
            paused: true,
            time_pos: 0.0,
            duration: None,
            speed: 1.0,
            buffering: false,
            eof_reached: false,
            media_title: None,
            ontop: false,
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum MpvLocalEvent {
    Connected,
    Disconnected,
    LocalPauseChanged(bool),
    LocalSeek(f64),
    BufferingChanged(bool),
    DurationChanged(f64),
    MediaTitleChanged(String),
    EofReached(bool),
    PositionUpdated(f64),
    SpeedUpdated(f64),
    PlaybackError(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedIpcLine {
    pub event: Option<String>,
    pub name: Option<String>,
    pub data: Option<Value>,
    pub error: Option<String>,
    pub reason: Option<String>,
    pub file_error: Option<String>,
}

pub fn parse_ipc_line(line: &str) -> Result<ParsedIpcLine, MpvError> {
    let val: Value = serde_json::from_str(line)?;
    Ok(ParsedIpcLine {
        event: val.get("event").and_then(Value::as_str).map(ToOwned::to_owned),
        name: val.get("name").and_then(Value::as_str).map(ToOwned::to_owned),
        data: val.get("data").cloned(),
        error: val.get("error").and_then(Value::as_str).map(ToOwned::to_owned),
        reason: val.get("reason").and_then(Value::as_str).map(ToOwned::to_owned),
        file_error: val
            .get("file_error")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
    })
}

pub fn friendly_playback_error(file_error: Option<&str>, stderr_lines: &[String]) -> String {
    let stderr_blob = stderr_lines.join(" ").to_lowercase();
    if stderr_blob.contains("ytdl") || stderr_blob.contains("youtube-dl") {
        return "This web link needs web video support (yt-dlp). Check Settings > Advanced or share your screen instead.".to_string();
    }
    if stderr_blob.contains("403") || stderr_blob.contains("forbidden") {
        return "This video link blocked access (403). Try a different link or share your screen instead.".to_string();
    }
    if stderr_blob.contains("404") || stderr_blob.contains("not found") {
        return "That video link could not be found (404). Double-check the link.".to_string();
    }
    match file_error {
        Some("loading failed") => {
            "Could not load this video. Check that the link works or that the file is not damaged.".to_string()
        }
        Some("unrecognized file format") => {
            "This file or link format isn't playable directly. Try another video or share your screen.".to_string()
        }
        Some(other) if !other.trim().is_empty() => {
            format!("Could not play this video ({other}).")
        }
        _ => "Could not play this video. Double-check the file or link and try again.".to_string(),
    }
}

pub fn make_command_line(request_id: u64, command: Vec<Value>) -> String {
    let payload = json!({
        "command": command,
        "request_id": request_id,
    });
    format!("{payload}\n")
}

#[async_trait]
pub trait MpvTransport: Send + Sync {
    async fn send_raw(&self, json_line: String) -> Result<(), MpvError>;
    async fn close(&self) -> Result<(), MpvError>;
}

#[cfg(windows)]
pub struct NamedPipeTransport {
    writer: Arc<Mutex<tokio::io::WriteHalf<tokio::net::windows::named_pipe::NamedPipeClient>>>,
}

#[cfg(windows)]
impl NamedPipeTransport {
    pub async fn connect_with_retry(
        pipe_path: &str,
        timeout: Duration,
    ) -> Result<(Self, mpsc::UnboundedReceiver<String>), MpvError> {
        use tokio::net::windows::named_pipe::ClientOptions;

        let deadline = Instant::now() + timeout;
        let client = loop {
            match ClientOptions::new().open(pipe_path) {
                Ok(c) => break c,
                Err(_err) if Instant::now() < deadline => {
                    tokio::time::sleep(Duration::from_millis(80)).await;
                }
                Err(err) => return Err(MpvError::Io(err)),
            }
        };

        let (reader, writer) = tokio::io::split(client);
        let (line_tx, line_rx) = mpsc::unbounded_channel();

        tokio::spawn(async move {
            let mut lines = BufReader::new(reader).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line_tx.send(line).is_err() {
                    break;
                }
            }
        });

        Ok((
            Self {
                writer: Arc::new(Mutex::new(writer)),
            },
            line_rx,
        ))
    }
}

#[cfg(windows)]
#[async_trait]
impl MpvTransport for NamedPipeTransport {
    async fn send_raw(&self, json_line: String) -> Result<(), MpvError> {
        let mut writer = self.writer.lock().await;
        writer.write_all(json_line.as_bytes()).await?;
        writer.flush().await?;
        Ok(())
    }

    async fn close(&self) -> Result<(), MpvError> {
        let mut writer = self.writer.lock().await;
        let _ = writer.shutdown().await;
        Ok(())
    }
}

#[derive(Debug, Default)]
struct EchoGuard {
    ignore_pause_until: Option<Instant>,
    ignore_seek_until: Option<Instant>,
    ignore_speed_until: Option<Instant>,
}

impl EchoGuard {
    fn suppress_pause(&mut self, dur: Duration) {
        self.ignore_pause_until = Some(Instant::now() + dur);
    }

    fn suppress_seek(&mut self, dur: Duration) {
        self.ignore_seek_until = Some(Instant::now() + dur);
    }

    fn suppress_speed(&mut self, dur: Duration) {
        self.ignore_speed_until = Some(Instant::now() + dur);
    }

    fn pause_suppressed(&self) -> bool {
        self.ignore_pause_until.is_some_and(|t| Instant::now() < t)
    }

    fn seek_suppressed(&self) -> bool {
        self.ignore_seek_until.is_some_and(|t| Instant::now() < t)
    }
}

pub fn build_mpv_args(pipe_path: &str, ytdlp_path: Option<&str>) -> Vec<String> {
    let mut args = vec![
        format!("--input-ipc-server={pipe_path}"),
        "--idle=yes".to_string(),
        "--keep-open=yes".to_string(),
        "--force-window=yes".to_string(),
        "--audio-pitch-correction=yes".to_string(),
        "--title=Nobar Player".to_string(),
    ];
    if let Some(ytdlp) = ytdlp_path {
        if !ytdlp.trim().is_empty() {
            args.push(format!("--script-opts=ytdl_hook-ytdl_path={ytdlp}"));
        }
    }
    args
}

pub fn generate_ipc_path() -> String {
    let id = Uuid::new_v4();
    #[cfg(windows)]
    {
        format!(r"\\.\pipe\nobar-mpv-{id}")
    }
    #[cfg(not(windows))]
    {
        format!("/tmp/nobar-mpv-{id}.sock")
    }
}

pub struct MpvManager {
    transport: Arc<RwLock<Option<Arc<dyn MpvTransport>>>>,
    child: Arc<Mutex<Option<Child>>>,
    snapshot: Arc<RwLock<MpvSnapshot>>,
    echo_guard: Arc<Mutex<EchoGuard>>,
    stderr_lines: Arc<Mutex<VecDeque<String>>>,
    next_req_id: Arc<Mutex<u64>>,
    event_tx: mpsc::UnboundedSender<MpvLocalEvent>,
}

impl MpvManager {
    pub fn new(event_tx: mpsc::UnboundedSender<MpvLocalEvent>) -> Self {
        Self {
            transport: Arc::new(RwLock::new(None)),
            child: Arc::new(Mutex::new(None)),
            snapshot: Arc::new(RwLock::new(MpvSnapshot::default())),
            echo_guard: Arc::new(Mutex::new(EchoGuard::default())),
            stderr_lines: Arc::new(Mutex::new(VecDeque::with_capacity(30))),
            next_req_id: Arc::new(Mutex::new(1)),
            event_tx,
        }
    }

    pub async fn snapshot(&self) -> MpvSnapshot {
        self.snapshot.read().await.clone()
    }

    pub async fn is_connected(&self) -> bool {
        self.snapshot.read().await.connected
    }

    #[cfg(windows)]
    pub async fn launch(&self, mpv_path: &Path, ytdlp_path: Option<&str>) -> Result<(), MpvError> {
        self.shutdown().await;
        self.stderr_lines.lock().await.clear();

        let pipe_path = generate_ipc_path();
        let args = build_mpv_args(&pipe_path, ytdlp_path);

        let mut child = Command::new(mpv_path)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| MpvError::Spawn(e.to_string()))?;

        if let Some(stderr) = child.stderr.take() {
            let buf = self.stderr_lines.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    debug!(target: "mpv_stderr", "{trimmed}");
                    let mut guard = buf.lock().await;
                    if guard.len() >= 30 {
                        guard.pop_front();
                    }
                    guard.push_back(trimmed.to_string());
                }
            });
        }

        *self.child.lock().await = Some(child);

        let (transport, line_rx) =
            NamedPipeTransport::connect_with_retry(&pipe_path, Duration::from_secs(8)).await?;
        let transport: Arc<dyn MpvTransport> = Arc::new(transport);
        self.attach_transport(transport, line_rx).await?;
        info!(pipe = %pipe_path, "connected to managed mpv IPC");
        Ok(())
    }

    #[cfg(not(windows))]
    pub async fn launch(&self, _mpv_path: &Path, _ytdlp_path: Option<&str>) -> Result<(), MpvError> {
        Err(MpvError::Spawn(
            "This build currently supports Windows only.".to_string(),
        ))
    }

    pub async fn attach_transport(
        &self,
        transport: Arc<dyn MpvTransport>,
        mut line_rx: mpsc::UnboundedReceiver<String>,
    ) -> Result<(), MpvError> {
        *self.transport.write().await = Some(transport.clone());
        {
            let mut snap = self.snapshot.write().await;
            *snap = MpvSnapshot {
                connected: true,
                ..Default::default()
            };
        }
        let _ = self.event_tx.send(MpvLocalEvent::Connected);

        // Register observed properties
        let props = [
            (1u64, "pause"),
            (2, "time-pos"),
            (3, "duration"),
            (4, "speed"),
            (5, "paused-for-cache"),
            (6, "eof-reached"),
            (7, "media-title"),
        ];
        for (id, prop) in props {
            let line = make_command_line(id, vec![json!("observe_property"), json!(id), json!(prop)]);
            transport.send_raw(line).await?;
        }

        let snapshot = self.snapshot.clone();
        let echo_guard = self.echo_guard.clone();
        let stderr_lines = self.stderr_lines.clone();
        let event_tx = self.event_tx.clone();
        let transport_slot = self.transport.clone();

        tokio::spawn(async move {
            while let Some(raw_line) = line_rx.recv().await {
                if let Err(err) =
                    handle_ipc_line(&raw_line, &snapshot, &echo_guard, &stderr_lines, &event_tx)
                        .await
                {
                    debug!("ignoring malformed mpv IPC line: {err}");
                }
            }
            *transport_slot.write().await = None;
            let mut snap = snapshot.write().await;
            snap.connected = false;
            snap.buffering = false;
            let _ = event_tx.send(MpvLocalEvent::Disconnected);
            info!("mpv IPC disconnected");
        });

        Ok(())
    }

    async fn send_command(&self, command: Vec<Value>) -> Result<(), MpvError> {
        let transport = self
            .transport
            .read()
            .await
            .clone()
            .ok_or(MpvError::NotConnected)?;
        let req_id = {
            let mut id = self.next_req_id.lock().await;
            let current = *id;
            *id = id.saturating_add(1);
            current
        };
        transport
            .send_raw(make_command_line(req_id, command))
            .await
    }

    pub async fn load_media(&self, target: &str) -> Result<(), MpvError> {
        {
            let mut guard = self.echo_guard.lock().await;
            guard.suppress_pause(Duration::from_millis(800));
            guard.suppress_seek(Duration::from_millis(800));
        }
        self.stderr_lines.lock().await.clear();
        self.snapshot.write().await.last_error = None;
        self.send_command(vec![json!("loadfile"), json!(target), json!("replace")])
            .await
    }

    pub async fn set_ontop(&self, ontop: bool) -> Result<(), MpvError> {
        self.send_command(vec![json!("set_property"), json!("ontop"), json!(ontop)])
            .await?;
        self.snapshot.write().await.ontop = ontop;
        Ok(())
    }

    pub async fn set_pause_remote(&self, paused: bool) -> Result<(), MpvError> {
        self.echo_guard
            .lock()
            .await
            .suppress_pause(Duration::from_millis(500));
        self.send_command(vec![json!("set_property"), json!("pause"), json!(paused)])
            .await?;
        self.snapshot.write().await.paused = paused;
        Ok(())
    }

    pub async fn seek_absolute_remote(&self, position_secs: f64) -> Result<(), MpvError> {
        let clamped = position_secs.max(0.0);
        self.echo_guard
            .lock()
            .await
            .suppress_seek(Duration::from_millis(600));
        self.send_command(vec![
            json!("seek"),
            json!(clamped),
            json!("absolute"),
            json!("exact"),
        ])
        .await?;
        self.snapshot.write().await.time_pos = clamped;
        Ok(())
    }

    pub async fn set_speed_remote(&self, speed: f64) -> Result<(), MpvError> {
        let clamped = speed.clamp(0.5, 2.0);
        self.echo_guard
            .lock()
            .await
            .suppress_speed(Duration::from_millis(400));
        self.send_command(vec![json!("set_property"), json!("speed"), json!(clamped)])
            .await?;
        self.snapshot.write().await.speed = clamped;
        Ok(())
    }

    pub async fn shutdown(&self) {
        if let Some(transport) = self.transport.write().await.take() {
            let _ = transport
                .send_raw(make_command_line(999_999, vec![json!("quit")]))
                .await;
            let _ = transport.close().await;
        }
        if let Some(mut child) = self.child.lock().await.take() {
            match tokio::time::timeout(Duration::from_millis(500), child.wait()).await {
                Ok(_) => {}
                Err(_) => {
                    warn!("mpv did not exit cleanly within 500ms; terminating");
                    let _ = child.kill().await;
                }
            }
        }
        self.snapshot.write().await.connected = false;
    }
}

async fn handle_ipc_line(
    raw_line: &str,
    snapshot: &Arc<RwLock<MpvSnapshot>>,
    echo_guard: &Arc<Mutex<EchoGuard>>,
    stderr_lines: &Arc<Mutex<VecDeque<String>>>,
    event_tx: &mpsc::UnboundedSender<MpvLocalEvent>,
) -> Result<(), MpvError> {
    let parsed = parse_ipc_line(raw_line)?;
    let Some(event_name) = parsed.event.as_deref() else {
        return Ok(());
    };

    if event_name == "end-file" {
        if parsed.reason.as_deref() == Some("error") {
            let lines: Vec<String> = stderr_lines.lock().await.iter().cloned().collect();
            let friendly = friendly_playback_error(parsed.file_error.as_deref(), &lines);
            snapshot.write().await.last_error = Some(friendly.clone());
            let _ = event_tx.send(MpvLocalEvent::PlaybackError(friendly));
        }
        return Ok(());
    }

    if event_name == "playback-restart" {
        snapshot.write().await.last_error = None;
        let suppressed = echo_guard.lock().await.seek_suppressed();
        if !suppressed {
            let pos = snapshot.read().await.time_pos;
            let _ = event_tx.send(MpvLocalEvent::LocalSeek(pos));
        }
        return Ok(());
    }

    if event_name != "property-change" {
        return Ok(());
    }

    let Some(prop_name) = parsed.name.as_deref() else {
        return Ok(());
    };
    let Some(data) = parsed.data else {
        return Ok(());
    };

    match prop_name {
        "pause" => {
            if let Some(paused) = data.as_bool() {
                let prev = {
                    let mut snap = snapshot.write().await;
                    let old = snap.paused;
                    snap.paused = paused;
                    old
                };
                if prev != paused && !echo_guard.lock().await.pause_suppressed() {
                    let _ = event_tx.send(MpvLocalEvent::LocalPauseChanged(paused));
                }
            }
        }
        "time-pos" => {
            if let Some(pos) = data.as_f64() {
                let prev = {
                    let mut snap = snapshot.write().await;
                    let old = snap.time_pos;
                    snap.time_pos = pos;
                    old
                };
                let _ = event_tx.send(MpvLocalEvent::PositionUpdated(pos));
                let jump = (pos - prev).abs();
                if jump > 2.2 && !echo_guard.lock().await.seek_suppressed() {
                    let _ = event_tx.send(MpvLocalEvent::LocalSeek(pos));
                }
            }
        }
        "duration" => {
            if let Some(dur) = data.as_f64() {
                snapshot.write().await.duration = Some(dur);
                let _ = event_tx.send(MpvLocalEvent::DurationChanged(dur));
            }
        }
        "speed" => {
            if let Some(speed) = data.as_f64() {
                snapshot.write().await.speed = speed;
                let _ = event_tx.send(MpvLocalEvent::SpeedUpdated(speed));
            }
        }
        "paused-for-cache" => {
            if let Some(buffering) = data.as_bool() {
                let prev = {
                    let mut snap = snapshot.write().await;
                    let old = snap.buffering;
                    snap.buffering = buffering;
                    old
                };
                if prev != buffering {
                    let _ = event_tx.send(MpvLocalEvent::BufferingChanged(buffering));
                }
            }
        }
        "eof-reached" => {
            if let Some(eof) = data.as_bool() {
                snapshot.write().await.eof_reached = eof;
                let _ = event_tx.send(MpvLocalEvent::EofReached(eof));
            }
        }
        "media-title" => {
            if let Some(title) = data.as_str() {
                let t = title.to_string();
                snapshot.write().await.media_title = Some(t.clone());
                let _ = event_tx.send(MpvLocalEvent::MediaTitleChanged(t));
            }
        }
        _ => {}
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct MockTransport {
        sent: Arc<Mutex<Vec<String>>>,
    }

    #[async_trait]
    impl MpvTransport for MockTransport {
        async fn send_raw(&self, json_line: String) -> Result<(), MpvError> {
            self.sent.lock().await.push(json_line);
            Ok(())
        }

        async fn close(&self) -> Result<(), MpvError> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn remote_commands_are_suppressed_from_echo_and_close_resets_state() {
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel();
        let manager = MpvManager::new(ev_tx);
        let sent = Arc::new(Mutex::new(Vec::new()));
        let mock = Arc::new(MockTransport { sent: sent.clone() });
        let (line_tx, line_rx) = mpsc::unbounded_channel();

        manager.attach_transport(mock, line_rx).await.unwrap();
        assert!(matches!(ev_rx.recv().await.unwrap(), MpvLocalEvent::Connected));
        assert!(sent.lock().await.len() >= 7); // observe_property registrations

        // Remote pause should suppress echo event
        manager.set_pause_remote(false).await.unwrap();
        line_tx
            .send(r#"{"event":"property-change","id":1,"name":"pause","data":false}"#.to_string())
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(ev_rx.try_recv().is_err());

        // Remote seek should suppress echo event
        manager.seek_absolute_remote(30.0).await.unwrap();
        line_tx
            .send(r#"{"event":"playback-restart"}"#.to_string())
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(ev_rx.try_recv().is_err());

        // Dropping IPC reader signals disconnect cleanly
        drop(line_tx);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(matches!(
            ev_rx.recv().await.unwrap(),
            MpvLocalEvent::Disconnected
        ));
        assert!(!manager.is_connected().await);
    }

    #[test]
    fn builds_expected_mpv_cli_args() {
        let args = build_mpv_args(r"\\.\pipe\nobar-mpv-1", Some(r"C:\bin\yt-dlp.exe"));
        assert!(args.iter().any(|a| a == r"--input-ipc-server=\\.\pipe\nobar-mpv-1"));
        assert!(args.iter().any(|a| a == "--audio-pitch-correction=yes"));
        assert!(args
            .iter()
            .any(|a| a == r"--script-opts=ytdl_hook-ytdl_path=C:\bin\yt-dlp.exe"));
    }

    #[tokio::test]
    async fn surfaces_friendly_end_file_playback_errors() {
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel();
        let manager = MpvManager::new(ev_tx);
        let sent = Arc::new(Mutex::new(Vec::new()));
        let mock = Arc::new(MockTransport { sent });
        let (line_tx, line_rx) = mpsc::unbounded_channel();

        manager.attach_transport(mock, line_rx).await.unwrap();
        let _ = ev_rx.recv().await.unwrap(); // Connected

        line_tx
            .send(r#"{"event":"end-file","reason":"error","file_error":"unrecognized file format"}"#.to_string())
            .unwrap();

        match ev_rx.recv().await.unwrap() {
            MpvLocalEvent::PlaybackError(msg) => {
                assert!(msg.contains("format isn't playable"));
            }
            other => panic!("expected PlaybackError, got {other:?}"),
        }
        assert!(manager.snapshot().await.last_error.is_some());
    }
}
