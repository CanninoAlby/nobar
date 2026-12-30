import { create } from "zustand";
import type {
  AppConfig,
  BinaryReport,
  ChatMessage,
  IceServerConfig,
  MediaItem,
  MpvSnapshot,
  PeerInfo,
  PlaybackState,
  RoomSnapshot,
  SyncTelemetry,
} from "@/types/protocol";

export type ViewMode = "compact" | "expanded";
export type P2pStatus =
  | "new"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "closed";

export interface PeerReaction {
  code: string;
  atMs: number;
}

const MAX_DRIFT_HISTORY = 32;

const ENV_SIGNALING_URL =
  typeof import.meta !== "undefined" &&
  import.meta.env &&
  typeof import.meta.env.VITE_DEFAULT_SIGNALING_URL === "string" &&
  import.meta.env.VITE_DEFAULT_SIGNALING_URL.trim().length > 0
    ? import.meta.env.VITE_DEFAULT_SIGNALING_URL.trim()
    : "ws://127.0.0.1:8787/ws";

export const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  { urls: ["stun:stun.l.google.com:19302"] },
  { urls: ["stun:stun.cloudflare.com:3478"] },
];

const DEFAULT_CONFIG: AppConfig = {
  signalingUrl: ENV_SIGNALING_URL,
  iceServers: DEFAULT_ICE_SERVERS,
};

const DEFAULT_MPV: MpvSnapshot = {
  connected: false,
  paused: true,
  timePos: 0,
  speed: 1,
  buffering: false,
  eofReached: false,
  ontop: false,
};

export function isLocalhostUrl(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return (
    lower.includes("://127.0.0.1") ||
    lower.includes("://localhost") ||
    lower.includes("://[::1]")
  );
}

interface NobarStore {
  config: AppConfig;
  configLoaded: boolean;
  binaries: BinaryReport | null;
  binariesLoading: boolean;
  connected: boolean;
  reconnecting: boolean;
  reconnectStatus: string | null;
  connecting: boolean;
  lastError: string | null;
  notice: string | null;

  roomCode: string | null;
  roomPassword: string | null;
  hostId: string | null;
  hostOnlyControl: boolean;
  hasPassword: boolean;
  yourPeerId: string | null;
  peers: PeerInfo[];
  playback: PlaybackState | null;
  queue: MediaItem[];
  iceServers: IceServerConfig[];
  chat: ChatMessage[];
  unreadChat: number;

  mpv: MpvSnapshot;
  telemetry: SyncTelemetry | null;
  driftHistory: number[];

  viewMode: ViewMode;
  alwaysOnTop: boolean;
  settingsOpen: boolean;

  p2pStatusByPeer: Record<string, P2pStatus>;
  peerPingMs: Record<string, number>;
  typingByPeer: Record<string, boolean>;
  reactionsByPeer: Record<string, PeerReaction>;
  remoteStreams: Record<string, MediaStream>;
  peerVolumes: Record<string, number>;
  peerMuted: Record<string, boolean>;
  selectedMicId: string | null;
  selectedCamId: string | null;
  localMicOn: boolean;
  localCamOn: boolean;
  localScreenOn: boolean;
  localStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  mediaWarning: string | null;

