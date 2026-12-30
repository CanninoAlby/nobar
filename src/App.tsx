import { useEffect } from "react";
import { LobbyView } from "@/components/LobbyView";
import { RoomView } from "@/components/RoomView";
import { SettingsDialog } from "@/components/SettingsDialog";
import {
  checkBinaries,
  getConfig,
  getMpvState,
  isTauriRuntime,
  listenConnection,
  listenMpvState,
  listenServerMessage,
  listenTelemetry,
} from "@/lib/tauri";
import { meshManager } from "@/lib/webrtc";
import { useNobarStore } from "@/store/useNobarStore";
import type { ServerMessage } from "@/types/protocol";

export function App() {
  const roomCode = useNobarStore((s) => s.roomCode);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const handleServerMessage = (msg: ServerMessage) => {
      const store = useNobarStore.getState();
      switch (msg.type) {
        case "room_snapshot": {
          store.applyRoomSnapshot(msg.snapshot);
          meshManager.configure(
            msg.snapshot.yourPeerId,
            msg.snapshot.iceServers,
          );
          for (const peer of msg.snapshot.peers) {
            if (peer.id !== msg.snapshot.yourPeerId) {
              meshManager.ensurePeer(peer.id, true);
            }
          }
          break;
        }
        case "peer_joined": {
          store.upsertPeer(msg.peer);
          meshManager.ensurePeer(msg.peer.id, false);
          break;
        }
        case "peer_left": {
          store.removePeer(msg.peerId);
          meshManager.removePeer(msg.peerId);
          break;
        }
        case "peer_updated": {
          store.upsertPeer(msg.peer);
          break;
        }
        case "host_changed": {
          store.setHostId(msg.hostId);
          break;
        }
        case "control_mode_changed": {
          store.setHostOnlyControl(msg.hostOnlyControl);
          break;
        }
        case "playback_updated": {
          store.setPlayback(msg.playback);
          break;
        }
        case "chat_broadcast": {
          store.appendChat(msg.message);
          break;
        }
        case "queue_updated": {
          store.setQueue(msg.queue);
          break;
        }
        case "web_rtc_signal": {
          void meshManager.handleSignal(msg.fromPeerId, msg.signal);
          break;
        }
        case "error": {
          store.setError(msg.message);
          break;
        }
        case "clock_pong":
          break;
      }
    };

    const bootstrap = async () => {
      const store = useNobarStore.getState();
      try {
        const cfg = await getConfig();
        if (!disposed) store.setConfig(cfg);
      } catch (err) {
        if (!disposed) {
          store.setError(err instanceof Error ? err.message : String(err));
        }
      }

      if (!disposed) store.setBinaries(null, true);
      try {
        const report = await checkBinaries();
        if (!disposed) store.setBinaries(report, false);
      } catch {
        if (!disposed) store.setBinaries(null, false);
      }

      try {
        const mpv = await getMpvState();
        if (!disposed) store.setMpv(mpv);
      } catch {
        // Ignore initial mpv read failure
      }

      const listeners = await Promise.all([
        listenServerMessage(handleServerMessage),
        listenMpvState((snap) => useNobarStore.getState().setMpv(snap)),
        listenTelemetry((tel) => useNobarStore.getState().pushTelemetry(tel)),
        listenConnection((ev) => {
          const s = useNobarStore.getState();
          if (ev.status === "reconnecting") {
            s.setReconnecting(true, ev.reason ?? "Reconnecting...");
            return;
          }
          s.setConnected(ev.connected, ev.reason ?? null);
          if (!ev.connected && ev.reason) {
            meshManager.dispose();
            s.clearRoom();
            s.setError(ev.reason);
          }
        }),
      ]);
      if (disposed) {
        for (const unlisten of listeners) unlisten();
      } else {
        unlisteners.push(...listeners);
      }
    };

    void bootstrap();

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
      meshManager.dispose();
    };
  }, []);

  return (
    <>
      {roomCode ? <RoomView /> : <LobbyView />}
      <SettingsDialog />
    </>
  );
}

export default App;
