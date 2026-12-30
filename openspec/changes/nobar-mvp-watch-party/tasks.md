# Tasks

## 1. Workspace Scaffolding & Shared Protocol

- [x] 1.1 Inisialisasi root Cargo workspace (`crates/protocol`, `crates/signaling-server`, `src-tauri`) dan scaffold frontend Vite + React + TypeScript + Tailwind + Shadcn/ui + `lucide-react` menggunakan `npm`, lalu verifikasi `npm run build` dan `cargo metadata --no-deps` berhasil tanpa error
- [x] 1.2 Implementasikan crate `crates/protocol` dengan seluruh tipe pesan `serde` (`ClientMessage`, `ServerMessage`, `RoomSnapshot`, `PeerInfo`, `PlaybackState`, `MediaItem`, `FileIdentity`, `IceServerConfig`, `WebRtcSignal`, `ErrorCode`) dan tambahkan unit test round-trip JSON untuk seluruh varian pesan; verifikasi dengan `cargo test -p nobar-protocol`

## 2. Axum Signaling Server

- [x] 2.1 Implementasikan state room in-memory (`AppState`, buat/join room, validasi kode/password hash tersalted, cek duplikat nickname, soft cap 8 peserta, transfer Host otomatis, toggle Host-only control, dan cleanup saat room kosong) dan verifikasi dengan unit test di `crates/signaling-server`
- [x] 2.2 Implementasikan endpoint Axum `GET /health` dan `GET /ws` dengan handler `split()` per koneksi untuk `ClockPing`/`ClockPong`, kontrol playback authoritative (`revision` + `anchor_server_time_ms` + guard Host-only), relay `WebRtcSignal`, chat room reliabel (validasi kosong/batas panjang), dan operasi antrean playlist; verifikasi dengan `cargo test -p nobar-signaling-server` (integration test multi-klien WebSocket)
- [x] 2.3 Tambahkan `deploy/docker-compose.yml` dan contoh konfigurasi `coturn` serta README singkat self-hosting signaling server; verifikasi struktur file konfigurasi dan env `NOBAR_BIND_ADDR` / `NOBAR_ICE_SERVERS_JSON` terdokumentasi konsisten dengan kode server

## 3. Backend Tauri v2: Config, Binary Discovery & Partial Hasher

- [x] 3.1 Implementasikan modul konfigurasi lokal persisten (signaling URL default, path manual `mpv`/`yt-dlp`, daftar STUN/TURN opsional) beserta perintah Tauri `get_config`/`save_config` dan unit test validasi URL/schema; verifikasi dengan `cargo test -p nobar-desktop config`
- [x] 3.2 Implementasikan detektor binary `mpv` dan `yt-dlp` (cek path manual, folder lokal app, dan `PATH` beserta pembacaan versi) dan partial file hasher async (`blake3` atas ukuran file + 64 KiB awal + 64 KiB akhir di `spawn_blocking`); verifikasi dengan unit test pada file sementara (termasuk file kecil <64 KiB dan file identik vs berbeda)

## 4. Backend Tauri v2: Managed `mpv` JSON IPC

- [x] 4.1 Implementasikan trait `MpvTransport` dan adaptor Windows Named Pipe (`tokio::net::windows::named_pipe`) untuk mengirim perintah JSON IPC dan membaca stream event baris-per-baris dengan dukungan mock transport untuk testing; verifikasi dengan unit test parser response/event IPC dan error handling
- [x] 4.2 Implementasikan lifecycle manager proses `mpv` eksternal (`--input-ipc-server=\\.\pipe\nobar-mpv-<uuid>`, `--idle=yes`, `--keep-open=yes`, `--audio-pitch-correction=yes`, `--script-opts=ytdl_hook-ytdl_path=...`), `observe_property` (`pause`, `time-pos`, `duration`, `speed`, `paused-for-cache`, `eof-reached`, `media-title`), anti-echo guard, serta cleanup proses saat exit; verifikasi dengan unit test berbasis mock transport (perintah remote tidak memicu echo lokal, dan deteksi close window membersihkan state)

