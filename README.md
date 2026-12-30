# Nobar

Hybrid desktop watch party application built with Tauri v2, Rust, React/TypeScript, `mpv` JSON IPC, WebRTC P2P, and an Axum WebSocket signaling server.

## Architecture

- `crates/protocol`: Shared `serde` message contract (`camelCase` fields, `snake_case` tags) used by both server and desktop client.
- `crates/signaling-server`: Ephemeral in-memory Axum WebSocket server for room management, authoritative playback state, clock sync (`ClockPing`/`ClockPong`), chat, queue, and WebRTC signaling relay.
- `src-tauri`: Tauri v2 Rust backend managing `mpv` external window lifecycle (Windows Named Pipe JSON IPC, trait-abstracted for future Unix sockets), `blake3` partial file identity hashing, binary detection, NTP-style clock offset estimation, tiered drift correction, and WebSocket ownership.
- `src`: React + TypeScript + Tailwind v4 companion UI (dual-mode Compact Sidebar & Expanded Grid) and WebView2 full-mesh WebRTC manager (`RTCPeerConnection`, voice, webcam, screen-share fallback, and ephemeral DataChannel).
- `deploy`: Docker Compose template for self-hosting `signaling-server` alongside `coturn`.

## Prerequisites

- Rust toolchain (`cargo` / `rustc`)
- Node.js + `npm`
- Windows: `mpv.exe` (and optional `yt-dlp.exe` for streaming URLs) on `PATH`, in the app's local `bin/` directory, or selected manually in Settings.

## Local Development

```powershell
# Install frontend dependencies
npm install

# Terminal 1: start the signaling server (default 0.0.0.0:8787)
cargo run -p nobar-signaling-server

# Terminal 2: run the Tauri desktop companion app
npm run tauri dev
```

## Verification Commands

```powershell
cargo test --workspace
npm run typecheck
npm run build
```

## Self-Hosting Signaling Server

See [crates/signaling-server/README.md](crates/signaling-server/README.md) and [deploy/docker-compose.yml](deploy/docker-compose.yml) for `NOBAR_BIND_ADDR`, `NOBAR_ICE_SERVERS_JSON`, and `coturn` configuration.

## Current Status & Notes

- Windows-first MVP (`mpv` IPC currently implements Windows Named Pipe; the `MpvTransport` trait is isolated for future Linux/macOS Unix socket support).
- `src-tauri/icons/` currently holds a minimal geometric placeholder icon.
- OpenSpec planning artifacts live in `openspec/changes/nobar-mvp-watch-party/`.
