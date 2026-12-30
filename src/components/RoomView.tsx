import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Crown,
  FolderOpen,
  Link2,
  Loader2,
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
  Volume2,
  VolumeX,
  X,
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
  setMpvOntop,
  setWindowAlwaysOnTop,
} from "@/lib/tauri";
import { formatBytes, formatClock, formatTime } from "@/lib/utils";
import { meshManager } from "@/lib/webrtc";
import { useNobarStore } from "@/store/useNobarStore";
import type { PeerInfo } from "@/types/protocol";

type PanelTab = "peers" | "chat" | "queue";

function RemoteAudioPlayer({
  stream,
  volume,
  muted,
}: {
  stream: MediaStream;
  volume: number;
  muted: boolean;
}) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    el.volume = Math.max(0, Math.min(1, volume));
    el.muted = muted;
  }, [stream, volume, muted]);
  return <audio ref={ref} autoPlay playsInline className="hidden" />;
}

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
    <div className="relative aspect-video w-full overflow-hidden rounded-md bg-slate-950">
      <video
        ref={ref}
        autoPlay
        playsInline
        muted={muted}
        width={640}
        height={360}
        className="h-full w-full object-contain"
      />
      <div className="absolute right-2 bottom-2 left-2 flex items-center justify-between gap-2 rounded bg-slate-950/90 px-2.5 py-1 text-xs">
        <span className="truncate font-medium text-slate-100">{label}</span>
        {badge && <span className="shrink-0 text-amber-300">{badge}</span>}
      </div>
    </div>
  );
}

