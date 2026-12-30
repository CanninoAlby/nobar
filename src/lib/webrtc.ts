import { sendClientMessage } from "@/lib/tauri";
import { useNobarStore, type P2pStatus } from "@/store/useNobarStore";
import type {
  EphemeralPeerMessage,
  IceServerConfig,
  WebRtcSignal,
} from "@/types/protocol";

interface PeerEntry {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  disconnectTimer: number | null;
}

function toRtcIceServers(configs: IceServerConfig[]): RTCIceServer[] {
  return configs.map((c) => {
    const server: RTCIceServer = { urls: c.urls };
    if (c.username) server.username = c.username;
    if (c.credential) server.credential = c.credential;
    return server;
  });
}

export class WebRtcMeshManager {
  private peers = new Map<string, PeerEntry>();
  private pingTimer: number | null = null;
  private localStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private iceServers: IceServerConfig[] = [];
  private localPeerId: string | null = null;

  configure(localPeerId: string, iceServers: IceServerConfig[]) {
    this.localPeerId = localPeerId;
    this.iceServers = iceServers;
    this.startPingLoop();
  }

  private startPingLoop() {
    if (this.pingTimer !== null) return;
    this.pingTimer = window.setInterval(() => {
      this.broadcastEphemeral({ type: "ping", sentMs: Date.now() });
    }, 5000);
  }

  ensurePeer(remotePeerId: string, initiateDataChannel = false): PeerEntry | null {
    if (!this.localPeerId || remotePeerId === this.localPeerId) return null;
    const existing = this.peers.get(remotePeerId);
    if (existing) return existing;

    const polite = this.localPeerId < remotePeerId;
    const store = useNobarStore.getState();
    const effectiveIce =
      store.config.iceServers.length > 0
        ? store.config.iceServers
        : this.iceServers;

    const pc = new RTCPeerConnection({
      iceServers: toRtcIceServers(effectiveIce),
    });

    const entry: PeerEntry = {
      pc,
      dc: null,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      disconnectTimer: null,
    };

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }
    if (this.screenStream) {
      for (const track of this.screenStream.getTracks()) {
        pc.addTrack(track, this.screenStream);
      }
    }

    if (initiateDataChannel || !polite) {
      const dc = pc.createDataChannel("ephemeral", {
        ordered: false,
        maxRetransmits: 0,
      });
      this.attachDataChannel(remotePeerId, entry, dc);
    }

