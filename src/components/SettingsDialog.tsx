import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import {
  checkBinaries,
  isTauriRuntime,
  pickExecutableFile,
  saveConfig,
} from "@/lib/tauri";
import { useNobarStore } from "@/store/useNobarStore";
import type { IceServerConfig } from "@/types/protocol";

export function SettingsDialog() {
  const {
    config,
    binaries,
    binariesLoading,
    settingsOpen,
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
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (settingsOpen && !dialog.open) {
      setSignalingUrl(config.signalingUrl);
      setDefaultNickname(config.defaultNickname ?? "");
      setMpvPath(config.mpvPath ?? "");
      setYtdlpPath(config.ytdlpPath ?? "");
      setIceServers(
        config.iceServers.length > 0
          ? config.iceServers
          : [{ urls: ["stun:stun.l.google.com:19302"] }],
      );
      setFeedback(null);
      dialog.showModal();
    } else if (!settingsOpen && dialog.open) {
      dialog.close();
    }
  }, [settingsOpen, config]);

  const handleClose = () => {
    setSettingsOpen(false);
  };

  const handlePickBinary = async (target: "mpv" | "ytdlp") => {
    if (!isTauriRuntime()) return;
    const selected = await pickExecutableFile(
      target === "mpv" ? "Pilih executable mpv" : "Pilih executable yt-dlp",
    );
    if (!selected) return;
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

  const handleSave = async () => {
    setFeedback(null);
    const trimmedUrl = signalingUrl.trim();
    if (!(trimmedUrl.startsWith("ws://") || trimmedUrl.startsWith("wss://"))) {
      setFeedback({
        kind: "error",
        text: "URL signaling default harus dimulai dengan ws:// atau wss://.",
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
          setFeedback({
            kind: "error",
            text: `Format ICE URL tidak valid: ${u}`,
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
      setFeedback({
        kind: "ok",
        text: "Disimpan sementara di sesi browser.",
      });
      return;
    }

    setSaving(true);
    try {
      const [saved, report] = await saveConfig(nextConfig);
      setConfig(saved);
      setBinaries(report, false);
      setFeedback({ kind: "ok", text: "Pengaturan tersimpan ke disk." });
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
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(94vw,520px)] flex-col overflow-hidden rounded-lg border border-slate-700 bg-slate-900 p-0 text-slate-100 open:flex"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-3">
        <h2
          id="settings-dialog-title"
          className="text-base font-semibold text-slate-100"
        >
          Pengaturan Nobar
        </h2>
        <button
          type="button"
          onClick={handleClose}
          aria-label="Tutup pengaturan"
          className="flex h-9 w-9 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100"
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
          <h3 className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
            Koneksi Server
          </h3>
          <div>
            <label
              htmlFor="cfg-signaling-url"
              className="mb-1 block text-xs text-slate-400"
            >
              URL Signaling Server Default
            </label>
            <input
              id="cfg-signaling-url"
              type="url"
              value={signalingUrl}
              onChange={(e) => setSignalingUrl(e.target.value)}
              placeholder="ws://127.0.0.1:8787/ws"
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 sm:text-sm"
            />
          </div>
          <div>
            <label
              htmlFor="cfg-default-nick"
              className="mb-1 block text-xs text-slate-400"
            >
              Nickname Default
            </label>
            <input
              id="cfg-default-nick"
              type="text"
              value={defaultNickname}
              onChange={(e) => setDefaultNickname(e.target.value)}
              placeholder="Nama panggilan default"
              maxLength={32}
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 sm:text-sm"
            />
          </div>
        </section>

        <section className="space-y-3 border-t border-slate-800 pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
              Binary Media Player
            </h3>
            <button
              type="button"
              onClick={handleRefreshBinaries}
              disabled={binariesLoading || !isTauriRuntime()}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-300 hover:bg-slate-800 disabled:text-slate-400 disabled:opacity-60"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Periksa Ulang
            </button>
          </div>

          <div className="space-y-2">
            <label htmlFor="cfg-mpv-path" className="block text-xs text-slate-400">
              Path mpv (opsional jika sudah di PATH)
            </label>
            <div className="flex gap-2">
              <input
                id="cfg-mpv-path"
                type="text"
                value={mpvPath}
                onChange={(e) => setMpvPath(e.target.value)}
                placeholder="Deteksi otomatis"
                className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 sm:text-sm"
              />
              <button
                type="button"
                onClick={() => handlePickBinary("mpv")}
                disabled={!isTauriRuntime()}
                aria-label="Pilih file executable mpv"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800 disabled:text-slate-400 disabled:opacity-60"
              >
                <FolderOpen className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {binaries && (
              <div className="flex items-center justify-between gap-2 text-xs">
                {binaries.mpv.available ? (
                  <span className="inline-flex min-w-0 items-center gap-1 truncate text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {binaries.mpv.version ?? binaries.mpv.path}
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-amber-400">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    mpv belum terpasang
                  </span>
                )}
                <a
                  href={binaries.mpv.downloadUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-amber-400 hover:underline"
                >
                  Unduh mpv
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <label htmlFor="cfg-ytdlp-path" className="block text-xs text-slate-400">
              Path yt-dlp (opsional untuk YouTube/streaming web)
            </label>
            <div className="flex gap-2">
              <input
                id="cfg-ytdlp-path"
                type="text"
                value={ytdlpPath}
                onChange={(e) => setYtdlpPath(e.target.value)}
                placeholder="Deteksi otomatis"
                className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 sm:text-sm"
              />
              <button
                type="button"
                onClick={() => handlePickBinary("ytdlp")}
                disabled={!isTauriRuntime()}
                aria-label="Pilih file executable yt-dlp"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800 disabled:text-slate-400 disabled:opacity-60"
              >
                <FolderOpen className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {binaries && (
              <div className="flex items-center justify-between gap-2 text-xs">
                {binaries.ytdlp.available ? (
                  <span className="inline-flex min-w-0 items-center gap-1 truncate text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {binaries.ytdlp.version ?? binaries.ytdlp.path}
                    </span>
                  </span>
                ) : (
                  <span className="text-slate-400">yt-dlp belum ditemukan</span>
                )}
                <a
                  href={binaries.ytdlp.downloadUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-amber-400 hover:underline"
                >
                  Unduh yt-dlp
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            )}
          </div>
        </section>

        <section className="space-y-3 border-t border-slate-800 pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
              Server STUN / TURN (WebRTC)
            </h3>
            <button
              type="button"
              onClick={() =>
                setIceServers((prev) => [
                  ...prev,
                  { urls: ["turn:"], username: "", credential: "" },
                ])
              }
              className="inline-flex min-h-8 items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Tambah
            </button>
          </div>
          <div className="space-y-2.5">
            {iceServers.map((server, idx) => (
              <div
                key={idx}
                className="space-y-2 rounded-md border border-slate-800 bg-slate-950 p-2.5"
              >
                <div className="flex items-center gap-2">
                  <label htmlFor={`ice-url-${idx}`} className="sr-only">
                    URL ICE server {idx + 1}
                  </label>
                  <input
                    id={`ice-url-${idx}`}
                    type="text"
                    value={server.urls[0] ?? ""}
                    onChange={(e) => {
                      const next = [...iceServers];
                      next[idx] = { ...server, urls: [e.target.value] };
                      setIceServers(next);
                    }}
                    placeholder="stun:host:3478 atau turn:host:3478"
                    className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setIceServers((prev) => prev.filter((_, i) => i !== idx))
                    }
                    aria-label={`Hapus ICE server ${idx + 1}`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-slate-800 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
                {(server.urls[0]?.startsWith("turn:") ||
                  server.urls[0]?.startsWith("turns:")) && (
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      id={`ice-user-${idx}`}
                      name={`ice-user-${idx}`}
                      type="text"
                      value={server.username ?? ""}
                      onChange={(e) => {
                        const next = [...iceServers];
                        next[idx] = { ...server, username: e.target.value };
                        setIceServers(next);
                      }}
                      placeholder="Username TURN"
                      aria-label={`Username TURN server ${idx + 1}`}
                      autoComplete="off"
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                    <input
                      id={`ice-cred-${idx}`}
                      name={`ice-cred-${idx}`}
                      type="password"
                      value={server.credential ?? ""}
                      onChange={(e) => {
                        const next = [...iceServers];
                        next[idx] = { ...server, credential: e.target.value };
                        setIceServers(next);
                      }}
                      placeholder="Credential TURN"
                      aria-label={`Credential TURN server ${idx + 1}`}
                      autoComplete="new-password"
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        {feedback && (
          <div
            role={feedback.kind === "error" ? "alert" : "status"}
            className={`rounded-md border px-3 py-2 text-xs ${
              feedback.kind === "error"
                ? "border-rose-800 bg-rose-950/60 text-rose-200"
                : "border-emerald-800 bg-emerald-950/60 text-emerald-200"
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
          className="min-h-10 rounded-md border border-slate-700 bg-slate-950 px-4 text-sm text-slate-200 hover:bg-slate-800"
        >
          Tutup
        </button>
        <button
          type="submit"
          disabled={saving}
          className="min-h-10 rounded-md bg-amber-500 px-4 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:bg-slate-700 disabled:text-slate-400"
        >
          {saving ? "Menyimpan..." : "Simpan Pengaturan"}
        </button>
      </div>
      </form>
    </dialog>
  );
}
