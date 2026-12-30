# Design

## Context

Lihat `proposal.md` untuk motivasi dan cakupan fitur. Proyek ini adalah monorepo greenfield (`e:\fkaround\nobar`) yang pada saat inspeksi awal baru berisi direktori `openspec/`. Toolchain lokal terverifikasi: `rustc 1.99.1`, `cargo 1.99.1`, `node v24.13.0`, dan `npm 11.6.2`. Binary runtime `mpv`, `yt-dlp`, `pnpm`, dan `docker` belum tersedia di `PATH`.

Target MVP adalah **Windows-first**, namun antarmuka IPC dan struktur Cargo workspace disiapkan agar port ke Linux/macOS minimal.

## Goals / Non-Goals

**Goals:**
- Menyatukan kontrak pesan client/server secara compile-time melalui crate bersama `crates/protocol`.
- Memisahkan playback fidelitas penuh (`mpv` eksternal + JSON IPC) dari komunikasi sosial P2P (`RTCPeerConnection` di WebView2).
- Menjaga konsistensi playback lewat state authoritative terurut di server Axum + estimasi offset jam ala NTP + koreksi drift bertingkat (soft speed / hard seek).
- Memastikan seluruh fitur inti tetap usable di balik symmetric NAT/CGNAT (sync playback & chat lewat WS; voice/webcam/screen-share mendukung TURN opsional).
- Menghadirkan antarmuka dual-mode berdensitas tinggi dengan komponen standar (`Tailwind` + `Shadcn/ui` + `Lucide-React`).

**Non-Goals:**
- Embedding window `mpv` (`--wid` / HWND reparenting) atau custom `libmpv` render context.
- Backend WebRTC native (`webrtc-rs`/`str0m`) atau SFU media server.
- Autentikasi akun, database persisten, riwayat tontonan antar restart server, atau transfer file P2P.
- Bundling binary `mpv.exe`/`yt-dlp.exe` di dalam installer Tauri.

## Architecture Overview

```text
+-------------------------------------------------------------------+
|                     Nobar Desktop (Tauri v2)                      |
|                                                                   |
|  +---------------------------+    +----------------------------+  |
|  |   React + TypeScript UI   |    |      Rust Backend          |  |
|  |   (WebView2 Runtime)      |<-->|      (src-tauri)           |  |
|  |                           |IPC |                            |  |
|  | - Companion Dual-Mode UI  |    | - ProcessManager (mpv)     |  |
|  | - Zustand / Store         |    | - MpvIpcTransport trait    |  |
|  | - WebRTC Full-Mesh        |    |   (Windows Named Pipe)     |  |
|  |   (Voice/Cam/ScreenShare) |    | - SyncEngine & Drift Calc  |  |
|  | - Ephemeral DataChannel   |    | - PartialHasher (BLAKE3)   |  |
|  | - Sparkline Telemetry     |    | - WsClient (tungstenite)   |  |
|  +-------------+-------------+    | - ConfigStore (JSON/store) |  |
|                |                  +------+--------------+------+  |
+----------------|-------------------------|--------------|---------+
                 | RTP/SRTP/SCTP (P2P)     | JSON IPC     | WebSocket
                 v                         v (Named Pipe) | (Axum WS)
         [Other Peers / TURN]       [External mpv.exe]    v
                                    [+ yt-dlp optional] +-------------------------+
                                                        | crates/signaling-server |
                                                        | Rust + Axum + Tokio     |
                                                        | - In-memory Rooms       |
                                                        | - Authoritative Clock   |
                                                        | - WebRTC Signal Relay   |
                                                        | - Chat & Queue Broadcast|
                                                        +-------------------------+
                                                             (shared serde via)
                                                             crates/protocol
```

## Decisions

### 1. Monorepo Cargo Workspace + Shared Protocol Crate
- **Struktur:**
  - `Cargo.toml` (workspace root: `members = ["crates/protocol", "crates/signaling-server", "src-tauri"]`)
  - `crates/protocol`: enum/struct `serde` (`ClientMessage`, `ServerMessage`, `RoomSnapshot`, `PlaybackState`, `MediaItem`, `FileIdentity`, `IceServerConfig`, `WebRtcSignal`, `ErrorCode`).
  - `crates/signaling-server`: binary Axum + Tokio WebSocket (`/ws`, `/health`) + opsional `deploy/docker-compose.yml` untuk server + `coturn`.
  - `src-tauri`: Tauri v2 backend (command `invoke`, event `emit`/`Channel`, Rust WS client, `mpv` IPC, partial hashing, config persistence).
  - `src/`: React + TypeScript + Vite + Tailwind + Shadcn/ui + Lucide-React (menggunakan `npm` sesuai toolchain lokal).
