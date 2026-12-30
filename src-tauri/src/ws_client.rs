use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use futures_util::{SinkExt, StreamExt};
use nobar_protocol::{ClientMessage, ServerMessage};
use thiserror::Error;
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tracing::{debug, info};

#[derive(Debug, Error)]
pub enum WsClientError {
    #[error("Could not reach the room server: {0}")]
    Connect(String),
    #[error("Not connected to a room yet.")]
    NotConnected,
    #[error("Could not prepare message to send.")]
    Json(#[from] serde_json::Error),
}

pub fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Clone)]
pub struct WsConnection {
    tx: Arc<Mutex<Option<mpsc::UnboundedSender<ClientMessage>>>>,
    intentional_close: Arc<AtomicBool>,
    generation: Arc<std::sync::atomic::AtomicU64>,
}

impl Default for WsConnection {
    fn default() -> Self {
        Self::new()
    }
}

impl WsConnection {
    pub fn new() -> Self {
        Self {
            tx: Arc::new(Mutex::new(None)),
            intentional_close: Arc::new(AtomicBool::new(false)),
            generation: Arc::new(std::sync::atomic::AtomicU64::new(0)),
        }
    }

    pub async fn connect(
        &self,
        url: &str,
        inbound_tx: mpsc::UnboundedSender<ServerMessage>,
        on_unexpected_disconnect: impl FnOnce() + Send + 'static,
    ) -> Result<(), WsClientError> {
        self.disconnect().await;
        let my_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.intentional_close.store(false, Ordering::SeqCst);

        let (ws_stream, _) = connect_async(url)
            .await
            .map_err(|e| WsClientError::Connect(e.to_string()))?;
        let (mut ws_sender, mut ws_receiver) = ws_stream.split();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<ClientMessage>();

        *self.tx.lock().await = Some(out_tx);
        info!(url = %url, gen = my_gen, "connected to signaling server");

        let writer = tokio::spawn(async move {
            while let Some(msg) = out_rx.recv().await {
                let Ok(text) = serde_json::to_string(&msg) else {
                    continue;
                };
                if ws_sender.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
            let _ = ws_sender.close().await;
        });

        let tx_slot = self.tx.clone();
        let intentional_flag = self.intentional_close.clone();
        let gen_slot = self.generation.clone();
        tokio::spawn(async move {
            while let Some(frame) = ws_receiver.next().await {
                match frame {
                    Ok(Message::Text(text)) => match serde_json::from_str::<ServerMessage>(&text) {
                        Ok(msg) => {
                            if inbound_tx.send(msg).is_err() {
                                break;
                            }
                        }
                        Err(err) => {
                            debug!("failed to parse ServerMessage: {err}");
                        }
                    },
                    Ok(Message::Close(_)) => break,
                    Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => {}
                    Ok(_) => {}
                    Err(err) => {
                        debug!("ws read error: {err}");
                        break;
                    }
                }
            }
            let is_current = gen_slot.load(Ordering::SeqCst) == my_gen;
            if is_current {
                *tx_slot.lock().await = None;
            }
            writer.abort();
            if is_current && !intentional_flag.load(Ordering::SeqCst) {
                on_unexpected_disconnect();
            }
        });

        Ok(())
    }

    pub async fn send(&self, msg: ClientMessage) -> Result<(), WsClientError> {
        let guard = self.tx.lock().await;
        let sender = guard.as_ref().ok_or(WsClientError::NotConnected)?;
        sender
            .send(msg)
            .map_err(|_| WsClientError::NotConnected)
    }

    pub async fn is_connected(&self) -> bool {
        self.tx.lock().await.is_some()
    }

    pub async fn disconnect(&self) {
        self.intentional_close.store(true, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Some(tx) = self.tx.lock().await.take() {
            drop(tx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nobar_protocol::IceServerConfig;
    use nobar_signaling_server::{build_router, AppState};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn ws_client_loopback_create_and_clock_pong() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(AppState::new(IceServerConfig::default_public_stun()));
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        let client = WsConnection::new();
        let (rx_tx, mut rx) = mpsc::unbounded_channel();
        client
            .connect(&format!("ws://{addr}/ws"), rx_tx, || {})
            .await
            .unwrap();

        client
            .send(ClientMessage::CreateRoom {
                nickname: "Loopback".to_string(),
                password: None,
            })
            .await
            .unwrap();

        assert!(matches!(
            rx.recv().await.unwrap(),
            ServerMessage::RoomSnapshot { .. }
        ));

        client
            .send(ClientMessage::ClockPing {
                client_sent_ms: 999,
            })
            .await
            .unwrap();
        assert!(matches!(
            rx.recv().await.unwrap(),
            ServerMessage::ClockPong {
                client_sent_ms: 999,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn intentional_disconnect_skips_unexpected_callback() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(AppState::new(IceServerConfig::default_public_stun()));
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        let client = WsConnection::new();
        let (rx_tx, _rx) = mpsc::unbounded_channel();
        let fired = Arc::new(AtomicBool::new(false));
        let fired_clone = fired.clone();
        client
            .connect(&format!("ws://{addr}/ws"), rx_tx, move || {
                fired_clone.store(true, Ordering::SeqCst);
            })
            .await
            .unwrap();

        client.disconnect().await;
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        assert!(!fired.load(Ordering::SeqCst));
        assert!(!client.is_connected().await);
    }

    #[tokio::test]
    async fn server_drop_triggers_unexpected_disconnect_callback() {
        use tokio::sync::oneshot;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (close_tx, close_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
            let _ = close_rx.await;
            let _ = ws.close(None).await;
            drop(ws);
        });

        let client = WsConnection::new();
        let (rx_tx, _rx) = mpsc::unbounded_channel();
        let (disc_tx, disc_rx) = oneshot::channel::<()>();
        client
            .connect(&format!("ws://{addr}/ws"), rx_tx, move || {
                let _ = disc_tx.send(());
            })
            .await
            .unwrap();

        let _ = close_tx.send(());
        tokio::time::timeout(std::time::Duration::from_secs(2), disc_rx)
            .await
            .expect("expected unexpected disconnect callback after server drop")
            .ok();
        assert!(!client.is_connected().await);
    }
}
