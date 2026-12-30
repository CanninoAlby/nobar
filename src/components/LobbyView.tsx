import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, CheckCircle2, Film, Settings, Users } from "lucide-react";
import {
  connectAndCreateRoom,
  connectAndJoinRoom,
  isTauriRuntime,
} from "@/lib/tauri";
import { useNobarStore } from "@/store/useNobarStore";

type EntryTab = "create" | "join";

export function LobbyView() {
  const {
    config,
    binaries,
    binariesLoading,
    connecting,
    lastError,
    setConnecting,
    setError,
    setSettingsOpen,
  } = useNobarStore();

  const [tab, setTab] = useState<EntryTab>("create");
  const [serverUrl, setServerUrl] = useState(config.signalingUrl);
  const [nickname, setNickname] = useState(config.defaultNickname ?? "");
  const [roomCode, setRoomCode] = useState("");
  const [password, setPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [urlDirty, setUrlDirty] = useState(false);
  const [nickDirty, setNickDirty] = useState(false);

  useEffect(() => {
    if (!urlDirty) setServerUrl(config.signalingUrl);
  }, [config.signalingUrl, urlDirty]);

  useEffect(() => {
    if (!nickDirty && config.defaultNickname) {
      setNickname(config.defaultNickname);
    }
  }, [config.defaultNickname, nickDirty]);

  const inTauri = isTauriRuntime();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setError(null);

    const cleanUrl = serverUrl.trim();
    const cleanNick = nickname.trim();
    if (!(cleanUrl.startsWith("ws://") || cleanUrl.startsWith("wss://"))) {
      setFormError("URL signaling harus dimulai dengan ws:// atau wss://.");
      return;
    }
    if (cleanNick.length === 0 || cleanNick.length > 32) {
      setFormError("Nickname wajib 1 sampai 32 karakter.");
      return;
    }
    if (tab === "join" && roomCode.trim().length < 4) {
      setFormError("Masukkan kode room yang valid.");
      return;
    }
    if (!inTauri) {
      setFormError(
        "Koneksi WebSocket & mpv berjalan di aplikasi desktop Tauri. Jalankan lewat tauri dev.",
      );
      return;
    }

    setConnecting(true);
    try {
      if (tab === "create") {
        await connectAndCreateRoom(cleanUrl, cleanNick, password);
      } else {
        await connectAndJoinRoom(
          cleanUrl,
          roomCode.trim().toUpperCase(),
          cleanNick,
          password,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const displayError = formError ?? lastError;

  return (
    <main className="flex min-h-full flex-col justify-between bg-slate-950 p-3.5 text-slate-100">
      <div className="mx-auto w-full max-w-sm space-y-3.5">
        <header className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Film className="h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
              <h1 className="text-xl font-semibold tracking-tight text-slate-100">
                Nobar
              </h1>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              Watch party desktop hibrid dengan mpv IPC dan WebRTC P2P.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Buka pengaturan"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-800 bg-slate-900 text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <section
          aria-label="Status runtime lokal"
          className="rounded-md border border-slate-800 bg-slate-900 px-3 py-2.5 text-xs"
        >
          {binariesLoading ? (
            <p className="text-slate-400">Memeriksa binary mpv dan yt-dlp...</p>
          ) : binaries ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">mpv</span>
                {binaries.mpv.available ? (
                  <span className="inline-flex items-center gap-1 text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Terdeteksi ({binaries.mpv.source})
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(true)}
                    className="inline-flex items-center gap-1 text-amber-400 underline-offset-2 hover:underline"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    Belum ditemukan, atur path
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">yt-dlp</span>
                {binaries.ytdlp.available ? (
                  <span className="inline-flex items-center gap-1 text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Terdeteksi ({binaries.ytdlp.source})
                  </span>
                ) : (
                  <span className="text-slate-400">Opsional untuk URL web</span>
                )}
              </div>
            </div>
          ) : (
            <p className="text-slate-400">
              {inTauri
                ? "Status binary belum diperiksa."
                : "Mode pratinjau browser: kontrol mpv dan WebSocket dinonaktifkan."}
            </p>
          )}
        </section>

        <section className="rounded-lg border border-slate-800 bg-slate-900 p-4">
          <div
            role="tablist"
            aria-label="Mode masuk room"
            className="mb-4 grid grid-cols-2 gap-1 rounded-md bg-slate-950 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "create"}
              onClick={() => {
                setTab("create");
                setFormError(null);
              }}
              className={`min-h-10 rounded px-3 text-sm font-medium transition-colors ${
                tab === "create"
                  ? "bg-slate-800 text-slate-100"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Buat Room
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "join"}
              onClick={() => {
                setTab("join");
                setFormError(null);
              }}
              className={`min-h-10 rounded px-3 text-sm font-medium transition-colors ${
                tab === "join"
                  ? "bg-slate-800 text-slate-100"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Gabung Room
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3" noValidate>
            <div>
              <label
                htmlFor="lobby-server-url"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                URL Signaling Server
              </label>
              <input
                id="lobby-server-url"
                type="url"
                value={serverUrl}
                onChange={(e) => {
                  setUrlDirty(true);
                  setServerUrl(e.target.value);
                }}
                placeholder="ws://127.0.0.1:8787/ws"
                autoComplete="url"
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 sm:text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="lobby-nickname"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                Nickname
              </label>
              <input
                id="lobby-nickname"
                type="text"
                value={nickname}
                onChange={(e) => {
                  setNickDirty(true);
                  setNickname(e.target.value);
                }}
                placeholder="Nama panggilan kamu"
                maxLength={32}
                autoComplete="username"
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 sm:text-sm"
              />
            </div>

            {tab === "join" && (
              <div>
                <label
                  htmlFor="lobby-room-code"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  Kode Room
                </label>
                <input
                  id="lobby-room-code"
                  type="text"
                  value={roomCode}
                  onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                  placeholder="Contoh: A7K2M9"
                  maxLength={8}
                  autoComplete="off"
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base tracking-wider text-slate-100 placeholder:tracking-normal placeholder:text-slate-400 sm:text-sm"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="lobby-password"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                Password Room (opsional)
              </label>
              <input
                id="lobby-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Kosongkan jika tanpa password"
                autoComplete={tab === "create" ? "new-password" : "current-password"}
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 sm:text-sm"
              />
            </div>

            {displayError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-rose-800 bg-rose-950/60 px-3 py-2 text-xs text-rose-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                <span className="min-w-0 break-words">{displayError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={connecting}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 active:bg-amber-600 disabled:bg-slate-700 disabled:text-slate-400"
            >
              <Users className="h-4 w-4" aria-hidden="true" />
              {connecting
                ? "Menghubungkan..."
                : tab === "create"
                  ? "Buat Room Baru"
                  : "Gabung ke Room"}
            </button>
          </form>
        </section>
      </div>

      <footer className="mx-auto mt-3 w-full max-w-sm border-t border-slate-800 pt-2.5 text-center text-xs text-slate-400">
        Room bersifat sementara di memori server, tanpa akun atau database.
      </footer>
    </main>
  );
}