    pc.ondatachannel = (ev) => {
      this.attachDataChannel(remotePeerId, entry, ev.channel);
    };

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      void sendClientMessage({
        type: "web_rtc_signal",
        targetPeerId: remotePeerId,
        signal: {
          signalType: "ice_candidate",
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid ?? undefined,
          sdpMLineIndex: candidate.sdpMLineIndex ?? undefined,
        },
      });
    };

    pc.ontrack = ({ streams, track }) => {
      const stream = streams[0] ?? new MediaStream([track]);
      useNobarStore.getState().setRemoteStream(remotePeerId, stream);
      track.onended = () => {
        const current = useNobarStore.getState().remoteStreams[remotePeerId];
        if (current && current.getTracks().every((t) => t.readyState === "ended")) {
          useNobarStore.getState().setRemoteStream(remotePeerId, null);
        }
      };
    };

    pc.onconnectionstatechange = () => {
      const store = useNobarStore.getState();
      if (pc.connectionState === "connected") {
        if (entry.disconnectTimer !== null) {
          window.clearTimeout(entry.disconnectTimer);
          entry.disconnectTimer = null;
        }
        store.setP2pStatus(remotePeerId, "connected");
        return;
      }
      if (pc.connectionState === "disconnected") {
        store.setP2pStatus(remotePeerId, "reconnecting");
        if (entry.disconnectTimer === null) {
          entry.disconnectTimer = window.setTimeout(() => {
            entry.disconnectTimer = null;
            if (pc.connectionState === "disconnected") {
              try {
                pc.restartIce();
              } catch {
                useNobarStore.getState().setP2pStatus(remotePeerId, "failed");
              }
            }
          }, 3000);
        }
        return;
      }
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        if (entry.disconnectTimer !== null) {
          window.clearTimeout(entry.disconnectTimer);
          entry.disconnectTimer = null;
        }
        store.setP2pStatus(remotePeerId, pc.connectionState);
        return;
      }
      const map: Record<"new" | "connecting", P2pStatus> = {
        new: "new",
        connecting: "connecting",
      };
      store.setP2pStatus(remotePeerId, map[pc.connectionState]);
    };

    pc.onnegotiationneeded = async () => {
      try {
        entry.makingOffer = true;
        await pc.setLocalDescription();
        if (!pc.localDescription) return;
        await sendClientMessage({
          type: "web_rtc_signal",
          targetPeerId: remotePeerId,
          signal: {
            signalType: pc.localDescription.type as "offer" | "answer",
            sdp: pc.localDescription.sdp,
          },
        });
      } catch (err) {
        console.error("WebRTC negotiation failed", err);
      } finally {
        entry.makingOffer = false;
      }
    };

    this.peers.set(remotePeerId, entry);
    useNobarStore.getState().setP2pStatus(remotePeerId, "connecting");
    return entry;
  }

  private attachDataChannel(
    remotePeerId: string,
    entry: PeerEntry,
    dc: RTCDataChannel,
  ) {
    entry.dc = dc;
    dc.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as EphemeralPeerMessage;
        const store = useNobarStore.getState();
        if (msg.type === "typing") {
          store.setPeerTyping(remotePeerId, msg.isTyping);
        } else if (msg.type === "reaction") {
          store.setPeerReaction(remotePeerId, msg.code);
        } else if (msg.type === "ping") {
          this.sendEphemeralTo(remotePeerId, { type: "pong", sentMs: msg.sentMs });
        } else if (msg.type === "pong") {
          store.setPeerPing(remotePeerId, Math.max(0, Date.now() - msg.sentMs));
        }
      } catch {
        // Ignore malformed ephemeral messages
      }
    };
  }

  async handleSignal(fromPeerId: string, signal: WebRtcSignal) {
    const entry = this.ensurePeer(fromPeerId, false);
    if (!entry) return;
    const { pc } = entry;

    try {
      if (signal.signalType === "offer" || signal.signalType === "answer") {
        const desc: RTCSessionDescriptionInit = {
          type: signal.signalType,
          sdp: signal.sdp,
        };
        const readyForOffer =
          !entry.makingOffer &&
          (pc.signalingState === "stable" || entry.isSettingRemoteAnswerPending);
        const offerCollision = desc.type === "offer" && !readyForOffer;
        entry.ignoreOffer = !entry.polite && offerCollision;
        if (entry.ignoreOffer) return;

        entry.isSettingRemoteAnswerPending = desc.type === "answer";
        await pc.setRemoteDescription(desc);
        entry.isSettingRemoteAnswerPending = false;

        // Flush ICE candidates buffered before remote description arrived
        if (entry.pendingCandidates.length > 0) {
          const queued = entry.pendingCandidates.splice(0);
          for (const candidate of queued) {
            try {
              await pc.addIceCandidate(candidate);
            } catch (err) {
              if (!entry.ignoreOffer) {
                console.warn("Buffered ICE candidate error", err);
              }
            }
          }
        }

        if (desc.type === "offer") {
          await pc.setLocalDescription();
          if (pc.localDescription) {
            await sendClientMessage({
              type: "web_rtc_signal",
              targetPeerId: fromPeerId,
              signal: {
                signalType: "answer",
                sdp: pc.localDescription.sdp,
              },
            });
          }
        }
      } else if (signal.signalType === "ice_candidate") {
        const init: RTCIceCandidateInit = {
          candidate: signal.candidate,
          sdpMid: signal.sdpMid ?? null,
          sdpMLineIndex: signal.sdpMLineIndex ?? null,
        };
        if (!pc.remoteDescription) {
          entry.pendingCandidates.push(init);
          return;
        }
        try {
          await pc.addIceCandidate(init);
        } catch (err) {
          if (!entry.ignoreOffer) {
            console.warn("ICE candidate error", err);
          }
        }
      }
    } catch (err) {
      console.error("Error handling WebRTC signal", err);
    }
  }

  removePeer(peerId: string) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    if (entry.disconnectTimer !== null) {
      window.clearTimeout(entry.disconnectTimer);
      entry.disconnectTimer = null;
    }
    entry.dc?.close();
    entry.pc.close();
    this.peers.delete(peerId);
    useNobarStore.getState().setRemoteStream(peerId, null);
  }

  broadcastEphemeral(msg: EphemeralPeerMessage): number {
    const payload = JSON.stringify(msg);
    let sent = 0;
    for (const entry of this.peers.values()) {
      if (entry.dc && entry.dc.readyState === "open") {
        entry.dc.send(payload);
        sent += 1;
      }
    }
    return sent;
  }

  hasOpenDataChannel(): boolean {
    for (const entry of this.peers.values()) {
      if (entry.dc && entry.dc.readyState === "open") {
        return true;
      }
    }
    return false;
  }

  sendEphemeralTo(peerId: string, msg: EphemeralPeerMessage) {
    const entry = this.peers.get(peerId);
    if (entry?.dc && entry.dc.readyState === "open") {
      entry.dc.send(JSON.stringify(msg));
    }
  }

  private syncUserMediaTracks(stream: MediaStream | null) {
    for (const entry of this.peers.values()) {
      const senders = entry.pc.getSenders();
      for (const sender of senders) {
        const track = sender.track;
        if (!track) continue;
        const belongsToScreen =
          this.screenStream?.getTracks().some((t) => t.id === track.id) ?? false;
        if (!belongsToScreen) {
          entry.pc.removeTrack(sender);
        }
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          entry.pc.addTrack(track, stream);
        }
      }
    }
  }

  async toggleMic(): Promise<void> {
    const store = useNobarStore.getState();
    const nextMic = !store.localMicOn;
    try {
      if (nextMic) {
        if (!this.localStream || this.localStream.getAudioTracks().length === 0) {
          const audioConstraints: MediaTrackConstraints = {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          };
          if (store.selectedMicId) {
            audioConstraints.deviceId = { exact: store.selectedMicId };
          }
          const audioStream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraints,
          });
          if (!this.localStream) {
            this.localStream = audioStream;
          } else {
            for (const track of audioStream.getAudioTracks()) {
              this.localStream.addTrack(track);
            }
          }
          this.syncUserMediaTracks(this.localStream);
        } else {
          for (const t of this.localStream.getAudioTracks()) {
            t.enabled = true;
          }
        }
      } else if (this.localStream) {
        for (const t of this.localStream.getAudioTracks()) {
          t.enabled = false;
        }
      }
      store.setLocalMediaState({
        localMicOn: nextMic,
        localStream: this.localStream,
        mediaWarning: null,
      });
      await sendClientMessage({
        type: "update_peer_state",
        micEnabled: nextMic,
      });
    } catch {
      store.setLocalMediaState({
        mediaWarning:
          "Could not access your microphone. Check Windows microphone permissions and try again.",
      });
    }
  }

  async toggleCamera(): Promise<void> {
    const store = useNobarStore.getState();
    const nextCam = !store.localCamOn;
    try {
      if (nextCam) {
        const videoConstraints: MediaTrackConstraints = {
          width: { ideal: 640 },
          height: { ideal: 360 },
        };
        if (store.selectedCamId) {
          videoConstraints.deviceId = { exact: store.selectedCamId };
        }
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
        });
        if (!this.localStream) {
          this.localStream = videoStream;
        } else {
          for (const old of this.localStream.getVideoTracks()) {
            old.stop();
            this.localStream.removeTrack(old);
          }
          for (const t of videoStream.getVideoTracks()) {
            this.localStream.addTrack(t);
          }
        }
        this.syncUserMediaTracks(this.localStream);
      } else if (this.localStream) {
        for (const old of this.localStream.getVideoTracks()) {
          old.stop();
          this.localStream.removeTrack(old);
        }
        this.syncUserMediaTracks(this.localStream);
      }
      store.setLocalMediaState({
        localCamOn: nextCam,
        localStream: this.localStream,
        mediaWarning: null,
      });
      await sendClientMessage({
        type: "update_peer_state",
        camEnabled: nextCam,
      });
    } catch {
      store.setLocalMediaState({
        mediaWarning:
          "Could not access your camera. Check Windows camera permissions and try again.",
      });
    }
  }

  async switchAudioDevice(deviceId: string | null): Promise<void> {
    const store = useNobarStore.getState();
    store.setSelectedMicId(deviceId);
    if (!store.localMicOn || !this.localStream) return;
    try {
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };
      if (deviceId) audioConstraints.deviceId = { exact: deviceId };
      const fresh = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
      });
      for (const old of this.localStream.getAudioTracks()) {
        old.stop();
        this.localStream.removeTrack(old);
      }
      for (const track of fresh.getAudioTracks()) {
        this.localStream.addTrack(track);
      }
      this.syncUserMediaTracks(this.localStream);
      store.setLocalMediaState({ localStream: this.localStream, mediaWarning: null });
    } catch {
      store.setLocalMediaState({
        mediaWarning: "Could not switch to that microphone. Try another device in Settings.",
      });
    }
  }

  async switchVideoDevice(deviceId: string | null): Promise<void> {
    const store = useNobarStore.getState();
    store.setSelectedCamId(deviceId);
    if (!store.localCamOn || !this.localStream) return;
    try {
      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: 640 },
        height: { ideal: 360 },
      };
      if (deviceId) videoConstraints.deviceId = { exact: deviceId };
      const fresh = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
      });
      for (const old of this.localStream.getVideoTracks()) {
        old.stop();
        this.localStream.removeTrack(old);
      }
      for (const track of fresh.getVideoTracks()) {
        this.localStream.addTrack(track);
      }
      this.syncUserMediaTracks(this.localStream);
      store.setLocalMediaState({ localStream: this.localStream, mediaWarning: null });
    } catch {
      store.setLocalMediaState({
        mediaWarning: "Could not switch to that camera. Try another device in Settings.",
      });
    }
  }

  async toggleScreenShare(): Promise<void> {
    const store = useNobarStore.getState();
    if (store.localScreenOn) {
      this.stopScreenShare();
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      this.screenStream = displayStream;

      const hasAudio = displayStream.getAudioTracks().length > 0;
      const warning = hasAudio
        ? null
        : "Sharing video only (no sound). Check 'Share audio' when picking a screen, or load a video link so everyone hears it clearly.";

      for (const entry of this.peers.values()) {
        for (const track of displayStream.getTracks()) {
          entry.pc.addTrack(track, displayStream);
        }
      }

      const videoTrack = displayStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.addEventListener("ended", () => {
          this.stopScreenShare();
        });
      }

      store.setLocalMediaState({
        localScreenOn: true,
        localScreenStream: displayStream,
        mediaWarning: warning,
      });
      await sendClientMessage({
        type: "update_peer_state",
        screenSharing: true,
      });
    } catch {
      store.setLocalMediaState({
        mediaWarning: "Screen sharing was cancelled or could not start.",
      });
    }
  }

  stopScreenShare() {
    if (this.screenStream) {
      const trackIds = new Set(this.screenStream.getTracks().map((t) => t.id));
      for (const entry of this.peers.values()) {
        for (const sender of entry.pc.getSenders()) {
          if (sender.track && trackIds.has(sender.track.id)) {
            entry.pc.removeTrack(sender);
          }
        }
      }
      for (const track of this.screenStream.getTracks()) {
        track.stop();
      }
      this.screenStream = null;
    }
    useNobarStore.getState().setLocalMediaState({
      localScreenOn: false,
      localScreenStream: null,
    });
    void sendClientMessage({
      type: "update_peer_state",
      screenSharing: false,
    });
  }

  dispose() {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const id of Array.from(this.peers.keys())) {
      this.removePeer(id);
    }
    if (this.localStream) {
      for (const t of this.localStream.getTracks()) t.stop();
      this.localStream = null;
    }
    if (this.screenStream) {
      for (const t of this.screenStream.getTracks()) t.stop();
      this.screenStream = null;
    }
    this.localPeerId = null;
  }
}

export const meshManager = new WebRtcMeshManager();
