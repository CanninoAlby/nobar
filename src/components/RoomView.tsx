import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  FolderOpen,
  Link2,
  Lock,
  LogOut,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Send,
  Settings,
  Trash2,
  Tv,
  Unlock,
  Users,
  Video,
  VideoOff,
} from "lucide-react";
import { DriftSparkline } from "@/components/DriftSparkline";
import {
  applyWindowMode,
  closeMpv,
  disconnectRoom,
  launchMpv,
  loadLocalMedia,
  loadUrlMedia,
  pickVideoFile,
  sendClientMessage,
  setWindowAlwaysOnTop,
} from "@/lib/tauri";
import { formatBytes, formatClock, formatTime } from "@/lib/utils";
import { meshManager } from "@/lib/webrtc";
import { useNobarStore } from "@/store/useNobarStore";
import type { PeerInfo } from "@/types/protocol";

type PanelTab = "peers" | "chat" | "queue";

function VideoTile({
  stream,
  label,
  muted,
  badge,
}: {
  stream: MediaStream;
  label: string;
  muted?: boolean;
  badge?: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && el.srcObject !== stream) {
      el.srcObject = stream;
    }
  }, [stream]);

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-md border border-slate-800 bg-slate-900">
      <video
        ref={ref}
        autoPlay
        playsInline
        muted={muted}
        width={640}
        height={360}
        className="h-full w-full object-contain"
      />
      <div className="absolute right-2 bottom-2 left-2 flex items-center justify-between gap-2 rounded bg-slate-950/85 px-2 py-1 text-xs">
        <span className="truncate font-medium text-slate-100">{label}</span>
        {badge && (
          <span className="shrink-0 text-amber-400">{badge}</span>
        )}
      </div>
    </div>
  );
}

