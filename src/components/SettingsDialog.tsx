import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Mic,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import {
  checkBinaries,
  isTauriRuntime,
  openExternalUrl,
  pickExecutableFile,
  saveConfig,
} from "@/lib/tauri";
import { meshManager } from "@/lib/webrtc";
import { DEFAULT_ICE_SERVERS, useNobarStore } from "@/store/useNobarStore";
import type { IceServerConfig } from "@/types/protocol";

export function SettingsDialog() {
  const {
    config,
    binaries,
    binariesLoading,
    settingsOpen,
    selectedMicId,
    selectedCamId,
    setSettingsOpen,
    setConfig,
    setBinaries,
  } = useNobarStore();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [signalingUrl, setSignalingUrl] = useState(config.signalingUrl);
  const [defaultNickname, setDefaultNickname] = useState(
    config.defaultNickname ?? "",
  );
  const [mpvPath, setMpvPath] = useState(config.mpvPath ?? "");
  const [ytdlpPath, setYtdlpPath] = useState(config.ytdlpPath ?? "");
  const [iceServers, setIceServers] = useState<IceServerConfig[]>(
    config.iceServers,
  );
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [revealedCreds, setRevealedCreds] = useState<Record<number, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [micTesting, setMicTesting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const micTestCleanupRef = useRef<(() => void) | null>(null);

  const stopMicTest = () => {
    if (micTestCleanupRef.current) {
      micTestCleanupRef.current();
      micTestCleanupRef.current = null;
    }
    setMicTesting(false);
    setMicLevel(0);
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (settingsOpen && !dialog.open) {
      setSignalingUrl(config.signalingUrl);
      setDefaultNickname(config.defaultNickname ?? "");
      setMpvPath(config.mpvPath ?? "");
      setYtdlpPath(config.ytdlpPath ?? "");
      setIceServers(config.iceServers);
      setShowAdvanced(binaries ? !binaries.mpv.available : false);
      setFeedback(null);
      setDirty(false);
      setRevealedCreds({});
      dialog.showModal();

      if (navigator.mediaDevices?.enumerateDevices) {
        void navigator.mediaDevices
          .enumerateDevices()
          .then((list) => {
            setAudioDevices(list.filter((d) => d.kind === "audioinput"));
            setVideoDevices(list.filter((d) => d.kind === "videoinput"));
          })
          .catch(() => {
            // Permission may not be granted yet
          });
      }
    } else if (!settingsOpen && dialog.open) {
      stopMicTest();
      dialog.close();
    }
  }, [settingsOpen, config, binaries]);

  useEffect(() => {
    return () => stopMicTest();
  }, []);

  const handleClose = () => {
    stopMicTest();
    setSettingsOpen(false);
  };

  const handleToggleMicTest = async () => {
    if (micTesting) {
      stopMicTest();
      return;
    }
    try {
      const constraints: MediaTrackConstraints = selectedMicId
        ? { deviceId: { exact: selectedMicId } }
        : {};
      const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      let rafId = 0;

      const tick = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i += 1) sum += data[i];
        const avg = sum / data.length / 255;
        setMicLevel(Math.min(1, avg * 2.5));
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);

      micTestCleanupRef.current = () => {
        window.cancelAnimationFrame(rafId);
        for (const t of stream.getTracks()) t.stop();
        void ctx.close();
      };
      setMicTesting(true);
    } catch {
      setFeedback({
        kind: "error",
        text: "Could not access your microphone. Check Windows microphone permissions.",
      });
    }
  };

  const handlePickBinary = async (target: "mpv" | "ytdlp") => {
    if (!isTauriRuntime()) return;
    const selected = await pickExecutableFile(
      target === "mpv" ? "Choose mpv executable" : "Choose yt-dlp executable",
    );
    if (!selected) return;
    setDirty(true);
    if (target === "mpv") {
      setMpvPath(selected);
    } else {
      setYtdlpPath(selected);
    }
  };

  const handleRefreshBinaries = async () => {
    if (!isTauriRuntime()) return;
    setBinaries(binaries, true);
    try {
      const report = await checkBinaries();
      setBinaries(report, false);
    } catch {
      setBinaries(binaries, false);
    }
  };

  const handleOpenLink = (url: string) => {
    void openExternalUrl(url).catch((err) => {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not open link.",
      });
    });
  };

  const handleResetIce = () => {
    setDirty(true);
    setIceServers(DEFAULT_ICE_SERVERS.map((s) => ({ ...s, urls: [...s.urls] })));
    setFeedback({
      kind: "ok",
      text: "Restored default network relay servers. Save to apply.",
    });
  };

  const handleSave = async () => {
    setFeedback(null);
    const trimmedUrl = signalingUrl.trim();
    if (!(trimmedUrl.startsWith("ws://") || trimmedUrl.startsWith("wss://"))) {
      setShowAdvanced(true);
      setFeedback({
        kind: "error",
        text: "Connection server address must start with ws:// or wss://.",
      });
      return;
    }

    const cleanedIce = iceServers
      .map((s) => ({
        urls: s.urls.map((u) => u.trim()).filter(Boolean),
        username: s.username?.trim() || undefined,
        credential: s.credential?.trim() || undefined,
      }))
      .filter((s) => s.urls.length > 0);

    for (const server of cleanedIce) {
      for (const u of server.urls) {
        const ok =
          u.startsWith("stun:") ||
          u.startsWith("stuns:") ||
          u.startsWith("turn:") ||
          u.startsWith("turns:");
        if (!ok) {
          setShowAdvanced(true);
          setFeedback({
            kind: "error",
            text: `Relay address must start with stun: or turn: (${u})`,
          });
          return;
        }
      }
    }

    const nextConfig = {
      signalingUrl: trimmedUrl,
      defaultNickname: defaultNickname.trim() || undefined,
      mpvPath: mpvPath.trim() || undefined,
      ytdlpPath: ytdlpPath.trim() || undefined,
      iceServers: cleanedIce,
    };

    if (!isTauriRuntime()) {
      setConfig(nextConfig);
      setDirty(false);
      setFeedback({
        kind: "ok",
        text: "Saved for this preview session.",
      });
      return;
    }

    setSaving(true);
    try {
      const [saved, report] = await saveConfig(nextConfig);
      setConfig(saved);
      setBinaries(report, false);
      setDirty(false);
      setFeedback({ kind: "ok", text: "Settings saved." });
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onClose={handleClose}
      aria-labelledby="settings-dialog-title"
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(94vw,520px)] flex-col overflow-hidden rounded-lg border border-slate-500 bg-slate-900 p-0 text-slate-100 open:flex"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <h2
            id="settings-dialog-title"
            className="text-base font-semibold text-slate-100"
          >
            Settings
          </h2>
          {dirty && (
            <span className="text-xs font-medium text-amber-300">
              Unsaved changes
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close settings"
          className="flex h-10 w-10 items-center justify-center rounded-md text-slate-300 hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave();
        }}
        noValidate
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-100">Profile</h3>
            <div>
              <label
                htmlFor="cfg-default-nick"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Default display name
              </label>
              <input
                id="cfg-default-nick"
                type="text"
                value={defaultNickname}
                onChange={(e) => {
                  setDirty(true);
                  setDefaultNickname(e.target.value);
                }}
                placeholder="Your name"
                maxLength={32}
                className="min-h-11 w-full rounded-md border border-slate-500 bg-slate-950 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 sm:text-sm"
              />
            </div>
          </section>

          <section className="space-y-3 border-t border-slate-800 pt-4">
            <h3 className="text-sm font-semibold text-slate-100">
              Audio & camera
            </h3>
            <div>
              <label
                htmlFor="cfg-mic-device"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Microphone
              </label>
              <div className="flex gap-2">
                <select
                  id="cfg-mic-device"
                  value={selectedMicId ?? ""}
                  onChange={(e) =>
                    void meshManager.switchAudioDevice(e.target.value || null)
                  }
                  className="min-h-10 min-w-0 flex-1 rounded-md border border-slate-500 bg-slate-950 px-2.5 text-sm text-slate-100"
                >
                  <option value="">System default microphone</option>
                  {audioDevices.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Microphone ${i + 1}`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleToggleMicTest()}
                  aria-pressed={micTesting}
                  className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-md border px-3 text-xs font-medium ${
                    micTesting
                      ? "border-amber-400 bg-amber-950/60 text-amber-200"
                      : "border-slate-500 bg-slate-950 text-slate-200 hover:bg-slate-800"
                  }`}
                >
                  <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                  {micTesting ? "Stop" : "Test"}
                </button>
              </div>
              {micTesting && (
                <div className="mt-2 h-2 w-full overflow-hidden rounded bg-slate-950">
                  <div
                    className="h-full bg-emerald-400 transition-[width] duration-75"
                    style={{ width: `${Math.round(micLevel * 100)}%` }}
                  />
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="cfg-cam-device"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Camera
              </label>
              <select
                id="cfg-cam-device"
                value={selectedCamId ?? ""}
                onChange={(e) =>
                  void meshManager.switchVideoDevice(e.target.value || null)
                }
                className="min-h-10 w-full rounded-md border border-slate-500 bg-slate-950 px-2.5 text-sm text-slate-100"
              >
                <option value="">System default camera</option>
                {videoDevices.map((d, i) => (
                  <option key={d.deviceId || i} value={d.deviceId}>
                    {d.label || `Camera ${i + 1}`}
                  </option>
                ))}
              </select>
            </div>
          </section>

          <section className="space-y-3 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className="flex min-h-10 w-full items-center justify-between text-left text-sm font-semibold text-slate-100"
            >
              <span>Advanced (server, player & network)</span>
              {showAdvanced ? (
                <ChevronUp className="h-4 w-4 text-slate-300" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 text-slate-300" aria-hidden="true" />
              )}
            </button>

            {showAdvanced && (
              <div className="space-y-5 pt-1">
                <div>
                  <label
                    htmlFor="cfg-signaling-url"
                    className="mb-1.5 block text-xs font-medium text-slate-300"
                  >
                    Default connection server
                  </label>
                  <input
                    id="cfg-signaling-url"
                    type="url"
                    value={signalingUrl}
                    onChange={(e) => {
                      setDirty(true);
                      setSignalingUrl(e.target.value);
                    }}
                    placeholder="wss://your-server.example/ws"
                    className="min-h-10 w-full rounded-md border border-slate-500 bg-slate-950 px-3 py-2 text-base text-slate-100 sm:text-sm"
                  />
                </div>

                <div className="space-y-3 border-t border-slate-800 pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-slate-200">
                      Video player files
                    </h4>
                    <button
                      type="button"
                      onClick={handleRefreshBinaries}
                      disabled={binariesLoading || !isTauriRuntime()}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-slate-500 bg-slate-950 px-3 text-xs text-slate-200 hover:bg-slate-800 disabled:text-slate-400 disabled:opacity-60"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Check again
                    </button>
                  </div>

                  <div className="space-y-2">
                    <label
                      htmlFor="cfg-mpv-path"
                      className="block text-xs text-slate-300"
                    >
                      Video player (mpv) location
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="cfg-mpv-path"
                        type="text"
                        value={mpvPath}
                        onChange={(e) => {
                          setDirty(true);
                          setMpvPath(e.target.value);
                        }}
                        placeholder="Detected automatically"
                        className="min-h-10 min-w-0 flex-1 rounded-md border border-slate-500 bg-slate-950 px-3 py-2 text-base text-slate-100 sm:text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => handlePickBinary("mpv")}
                        disabled={!isTauriRuntime()}
                        aria-label="Browse for mpv executable"
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-500 bg-slate-950 text-slate-200 hover:bg-slate-800 disabled:opacity-60"
                      >
                        <FolderOpen className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                    {binaries && (
                      <div className="flex items-center justify-between gap-2 text-xs">
                        {binaries.mpv.available ? (
                          <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">
                              Ready ({binaries.mpv.version ?? binaries.mpv.path})
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-amber-300">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            Not found yet
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleOpenLink(binaries.mpv.downloadUrl)}
                          className="inline-flex shrink-0 items-center gap-1 text-amber-300 underline-offset-2 hover:underline"
                        >
                          Download mpv
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <label
                      htmlFor="cfg-ytdlp-path"
                      className="block text-xs text-slate-300"
                    >
                      Web video helper (yt-dlp, optional)
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="cfg-ytdlp-path"
                        type="text"
                        value={ytdlpPath}
                        onChange={(e) => {
                          setDirty(true);
                          setYtdlpPath(e.target.value);
                        }}
                        placeholder="Detected automatically"
                        className="min-h-10 min-w-0 flex-1 rounded-md border border-slate-500 bg-slate-950 px-3 py-2 text-base text-slate-100 sm:text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => handlePickBinary("ytdlp")}
                        disabled={!isTauriRuntime()}
                        aria-label="Browse for yt-dlp executable"
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-500 bg-slate-950 text-slate-200 hover:bg-slate-800 disabled:opacity-60"
                      >
                        <FolderOpen className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                    {binaries && (
                      <div className="flex items-center justify-between gap-2 text-xs">
                        {binaries.ytdlp.available ? (
                          <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">
                              Ready ({binaries.ytdlp.version ?? binaries.ytdlp.path})
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-400">
                            Optional for YouTube and other web links
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleOpenLink(binaries.ytdlp.downloadUrl)}
                          className="inline-flex shrink-0 items-center gap-1 text-amber-300 underline-offset-2 hover:underline"
                        >
                          Download yt-dlp
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="space-y-3 border-t border-slate-800 pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-slate-200">
                      Voice & video relay servers
                    </h4>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleResetIce}
                        className="inline-flex min-h-8 items-center gap-1 rounded-md border border-slate-500 bg-slate-950 px-2.5 text-xs text-slate-200 hover:bg-slate-800"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        Reset
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDirty(true);
                          setIceServers((prev) => [
                            ...prev,
                            { urls: ["turn:"], username: "", credential: "" },
                          ]);
                        }}
                        className="inline-flex min-h-8 items-center gap-1 rounded-md border border-slate-500 bg-slate-950 px-2.5 text-xs text-slate-200 hover:bg-slate-800"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Add
                      </button>
                    </div>
                  </div>
                  {iceServers.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      No custom relay servers set. Voice calls will use servers provided by the room server.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {iceServers.map((server, idx) => (
                        <div
                          key={idx}
                          className="space-y-2 rounded-md bg-slate-950 p-2.5"
                        >
                          <div className="flex items-center gap-2">
                            <label htmlFor={`ice-url-${idx}`} className="sr-only">
                              Relay server {idx + 1} address
                            </label>
                            <input
                              id={`ice-url-${idx}`}
                              type="text"
                              value={server.urls[0] ?? ""}
                              onChange={(e) => {
                                setDirty(true);
                                const next = [...iceServers];
                                next[idx] = { ...server, urls: [e.target.value] };
                                setIceServers(next);
                              }}
                              placeholder="stun:host:3478 or turn:host:3478"
                              className="min-h-9 min-w-0 flex-1 rounded border border-slate-500 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setDirty(true);
                                setIceServers((prev) =>
                                  prev.filter((_, i) => i !== idx),
                                );
                              }}
                              aria-label={`Remove relay server ${idx + 1}`}
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded border border-slate-500 text-slate-300 hover:bg-slate-800 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                          {(server.urls[0]?.startsWith("turn:") ||
                            server.urls[0]?.startsWith("turns:")) && (
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <input
                                id={`ice-user-${idx}`}
                                type="text"
                                value={server.username ?? ""}
                                onChange={(e) => {
                                  setDirty(true);
                                  const next = [...iceServers];
                                  next[idx] = {
                                    ...server,
                                    username: e.target.value,
                                  };
                                  setIceServers(next);
                                }}
                                placeholder="Username"
                                aria-label={`Username for relay server ${idx + 1}`}
                                autoComplete="off"
                                className="min-h-9 rounded border border-slate-500 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                              />
                              <div className="relative">
                                <input
                                  id={`ice-cred-${idx}`}
                                  type={revealedCreds[idx] ? "text" : "password"}
                                  value={server.credential ?? ""}
                                  onChange={(e) => {
                                    setDirty(true);
                                    const next = [...iceServers];
                                    next[idx] = {
                                      ...server,
                                      credential: e.target.value,
                                    };
                                    setIceServers(next);
                                  }}
                                  placeholder="Password"
                                  aria-label={`Password for relay server ${idx + 1}`}
                                  autoComplete="new-password"
                                  className="min-h-9 w-full rounded border border-slate-500 bg-slate-900 py-1.5 pr-9 pl-2.5 text-xs text-slate-100"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRevealedCreds((prev) => ({
                                      ...prev,
                                      [idx]: !prev[idx],
                                    }))
                                  }
                                  aria-label={
                                    revealedCreds[idx]
                                      ? "Hide credential"
                                      : "Show credential"
                                  }
                                  aria-pressed={Boolean(revealedCreds[idx])}
                                  className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-slate-300 hover:text-slate-100"
                                >
                                  {revealedCreds[idx] ? (
                                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                                  ) : (
                                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          {feedback && (
            <div
              role={feedback.kind === "error" ? "alert" : "status"}
              className={`rounded-md border px-3 py-2.5 text-xs ${
                feedback.kind === "error"
                  ? "border-rose-500 bg-rose-950/70 text-rose-100"
                  : "border-emerald-500 bg-emerald-950/70 text-emerald-100"
              }`}
            >
              {feedback.text}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-800 px-4 py-3">
          <button
            type="button"
            onClick={handleClose}
            className="min-h-11 rounded-md border border-slate-500 bg-slate-950 px-4 text-sm text-slate-100 hover:bg-slate-800"
          >
            Close
          </button>
          <button
            type="submit"
            disabled={saving}
            className="min-h-11 rounded-md bg-amber-500 px-4 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:bg-slate-700 disabled:text-slate-300"
          >
            {saving ? "Saving..." : "Save Settings"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
