# Proposal

## Why

Menonton video bersama teman secara sinkron dari jarak jauh sering terganggu oleh delay layar, kualitas stream yang turun saat screen-share, atau keharusan upload/re-encode file lokal berukuran besar. **Nobar** menghadirkan aplikasi watch party desktop hibrid yang memisahkan pemutaran video fidelitas penuh (lokal atau direct URL/`yt-dlp` lewat `mpv` IPC) dari komunikasi sosial real-time (voice, webcam, dan fallback screen-share lewat WebRTC P2P), dikoordinasikan oleh signaling server WebSocket yang ringan dan mudah di-self-host.

## What Changes

- Membangun monorepo Cargo workspace (`crates/protocol`, `crates/signaling-server`, `src-tauri`) dengan frontend React/TypeScript (Tauri v2) di root.
- Menambahkan signaling server **Rust + Axum** berbasis WebSocket dengan manajemen room ephemeral in-memory (kode room, nickname, opsional password, tanpa login/DB).
- Menambahkan integrasi **window `mpv` eksternal terkelola** melalui JSON IPC (Windows Named Pipe untuk MVP, diabstraksikan agar siap port Linux/macOS) serta deteksi/pemilihan binary `mpv` dan `yt-dlp`.
- Menambahkan engine sinkronisasi playback authoritative melalui WebSocket Axum dengan estimasi clock offset ala NTP, koreksi drift bertingkat (soft speed `0.95x–1.05x` dan hard seek), kontrol demokratis ala Syncplay dengan toggle **Host-only control**, serta verifikasi identitas file lokal (partial hash head/tail).
- Menambahkan stack **WebRTC P2P full-mesh** di frontend WebView2 (target 2–6 user optimal, ~8 voice-only) untuk voice, webcam, fallback screen-share, dan DataChannel ephemeral (typing indicator, reaksi, ping), lengkap dengan konfigurasi STUN/TURN opsional dan template Docker Compose `coturn`.
- Menambahkan chat room reliabel (via WebSocket) dan antrean playlist bersama yang sederhana.
- Menambahkan UI companion dark mode dual-mode (`Tailwind slate-900` + `Shadcn/ui` + `Lucide-React`): mode compact sidebar saat menonton via `mpv` dan mode expanded grid saat mode screen-share/voice.

## Capabilities

### New Capabilities
- `room-management`: Pembuatan dan penggabungan room ephemeral in-memory (kode room, nickname, opsional password), presensi peer, transfer host, serta pengaturan toggle Host-only control.
- `mpv-ipc-control`: Deteksi/konfigurasi binary `mpv`/`yt-dlp`, manajemen lifecycle proses `mpv` eksternal, komunikasi JSON IPC lintas platform (Named Pipe di Windows-first), pemuatan file lokal & URL, dan observasi/kontrol properti playback.
- `playback-sync`: State playback authoritative terurut di server, estimasi RTT/clock offset ala NTP, koreksi drift bertingkat (soft speed vs hard seek), penanganan race condition & buffering, serta verifikasi identitas file lokal berbasis partial hash.
- `webrtc-p2p-media`: Relay signaling WebRTC (offer/answer/ICE) via WebSocket, negosiasi full-mesh P2P di WebView2, voice/webcam/screen-share fallback, konfigurasi STUN/TURN, dan DataChannel untuk trafik ephemeral.
- `room-chat-queue`: Pesan chat room terurut yang reliabel melalui WebSocket serta manajemen antrean playlist media bersama di dalam room.
- `companion-ui`: Antarmuka desktop Tauri v2 dark mode dual-mode (compact sidebar untuk pendamping `mpv` & expanded grid untuk screen-share/voice), indikator telemetri sync/drift, status peer & verifikasi file, dan pengaturan koneksi/binary.

### Modified Capabilities
<!-- Tidak ada capability existing (proyek greenfield). -->

## Impact

- **Repository baru (greenfield):** Belum ada source code; toolchain lokal terverifikasi memiliki `rustc`/`cargo 1.99.1`, `node v24.13.0`, dan `npm 11.6.2`. Binary runtime `mpv`, `yt-dlp`, `pnpm`, dan `docker` tidak terpasang di `PATH` saat inspeksi awal.
- **Crates & Paket:** `crates/protocol` (shared `serde` contract), `crates/signaling-server` (Axum + Tokio WebSocket + optional `coturn` deploy template), `src-tauri` (Tauri v2 Rust backend + IPC/hash/process manager), serta root React/TypeScript/Vite/Tailwind/Shadcn UI.
- **Batas Scope MVP:** Tidak mencakup akun user/login/DB persisten, SFU server, embedded `mpv` HWND (`--wid`), distribusi bundled `mpv.exe`/`yt-dlp.exe`, maupun streaming chunk file P2P.