- **Rationale:** Mencegah drift schema pesan antara server dan desktop client serta menyederhanakan pengujian serialisasi.
- **Alternatif ditolak:** FastAPI (Python) menambah bahasa kedua dan duplikasi schema JSON/TS tanpa manfaat berarti untuk workload WebSocket I/O ringan.

### 2. Managed External `mpv` + Trait-Based JSON IPC
- **Desain:**
  - Trait `MpvTransport` di `src-tauri` mengabstraksikan `connect`, `send_command`, dan stream event baris JSON.
  - Implementasi MVP Windows menggunakan `tokio::net::windows::named_pipe::ClientOptions` dengan path unik per sesi: `\\.\pipe\nobar-mpv-<uuid>`.
  - `mpv` diluncurkan dengan argumen seperti `--input-ipc-server=\\.\pipe\nobar-mpv-<uuid>`, `--idle=yes`, `--keep-open=yes`, `--force-window=yes` (dan `--ytdl-format` / `--script-opts=ytdl_hook-ytdl_path=<path>` bila `yt-dlp` dikonfigurasi).
  - Mengamati properti via `observe_property`: `pause` (1), `time-pos` (2), `duration` (3), `speed` (4), `paused-for-cache` (5), `eof-reached` (6), dan `media-title` (7).
  - **Anti-echo guard:** setiap aksi yang diterapkan dari server disimpan sebagai expectation token/timestamp suppression window singkat (mis. 400–600ms untuk `pause`/`seek` terakhir), sehingga `property-change` hasil perintah remote tidak dikirim kembali ke server sebagai aksi lokal pengguna.
- **Rationale:** Window eksternal mempertahankan dukungan GPU hardware decode, HDR, shader, dan subtitle penuh tanpa konflik z-order HWND vs WebView2.
- **Alternatif ditolak:** `--wid` embedding rawan flicker/z-order pada WebView2; `libmpv` render API terlalu kompleks untuk MVP.

### 3. Single WebSocket Ownership in Rust + Bridge to React
- **Desain:** Koneksi WebSocket ke `signaling-server` dimiliki oleh `src-tauri` (`tokio-tungstenite`) agar engine sync dapat langsung mengendalikan `mpv` IPC tanpa hop bolak-balik lewat JS thread. Pesan relevan untuk UI (room snapshot, chat, queue, telemetri, `WebRtcSignal`) diteruskan ke React via Tauri v2 `Channel` atau `app.emit`, dan aksi UI/signaling dikirim lewat `#[tauri::command]`.
- **Rationale:** Latensi sync lebih rendah dan tetap jalan meski tab/webview React sedang throttled atau berpindah mode compact/expanded.
- **Alternatif ditolak:** WebSocket di browser JS membuat kontrol `mpv` bergantung pada render thread WebView2.

### 4. Authoritative Sync, Clock Offset & Drift Correction
- **Server Clock Model:**
  - Server menyimpan `PlaybackState { media, is_playing, position_secs, anchor_server_time_ms, revision }`.
  - Posisi target saat ini untuk klien ketika `is_playing == true`:
    `target = position_secs + ((estimated_server_now_ms - anchor_server_time_ms) / 1000.0)`
  - Ketika `is_playing == false`, `target = position_secs`.
- **NTP-style Offset Estimation:**
  - Klien mengirim `ClockPing { client_sent_ms }` tiap 5 detik (burst 5 sampel cepat saat baru join).
  - Server membalas `ClockPong { client_sent_ms, server_time_ms }`.
  - `rtt = client_recv_ms - client_sent_ms`; `offset = server_time_ms - (client_sent_ms + rtt / 2)`.
  - Simpan jendela sliding 8 sampel dan pilih sampel dengan RTT terendah untuk meminimalkan jitter.
- **Tiered Drift Correction (loop tiap ~1.0s saat playing & tidak buffering):**
  - `drift = target - local_time_pos` (positif = klien tertinggal).
  - `|drift| < 0.3s`: set `speed = 1.0`.
  - `0.3s <= |drift| <= 2.0s`: set `speed = 1.05` (tertinggal) atau `0.95` (mendahului), dengan histeresis kembali ke `1.0` saat `|drift| < 0.12s` agar tidak oscillation.
  - `|drift| > 2.0s`: `set_property time-pos <target>` (atau `seek` absolut) + `speed = 1.0`, dengan cooldown minimal `1.5s`.
- **Partial File Identity:**
  - Hitung secara async di thread blocking `tokio::task::spawn_blocking` menggunakan `blake3` atas metadata (`file_size`) + `64 KiB` pertama + `64 KiB` terakhir file. Cepat (<10ms bahkan untuk file puluhan GB) dan tidak membebani UI.

