import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { LogicalSize, getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AppConfig,
  BinaryReport,
  ClientMessage,
  ConnectionEvent,
  FileIdentity,
  MpvSnapshot,
  ServerMessage,
  SyncTelemetry,
} from "@/types/protocol";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function getConfig(): Promise<AppConfig> {
  return invoke<AppConfig>("get_config");
}

export async function saveConfig(
  config: AppConfig,
): Promise<[AppConfig, BinaryReport]> {
  return invoke<[AppConfig, BinaryReport]>("save_config", { config });
}

export async function checkBinaries(): Promise<BinaryReport> {
  return invoke<BinaryReport>("check_binaries");
}

export async function connectAndCreateRoom(
  serverUrl: string,
  nickname: string,
  password?: string,
): Promise<void> {
  return invoke("connect_and_create_room", {
    serverUrl,
    nickname,
    password: password && password.trim() ? password : null,
  });
}

export async function connectAndJoinRoom(
  serverUrl: string,
  roomCode: string,
  nickname: string,
  password?: string,
): Promise<void> {
  return invoke("connect_and_join_room", {
    serverUrl,
    roomCode,
    nickname,
    password: password && password.trim() ? password : null,
  });
}

export async function sendClientMessage(message: ClientMessage): Promise<void> {
  return invoke("send_client_message", { message });
}

export async function disconnectRoom(): Promise<void> {
  return invoke("disconnect_room");
}

export async function launchMpv(): Promise<MpvSnapshot> {
  return invoke<MpvSnapshot>("launch_mpv");
}

export async function closeMpv(): Promise<void> {
  return invoke("close_mpv");
}

export async function getMpvState(): Promise<MpvSnapshot> {
  return invoke<MpvSnapshot>("get_mpv_state");
}

export async function setMpvOntop(ontop: boolean): Promise<MpvSnapshot> {
  return invoke<MpvSnapshot>("set_mpv_ontop", { ontop });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  return invoke("open_external_url", { url });
}

export async function loadLocalMedia(
  path: string,
  broadcastToRoom: boolean,
): Promise<FileIdentity> {
  return invoke<FileIdentity>("load_local_media", { path, broadcastToRoom });
}

export async function loadUrlMedia(
  url: string,
  title: string | undefined,
  broadcastToRoom: boolean,
): Promise<void> {
  return invoke("load_url_media", {
    url,
    title: title && title.trim() ? title.trim() : null,
    broadcastToRoom,
  });
}

export async function pickVideoFile(): Promise<string | null> {
  const result = await open({
    multiple: false,
    filters: [
      {
        name: "Video",
        extensions: ["mkv", "mp4", "webm", "avi", "mov", "m4v", "ts"],
      },
    ],
  });
  return typeof result === "string" ? result : null;
}

export async function pickExecutableFile(title: string): Promise<string | null> {
  const result = await open({
    title,
    multiple: false,
    filters: [
      {
        name: "Executable",
        extensions: ["exe"],
      },
    ],
  });
  return typeof result === "string" ? result : null;
}

export async function applyWindowMode(
  mode: "compact" | "expanded",
  alwaysOnTop: boolean,
): Promise<void> {
  if (!isTauriRuntime()) return;
  const win = getCurrentWindow();
  await win.setAlwaysOnTop(alwaysOnTop);
  if (mode === "compact") {
    await win.setSize(new LogicalSize(380, 740));
  } else {
    await win.setSize(new LogicalSize(1080, 720));
  }
}

export async function setWindowAlwaysOnTop(value: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().setAlwaysOnTop(value);
}

export async function listenServerMessage(
  cb: (msg: ServerMessage) => void,
): Promise<UnlistenFn> {
  return listen<ServerMessage>("nobar://server-message", (ev) => cb(ev.payload));
}

export async function listenMpvState(
  cb: (state: MpvSnapshot) => void,
): Promise<UnlistenFn> {
  return listen<MpvSnapshot>("nobar://mpv-state", (ev) => cb(ev.payload));
}

export async function listenTelemetry(
  cb: (telemetry: SyncTelemetry) => void,
): Promise<UnlistenFn> {
  return listen<SyncTelemetry>("nobar://telemetry", (ev) => cb(ev.payload));
}

export async function listenConnection(
  cb: (event: ConnectionEvent) => void,
): Promise<UnlistenFn> {
  return listen<ConnectionEvent>("nobar://connection", (ev) => cb(ev.payload));
}
