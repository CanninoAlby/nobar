use futures_util::{SinkExt, StreamExt};
use nobar_protocol::{ClientMessage, IceServerConfig, MediaSourceKind, PlaybackAction, ServerMessage};
use nobar_signaling_server::{build_router, AppState};
use tokio::net::TcpListener;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

async fn spawn_server() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = build_router(AppState::new(IceServerConfig::default_public_stun()));
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    format!("ws://{addr}/ws")
}

async fn send_json(
    tx: &mut futures_util::stream::SplitSink<
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
        Message,
    >,
    msg: &ClientMessage,
) {
    let text = serde_json::to_string(msg).unwrap();
    tx.send(Message::Text(text.into())).await.unwrap();
}

async fn recv_json(
    rx: &mut futures_util::stream::SplitStream<
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
    >,
) -> ServerMessage {
    while let Some(frame) = rx.next().await {
        if let Message::Text(text) = frame.unwrap() {
            return serde_json::from_str(&text).unwrap();
        }
    }
    panic!("websocket closed before receiving message");
}

#[tokio::test]
async fn multi_client_ws_sync_chat_and_queue_flow() {
    let url = spawn_server().await;

    let (ws1, _) = connect_async(&url).await.unwrap();
    let (mut tx1, mut rx1) = ws1.split();
    let (ws2, _) = connect_async(&url).await.unwrap();
    let (mut tx2, mut rx2) = ws2.split();

    // Alice creates room
    send_json(
        &mut tx1,
        &ClientMessage::CreateRoom {
            nickname: "Alice".to_string(),
            password: None,
        },
    )
    .await;
    let room_code = match recv_json(&mut rx1).await {
        ServerMessage::RoomSnapshot { snapshot } => snapshot.room_code,
        other => panic!("expected snapshot, got {other:?}"),
    };

    // Bob joins room
    send_json(
        &mut tx2,
        &ClientMessage::JoinRoom {
            room_code: room_code.clone(),
            nickname: "Bob".to_string(),
            password: None,
        },
    )
    .await;
    let bob_snapshot = match recv_json(&mut rx2).await {
        ServerMessage::RoomSnapshot { snapshot } => snapshot,
        other => panic!("expected snapshot for bob, got {other:?}"),
    };
    assert_eq!(bob_snapshot.peers.len(), 2);

    // Clock ping/pong
    send_json(
        &mut tx2,
        &ClientMessage::ClockPing {
            client_sent_ms: 12345,
        },
    )
    .await;
    loop {
        match recv_json(&mut rx2).await {
            ServerMessage::ClockPong {
                client_sent_ms,
                server_time_ms,
            } => {
                assert_eq!(client_sent_ms, 12345);
                assert!(server_time_ms > 0);
                break;
            }
            ServerMessage::ChatBroadcast { .. } => continue,
            other => panic!("expected ClockPong, got {other:?}"),
        }
    }

    // Queue add & playback
    send_json(
        &mut tx1,
        &ClientMessage::QueueAdd {
            title: "Sample Stream".to_string(),
            kind: MediaSourceKind::Url,
            url: Some("https://example.com/movie.mp4".to_string()),
            file_identity: None,
        },
    )
    .await;
    let queue_id = loop {
        if let ServerMessage::QueueUpdated { queue } = recv_json(&mut rx2).await {
            assert_eq!(queue.len(), 1);
            break queue[0].id.clone();
        }
    };

    send_json(&mut tx1, &ClientMessage::QueuePlay { item_id: queue_id }).await;
    loop {
        if let ServerMessage::PlaybackUpdated { playback, .. } = recv_json(&mut rx2).await {
            assert_eq!(playback.revision, 1);
            assert_eq!(
                playback.media.as_ref().map(|m| m.title.as_str()),
                Some("Sample Stream")
            );
            break;
        }
    }

    // Play command increments revision
    send_json(
        &mut tx1,
        &ClientMessage::PlaybackCommand {
            expected_revision: Some(1),
            command: PlaybackAction::Play {
                position_secs: 15.0,
            },
        },
    )
    .await;
    loop {
        if let ServerMessage::PlaybackUpdated { playback, .. } = recv_json(&mut rx2).await {
            assert!(playback.is_playing);
            assert_eq!(playback.revision, 2);
            assert!((playback.position_secs - 15.0).abs() < 1e-6);
            break;
        }
    }

    // Reliable chat
    send_json(
        &mut tx2,
        &ClientMessage::SendChat {
            text: "siap nonton!".to_string(),
        },
    )
    .await;
    loop {
        if let ServerMessage::ChatBroadcast { message } = recv_json(&mut rx1).await {
            if message.text == "siap nonton!" {
                assert_eq!(message.sender_nickname.as_deref(), Some("Bob"));
                break;
            }
        }
    }
}