## 5. Backend Tauri v2: WebSocket Client & Sync Engine

- [x] 5.1 Implementasikan `WsClient` berbasis `tokio-tungstenite` di Rust dengan bridge Tauri (`#[tauri::command]` + `Channel`/`emit`) ke frontend untuk room, chat, queue, telemetri, dan relay `WebRtcSignal`; verifikasi dengan `cargo check -p nobar-desktop` dan integration test loopback ke `signaling-server`
- [x] 5.2 Implementasikan estimator clock offset ala NTP (sliding window 8 sampel, pilih RTT terendah) dan engine koreksi drift bertingkat (`|drift| < 0.3s` -> `1.0x`, `0.3s..=2.0s` -> `0.95x`/`1.05x` dengan histeresis `0.12s`, `> 2.0s` -> hard seek dengan cooldown `1.5s`, hold saat buffering); verifikasi dengan unit test deterministik untuk semua zona drift, histeresis, buffering, dan offset jam berbeda

## 6. Frontend React/TS: WebRTC Full-Mesh & State Store

- [x] 6.1 Siapkan state store TypeScript (room, peer list, playback state, telemetry history ring buffer untuk sparkline, chat, queue, mode UI, config) dan wrapper IPC Tauri yang selaras dengan tipe `crates/protocol`; verifikasi dengan `npm run build` dan `npx tsc --noEmit`
- [ ] 6.2 Implementasikan manajer WebRTC full-mesh (`RTCPeerConnection` dengan pola Perfect Negotiation polite/impolite berbasis `peer_id`, `getUserMedia` untuk voice/cam, `getDisplayMedia` untuk screen-share fallback + deteksi graceful track ended/audio warning, konfigurasi STUN/TURN, dan DataChannel `ephemeral` unordered untuk typing/reaksi/ping); verifikasi build TS lulus dan lakukan spike/verifikasi perilaku `getDisplayMedia` pada runtime WebView2 Windows

## 7. Frontend React/TS: Dual-Mode Companion UI

- [ ] 7.1 Bangun layar Lobby (input server URL, nickname, buat room, join dengan kode & password opsional, penanganan error) serta panel Settings (binary `mpv`/`yt-dlp` status/picker/panduan unduh, server default, STUN/TURN opsional) menggunakan Tailwind `slate-900`, Shadcn/ui, dan ikon `lucide-react`; verifikasi tampilan & alur validasi lewat `npm run build` dan uji jalankan `tauri dev`
- [ ] 7.2 Bangun tampilan Room dual-mode (**Compact Sidebar** pendamping `mpv` + opsional *always-on-top*, dan **Expanded Grid** untuk screen-share/webcam), transport kontrol playback + toggle Host-only, baris peer berdensitas tinggi (badge Host, mic/cam, buffering, P2P, hash mismatch), telemetri RTT/offset/drift dengan micro-sparkline, serta tab Chat reliabel dan Queue playlist; verifikasi transisi compact <-> expanded tidak memutus koneksi WS/WebRTC/mpv

## 8. Integration Verification

- [x] 8.1 Jalankan seluruh suite pengujian (`cargo test --workspace`, `npx tsc --noEmit`, `npm run build`) dan pastikan seluruh test lulus tanpa warning kritis
- [ ] 8.2 Jalankan smoke test end-to-end lokal: start `signaling-server`, jalankan dua instance client untuk buat/join room, chat, queue, toggle Host-only, dan uji sinkronisasi `mpv` (bila `mpv` sudah terpasang di mesin dev) serta verifikasi status file mismatch & WebRTC signaling relay; catat setiap langkah manual yang belum bisa diotomasi bila `mpv`/`docker` belum terpasang

## Workflow follow-up

- Arsipkan perubahan dengan `openspec archive` setelah seluruh task dan review selesai.
- Verifikasi hasil arsip di `openspec/specs/` dan `openspec/changes/archive/`.
