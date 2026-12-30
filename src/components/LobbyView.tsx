import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Film,
  Settings,
  Users,
} from "lucide-react";
import {
  connectAndCreateRoom,
  connectAndJoinRoom,
  isTauriRuntime,
} from "@/lib/tauri";
import { parseInviteInput } from "@/lib/utils";
import { isLocalhostUrl, useNobarStore } from "@/store/useNobarStore";

type EntryTab = "create" | "join";
const LAST_TAB_KEY = "nobar:lastLobbyTab";

function loadInitialTab(): EntryTab {
  try {
    const saved = window.localStorage.getItem(LAST_TAB_KEY);
    return saved === "join" ? "join" : "create";
  } catch {
    return "create";
  }
}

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
    setRoomPassword,
  } = useNobarStore();

  const [tab, setTab] = useState<EntryTab>(loadInitialTab);
  const [serverUrl, setServerUrl] = useState(config.signalingUrl);
  const [nickname, setNickname] = useState(config.defaultNickname ?? "");
  const [roomCode, setRoomCode] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [inviteNote, setInviteNote] = useState<string | null>(null);
  const [urlDirty, setUrlDirty] = useState(false);
  const [nickDirty, setNickDirty] = useState(false);

  const createTabRef = useRef<HTMLButtonElement | null>(null);
  const joinTabRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!urlDirty) setServerUrl(config.signalingUrl);
  }, [config.signalingUrl, urlDirty]);

  useEffect(() => {
    if (!nickDirty && config.defaultNickname) {
      setNickname(config.defaultNickname);
    }
  }, [config.defaultNickname, nickDirty]);

  const inTauri = isTauriRuntime();
  const usingLocalServer = isLocalhostUrl(serverUrl);

  const selectTab = (next: EntryTab) => {
    setTab(next);
    setFormError(null);
    setInviteNote(null);
    try {
      window.localStorage.setItem(LAST_TAB_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next: EntryTab =
        e.key === "Home"
          ? "create"
          : e.key === "End"
            ? "join"
            : tab === "create"
              ? "join"
              : "create";
      selectTab(next);
      (next === "create" ? createTabRef.current : joinTabRef.current)?.focus();
    }
  };

  const handleRoomCodeChange = (raw: string) => {
    setInviteNote(null);
    if (raw.includes("://") || raw.includes(" ") || raw.includes(":")) {
      const parsed = parseInviteInput(raw);
      if (parsed.roomCode) {
        setRoomCode(parsed.roomCode);
      }
      if (parsed.password) {
        setPassword(parsed.password);
      }
      if (parsed.serverUrl) {
        setUrlDirty(true);
        setServerUrl(parsed.serverUrl);
      }
      if (parsed.roomCode || parsed.password || parsed.serverUrl) {
        setInviteNote("Invite details filled in automatically.");
      }
      return;
    }
    setRoomCode(raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setError(null);

    const cleanUrl = serverUrl.trim();
    const cleanNick = nickname.trim();
    if (!(cleanUrl.startsWith("ws://") || cleanUrl.startsWith("wss://"))) {
      setShowAdvanced(true);
      setFormError(
        "Server address must start with ws:// or wss://. Check Advanced below.",
      );
      return;
    }
    if (cleanNick.length === 0 || cleanNick.length > 32) {
      setFormError("Please enter a display name (1 to 32 characters).");
      return;
    }
    if (tab === "join" && roomCode.trim().length < 4) {
      setFormError("Room codes are 6 letters or numbers (for example: A7K2M9).");
      return;
    }
    if (!inTauri) {
      setFormError(
        "Live rooms and the video window require the Nobar desktop app.",
      );
      return;
    }

    setConnecting(true);
    setRoomPassword(password.trim() ? password : null);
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
    <main className="flex min-h-full flex-col justify-between bg-slate-950 p-4 text-slate-100">
      <div className="mx-auto w-full max-w-sm space-y-4">
        <header className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Film className="h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
              <h1 className="text-xl font-semibold tracking-tight text-slate-100">
                Nobar
              </h1>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              Watch movies and videos together in sync.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Open settings"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-slate-500 bg-slate-900 text-slate-200 transition-colors hover:bg-slate-800"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <section
          aria-label="Video player status"
          className="rounded-lg bg-slate-900 px-3.5 py-3 text-xs"
        >
          {binariesLoading ? (
            <p className="text-slate-300">Checking video player setup...</p>
          ) : binaries ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-300">Video player</span>
                {binaries.mpv.available ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    Ready
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(true)}
                    className="inline-flex min-h-8 items-center gap-1.5 font-medium text-amber-300 underline underline-offset-2 hover:text-amber-200"
                  >
                    <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                    Set up in Settings
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-300">Web video links</span>
                {binaries.ytdlp.available ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    Ready
                  </span>
                ) : (
                  <span className="text-slate-400">Optional</span>
                )}
              </div>
            </div>
          ) : (
            <p className="text-slate-300">
              {inTauri
                ? "Video player status hasn't loaded yet."
                : "Browser preview mode: live rooms require the Nobar desktop app."}
            </p>
          )}
        </section>

        <section className="rounded-lg bg-slate-900 p-4">
          <div
            role="tablist"
            aria-label="Room mode"
            onKeyDown={handleTabKeyDown}
            className="mb-4 grid grid-cols-2 gap-1 rounded-md bg-slate-950 p-1"
          >
            <button
              ref={createTabRef}
              id="lobby-tab-create"
              type="button"
              role="tab"
              aria-selected={tab === "create"}
              aria-controls="lobby-panel"
              tabIndex={tab === "create" ? 0 : -1}
              onClick={() => selectTab("create")}
              className={`min-h-11 rounded px-3 text-sm font-medium transition-colors ${
                tab === "create"
                  ? "bg-slate-800 text-slate-100"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Create Room
            </button>
            <button
              ref={joinTabRef}
              id="lobby-tab-join"
              type="button"
              role="tab"
              aria-selected={tab === "join"}
              aria-controls="lobby-panel"
              tabIndex={tab === "join" ? 0 : -1}
              onClick={() => selectTab("join")}
              className={`min-h-11 rounded px-3 text-sm font-medium transition-colors ${
                tab === "join"
                  ? "bg-slate-800 text-slate-100"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Join Room
            </button>
          </div>

          <form
            id="lobby-panel"
            role="tabpanel"
            aria-labelledby={tab === "create" ? "lobby-tab-create" : "lobby-tab-join"}
            onSubmit={handleSubmit}
            className="space-y-3.5"
            noValidate
          >
            <div>
              <label
                htmlFor="lobby-nickname"
                className="mb-1.5 block text-sm font-medium text-slate-200"
              >
                Display name
              </label>
              <input
                id="lobby-nickname"
                type="text"
                value={nickname}
                onChange={(e) => {
                  setNickDirty(true);
                  setNickname(e.target.value);
                }}
                placeholder="Your name"
                maxLength={32}
                autoComplete="username"
                className="min-h-11 w-full rounded-md border border-slate-500 bg-slate-950 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 sm:text-sm"
              />
            </div>

            {tab === "join" && (
              <div>
                <label
                  htmlFor="lobby-room-code"
                  className="mb-1.5 block text-sm font-medium text-slate-200"
                >
                  Room code or invite link
                </label>
                <input
                  id="lobby-room-code"
                  type="text"
                  value={roomCode}
                  onChange={(e) => handleRoomCodeChange(e.target.value)}
                  placeholder="6-character code, e.g. A7K2M9"
                  autoComplete="off"
                  className="min-h-11 w-full rounded-md border border-slate-500 bg-slate-950 px-3 py-2 text-base tracking-wider text-slate-100 placeholder:tracking-normal placeholder:text-slate-400 sm:text-sm"
                />
                {inviteNote && (
                  <p className="mt-1 text-xs text-emerald-400">{inviteNote}</p>
                )}
              </div>
            )}

            <div>
              <label
                htmlFor="lobby-password"
                className="mb-1.5 block text-sm font-medium text-slate-200"
              >
                Room password (optional)
              </label>
              <div className="relative">
                <input
                  id="lobby-password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Leave blank for no password"
                  autoComplete={tab === "create" ? "new-password" : "current-password"}
                  className="min-h-11 w-full rounded-md border border-slate-500 bg-slate-950 py-2 pr-12 pl-3 text-base text-slate-100 placeholder:text-slate-400 sm:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-md text-slate-300 hover:text-slate-100"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <div className="border-t border-slate-800 pt-2">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                aria-expanded={showAdvanced}
                className="flex min-h-9 w-full items-center justify-between text-xs font-medium text-slate-300 hover:text-slate-100"
              >
                <span>Advanced connection settings</span>
                {showAdvanced ? (
                  <ChevronUp className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                )}
              </button>

              {showAdvanced && (
                <div className="mt-2.5 space-y-2">
                  <label
                    htmlFor="lobby-server-url"
                    className="block text-xs font-medium text-slate-300"
                  >
                    Connection server
                  </label>
                  <input
                    id="lobby-server-url"
                    type="url"
                    value={serverUrl}
                    onChange={(e) => {
                      setUrlDirty(true);
                      setServerUrl(e.target.value);
                    }}
                    placeholder="wss://your-server.example/ws"
                    autoComplete="url"
                    className="min-h-10 w-full rounded-md border border-slate-500 bg-slate-950 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 sm:text-xs"
                  />
                  {usingLocalServer && (
                    <p className="text-xs text-amber-300">
                      Currently set to this computer only (localhost). To invite friends over the internet, enter a shared wss:// server address.
                    </p>
                  )}
                </div>
              )}
            </div>

            {displayError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-rose-500 bg-rose-950/70 px-3 py-2.5 text-xs text-rose-100"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
                <span className="min-w-0 break-words">{displayError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={connecting}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-md bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 active:bg-amber-600 disabled:bg-slate-700 disabled:text-slate-300"
            >
              <Users className="h-4 w-4" aria-hidden="true" />
              {connecting
                ? "Connecting..."
                : tab === "create"
                  ? "Create Room"
                  : "Join Room"}
            </button>
          </form>
        </section>
      </div>

      <footer className="mx-auto mt-4 w-full max-w-sm border-t border-slate-800 pt-3 text-center text-xs text-slate-400">
        No account needed. Rooms disappear automatically when everyone leaves.
      </footer>
    </main>
  );
}
