# Nobar Audit Follow-Up Report (`audit-001-followup`)

- **Date:** 2026-12-30
- **Source Audit:** [audit-001-2026-12-30.md](./audit-001-2026-12-30.md)
- **Scope:** Implemented all code-addressable findings across backend (Rust/Tauri/signaling server), WebRTC/state, CSS tokens, and React UI/UX. External assets/credentials and live Windows packaged click-through remain honestly marked below.

---

## 1. Fixed Findings Summary

| # | Status | Key Change |
|---|---|---|
| 1 | Partial (config ready) | Enabled `bundle.active: true`, `targets: ["nsis", "msi"]` in `src-tauri/tauri.conf.json`. Final installer build still needs real app icons (see #32) and a Windows `tauri build` run. |
| 2 | Partial (UX ready) | Replaced manual `.exe` / `PATH` jargon with friendly `Video player: Ready / Set up in Settings` states and auto-expanded Advanced in Settings when missing. **External dependency:** actual `mpv.exe` / `yt-dlp.exe` binaries are not bundled in this repo yet. |
| 3 | Partial (UI + env ready) | Hidden `Connection server` inside collapsible **Advanced** on Lobby and Settings; added compile-time `NOBAR_DEFAULT_SIGNALING_URL` and frontend `VITE_DEFAULT_SIGNALING_URL` support plus a localhost warning when unconfigured. **External input needed:** your real hosted `wss://` server URL. |
| 4 | Partial (server flow ready) | Preserved server-provided `iceServers` and added explicit relay controls in Advanced. **External input needed:** working `coturn` / TURN credentials in `deploy/docker-compose.yml` or hosted env. |
| 5 | Fixed | Added `intentional_close` + generation tracking in `src-tauri/src/ws_client.rs` and exponential-backoff auto-reconnect (1s, 2s, 4s, 8s, 12s) in `src-tauri/src/lib.rs`, preserving room chat/view with a `"Reconnecting..."` banner in `RoomView.tsx` and `App.tsx`. |
| 6 | Fixed | Captured `mpv` stderr into a 30-line ring buffer, handled IPC `end-file` errors with plain-English messages (`friendly_playback_error`), surfaced `last_error` in `MpvSnapshot` and UI alerts, and added unit test `surfaces_friendly_end_file_playback_errors`. Expanded web-link detection in `load_url_media`. |
| 7 | Fixed | Buffered incoming ICE candidates received before `remoteDescription` is set in `src/lib/webrtc.ts`, mapped `disconnected` to `"reconnecting"` with a 3s grace timer and `pc.restartIce()` before failing, and cleared timers cleanly on `removePeer`. |
| 8 | Fixed | Switched `<html lang="en">`, `en-US` clock formatting, frontend components, `config.rs`, `hasher.rs`, `mpv_ipc.rs`, `ws_client.rs`, `lib.rs`, and `crates/signaling-server/src/lib.rs` to plain friendly English with zero dev jargon and zero em dashes (scan returned `ZERO_LEFTOVER_ID_OR_EMDASH`). |
| 9 | Fixed | `handleQuickStatus` routes quick status updates via P2P DataChannel when open and falls back to room chat when no DataChannel is open, showing confirmation text. `Play`/`Pause`/`Seek` are disabled when no media is loaded. |
| 10 | Fixed | Added dismiss (`X`) button on Room alerts, busy loading feedback on opening files/URLs/video window, a guided `"Choose My Copy"` prompt for guests missing the host's local file, and an inline `"Set up player"` action when `mpv` is missing. |
| 11 | Fixed | Scrubber drags now update local preview state (`dragSeekSecs`) and commit a single `seek` command only on release (`onPointerUp` / `onKeyUp` / `onBlur`). |
| 12 | Fixed | Lifted interactive control borders to `#64748b` (`slate-500`), verified via `contrast-check.py` to pass WCAG 1.4.11 non-text 3:1 across all surfaces (`4.24:1` on `slate-950`, `3.75:1` on `slate-900`, `3.07:1` on `slate-800`). |
| 13 | Fixed | Enlarged primary/header/control targets (36px to 48px), kept `Invite`, `Host`/`All`, and `Share`/`Stop` labels visible at default `380px` compact width. |
| 14 | Fixed | Added roving-tabindex `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation with `aria-controls`/`role="tabpanel"` on both Lobby and Room tablists, plus `Space` (play/pause) and `M` (mic mute) shortcuts outside form fields. |
| 15 | Fixed | Added `<h1>` room heading inside `RoomView.tsx` and explicit visible labels/headings across Lobby, Settings, and Room forms. |
| 16 | Fixed | Replaced bare code copy with `"Invite"` (copies friendly invite text + `nobar://join?...` link including password/server when present) and added `parseInviteInput()` on the Join field so pasting an invite fills everything automatically. |
| 17 | Fixed | Reframed `mpv` controls as `"Open video"` / `"Close video"` with `"Playing in separate window"` status and a `"Keep video window on top"` toggle backed by the new `set_mpv_ontop` Tauri command and `MpvManager::set_ontop`. |
| 18 | Fixed | Replaced always-on telemetry strip with a calm sync status line (`"In sync"`, `"Catching up..."`, `"Paused together"`, `"Waiting for a video"`) and tucked Ping, Clock diff, Timing diff, per-peer ping, and `DriftSparkline` inside a collapsible **Diagnostics** panel. |
| 19 | Fixed | Reordered `SettingsDialog.tsx` so **Profile** and **Audio & camera** appear first, with **Advanced (server, player & network)** collapsed by default (auto-expanded if `mpv` is missing). |
| 20 | Fixed | Added microphone and camera dropdown pickers (`switchAudioDevice` / `switchVideoDevice`), a live microphone level test bar in Settings, and per-peer mute + volume sliders inside the `People` tab. |
| 21 | Fixed | Mounted `<RemoteAudioPlayer>` `<audio autoPlay>` elements for every remote stream in both Compact and Expanded modes so audio-only peers are audible; added audio-only avatar tiles in Expanded Grid. |
| 22 | Fixed | Added password/credential visibility toggles (`aria-pressed`) in Lobby and Settings, plus a native `<dialog>` confirmation before leaving an active room. |
| 23 | Fixed | Rewrote `"Different file"` expanded guidance in plain English with next steps (share screen or pick the same file). |
| 24 | Fixed | Added unread badge `Chat (N)` when viewing other tabs, inline URL validation right under the Queue input, and explicit `"Add a web video link"` label. |
| 25 | Fixed | Added validated `open_external_url` Tauri command (Windows `rundll32 url.dll,FileProtocolHandler`, `http://` and `https://` only, no shell) wired to download buttons in `SettingsDialog.tsx`. |
| 26 | Fixed | Added visible guest note `"Only the host can control playback right now."` above playback controls when Host-only mode is active. |
| 27 | Fixed | Removed silent overwrite of empty `ice_servers` in `config.rs::normalized()` (with unit test `normalized_preserves_empty_ice_servers`) and added an explicit `"Reset"` button in Settings. |
| 28 | Fixed | Flattened nested bordered cards using tonal surface shifts (`bg-slate-900` / `bg-slate-950`) and `divide-y divide-slate-800` separators. |
| 29 | Fixed | Rewrote screen-share no-audio warning in plain English with actionable next step. |
| 30 | Fixed | Eliminated all `text-[11px]` micro-text across `src/` (minimum `12px` / `text-xs`) and converted Settings section headings to sentence case. |
| 31 | Fixed | Removed unused `mediapipe:` scheme from `media-src` in `src-tauri/tauri.conf.json`. |
| 32 | Open (asset needed) | Placeholder `src-tauri/icons/icon.ico` (139 bytes) remains; provide a real square logo PNG/SVG so `npx tauri icon` can generate final icons before shipping. |
| 33 | Fixed | Replaced raw UUID `peerId` fallback in `VideoTile` with `"Guest"`. |
| 34 | Fixed | Lobby remembers last selected tab (`localStorage`), shows clear 6-character room code guidance, and Settings displays `"Unsaved changes"` when dirty. |

---

## 2. Verification Results

- **`cargo test --workspace` / `nobar-desktop --lib`:** PASS (`nobar-desktop-lib`: 15/15 including new `normalized_preserves_empty_ice_servers`, `surfaces_friendly_end_file_playback_errors`, `intentional_disconnect_skips_unexpected_callback`, and `server_drop_triggers_unexpected_disconnect_callback`; `nobar-protocol`: 5/5; `nobar-signaling-server`: 3/3; `ws_integration`: 1/1; total 24/24 passed).
- **`npm run typecheck` (`tsc --noEmit`):** PASS (`TSC_EXIT=0`, after adding `src/vite-env.d.ts` and surfacing `peerPingMs` inside Diagnostics).
- **`npm run build` (`vite build`):** PASS (`BUILD_EXIT=0`, `dist/assets/index-DhpqN0EZ.js` 339.92 kB, `index-BZwztlOL.css` 26.87 kB, built in 1.16s).
- **Live Browser Click-Through (`http://localhost:1420/` at `380x740` and `1080x720`):** PASS (0 console errors/warnings, 0 horizontal/vertical overflow, no em/en dashes or Indonesian text). Verified element by element:
  - Create/Join tabs (click + `ArrowLeft`/`ArrowRight` focus & `aria-selected`) -> PASS
  - Invite paste auto-fill (`nobar://join?code=A7K2M9&password=secret123` -> code `A7K2M9`, password `secret123`, confirmation note) -> PASS
  - Show/Hide password toggle (`type` & `aria-pressed`) -> PASS
  - `Advanced connection settings` expand + localhost warning -> PASS
  - Empty display name validation alert & browser-preview submit message -> PASS
  - `SettingsDialog` open/focus, Profile + Audio & camera at top, Advanced collapsed by default, `"Unsaved changes"` header indicator, Add relay -> `ftp://bad` validation alert -> Remove -> Reset -> Save (`"Saved for this preview session."`), `Escape` close + focus return to `"Open settings"` -> PASS
- **Leftover scan:** `NO_LEFTOVER_PATTERNS` / `ZERO_LEFTOVER_ID_OR_EMDASH`.
- **WCAG 1.4.11 non-text border contrast (`contrast-check.py`):**
  - `#64748b` on `#020617` (`slate-950`): **4.24:1 PASS**
  - `#64748b` on `#0f172a` (`slate-900`): **3.75:1 PASS**
  - `#64748b` on `#1e293b` (`slate-800`): **3.07:1 PASS**

---

## 3. Still Blocked by Missing Machine Setup / External Assets

The following could **not** be run in this environment because the required binaries, servers, or second peer do not exist here:

1. **Real `mpv.exe` / `yt-dlp.exe` launch, codec decoding, and `set_mpv_ontop`** (`mpv` and `yt-dlp` are not installed on this PC: checked via `Get-Command`).
2. **Packaged Windows NSIS/MSI installer build** (needs a real square logo to replace the 139-byte placeholder `src-tauri/icons/icon.ico`, plus WiX/NSIS bundling verification).
3. **Real two-peer WebRTC audio-only voice call & screen-share system audio** (needs two peers + WebView2 + production TURN relay credentials in `NOBAR_ICE_SERVERS_JSON`).
4. **Hosted signaling server `wss://` URL** (`NOBAR_DEFAULT_SIGNALING_URL` / `VITE_DEFAULT_SIGNALING_URL`) and live Wi-Fi reconnect inside the desktop executable (`open_external_url`, Windows DPI scaling 125%/150%/200%).
