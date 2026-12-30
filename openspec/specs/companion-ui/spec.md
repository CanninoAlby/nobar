# companion-ui Specification

## Purpose

Menyediakan antarmuka desktop companion Tauri v2 bertema gelap dengan dua mode tata letak (compact sidebar untuk pendamping `mpv` dan expanded grid untuk screen-share/voice), telemetri sync berdensitas tinggi, serta kontrol koneksi dan binary yang jelas.

## Requirements

### Requirement: Dual-mode adaptive dark layout
Sistem SHALL menyediakan tampilan dark mode berbasis token warna standar (`slate-900` / CSS variables) dengan ikon profesional (tanpa emoji sebagai ikon UI) yang dapat berpindah antara mode **Compact Sidebar** (pendamping window `mpv` eksternal) dan mode **Expanded Grid** (fokus webcam/screen-share + chat samping).

#### Scenario: Switch between compact and expanded mode
- **WHEN** pengguna menekan toggle mode tampilan atau ketika screen-share aktif
- **THEN** layout companion berubah mulus antara lebar ringkas dan grid lebar tanpa memutus koneksi WebSocket, sesi `mpv`, atau panggilan WebRTC

### Requirement: Dense sync telemetry and peer status
Sistem SHALL menampilkan indikator numerik dan visual ringkas yang mencakup RTT, estimasi clock offset, nilai drift aktual (beserta micro-sparkline drift terkini), status `mpv`, serta daftar peer lengkap dengan badge Host, mute/cam, buffering, status P2P, dan kecocokan hash file.

#### Scenario: Live telemetry updates
- **WHEN** sampel clock offset, status `mpv`, atau posisi drift berubah
- **THEN** komponen telemetri memperbarui angka dan grafik sparkline secara terukur tanpa menyebabkan lag atau pergeseran layout

#### Scenario: File mismatch badge visible
- **WHEN** identitas file lokal peserta berbeda dari media aktif room
- **THEN** baris peserta menampilkan badge peringatan mismatch dengan detail perbandingan saat di-hover atau diklik

### Requirement: Lobby and room entry flow
Sistem SHALL menyediakan layar awal yang memungkinkan pengguna mengisi URL signaling server, nickname, membuat room baru, atau bergabung ke room dengan kode dan password opsional, serta menampilkan error validasi dengan jelas.

#### Scenario: Join failure surfaced clearly
- **WHEN** server tidak dapat dijangkau atau menolak permintaan join
- **THEN** UI menampilkan pesan error yang spesifik dan menjaga input pengguna agar mudah diperbaiki dan dicoba ulang

### Requirement: Settings panel for binaries and ICE servers
Sistem SHALL menyediakan panel pengaturan untuk melihat dan mengubah path binary `mpv`/`yt-dlp`, alamat signaling server default, serta daftar server STUN/TURN opsional beserta validasi dasar dan penyimpanan konfigurasi lokal persisten.

#### Scenario: Save custom binary or TURN configuration
- **WHEN** pengguna memperbarui path `mpv` atau kredensial TURN lalu menekan simpan
- **THEN** aplikasi memvalidasi format input, menyimpan konfigurasi secara lokal antar restart, dan langsung menerapkannya pada pemeriksaan atau sesi berikutnya
