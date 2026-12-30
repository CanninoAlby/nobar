export type ErrorCode =
  | "room_not_found"
  | "invalid_password"
  | "nickname_taken"
  | "room_full"
  | "unauthorized"
  | "invalid_message"
  | "peer_not_found"
  | "stale_revision"
  | "internal_error";

export interface IceServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface FileIdentity {
  fileName: string;
  fileSize: number;
  partialHash: string;
  durationSecs?: number;
}

export type MediaSourceKind = "local_file" | "url";

export interface MediaItem {
  id: string;
  title: string;
  kind: MediaSourceKind;
  url?: string;
  fileIdentity?: FileIdentity;
  addedBy: string;
  addedAtMs: number;
}

export interface PlaybackState {
  media?: MediaItem;
  isPlaying: boolean;
  positionSecs: number;
  anchorServerTimeMs: number;
  revision: number;
}

export type PlayerReadiness =
  | "disconnected"
  | "idle"
  | "loading"
  | "ready"
  | "buffering";

export type MediaMatchStatus = "unknown" | "matched" | "mismatch";

export interface PeerInfo {
  id: string;
  nickname: string;
  isHost: boolean;
  joinedAtMs: number;
  micEnabled: boolean;
  camEnabled: boolean;
  screenSharing: boolean;
  playerStatus: PlayerReadiness;
  buffering: boolean;
  fileIdentity?: FileIdentity;
  mediaMatch: MediaMatchStatus;
  rttMs?: number;
}

export interface RoomSnapshot {
  roomCode: string;
  hostId: string;
  hostOnlyControl: boolean;
  hasPassword: boolean;
  yourPeerId: string;
  peers: PeerInfo[];
  playback: PlaybackState;
  queue: MediaItem[];
  iceServers: IceServerConfig[];
}

export type ChatKind = "user" | "system";

export interface ChatMessage {
  id: string;
  kind: ChatKind;
  senderId?: string;
  senderNickname?: string;
  text: string;
  serverTimeMs: number;
}

export type WebRtcSignal =
  | { signalType: "offer"; sdp: string }
  | { signalType: "answer"; sdp: string }
  | {
      signalType: "ice_candidate";
      candidate: string;
      sdpMid?: string;
      sdpMLineIndex?: number;
    };

export type PlaybackAction =
  | { action: "play"; positionSecs: number }
  | { action: "pause"; positionSecs: number }
  | { action: "seek"; positionSecs: number }
  | { action: "set_media"; media: MediaItem };

export type ClientMessage =
  | { type: "create_room"; nickname: string; password?: string }
  | {
      type: "join_room";
      roomCode: string;
      nickname: string;
      password?: string;
    }
  | { type: "leave_room" }
  | { type: "set_host_only_control"; enabled: boolean }
  | { type: "clock_ping"; clientSentMs: number }
  | {
      type: "playback_command";
      expectedRevision: number | null;
      command: PlaybackAction;
    }
  | {
      type: "update_peer_state";
      micEnabled?: boolean;
      camEnabled?: boolean;
      screenSharing?: boolean;
      playerStatus?: PlayerReadiness;
      buffering?: boolean;
      fileIdentity?: FileIdentity | null;
      rttMs?: number;
    }
  | { type: "send_chat"; text: string }
  | {
      type: "queue_add";
      title: string;
      kind: MediaSourceKind;
      url?: string;
      fileIdentity?: FileIdentity;
    }
  | { type: "queue_remove"; itemId: string }
  | { type: "queue_reorder"; orderedIds: string[] }
  | { type: "queue_play"; itemId: string }
  | {
      type: "web_rtc_signal";
      targetPeerId: string;
      signal: WebRtcSignal;
    };

export type ServerMessage =
  | { type: "room_snapshot"; snapshot: RoomSnapshot }
  | { type: "peer_joined"; peer: PeerInfo }
  | { type: "peer_left"; peerId: string; nickname: string }
  | { type: "peer_updated"; peer: PeerInfo }
  | { type: "host_changed"; hostId: string }
  | { type: "control_mode_changed"; hostOnlyControl: boolean }
  | { type: "clock_pong"; clientSentMs: number; serverTimeMs: number }
  | {
      type: "playback_updated";
      playback: PlaybackState;
      actorPeerId: string;
    }
  | { type: "chat_broadcast"; message: ChatMessage }
  | { type: "queue_updated"; queue: MediaItem[] }
  | {
      type: "web_rtc_signal";
      fromPeerId: string;
      signal: WebRtcSignal;
    }
  | { type: "error"; code: ErrorCode; message: string };

export type EphemeralPeerMessage =
  | { type: "typing"; isTyping: boolean }
  | { type: "reaction"; code: string }
  | { type: "ping"; sentMs: number }
  | { type: "pong"; sentMs: number };

export interface AppConfig {
  signalingUrl: string;
  defaultNickname?: string;
  mpvPath?: string;
  ytdlpPath?: string;
  iceServers: IceServerConfig[];
}

export type BinarySource = "manual" | "app_local" | "system_path" | "missing";

export interface BinaryInfo {
  name: string;
  available: boolean;
  source: BinarySource;
  path?: string;
  version?: string;
  downloadUrl: string;
}

export interface BinaryReport {
  mpv: BinaryInfo;
  ytdlp: BinaryInfo;
}

export interface MpvSnapshot {
  connected: boolean;
  paused: boolean;
  timePos: number;
  duration?: number;
  speed: number;
  buffering: boolean;
  eofReached: boolean;
  mediaTitle?: string;
  ontop?: boolean;
  lastError?: string;
}

export interface SyncTelemetry {
  rttMs?: number;
  clockOffsetMs: number;
  driftSecs: number;
  targetPositionSecs: number;
  localPositionSecs: number;
  appliedSpeed: number;
  mode: string;
}

export interface ConnectionEvent {
  connected: boolean;
  status?: "connected" | "reconnecting" | "disconnected";
  attempt?: number;
  reason?: string;
}