### 5. WebRTC Full-Mesh in WebView2
- **Signaling Negotiation (Anti-Glare):** Gunakan pola *Perfect Negotiation* berdasarkan urutan leksikografis `peer_id` (`local_peer_id < remote_peer_id` = polite peer).
- **Media Tracks:** `getUserMedia` untuk voice/webcam; `getDisplayMedia` untuk screen-share fallback. Track ditambahkan/diganti dinamis melalui `addTrack`/`replaceTrack`.
- **DataChannel:** Label `ephemeral`, `ordered: false, maxRetransmits: 0` untuk reaksi/typing/ping agar tidak terjadi head-of-line blocking.
- **ICE Servers:** Default STUN publik (mis. Google/Cloudflare STUN) + daftar TURN opsional yang dapat diisi di Settings atau di-push dari server env (`NOBAR_ICE_SERVERS_JSON`).
- **Rationale:** WebView2 menyediakan AEC/NS/AGC, hardware encode/decode, dan capture API bawaan.

### 6. Axum Signaling Server Concurrency
- Menggunakan `Arc<AppState>` dengan `DashMap<RoomCode, RoomHandle>` atau `RwLock<HashMap<RoomCode, Arc<Mutex<RoomState>>>>` (lebih simpel `tokio::sync::RwLock` + per-room channel `mpsc`/`broadcast`) dan satu task writer per socket (`ws.split()`).
- Password room di-hash memakai `argon2` atau `blake3` salted (ephemeral per-room salt) agar tidak tersimpan plaintext di memori.
- Server HTTP endpoint minimal: `GET /health` dan `GET /ws`.
- Menyertakan `deploy/docker-compose.yml` contoh (signaling server + `coturn`) untuk mempermudah self-host.

### 7. Dual-Mode Companion UI
- Token warna `Tailwind` (`slate-900`/`slate-950` surface, `slate-800` border) + komponen `Shadcn/ui` + ikon `Lucide-React` (tanpa emoji ikon).
- State mode disimpan di store frontend:
  - **Compact Sidebar** (mis. window default ~360×720, opsional toggle *always-on-top*): transport kontrol ringkas, telemetri drift/RTT + mini sparkline, list peer compact, tab Chat / Queue.
  - **Expanded Grid** (mis. ~1080×720): grid webcam/screen-share dominan + panel kanan tab Chat / Peers / Queue + bottom transport bar.
- Pemindahan mode memanggil Tauri window resize helper hanya bila user belum mengunci ukuran manual atau lewat toggle eksplisit.

## Risks / Trade-offs

- **CGNAT / Symmetric NAT di ISP lokal** -> Koneksi P2P voice/screen-share bisa gagal tanpa TURN. *Mitigasi:* UI menampilkan indikator status P2P per peer, sediakan field TURN di Settings, sediakan template Docker Compose `coturn`, dan pastikan sync + chat tetap 100% lewat WebSocket.
- **Dukungan audio sistem pada `getDisplayMedia()` di WebView2 Windows** -> Perilaku capture audio layar/jendela bergantung versi Edge WebView2 runtime. *Mitigasi:* Verifikasi di tahap implementasi; tangani secara graceful bila audio track tidak tersedia dengan memberi peringatan di UI tanpa menggagalkan video share.
- **Echo loop / jitter antara seek lokal user dan koreksi drift** -> Koreksi drift bisa menimpa aksi seek lokal. *Mitigasi:* Suppression window anti-echo + cooldown hard seek + debounce singkat pada event `time-pos` manual sebelum mengirim `seek` ke server.
- **Keamanan path lokal & URL** -> `mpv` menerima argumen eksternal. *Mitigasi:* Jangan pernah mengeksekusi via shell string (`cmd /c`); gunakan `tokio::process::Command` dengan argumen terpisah, serta batasi skema URL yang diterima (`http`, `https`) untuk item queue remote.
- **Pengukuran soft speed audio pitch** -> Mengubah `speed` `mpv` dapat mengubah pitch jika `audio-pitch-correction` tidak aktif. *Mitigasi:* Pastikan `--audio-pitch-correction=yes` (default `mpv`) diaktifkan eksplisit saat launch.
- **Toolchain lokal belum punya `mpv`/`yt-dlp`/`docker`** -> Uji e2e nyata butuh instalasi manual di mesin dev. *Mitigasi:* Desain unit/integration test Rust dengan mock `MpvTransport` dan mock WebSocket agar CI/test lokal tetap berjalan tanpa `mpv` terpasang.

## Open Questions

- Versi spesifik Edge WebView2 pada mesin Windows target untuk perilaku `getDisplayMedia` loopback audio (akan dicek saat spike/verifikasi task WebRTC).
- Pemilihan library sparkline ringan di frontend (mis. komponen SVG mini kustom 20 baris vs `recharts` mini) — tidak mengubah kontrak spec atau backend.
- Port default signaling server (`0.0.0.0:8787` sebagai default dev/self-host) dapat disesuaikan lewat env `NOBAR_BIND_ADDR`.