export function RoomView() {
  const {
    roomCode,
    hostId,
    hostOnlyControl,
    yourPeerId,
    peers,
    playback,
    queue,
    chat,
    mpv,
    telemetry,
    driftHistory,
    viewMode,
    alwaysOnTop,
    binaries,
    p2pStatusByPeer,
    peerPingMs,
    typingByPeer,
    reactionsByPeer,
    remoteStreams,
    localMicOn,
    localCamOn,
    localScreenOn,
    localStream,
    localScreenStream,
    mediaWarning,
    lastError,
    setViewMode,
    setAlwaysOnTop,
    setSettingsOpen,
    setError,
    clearRoom,
  } = useNobarStore();

  const [activeTab, setActiveTab] = useState<PanelTab>("peers");
  const [copiedCode, setCopiedCode] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [chatError, setChatError] = useState<string | null>(null);
  const [queueUrl, setQueueUrl] = useState("");
  const [queueTitle, setQueueTitle] = useState("");
  const [expandedPeerId, setExpandedPeerId] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);

  const isHost = Boolean(yourPeerId && hostId === yourPeerId);
  const canControl = !hostOnlyControl || isHost;
  const activeMedia = playback?.media;
  const currentPos = mpv.connected ? mpv.timePos : playback?.positionSecs ?? 0;
  const duration = mpv.duration ?? activeMedia?.fileIdentity?.durationSecs ?? 0;
  const hasAnyVideoStream =
    Boolean(localScreenStream) ||
    Boolean(localStream && localCamOn) ||
    Object.values(remoteStreams).some((s) => s.getVideoTracks().length > 0);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat.length]);

  const handleCopyCode = async () => {
    if (!roomCode) return;
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      setError("Tidak bisa menyalin kode room ke clipboard.");
    }
  };

  const handleToggleMode = async () => {
    const next = viewMode === "compact" ? "expanded" : "compact";
    setViewMode(next);
    try {
      await applyWindowMode(next, next === "compact" ? alwaysOnTop : false);
    } catch {
      // Non-fatal window resize failure
    }
  };

  const handleTogglePin = async () => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    try {
      await setWindowAlwaysOnTop(next);
    } catch {
      // Ignore if window API unavailable
    }
  };

  const handleLeave = async () => {
    meshManager.dispose();
    await disconnectRoom();
    clearRoom();
  };

  const handleToggleHostOnly = async () => {
    if (!isHost) return;
    await sendClientMessage({
      type: "set_host_only_control",
      enabled: !hostOnlyControl,
    });
  };

  const handlePlayPause = async () => {
    if (!canControl || !playback) return;
    await sendClientMessage({
      type: "playback_command",
      expectedRevision: playback.revision,
      command: playback.isPlaying
        ? { action: "pause", positionSecs: currentPos }
        : { action: "play", positionSecs: currentPos },
    });
  };

  const handleSeek = async (targetSecs: number) => {
    if (!canControl || !playback) return;
    await sendClientMessage({
      type: "playback_command",
      expectedRevision: playback.revision,
      command: { action: "seek", positionSecs: Math.max(0, targetSecs) },
    });
  };

  const handleOpenLocalFile = async () => {
    setError(null);
    const file = await pickVideoFile();
    if (!file) return;
    try {
      await loadLocalMedia(file, canControl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLoadUrl = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    try {
      await loadUrlMedia(trimmed, undefined, canControl);
      setUrlInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleMpv = async () => {
    setError(null);
    try {
      if (mpv.connected) {
        await closeMpv();
      } else {
        await launchMpv();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSendChat = async (e: FormEvent) => {
    e.preventDefault();
    setChatError(null);
    const trimmed = chatInput.trim();
    if (!trimmed) {
      setChatError("Pesan tidak boleh kosong.");
      return;
    }
    if (trimmed.length > 1000) {
      setChatError("Pesan maksimal 1000 karakter.");
      return;
    }
    try {
      await sendClientMessage({ type: "send_chat", text: trimmed });
      setChatInput("");
      meshManager.broadcastEphemeral({ type: "typing", isTyping: false });
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleChatChange = (value: string) => {
    setChatInput(value);
    meshManager.broadcastEphemeral({
      type: "typing",
      isTyping: value.trim().length > 0,
    });
    if (typingTimerRef.current !== null) {
      window.clearTimeout(typingTimerRef.current);
    }
    typingTimerRef.current = window.setTimeout(() => {
      meshManager.broadcastEphemeral({ type: "typing", isTyping: false });
    }, 2000);
  };

  const handleQueueAdd = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const url = queueUrl.trim();
    if (!url) return;
    await sendClientMessage({
      type: "queue_add",
      title: queueTitle.trim() || url,
      kind: "url",
      url,
    });
    setQueueUrl("");
    setQueueTitle("");
  };

  const handleQueueMove = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= queue.length) return;
    const ids = queue.map((q) => q.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    await sendClientMessage({ type: "queue_reorder", orderedIds: ids });
  };

  const typingNames = peers
    .filter((p) => p.id !== yourPeerId && typingByPeer[p.id])
    .map((p) => p.nickname);

  const renderPeerRow = (peer: PeerInfo) => {
    const isMe = peer.id === yourPeerId;
    const p2p = p2pStatusByPeer[peer.id];
    const ping = peerPingMs[peer.id] ?? peer.rttMs;
    const reaction = reactionsByPeer[peer.id];
    const freshReaction =
      reaction && Date.now() - reaction.atMs < 4500 ? reaction.code : null;
    const isExpanded = expandedPeerId === peer.id;

    return (
      <li
        key={peer.id}
        className="rounded-md border border-slate-800 bg-slate-950/70 px-2.5 py-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {peer.isHost && (
              <Crown
                className="h-3.5 w-3.5 shrink-0 text-amber-500"
                aria-label="Host"
              />
            )}
            <span className="truncate text-sm font-medium text-slate-100">
              {peer.nickname}
              {isMe ? " (Kamu)" : ""}
            </span>
            {freshReaction && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-medium text-amber-300">
                {freshReaction}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-slate-400">
            {peer.micEnabled ? (
              <Mic className="h-3.5 w-3.5 text-emerald-400" aria-label="Mic aktif" />
            ) : (
              <MicOff className="h-3.5 w-3.5" aria-label="Mic mati" />
            )}
            {peer.camEnabled ? (
              <Video className="h-3.5 w-3.5 text-emerald-400" aria-label="Kamera aktif" />
            ) : (
              <VideoOff className="h-3.5 w-3.5" aria-label="Kamera mati" />
            )}
            {peer.screenSharing && (
              <MonitorUp className="h-3.5 w-3.5 text-amber-400" aria-label="Sedang screen-share" />
            )}
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-400">
          <span className="tabular-nums">
            {ping !== undefined ? `${ping} ms` : "ping --"}
          </span>
          <span
            className={
              peer.buffering
                ? "text-amber-400"
                : peer.playerStatus === "ready"
                  ? "text-emerald-400"
                  : "text-slate-400"
            }
          >
            {peer.buffering ? "Buffering" : `mpv: ${peer.playerStatus}`}
          </span>
          {!isMe && p2p && (
            <span
              className={
                p2p === "connected"
                  ? "text-emerald-400"
                  : p2p === "failed"
                    ? "text-rose-400"
                    : "text-slate-400"
              }
            >
              P2P: {p2p}
            </span>
          )}
          {peer.mediaMatch === "matched" && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              Hash cocok
            </span>
          )}
          {peer.mediaMatch === "mismatch" && (
            <button
              type="button"
              onClick={() =>
                setExpandedPeerId(isExpanded ? null : peer.id)
              }
              className="inline-flex items-center gap-1 text-rose-400 underline-offset-2 hover:underline"
            >
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              File beda
            </button>
          )}
        </div>

        {isExpanded && peer.fileIdentity && (
          <div className="mt-2 rounded border border-rose-900/70 bg-rose-950/40 p-2 text-[11px] text-rose-100">
            <p className="truncate font-medium">
              Peserta: {peer.fileIdentity.fileName} (
              {formatBytes(peer.fileIdentity.fileSize)})
            </p>
            {activeMedia?.fileIdentity && (
              <p className="mt-0.5 truncate text-slate-300">
                Referensi: {activeMedia.fileIdentity.fileName} (
                {formatBytes(activeMedia.fileIdentity.fileSize)})
              </p>
            )}
          </div>
        )}
      </li>
    );
  };

  const tabPanel = (
    <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-slate-800 bg-slate-900">
      <div
        role="tablist"
        aria-label="Panel room"
        className="grid grid-cols-3 border-b border-slate-800"
      >
        {(
          [
            { id: "peers", label: `Peserta (${peers.length})`, icon: Users },
            { id: "chat", label: "Chat", icon: MessageSquare },
            { id: "queue", label: `Antrean (${queue.length})`, icon: Tv },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            onClick={() => setActiveTab(id)}
            className={`flex min-h-10 items-center justify-center gap-1.5 border-b-2 px-2 text-xs font-medium transition-colors ${
              activeTab === id
                ? "border-amber-500 text-slate-100"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {activeTab === "peers" && (
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
          {peers.length === 0 ? (
            <p className="text-xs text-slate-400">
              Belum ada peserta lain di room ini. Bagikan kode {roomCode} untuk mengundang teman.
            </p>
          ) : (
            <ul className="space-y-2">{peers.map(renderPeerRow)}</ul>
          )}

          <div className="border-t border-slate-800 pt-2.5">
            <p className="mb-1.5 text-[11px] text-slate-400">
              Reaksi cepat (via P2P DataChannel)
            </p>
            <div className="flex flex-wrap gap-1.5">
              {["Siap", "Pause bentar", "Mantap", "Audio kecil"].map((label) => (
                <button
                  key={label}
                  type="button"
                  onClick={() =>
                    meshManager.broadcastEphemeral({
                      type: "reaction",
                      code: label,
                    })
                  }
                  className="min-h-8 rounded border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-200 hover:border-amber-500 hover:text-amber-300"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === "chat" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {chat.length === 0 ? (
              <p className="text-xs text-slate-400">
                Belum ada pesan. Pesan dikirim lewat WebSocket agar tetap sampai meski P2P gagal.
              </p>
            ) : (
              chat.map((msg) =>
                msg.kind === "system" ? (
                  <p
                    key={msg.id}
                    className="rounded bg-slate-950/70 px-2.5 py-1 text-xs text-slate-400"
                  >
                    {msg.text}
                  </p>
                ) : (
                  <div key={msg.id} className="space-y-0.5 text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-semibold text-slate-200">
                        {msg.senderNickname ?? "Peserta"}
                      </span>
                      <span className="tabular-nums text-[11px] text-slate-400">
                        {formatClock(msg.serverTimeMs)}
                      </span>
                    </div>
                    <p className="break-words text-slate-300">{msg.text}</p>
                  </div>
                ),
              )
            )}
            <div ref={chatEndRef} />
          </div>

          {typingNames.length > 0 && (
            <p className="px-3 pb-1 text-[11px] text-slate-400">
              {typingNames.join(", ")} sedang mengetik...
            </p>
          )}
          {chatError && (
            <p role="alert" className="px-3 pb-1 text-[11px] text-rose-400">
              {chatError}
            </p>
          )}

          <form
            onSubmit={handleSendChat}
            className="flex gap-2 border-t border-slate-800 p-2.5"
          >
            <label htmlFor="chat-message-input" className="sr-only">
              Tulis pesan chat
            </label>
            <input
              id="chat-message-input"
              type="text"
              value={chatInput}
              onChange={(e) => handleChatChange(e.target.value)}
              placeholder="Kirim pesan..."
              maxLength={1000}
              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 sm:text-xs"
            />
            <button
              type="submit"
              aria-label="Kirim pesan"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      )}

      {activeTab === "queue" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {queue.length === 0 ? (
              <p className="text-xs text-slate-400">
                Antrean masih kosong. Tambahkan URL media di bawah untuk ditonton bersama.
              </p>
            ) : (
              <ul className="space-y-2">
                {queue.map((item, idx) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-slate-800 bg-slate-950/70 px-2.5 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-slate-100">
                        {item.title}
                      </p>
                      <p className="truncate text-[11px] text-slate-400">
                        {item.kind === "url" ? item.url : "File lokal"}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={!canControl || idx === 0}
                        onClick={() => handleQueueMove(idx, -1)}
                        aria-label={`Naikkan ${item.title}`}
                        className="flex h-8 w-8 items-center justify-center rounded border border-slate-800 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
                      >
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={!canControl || idx === queue.length - 1}
                        onClick={() => handleQueueMove(idx, 1)}
                        aria-label={`Turunkan ${item.title}`}
                        className="flex h-8 w-8 items-center justify-center rounded border border-slate-800 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
                      >
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={() =>
                          sendClientMessage({
                            type: "queue_play",
                            itemId: item.id,
                          })
                        }
                        aria-label={`Putar ${item.title}`}
                        className="flex h-8 w-8 items-center justify-center rounded border border-slate-800 text-amber-400 hover:bg-slate-800 disabled:opacity-40"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={() =>
                          sendClientMessage({
                            type: "queue_remove",
                            itemId: item.id,
                          })
                        }
                        aria-label={`Hapus ${item.title}`}
                        className="flex h-8 w-8 items-center justify-center rounded border border-slate-800 text-slate-400 hover:bg-slate-800 hover:text-rose-400 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <form
            onSubmit={handleQueueAdd}
            className="space-y-2 border-t border-slate-800 p-2.5"
          >
            <input
              type="text"
              value={queueTitle}
              onChange={(e) => setQueueTitle(e.target.value)}
              placeholder="Judul (opsional)"
              aria-label="Judul item antrean"
              disabled={!canControl}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-base text-slate-100 placeholder:text-slate-400 disabled:opacity-50 sm:text-xs"
            />
            <div className="flex gap-2">
              <input
                type="url"
                value={queueUrl}
                onChange={(e) => setQueueUrl(e.target.value)}
                placeholder="https://... (direct URL / YouTube)"
                aria-label="URL item antrean"
                disabled={!canControl}
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-base text-slate-100 placeholder:text-slate-400 disabled:opacity-50 sm:text-xs"
              />
              <button
                type="submit"
                disabled={!canControl || !queueUrl.trim()}
                aria-label="Tambah ke antrean"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:bg-slate-700 disabled:text-slate-400"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );

  const transportBar = (
    <section
      aria-label="Kontrol playback"
      className="space-y-2 rounded-lg border border-slate-800 bg-slate-900 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-slate-100">
            {activeMedia?.title ?? "Belum ada media aktif"}
          </p>
          <p className="tabular-nums text-[11px] text-slate-400">
            {formatTime(currentPos)}
            {duration > 0 ? ` / ${formatTime(duration)}` : ""} | rev{" "}
            {playback?.revision ?? 0}
          </p>
        </div>
        <button
          type="button"
          onClick={handleToggleMpv}
          disabled={!binaries?.mpv.available && !mpv.connected}
          className={`min-h-8 shrink-0 rounded border px-2.5 text-xs font-medium ${
            mpv.connected
              ? "border-emerald-700 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-900/60"
              : "border-slate-700 bg-slate-950 text-slate-200 hover:bg-slate-800 disabled:text-slate-400"
          }`}
        >
          {mpv.connected ? "Tutup mpv" : "Buka mpv"}
        </button>
      </div>

      {duration > 0 && (
        <div className="flex items-center gap-2">
          <label htmlFor="playback-scrubber" className="sr-only">
            Posisi playback
          </label>
          <input
            id="playback-scrubber"
            type="range"
            min={0}
            max={Math.ceil(duration)}
            value={Math.min(Math.ceil(duration), Math.floor(currentPos))}
            disabled={!canControl}
            onChange={(e) => handleSeek(Number(e.target.value))}
            className="h-1.5 w-full accent-amber-500 disabled:opacity-50"
          />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!canControl}
            onClick={() => handleSeek(currentPos - 10)}
            aria-label="Mundur 10 detik"
            className="flex h-9 w-9 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!canControl}
            onClick={handlePlayPause}
            aria-label={playback?.isPlaying ? "Pause playback" : "Play playback"}
            className="flex h-9 min-w-20 items-center justify-center gap-1.5 rounded-md bg-amber-500 px-3 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:bg-slate-700 disabled:text-slate-400"
          >
            {playback?.isPlaying ? (
              <>
                <Pause className="h-4 w-4" aria-hidden="true" />
                Pause
              </>
            ) : (
              <>
                <Play className="h-4 w-4" aria-hidden="true" />
                Play
              </>
            )}
          </button>
          <button
            type="button"
            disabled={!canControl}
            onClick={() => handleSeek(currentPos + 10)}
            aria-label="Maju 10 detik"
            className="flex h-9 w-9 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
          >
            <RotateCw className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void meshManager.toggleMic()}
            aria-label={localMicOn ? "Matikan mikrofon" : "Nyalakan mikrofon"}
            aria-pressed={localMicOn}
            className={`flex h-9 w-9 items-center justify-center rounded-md border ${
              localMicOn
                ? "border-emerald-600 bg-emerald-950/60 text-emerald-300"
                : "border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800"
            }`}
          >
            {localMicOn ? (
              <Mic className="h-4 w-4" aria-hidden="true" />
            ) : (
              <MicOff className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => void meshManager.toggleCamera()}
            aria-label={localCamOn ? "Matikan kamera" : "Nyalakan kamera"}
            aria-pressed={localCamOn}
            className={`flex h-9 w-9 items-center justify-center rounded-md border ${
              localCamOn
                ? "border-emerald-600 bg-emerald-950/60 text-emerald-300"
                : "border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800"
            }`}
          >
            {localCamOn ? (
              <Video className="h-4 w-4" aria-hidden="true" />
            ) : (
              <VideoOff className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => void meshManager.toggleScreenShare()}
            aria-label={
              localScreenOn ? "Hentikan screen-share" : "Mulai screen-share"
            }
            aria-pressed={localScreenOn}
            className={`flex h-9 items-center gap-1.5 rounded-md border px-2.5 text-xs ${
              localScreenOn
                ? "border-amber-500 bg-amber-950/60 text-amber-300"
                : "border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800"
            }`}
          >
            <MonitorUp className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Share</span>
          </button>
        </div>
      </div>

      <div className="flex gap-2 border-t border-slate-800 pt-2">
        <button
          type="button"
          onClick={handleOpenLocalFile}
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-200 hover:bg-slate-800"
        >
          <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
          File Lokal
        </button>
        <form onSubmit={handleLoadUrl} className="flex min-w-0 flex-1 gap-1.5">
          <label htmlFor="load-url-input" className="sr-only">
            Muat URL media
          </label>
          <input
            id="load-url-input"
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Muat URL (direct / yt-dlp)"
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-base text-slate-100 placeholder:text-slate-400 sm:text-xs"
          />
          <button
            type="submit"
            disabled={!urlInput.trim()}
            aria-label="Muat URL"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
          >
            <Link2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      </div>
    </section>
  );

  const telemetryStrip = (
    <section
      aria-label="Telemetri sinkronisasi"
      className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
    >
      <div className="grid min-w-0 flex-1 grid-cols-3 gap-2 text-[11px]">
        <div>
          <span className="block text-slate-400">RTT</span>
          <span className="tabular-nums font-medium text-slate-100">
            {telemetry?.rttMs !== undefined ? `${telemetry.rttMs} ms` : "--"}
          </span>
        </div>
        <div>
          <span className="block text-slate-400">Offset</span>
          <span className="tabular-nums font-medium text-slate-100">
            {telemetry ? `${telemetry.clockOffsetMs} ms` : "--"}
          </span>
        </div>
        <div>
          <span className="block text-slate-400">Drift</span>
          <span className="tabular-nums font-medium text-slate-100">
            {telemetry
              ? `${telemetry.driftSecs >= 0 ? "+" : ""}${telemetry.driftSecs.toFixed(2)}s`
              : "--"}
          </span>
        </div>
      </div>
      <DriftSparkline values={driftHistory} className="shrink-0" />
    </section>
  );

  return (
    <div className="flex h-full flex-col gap-2.5 bg-slate-950 p-3 text-slate-100">
      <header className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="tabular-nums text-sm font-semibold tracking-wider text-amber-400">
            {roomCode}
          </span>
          <button
            type="button"
            onClick={handleCopyCode}
            aria-label="Salin kode room"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            {copiedCode ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={handleToggleHostOnly}
            disabled={!isHost}
            aria-label={
              hostOnlyControl
                ? "Mode Host-only aktif"
                : "Mode demokratis aktif"
            }
            title={
              isHost
                ? "Ubah mode kontrol room"
                : "Hanya Host yang bisa mengubah mode kontrol"
            }
            className={`inline-flex h-8 items-center gap-1 rounded border px-2 text-[11px] font-medium disabled:opacity-60 ${
              hostOnlyControl
                ? "border-amber-600 bg-amber-950/50 text-amber-300"
                : "border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800"
            }`}
          >
            {hostOnlyControl ? (
              <Lock className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Unlock className="h-3 w-3" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">
              {hostOnlyControl ? "Host" : "Semua"}
            </span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {viewMode === "compact" && (
            <button
              type="button"
              onClick={handleTogglePin}
              aria-label={alwaysOnTop ? "Lepas always-on-top" : "Sematkan always-on-top"}
              aria-pressed={alwaysOnTop}
              className={`flex h-8 w-8 items-center justify-center rounded ${
                alwaysOnTop
                  ? "bg-amber-500/20 text-amber-400"
                  : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              }`}
            >
              {alwaysOnTop ? (
                <Pin className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleMode}
            aria-label={
              viewMode === "compact"
                ? "Pindah ke mode Expanded Grid"
                : "Pindah ke mode Compact Sidebar"
            }
            className="flex h-8 w-8 items-center justify-center rounded text-slate-300 hover:bg-slate-800 hover:text-slate-100"
          >
            {viewMode === "compact" ? (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Buka pengaturan"
            className="flex h-8 w-8 items-center justify-center rounded text-slate-300 hover:bg-slate-800 hover:text-slate-100"
          >
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleLeave}
            aria-label="Keluar dari room"
            className="flex h-8 w-8 items-center justify-center rounded text-slate-300 hover:bg-rose-950 hover:text-rose-300"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </header>

      {(lastError || mediaWarning) && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-amber-800 bg-amber-950/50 px-3 py-2 text-xs text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">
            {lastError ?? mediaWarning}
          </span>
        </div>
      )}

      {viewMode === "compact" ? (
        <main className="flex min-h-0 flex-1 flex-col gap-2.5">
          {telemetryStrip}
          {transportBar}
          {tabPanel}
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 flex-col gap-2.5 lg:grid lg:grid-cols-[1fr_340px]">
          <div className="flex min-h-0 flex-col gap-2.5">
            <section
              aria-label="Grid video dan screen-share P2P"
              className="flex min-h-0 flex-1 flex-col justify-center rounded-lg border border-slate-800 bg-slate-900 p-3"
            >
              {hasAnyVideoStream ? (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {localScreenStream && (
                    <VideoTile
                      stream={localScreenStream}
                      label="Layar Kamu"
                      muted
                      badge="Screen-share"
                    />
                  )}
                  {localStream && localCamOn && (
                    <VideoTile
                      stream={localStream}
                      label="Kamera Kamu"
                      muted
                    />
                  )}
                  {Object.entries(remoteStreams).map(([peerId, stream]) => {
                    const peer = peers.find((p) => p.id === peerId);
                    return (
                      <VideoTile
                        key={peerId}
                        stream={stream}
                        label={peer?.nickname ?? peerId}
                        badge={peer?.screenSharing ? "Screen-share" : undefined}
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="mx-auto max-w-sm space-y-2 py-8 text-center">
                  <p className="text-sm font-medium text-slate-200">
                    Belum ada stream webcam atau screen-share aktif.
                  </p>
                  <p className="text-xs text-slate-400">
                    Video utama tetap berjalan di window mpv eksternal. Nyalakan kamera atau screen-share untuk fallback bila ada peserta tanpa file lokal.
                  </p>
                  <button
                    type="button"
                    onClick={() => void meshManager.toggleScreenShare()}
                    className="mt-2 inline-flex min-h-10 items-center gap-2 rounded-md bg-amber-500 px-4 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <MonitorUp className="h-4 w-4" aria-hidden="true" />
                    Mulai Screen-Share
                  </button>
                </div>
              )}
            </section>
            {telemetryStrip}
            {transportBar}
          </div>
          {tabPanel}
        </main>
      )}
    </div>
  );
}