  setConfig: (config: AppConfig) => void;
  setBinaries: (report: BinaryReport | null, loading?: boolean) => void;
  setConnecting: (connecting: boolean) => void;
  setConnected: (connected: boolean, reason?: string | null) => void;
  setReconnecting: (reconnecting: boolean, status?: string | null) => void;
  setError: (error: string | null) => void;
  setNotice: (notice: string | null) => void;
  clearMediaWarning: () => void;
  setViewMode: (mode: ViewMode) => void;
  setAlwaysOnTop: (value: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setRoomPassword: (password: string | null) => void;

  applyRoomSnapshot: (snapshot: RoomSnapshot) => void;
  upsertPeer: (peer: PeerInfo) => void;
  removePeer: (peerId: string) => void;
  setHostId: (hostId: string) => void;
  setHostOnlyControl: (enabled: boolean) => void;
  setPlayback: (playback: PlaybackState) => void;
  setQueue: (queue: MediaItem[]) => void;
  appendChat: (message: ChatMessage, incrementUnread?: boolean) => void;
  clearUnreadChat: () => void;
  clearRoom: () => void;

  setMpv: (mpv: MpvSnapshot) => void;
  pushTelemetry: (telemetry: SyncTelemetry) => void;

  setP2pStatus: (peerId: string, status: P2pStatus) => void;
  setPeerPing: (peerId: string, rttMs: number) => void;
  setPeerTyping: (peerId: string, isTyping: boolean) => void;
  setPeerReaction: (peerId: string, code: string) => void;
  setRemoteStream: (peerId: string, stream: MediaStream | null) => void;
  setPeerVolume: (peerId: string, volume: number) => void;
  togglePeerMuted: (peerId: string) => void;
  setSelectedMicId: (deviceId: string | null) => void;
  setSelectedCamId: (deviceId: string | null) => void;
  setLocalMediaState: (patch: {
    localMicOn?: boolean;
    localCamOn?: boolean;
    localScreenOn?: boolean;
    localStream?: MediaStream | null;
    localScreenStream?: MediaStream | null;
    mediaWarning?: string | null;
  }) => void;
}

export const useNobarStore = create<NobarStore>((set) => ({
  config: DEFAULT_CONFIG,
  configLoaded: false,
  binaries: null,
  binariesLoading: false,
  connected: false,
  reconnecting: false,
  reconnectStatus: null,
  connecting: false,
  lastError: null,
  notice: null,

  roomCode: null,
  roomPassword: null,
  hostId: null,
  hostOnlyControl: false,
  hasPassword: false,
  yourPeerId: null,
  peers: [],
  playback: null,
  queue: [],
  iceServers: DEFAULT_CONFIG.iceServers,
  chat: [],
  unreadChat: 0,

  mpv: DEFAULT_MPV,
  telemetry: null,
  driftHistory: [],

  viewMode: "compact",
  alwaysOnTop: false,
  settingsOpen: false,

  p2pStatusByPeer: {},
  peerPingMs: {},
  typingByPeer: {},
  reactionsByPeer: {},
  remoteStreams: {},
  peerVolumes: {},
  peerMuted: {},
  selectedMicId: null,
  selectedCamId: null,
  localMicOn: false,
  localCamOn: false,
  localScreenOn: false,
  localStream: null,
  localScreenStream: null,
  mediaWarning: null,

  setConfig: (config) => set({ config, configLoaded: true }),
  setBinaries: (binaries, loading = false) =>
    set({ binaries, binariesLoading: loading }),
  setConnecting: (connecting) => set({ connecting }),
  setConnected: (connected, reason) =>
    set((state) => ({
      connected,
      reconnecting: false,
      reconnectStatus: null,
      connecting: false,
      lastError: reason ?? (connected ? null : state.lastError),
    })),
  setReconnecting: (reconnecting, status = null) =>
    set({ reconnecting, reconnectStatus: status }),
  setError: (lastError) => set({ lastError, connecting: false }),
  setNotice: (notice) => set({ notice }),
  clearMediaWarning: () => set({ mediaWarning: null }),
  setViewMode: (viewMode) => set({ viewMode }),
  setAlwaysOnTop: (alwaysOnTop) => set({ alwaysOnTop }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setRoomPassword: (roomPassword) => set({ roomPassword }),

  applyRoomSnapshot: (snapshot) =>
    set((state) => {
      const sameRoom = state.roomCode === snapshot.roomCode;
      return {
        roomCode: snapshot.roomCode,
        hostId: snapshot.hostId,
        hostOnlyControl: snapshot.hostOnlyControl,
        hasPassword: snapshot.hasPassword,
        yourPeerId: snapshot.yourPeerId,
        peers: snapshot.peers,
        playback: snapshot.playback,
        queue: snapshot.queue,
        iceServers: snapshot.iceServers,
        chat: sameRoom ? state.chat : [],
        unreadChat: sameRoom ? state.unreadChat : 0,
        connected: true,
        reconnecting: false,
        reconnectStatus: null,
        connecting: false,
        lastError: null,
        driftHistory: sameRoom ? state.driftHistory : [],
      };
    }),

  upsertPeer: (peer) =>
    set((state) => {
      const idx = state.peers.findIndex((p) => p.id === peer.id);
      if (idx === -1) {
        return { peers: [...state.peers, peer] };
      }
      const next = [...state.peers];
      next[idx] = peer;
      return { peers: next };
    }),

  removePeer: (peerId) =>
    set((state) => {
      const nextStreams = { ...state.remoteStreams };
      delete nextStreams[peerId];
      const nextP2p = { ...state.p2pStatusByPeer };
      delete nextP2p[peerId];
      const nextTyping = { ...state.typingByPeer };
      delete nextTyping[peerId];
      const nextPing = { ...state.peerPingMs };
      delete nextPing[peerId];
      return {
        peers: state.peers.filter((p) => p.id !== peerId),
        remoteStreams: nextStreams,
        p2pStatusByPeer: nextP2p,
        typingByPeer: nextTyping,
        peerPingMs: nextPing,
      };
    }),

  setHostId: (hostId) =>
    set((state) => ({
      hostId,
      peers: state.peers.map((p) => ({ ...p, isHost: p.id === hostId })),
    })),

  setHostOnlyControl: (hostOnlyControl) => set({ hostOnlyControl }),
  setPlayback: (playback) => set({ playback }),
  setQueue: (queue) => set({ queue }),
  appendChat: (message, incrementUnread = false) =>
    set((state) => ({
      chat: [...state.chat.slice(-199), message],
      unreadChat: incrementUnread ? state.unreadChat + 1 : state.unreadChat,
    })),
  clearUnreadChat: () => set({ unreadChat: 0 }),

  clearRoom: () =>
    set({
      connected: false,
      reconnecting: false,
      reconnectStatus: null,
      connecting: false,
      roomCode: null,
      roomPassword: null,
      hostId: null,
      hostOnlyControl: false,
      hasPassword: false,
      yourPeerId: null,
      peers: [],
      playback: null,
      queue: [],
      chat: [],
      unreadChat: 0,
      telemetry: null,
      driftHistory: [],
      p2pStatusByPeer: {},
      peerPingMs: {},
      typingByPeer: {},
      reactionsByPeer: {},
      remoteStreams: {},
      peerVolumes: {},
      peerMuted: {},
      localMicOn: false,
      localCamOn: false,
      localScreenOn: false,
      localStream: null,
      localScreenStream: null,
      mediaWarning: null,
    }),

  setMpv: (mpv) => set({ mpv }),
  pushTelemetry: (telemetry) =>
    set((state) => ({
      telemetry,
      driftHistory: [...state.driftHistory, telemetry.driftSecs].slice(
        -MAX_DRIFT_HISTORY,
      ),
    })),

  setP2pStatus: (peerId, status) =>
    set((state) => ({
      p2pStatusByPeer: { ...state.p2pStatusByPeer, [peerId]: status },
    })),
  setPeerPing: (peerId, rttMs) =>
    set((state) => ({
      peerPingMs: { ...state.peerPingMs, [peerId]: rttMs },
    })),
  setPeerTyping: (peerId, isTyping) =>
    set((state) => ({
      typingByPeer: { ...state.typingByPeer, [peerId]: isTyping },
    })),
  setPeerReaction: (peerId, code) =>
    set((state) => ({
      reactionsByPeer: {
        ...state.reactionsByPeer,
        [peerId]: { code, atMs: Date.now() },
      },
    })),
  setRemoteStream: (peerId, stream) =>
    set((state) => {
      const next = { ...state.remoteStreams };
      if (stream) {
        next[peerId] = stream;
      } else {
        delete next[peerId];
      }
      return { remoteStreams: next };
    }),
  setPeerVolume: (peerId, volume) =>
    set((state) => ({
      peerVolumes: {
        ...state.peerVolumes,
        [peerId]: Math.max(0, Math.min(1, volume)),
      },
    })),
  togglePeerMuted: (peerId) =>
    set((state) => ({
      peerMuted: {
        ...state.peerMuted,
        [peerId]: !state.peerMuted[peerId],
      },
    })),
  setSelectedMicId: (selectedMicId) => set({ selectedMicId }),
  setSelectedCamId: (selectedCamId) => set({ selectedCamId }),
  setLocalMediaState: (patch) => set((state) => ({ ...state, ...patch })),
}));