export function RoomView() {
  const {
    config,
    roomCode,
    roomPassword,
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
    reconnecting,
    reconnectStatus,
    p2pStatusByPeer,
    peerPingMs,
    typingByPeer,
    reactionsByPeer,
    remoteStreams,
    peerVolumes,
    peerMuted,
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
    clearMediaWarning,
    setMpv,
    setPeerVolume,
    togglePeerMuted,
    clearRoom,
  } = useNobarStore();

  const [activeTab, setActiveTab] = useState<PanelTab>("peers");
  const [unreadChat, setUnreadChat] = useState(0);
  const lastSeenChatLenRef = useRef(0);

  const [copiedInvite, setCopiedInvite] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [chatInput, setChatInput] = useState("");
  const [chatError, setChatError] = useState<string | null>(null);
  const [queueUrl, setQueueUrl] = useState("");
  const [queueTitle, setQueueTitle] = useState("");
  const [queueError, setQueueError] = useState<string | null>(null);
  const [expandedPeerId, setExpandedPeerId] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [reactionNote, setReactionNote] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [dragSeekSecs, setDragSeekSecs] = useState<number | null>(null);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const reactionTimerRef = useRef<number | null>(null);
  const leaveDialogRef = useRef<HTMLDialogElement | null>(null);
  const tabRefs = useRef<Record<PanelTab, HTMLButtonElement | null>>({
    peers: null,
    chat: null,
    queue: null,
  });

  const isHost = Boolean(yourPeerId && hostId === yourPeerId);
  const canControl = !hostOnlyControl || isHost;
  const activeMedia = playback?.media;
  const hasMedia = Boolean(activeMedia);
  const myPeer = peers.find((p) => p.id === yourPeerId);
  const needsLocalFileCopy =
    activeMedia?.kind === "local_file" &&
    Boolean(activeMedia.fileIdentity) &&
    myPeer?.mediaMatch !== "matched";

  const currentPos =
    dragSeekSecs !== null
      ? dragSeekSecs
      : mpv.connected
        ? mpv.timePos
        : playback?.positionSecs ?? 0;
  const duration = mpv.duration ?? activeMedia?.fileIdentity?.durationSecs ?? 0;

  const hasAnyVideoStream =
    Boolean(localScreenStream) ||
    Boolean(localStream && localCamOn) ||
    Object.values(remoteStreams).some((s) => s.getVideoTracks().length > 0);
  const audioOnlyRemotePeers = peers.filter(
    (p) =>
      p.id !== yourPeerId &&
      p.micEnabled &&
      !(remoteStreams[p.id]?.getVideoTracks().length > 0),
  );

  // Track unread chat messages when user is on another tab
  useEffect(() => {
    if (activeTab === "chat") {
      lastSeenChatLenRef.current = chat.length;
      setUnreadChat(0);
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    } else if (chat.length > lastSeenChatLenRef.current) {
      setUnreadChat(chat.length - lastSeenChatLenRef.current);
    }
  }, [chat.length, activeTab]);

  // Leave room confirmation dialog lifecycle
  useEffect(() => {
    const dlg = leaveDialogRef.current;
    if (!dlg) return;
    if (confirmLeaveOpen && !dlg.open) {
      dlg.showModal();
    } else if (!confirmLeaveOpen && dlg.open) {
      dlg.close();
    }
  }, [confirmLeaveOpen]);

  // Keyboard shortcuts (Space = play/pause, M = mute mic) outside form inputs
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (e.code === "Space" && hasMedia && canControl && playback) {
        e.preventDefault();
        void sendClientMessage({
          type: "playback_command",
          expectedRevision: playback.revision,
          command: playback.isPlaying
            ? { action: "pause", positionSecs: mpv.connected ? mpv.timePos : playback.positionSecs }
            : { action: "play", positionSecs: mpv.connected ? mpv.timePos : playback.positionSecs },
        });
      } else if (e.key.toLowerCase() === "m" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        void meshManager.toggleMic();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasMedia, canControl, playback, mpv.connected, mpv.timePos]);

  const handleCopyInvite = async () => {
    if (!roomCode) return;
    const params = new URLSearchParams({ code: roomCode });
    if (roomPassword) params.set("password", roomPassword);
    if (config.signalingUrl && !config.signalingUrl.includes("127.0.0.1")) {
      params.set("server", config.signalingUrl);
    }
    const lines = [
      `Join my Nobar watch party!`,
      `Room code: ${roomCode}`,
      ...(roomPassword ? [`Password: ${roomPassword}`] : []),
      ...(config.signalingUrl && !config.signalingUrl.includes("127.0.0.1")
        ? [`Server: ${config.signalingUrl}`]
        : []),
      `Link: nobar://join?${params.toString()}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      setError("Could not copy the invite to your clipboard.");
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

  const handleToggleVideoOntop = async () => {
    try {
      const snap = await setMpvOntop(!mpv.ontop);
      setMpv(snap);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirmLeave = async () => {
    setConfirmLeaveOpen(false);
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
    if (!canControl || !playback || !hasMedia) return;
    await sendClientMessage({
      type: "playback_command",
      expectedRevision: playback.revision,
      command: playback.isPlaying
        ? { action: "pause", positionSecs: mpv.connected ? mpv.timePos : playback.positionSecs }
        : { action: "play", positionSecs: mpv.connected ? mpv.timePos : playback.positionSecs },
    });
  };

  const commitSeek = async (targetSecs: number) => {
    setDragSeekSecs(null);
    if (!canControl || !playback || !hasMedia) return;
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
    setBusyAction("Opening your video file...");
    try {
      await loadLocalMedia(file, canControl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleLoadUrl = async (e: FormEvent) => {
    e.preventDefault();
    setUrlError(null);
    setError(null);
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    if (!(trimmed.startsWith("http://") || trimmed.startsWith("https://"))) {
      setUrlError("Please enter a link starting with http:// or https://.");
      return;
    }
    setBusyAction("Loading video link...");
    try {
      await loadUrlMedia(trimmed, undefined, canControl);
      setUrlInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleMpv = async () => {
    setError(null);
    setBusyAction(mpv.connected ? "Closing video window..." : "Opening video window...");
    try {
      if (mpv.connected) {
        await closeMpv();
      } else {
        await launchMpv();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickStatus = async (label: string) => {
    const sentP2p = meshManager.broadcastEphemeral({
      type: "reaction",
      code: label,
    });
    if (sentP2p === 0) {
      // Fallback to room chat so quick status buttons never silently fail
      try {
        await sendClientMessage({ type: "send_chat", text: `[Status] ${label}` });
        setReactionNote(`Shared "${label}" in chat.`);
      } catch {
        setReactionNote("Could not share status right now.");
      }
    } else {
      setReactionNote(`Sent "${label}".`);
    }
    if (reactionTimerRef.current !== null) {
      window.clearTimeout(reactionTimerRef.current);
    }
    reactionTimerRef.current = window.setTimeout(() => setReactionNote(null), 2500);
  };

  const handleSendChat = async (e: FormEvent) => {
    e.preventDefault();
    setChatError(null);
    const trimmed = chatInput.trim();
    if (!trimmed) {
      setChatError("Please type a message first.");
      return;
    }
    if (trimmed.length > 1000) {
      setChatError("Messages can be up to 1,000 characters.");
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
    if (chatError) setChatError(null);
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
    setQueueError(null);
    const url = queueUrl.trim();
    if (!url) {
      setQueueError("Paste a video link first.");
      return;
    }
    if (!(url.startsWith("http://") || url.startsWith("https://"))) {
      setQueueError("Links must start with http:// or https://.");
      return;
    }
    try {
      await sendClientMessage({
        type: "queue_add",
        title: queueTitle.trim() || url,
        kind: "url",
        url,
      });
      setQueueUrl("");
      setQueueTitle("");
    } catch (err) {
      setQueueError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleQueueMove = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= queue.length) return;
    const ids = queue.map((q) => q.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    await sendClientMessage({ type: "queue_reorder", orderedIds: ids });
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const order: PanelTab[] = ["peers", "chat", "queue"];
    const idx = order.indexOf(activeTab);
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % order.length;
    if (e.key === "ArrowLeft") nextIdx = (idx - 1 + order.length) % order.length;
    if (e.key === "Home") nextIdx = 0;
    if (e.key === "End") nextIdx = order.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const nextTab = order[nextIdx];
      setActiveTab(nextTab);
      tabRefs.current[nextTab]?.focus();
    }
  };

  const dismissAlert = () => {
    if (lastError) {
      setError(null);
    } else if (mediaWarning) {
      clearMediaWarning();
    } else if (mpv.lastError) {
      setMpv({ ...mpv, lastError: undefined });
    }
  };

  const syncStatusLabel = (() => {
    if (reconnecting) return { text: "Reconnecting...", tone: "text-amber-300" };
    if (!hasMedia) return { text: "Waiting for a video", tone: "text-slate-300" };
    if (!mpv.connected) return { text: "Video window closed", tone: "text-amber-300" };
    if (mpv.buffering) return { text: "Buffering...", tone: "text-amber-300" };
    if (!playback?.isPlaying) return { text: "Paused together", tone: "text-slate-200" };
    const absDrift = Math.abs(telemetry?.driftSecs ?? 0);
    if (absDrift > 2.0) return { text: "Resyncing...", tone: "text-amber-300" };
    if (absDrift >= 0.3) return { text: "Catching up...", tone: "text-amber-300" };
    return { text: "In sync", tone: "text-emerald-400" };
  })();

  const typingNames = peers
    .filter((p) => p.id !== yourPeerId && typingByPeer[p.id])
    .map((p) => p.nickname);

  const activeAlert = lastError ?? mediaWarning ?? mpv.lastError ?? null;

  const renderPeerRow = (peer: PeerInfo) => {
    const isMe = peer.id === yourPeerId;
    const p2p = p2pStatusByPeer[peer.id];
    const ping = peerPingMs[peer.id] ?? peer.rttMs;
    const reaction = reactionsByPeer[peer.id];
    const freshReaction =
      reaction && Date.now() - reaction.atMs < 4500 ? reaction.code : null;
    const isExpanded = expandedPeerId === peer.id;
    const vol = peerVolumes[peer.id] ?? 1;
    const isMuted = Boolean(peerMuted[peer.id]);

    const voiceLabel =
      p2p === "connected"
        ? { text: "Voice connected", tone: "text-emerald-400" }
        : p2p === "reconnecting"
          ? { text: "Voice reconnecting...", tone: "text-amber-300" }
          : p2p === "failed"
            ? { text: "Voice couldn't connect", tone: "text-rose-300" }
            : p2p === "connecting"
              ? { text: "Connecting voice...", tone: "text-slate-300" }
              : null;

    const playerLabel = peer.buffering
      ? { text: "Buffering", tone: "text-amber-300" }
      : peer.playerStatus === "ready"
        ? { text: "Player ready", tone: "text-emerald-400" }
        : { text: "No video open", tone: "text-slate-400" };

    return (
      <li key={peer.id} className="py-2.5 first:pt-0 last:pb-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {peer.isHost && (
              <Crown
                className="h-4 w-4 shrink-0 text-amber-400"
                aria-label="Room host"
              />
            )}
            <span className="truncate text-sm font-medium text-slate-100">
              {peer.nickname}
              {isMe ? " (You)" : ""}
            </span>
            {freshReaction && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-xs font-medium text-amber-200">
                {freshReaction}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-slate-400">
            {peer.micEnabled ? (
              <Mic className="h-4 w-4 text-emerald-400" aria-label="Mic on" />
            ) : (
              <MicOff className="h-4 w-4" aria-label="Mic off" />
            )}
            {peer.camEnabled ? (
              <Video className="h-4 w-4 text-emerald-400" aria-label="Camera on" />
            ) : (
              <VideoOff className="h-4 w-4" aria-label="Camera off" />
            )}
            {peer.screenSharing && (
              <MonitorUp className="h-4 w-4 text-amber-300" aria-label="Sharing screen" />
            )}
          </div>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
          <span className={playerLabel.tone}>{playerLabel.text}</span>
          {showDiagnostics && ping !== undefined && (
            <span className="tabular-nums text-slate-400">{ping} ms</span>
          )}
          {!isMe && voiceLabel && (
            <span className={voiceLabel.tone}>{voiceLabel.text}</span>
          )}
          {peer.mediaMatch === "matched" && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Same file
            </span>
          )}
          {peer.mediaMatch === "mismatch" && (
            <button
              type="button"
              onClick={() => setExpandedPeerId(isExpanded ? null : peer.id)}
              className="inline-flex items-center gap-1 text-rose-300 underline underline-offset-2 hover:text-rose-200"
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              Different file
            </button>
          )}
        </div>

        {!isMe && remoteStreams[peer.id] && (
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => togglePeerMuted(peer.id)}
              aria-label={
                isMuted ? `Unmute ${peer.nickname}` : `Mute ${peer.nickname}`
              }
              aria-pressed={isMuted}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-slate-500 text-slate-200 hover:bg-slate-800"
            >
              {isMuted ? (
                <VolumeX className="h-3.5 w-3.5 text-rose-300" aria-hidden="true" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            <label htmlFor={`vol-${peer.id}`} className="sr-only">
              Volume for {peer.nickname}
            </label>
            <input
              id={`vol-${peer.id}`}
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={isMuted ? 0 : vol}
              onChange={(e) => setPeerVolume(peer.id, Number(e.target.value))}
              className="h-1.5 w-full accent-amber-500"
            />
            <span className="w-9 shrink-0 text-right tabular-nums text-xs text-slate-300">
              {Math.round((isMuted ? 0 : vol) * 100)}%
            </span>
          </div>
        )}

        {isExpanded && peer.fileIdentity && (
          <div className="mt-2 space-y-1 rounded-md bg-rose-950/60 p-2.5 text-xs text-rose-100">
            <p className="font-medium">
              Different video file than the host. Playback may drift out of sync. Ask the host to share their screen, or pick the exact same file.
            </p>
            <p className="truncate text-rose-200">
              Their file: {peer.fileIdentity.fileName} ({formatBytes(peer.fileIdentity.fileSize)})
            </p>
            {activeMedia?.fileIdentity && (
              <p className="truncate text-slate-300">
                Room file: {activeMedia.fileIdentity.fileName} ({formatBytes(activeMedia.fileIdentity.fileSize)})
              </p>
            )}
          </div>
        )}
      </li>
    );
  };

  const tabPanel = (
    <div className="flex min-h-0 flex-1 flex-col rounded-lg bg-slate-900">
      <div
        role="tablist"
        aria-label="Room panel"
        onKeyDown={handleTabKeyDown}
        className="grid grid-cols-3 border-b border-slate-800"
      >
        {(
          [
            { id: "peers", label: `People (${peers.length})`, icon: Users },
            {
              id: "chat",
              label: unreadChat > 0 ? `Chat (${unreadChat})` : "Chat",
              icon: MessageSquare,
            },
            { id: "queue", label: `Up Next (${queue.length})`, icon: Tv },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            ref={(el) => {
              tabRefs.current[id] = el;
            }}
            id={`room-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            aria-controls={`room-tabpanel-${id}`}
            tabIndex={activeTab === id ? 0 : -1}
            onClick={() => setActiveTab(id)}
            className={`flex min-h-11 items-center justify-center gap-1.5 border-b-2 px-2 text-xs font-medium transition-colors ${
              activeTab === id
                ? "border-amber-500 text-slate-100"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {activeTab === "peers" && (
        <div
          id="room-tabpanel-peers"
          role="tabpanel"
          aria-labelledby="room-tab-peers"
          className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3"
        >
          {peers.length <= 1 ? (
            <p className="text-xs text-slate-300">
              You are the only one here so far. Click{" "}
              <strong className="font-semibold text-slate-100">Invite</strong>{" "}
              at the top to bring friends into room {roomCode}.
            </p>
          ) : null}

          <ul className="divide-y divide-slate-800">{peers.map(renderPeerRow)}</ul>

          <div className="border-t border-slate-800 pt-3">
            <p className="mb-2 text-xs font-medium text-slate-300">
              Quick status
            </p>
            <div className="flex flex-wrap gap-1.5">
              {["Ready", "Hold on", "Audio low", "Nice"].map((label) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => void handleQuickStatus(label)}
                  className="min-h-9 rounded-md border border-slate-500 bg-slate-950 px-3 text-xs font-medium text-slate-100 hover:border-amber-400 hover:text-amber-200"
                >
                  {label}
                </button>
              ))}
            </div>
            {reactionNote && (
              <p role="status" className="mt-1.5 text-xs text-emerald-400">
                {reactionNote}
              </p>
            )}
          </div>
        </div>
      )}

      {activeTab === "chat" && (
        <div
          id="room-tabpanel-chat"
          role="tabpanel"
          aria-labelledby="room-tab-chat"
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
            {chat.length === 0 ? (
              <p className="text-xs text-slate-400">
                Say hi to your friends. Messages sent here stay visible for this session.
              </p>
            ) : (
              chat.map((msg) =>
                msg.kind === "system" ? (
                  <p
                    key={msg.id}
                    className="rounded bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-300"
                  >
                    {msg.text}
                  </p>
                ) : (
                  <div key={msg.id} className="space-y-0.5 text-sm">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-100">
                        {msg.senderNickname ?? "Guest"}
                      </span>
                      <span className="tabular-nums text-xs text-slate-400">
                        {formatClock(msg.serverTimeMs)}
                      </span>
                    </div>
                    <p className="break-words text-xs text-slate-200">{msg.text}</p>
                  </div>
                ),
              )
            )}
            <div ref={chatEndRef} />
          </div>

          {typingNames.length > 0 && (
            <p className="px-3 pb-1 text-xs text-slate-400">
              {typingNames.join(", ")} {typingNames.length === 1 ? "is" : "are"} typing...
            </p>
          )}
          {chatError && (
            <p role="alert" className="px-3 pb-1 text-xs text-rose-300">
              {chatError}
            </p>
          )}

          <form
            onSubmit={handleSendChat}
            className="flex gap-2 border-t border-slate-800 p-2.5"
          >
            <label htmlFor="chat-message-input" className="sr-only">
              Chat message
            </label>
            <input
              id="chat-message-input"
              type="text"
              value={chatInput}
              onChange={(e) => handleChatChange(e.target.value)}
              placeholder="Write a message..."
              maxLength={1000}
              className="min-h-10 min-w-0 flex-1 rounded-md border border-slate-500 bg-slate-950 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 sm:text-xs"
            />
            <button
              type="submit"
              aria-label="Send message"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      )}

      {activeTab === "queue" && (
        <div
          id="room-tabpanel-queue"
          role="tabpanel"
          aria-labelledby="room-tab-queue"
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {queue.length === 0 ? (
              <p className="text-xs text-slate-400">
                Up next is empty. Add a web video link below to line it up for the room.
              </p>
            ) : (
              <ul className="divide-y divide-slate-800">
                {queue.map((item, idx) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-slate-100">
                        {item.title}
                      </p>
                      <p className="truncate text-xs text-slate-400">
                        {item.kind === "url" ? item.url : "Local video file"}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={!canControl || idx === 0}
                        onClick={() => handleQueueMove(idx, -1)}
                        aria-label={`Move ${item.title} up`}
                        className="flex h-9 w-9 items-center justify-center rounded border border-slate-500 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                      >
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={!canControl || idx === queue.length - 1}
                        onClick={() => handleQueueMove(idx, 1)}
                        aria-label={`Move ${item.title} down`}
                        className="flex h-9 w-9 items-center justify-center rounded border border-slate-500 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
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
                        aria-label={`Play ${item.title}`}
                        className="flex h-9 w-9 items-center justify-center rounded border border-slate-500 text-amber-300 hover:bg-slate-800 disabled:opacity-40"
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
                        aria-label={`Remove ${item.title}`}
                        className="flex h-9 w-9 items-center justify-center rounded border border-slate-500 text-slate-200 hover:bg-slate-800 hover:text-rose-300 disabled:opacity-40"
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
            noValidate
            className="space-y-2 border-t border-slate-800 p-2.5"
          >
            <p className="text-xs font-medium text-slate-300">
              Add a web video link
            </p>
            <label htmlFor="queue-title-input" className="sr-only">
              Video title (optional)
            </label>
            <input
              id="queue-title-input"
              type="text"
              value={queueTitle}
              onChange={(e) => setQueueTitle(e.target.value)}
              placeholder="Title (optional)"
              disabled={!canControl}
              className="min-h-9 w-full rounded border border-slate-500 bg-slate-950 px-2.5 py-1.5 text-base text-slate-100 placeholder:text-slate-400 disabled:opacity-50 sm:text-xs"
            />
            <div className="flex gap-2">
              <label htmlFor="queue-url-input" className="sr-only">
                Video link URL
              </label>
              <input
                id="queue-url-input"
                type="url"
                value={queueUrl}
                onChange={(e) => {
                  setQueueUrl(e.target.value);
                  if (queueError) setQueueError(null);
                }}
                placeholder="https://... (YouTube or direct link)"
                disabled={!canControl}
                className="min-h-10 min-w-0 flex-1 rounded border border-slate-500 bg-slate-950 px-2.5 py-1.5 text-base text-slate-100 placeholder:text-slate-400 disabled:opacity-50 sm:text-xs"
              />
              <button
                type="submit"
                disabled={!canControl}
                aria-label="Add link to Up Next"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:bg-slate-700 disabled:text-slate-300"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {queueError && (
              <p role="alert" className="text-xs text-rose-300">
                {queueError}
              </p>
            )}
          </form>
        </div>
      )}
    </div>
  );

  const syncSummaryStrip = (
    <section
      aria-label="Sync status"
      className="rounded-lg bg-slate-900 px-3 py-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <span className={`text-xs font-semibold ${syncStatusLabel.tone}`}>
            {syncStatusLabel.text}
          </span>
          {mpv.connected && (
            <span className="ml-2 text-xs text-slate-400">
              Playing in separate window
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setShowDiagnostics((v) => !v)}
          aria-expanded={showDiagnostics}
          className="inline-flex min-h-8 shrink-0 items-center gap-1 text-xs text-slate-300 hover:text-slate-100"
        >
          <span>Diagnostics</span>
          {showDiagnostics ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      {showDiagnostics && (
        <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-slate-800 pt-2.5">
          <div className="grid min-w-0 flex-1 grid-cols-3 gap-2 text-xs">
            <div>
              <span className="block text-slate-400">Ping</span>
              <span className="tabular-nums font-medium text-slate-100">
                {telemetry?.rttMs !== undefined ? `${telemetry.rttMs} ms` : "--"}
              </span>
            </div>
            <div>
              <span className="block text-slate-400">Clock diff</span>
              <span className="tabular-nums font-medium text-slate-100">
                {telemetry ? `${telemetry.clockOffsetMs} ms` : "--"}
              </span>
            </div>
            <div>
              <span className="block text-slate-400">Timing diff</span>
              <span className="tabular-nums font-medium text-slate-100">
                {telemetry
                  ? `${telemetry.driftSecs >= 0 ? "+" : ""}${telemetry.driftSecs.toFixed(2)}s`
                  : "--"}
              </span>
            </div>
          </div>
          <DriftSparkline values={driftHistory} className="shrink-0" />
        </div>
      )}
    </section>
  );

  const transportBar = (
    <section
      aria-label="Playback controls"
      className="space-y-2.5 rounded-lg bg-slate-900 p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-slate-100">
            {activeMedia?.title ?? "No video selected yet"}
          </p>
          <p className="tabular-nums text-xs text-slate-400">
            {formatTime(currentPos)}
            {duration > 0 ? ` / ${formatTime(duration)}` : ""}
            {busyAction ? ` · ${busyAction}` : ""}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {mpv.connected && (
            <button
              type="button"
              onClick={handleToggleVideoOntop}
              aria-label={
                mpv.ontop ? "Unpin video window" : "Keep video window on top"
              }
              aria-pressed={Boolean(mpv.ontop)}
              className={`flex h-9 w-9 items-center justify-center rounded-md border ${
                mpv.ontop
                  ? "border-amber-400 bg-amber-950/60 text-amber-200"
                  : "border-slate-500 bg-slate-950 text-slate-200 hover:bg-slate-800"
              }`}
            >
              {mpv.ontop ? (
                <Pin className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PinOff className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          {!binaries?.mpv.available && !mpv.connected ? (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="min-h-9 rounded-md border border-amber-400 bg-amber-950/60 px-3 text-xs font-medium text-amber-200 hover:bg-amber-900/60"
            >
              Set up player
            </button>
          ) : (
            <button
              type="button"
              onClick={handleToggleMpv}
              disabled={Boolean(busyAction)}
              className={`min-h-9 rounded-md border px-2.5 text-xs font-medium ${
                mpv.connected
                  ? "border-emerald-500 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-900/60"
                  : "border-slate-500 bg-slate-950 text-slate-100 hover:bg-slate-800"
              }`}
            >
              {mpv.connected ? "Close video" : "Open video"}
            </button>
          )}
        </div>
      </div>

      {needsLocalFileCopy && activeMedia?.fileIdentity && (
        <div className="flex flex-col gap-2 rounded-md bg-amber-950/60 p-2.5 text-xs text-amber-100">
          <p>
            The host chose <strong className="font-semibold">{activeMedia.fileIdentity.fileName}</strong>{" "}
            ({formatBytes(activeMedia.fileIdentity.fileSize)}). Pick your copy of this file so you stay in sync.
          </p>
          <button
            type="button"
            onClick={handleOpenLocalFile}
            className="inline-flex min-h-9 w-fit items-center gap-1.5 rounded-md bg-amber-500 px-3 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            Choose My Copy
          </button>
        </div>
      )}

      {!canControl && (
        <p className="text-xs text-amber-300">
          Only the host can control playback right now.
        </p>
      )}

      {duration > 0 && hasMedia && (
        <div className="flex items-center gap-2">
          <label htmlFor="playback-scrubber" className="sr-only">
            Video timeline position
          </label>
          <input
            id="playback-scrubber"
            type="range"
            min={0}
            max={Math.ceil(duration)}
            value={Math.min(Math.ceil(duration), Math.floor(currentPos))}
            disabled={!canControl}
            onChange={(e) => setDragSeekSecs(Number(e.target.value))}
            onPointerUp={(e) =>
              void commitSeek(Number((e.target as HTMLInputElement).value))
            }
            onKeyUp={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                void commitSeek(Number((e.target as HTMLInputElement).value));
              }
            }}
            onBlur={(e) => {
              if (dragSeekSecs !== null) {
                void commitSeek(Number(e.target.value));
              }
            }}
            className="h-2 w-full accent-amber-500 disabled:opacity-50"
          />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!canControl || !hasMedia}
            onClick={() => void commitSeek(currentPos - 10)}
            aria-label="Jump back 10 seconds"
            className="flex h-10 w-10 items-center justify-center rounded-md border border-slate-500 bg-slate-950 text-slate-100 hover:bg-slate-800 disabled:opacity-40"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!canControl || !hasMedia}
            onClick={handlePlayPause}
            aria-label={playback?.isPlaying ? "Pause video" : "Play video"}
            className="flex h-10 min-w-24 items-center justify-center gap-1.5 rounded-md bg-amber-500 px-3 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:bg-slate-700 disabled:text-slate-300"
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
            disabled={!canControl || !hasMedia}
            onClick={() => void commitSeek(currentPos + 10)}
            aria-label="Jump forward 10 seconds"
            className="flex h-10 w-10 items-center justify-center rounded-md border border-slate-500 bg-slate-950 text-slate-100 hover:bg-slate-800 disabled:opacity-40"
          >
            <RotateCw className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void meshManager.toggleMic()}
            aria-label={localMicOn ? "Mute microphone" : "Unmute microphone"}
            aria-pressed={localMicOn}
            className={`flex h-10 w-10 items-center justify-center rounded-md border ${
              localMicOn
                ? "border-emerald-500 bg-emerald-950/60 text-emerald-200"
                : "border-slate-500 bg-slate-950 text-slate-200 hover:bg-slate-800"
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
            aria-label={localCamOn ? "Turn off camera" : "Turn on camera"}
            aria-pressed={localCamOn}
            className={`flex h-10 w-10 items-center justify-center rounded-md border ${
              localCamOn
                ? "border-emerald-500 bg-emerald-950/60 text-emerald-200"
                : "border-slate-500 bg-slate-950 text-slate-200 hover:bg-slate-800"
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
              localScreenOn ? "Stop sharing screen" : "Share your screen"
            }
            aria-pressed={localScreenOn}
            className={`flex h-10 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium ${
              localScreenOn
                ? "border-amber-400 bg-amber-950/60 text-amber-200"
                : "border-slate-500 bg-slate-950 text-slate-100 hover:bg-slate-800"
            }`}
          >
            <MonitorUp className="h-4 w-4" aria-hidden="true" />
            <span>{localScreenOn ? "Stop" : "Share"}</span>
          </button>
        </div>
      </div>

      <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleOpenLocalFile}
            disabled={Boolean(busyAction)}
            className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-md border border-slate-500 bg-slate-950 px-3 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50"
          >
            {busyAction ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
            )}
            Open File
          </button>
          <form onSubmit={handleLoadUrl} noValidate className="flex min-w-0 flex-1 gap-1.5">
            <label htmlFor="load-url-input" className="sr-only">
              Paste a video link
            </label>
            <input
              id="load-url-input"
              type="url"
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (urlError) setUrlError(null);
              }}
              placeholder="Paste a video link..."
              className="min-h-10 min-w-0 flex-1 rounded-md border border-slate-500 bg-slate-950 px-2.5 py-1.5 text-base text-slate-100 placeholder:text-slate-400 sm:text-xs"
            />
            <button
              type="submit"
              disabled={!urlInput.trim() || Boolean(busyAction)}
              aria-label="Load video link"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-500 bg-slate-950 text-slate-100 hover:bg-slate-800 disabled:opacity-40"
            >
              <Link2 className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        </div>
        {urlError && (
          <p role="alert" className="text-xs text-rose-300">
            {urlError}
          </p>
        )}
      </div>
    </section>
  );

  return (
    <div className="flex h-full flex-col gap-2.5 bg-slate-950 p-3 text-slate-100">
      {/* Always-mounted audio elements so voice works in both Compact and Expanded modes */}
      <div className="sr-only" aria-hidden="true">
        {Object.entries(remoteStreams).map(([peerId, stream]) => (
          <RemoteAudioPlayer
            key={peerId}
            stream={stream}
            volume={peerVolumes[peerId] ?? 1}
            muted={Boolean(peerMuted[peerId])}
          />
        ))}
      </div>

      <header className="flex items-center justify-between gap-2 rounded-lg bg-slate-900 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="tabular-nums text-sm font-semibold tracking-wider text-amber-400">
            <span className="sr-only">Room </span>
            {roomCode}
          </h1>
          <button
            type="button"
            onClick={handleCopyInvite}
            aria-label="Copy room invite"
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-slate-500 bg-slate-950 px-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800"
          >
            {copiedInvite ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Invite
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleToggleHostOnly}
            disabled={!isHost}
            aria-label={
              hostOnlyControl
                ? "Only the host can control playback"
                : "Everyone can control playback"
            }
            title={
              isHost
                ? "Switch who can control playback"
                : "Only the host can change this"
            }
            className={`inline-flex h-9 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-medium disabled:opacity-60 ${
              hostOnlyControl
                ? "border-amber-400 bg-amber-950/60 text-amber-200"
                : "border-slate-500 bg-slate-950 text-slate-200 hover:bg-slate-800"
            }`}
          >
            {hostOnlyControl ? (
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{hostOnlyControl ? "Host" : "All"}</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {viewMode === "compact" && (
            <button
              type="button"
              onClick={handleTogglePin}
              aria-label={alwaysOnTop ? "Unpin companion window" : "Keep companion window on top"}
              aria-pressed={alwaysOnTop}
              className={`flex h-9 w-9 items-center justify-center rounded-md ${
                alwaysOnTop
                  ? "bg-amber-500/20 text-amber-300"
                  : "text-slate-300 hover:bg-slate-800 hover:text-slate-100"
              }`}
            >
              {alwaysOnTop ? (
                <Pin className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PinOff className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleMode}
            aria-label={
              viewMode === "compact"
                ? "Show video and call grid"
                : "Switch to compact panel"
            }
            className="flex h-9 w-9 items-center justify-center rounded-md text-slate-300 hover:bg-slate-800 hover:text-slate-100"
          >
            {viewMode === "compact" ? (
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Minimize2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Open settings"
            className="flex h-9 w-9 items-center justify-center rounded-md text-slate-300 hover:bg-slate-800 hover:text-slate-100"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setConfirmLeaveOpen(true)}
            aria-label="Leave room"
            className="flex h-9 w-9 items-center justify-center rounded-md text-slate-300 hover:bg-rose-950 hover:text-rose-200"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {reconnecting && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-amber-400 bg-amber-950/70 px-3 py-2 text-xs text-amber-100"
        >
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-300" aria-hidden="true" />
          <span>{reconnectStatus ?? "Connection lost. Reconnecting..."}</span>
        </div>
      )}

      {activeAlert && !reconnecting && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-amber-400 bg-amber-950/70 px-3 py-2 text-xs text-amber-100"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{activeAlert}</span>
          <button
            type="button"
            onClick={dismissAlert}
            aria-label="Dismiss message"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-amber-200 hover:bg-amber-900/70"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {viewMode === "compact" ? (
        <main className="flex min-h-0 flex-1 flex-col gap-2.5">
          {syncSummaryStrip}
          {transportBar}
          {tabPanel}
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 flex-col gap-2.5 lg:grid lg:grid-cols-[1fr_340px]">
          <div className="flex min-h-0 flex-col gap-2.5">
            <section
              aria-label="Cameras, voice, and screen share"
              className="flex min-h-0 flex-1 flex-col justify-center rounded-lg bg-slate-900 p-3"
            >
              {hasAnyVideoStream || audioOnlyRemotePeers.length > 0 ? (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {localScreenStream && (
                    <VideoTile
                      stream={localScreenStream}
                      label="Your screen"
                      muted
                      badge="Sharing"
                    />
                  )}
                  {localStream && localCamOn && (
                    <VideoTile
                      stream={localStream}
                      label="Your camera"
                      muted
                    />
                  )}
                  {Object.entries(remoteStreams)
                    .filter(([, stream]) => stream.getVideoTracks().length > 0)
                    .map(([peerId, stream]) => {
                      const peer = peers.find((p) => p.id === peerId);
                      return (
                        <VideoTile
                          key={peerId}
                          stream={stream}
                          label={peer?.nickname ?? "Guest"}
                          badge={peer?.screenSharing ? "Sharing" : undefined}
                        />
                      );
                    })}
                  {audioOnlyRemotePeers.map((peer) => (
                    <div
                      key={peer.id}
                      className="flex aspect-video flex-col items-center justify-center gap-2 rounded-md bg-slate-950 p-4 text-center"
                    >
                      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-800 text-base font-semibold text-amber-300">
                        {peer.nickname.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="text-sm font-medium text-slate-100">
                        {peer.nickname}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                        <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                        Voice only
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="mx-auto max-w-sm space-y-2 py-8 text-center">
                  <p className="text-sm font-medium text-slate-100">
                    No cameras or screen shares right now.
                  </p>
                  <p className="text-xs text-slate-300">
                    Your synced movie plays in the separate video window. Turn on your camera or share your screen if someone does not have the file.
                  </p>
                  <button
                    type="button"
                    onClick={() => void meshManager.toggleScreenShare()}
                    className="mt-2 inline-flex min-h-10 items-center gap-2 rounded-md bg-amber-500 px-4 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <MonitorUp className="h-4 w-4" aria-hidden="true" />
                    Share Screen
                  </button>
                </div>
              )}
            </section>
            {syncSummaryStrip}
            {transportBar}
          </div>
          {tabPanel}
        </main>
      )}

      <dialog
        ref={leaveDialogRef}
        onClose={() => setConfirmLeaveOpen(false)}
        aria-labelledby="leave-dialog-title"
        className="m-auto w-[min(92vw,340px)] rounded-lg border border-slate-500 bg-slate-900 p-4 text-slate-100"
      >
        <h2 id="leave-dialog-title" className="text-base font-semibold text-slate-100">
          Leave this room?
        </h2>
        <p className="mt-1.5 text-sm text-slate-300">
          You will disconnect from voice and chat messages will be cleared.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setConfirmLeaveOpen(false)}
            className="min-h-10 rounded-md border border-slate-500 bg-slate-950 px-4 text-sm text-slate-100 hover:bg-slate-800"
          >
            Stay
          </button>
          <button
            type="button"
            onClick={() => void handleConfirmLeave()}
            className="min-h-10 rounded-md bg-rose-600 px-4 text-sm font-semibold text-slate-100 hover:bg-rose-500"
          >
            Leave Room
          </button>
        </div>
      </dialog>
    </div>
  );
}
