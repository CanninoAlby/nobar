# webrtc-p2p-media Specification

## Purpose

Menyediakan komunikasi real-time peer-to-peer (voice, webcam, fallback screen-share, dan kanal data ephemeral) antar peserta dalam room kecil melalui full-mesh WebRTC di WebView2 dengan relay signaling via WebSocket.

## Requirements

### Requirement: WebSocket signaling relay for WebRTC
Sistem SHALL merelai pesan signaling WebRTC (`offer`, `answer`, dan `ice-candidate`) antar pasangan peer di room yang sama melalui koneksi WebSocket server tanpa memodifikasi payload SDP/ICE.

#### Scenario: Signaling directed to target peer
- **WHEN** Peer A mengirim pesan SDP offer, answer, atau ICE candidate dengan target Peer B di room yang sama
- **THEN** server memvalidasi keduanya berada dalam room yang sama dan meneruskan pesan hanya kepada Peer B dengan menyertakan ID pengirim Peer A

#### Scenario: Target peer absent
- **WHEN** pengirim menargetkan peer yang sudah keluar dari room
- **THEN** server mengabaikan atau mengembalikan error non-fatal tanpa mengganggu peserta lain

### Requirement: Full-mesh voice and webcam negotiation
Sistem SHALL memungkinkan peserta mengaktifkan atau menonaktifkan mikrofon (voice) dan kamera (webcam) dalam topologi full-mesh P2P untuk grup kecil (optimal 2–6 peserta).

#### Scenario: Peer enables microphone or camera
- **WHEN** peserta menekan toggle mic atau kamera dan memberikan izin perangkat
- **THEN** aplikasi menambahkan track media lokal ke seluruh koneksi peer aktif dan menampilkan status mute/cam terbaru kepada peserta lain

#### Scenario: New peer joins active call
- **WHEN** peserta baru bergabung saat peserta lain sudah berada di room
- **THEN** kedua pihak melakukan negosiasi koneksi P2P secara deterministik (menggunakan aturan polite/impolite peer untuk menghindari glare) hingga media dan DataChannel tersambung

#### Scenario: Media device denied or unavailable
- **WHEN** izin mikrofon/kamera ditolak atau perangkat tidak ditemukan
- **THEN** aplikasi menampilkan error perangkat yang jelas tanpa memutus koneksi room atau sync playback

### Requirement: Screen-share fallback streaming
Sistem SHALL mengizinkan peserta membagikan layar atau jendela aplikasi melalui WebRTC P2P sebagai fallback ketika peserta lain tidak memiliki file lokal yang cocok atau tidak dapat membuka URL.

#### Scenario: Start and stop screen-share
- **WHEN** peserta memulai screen-share dan memilih sumber layar/jendela
- **THEN** track video (dan audio jika didukung perangkat/WebView2) dikirim ke seluruh peer aktif dan UI peserta lain dapat menampilkan stream dalam mode expanded grid

#### Scenario: Graceful stop from OS UI
- **WHEN** pengguna menghentikan screen-share lewat kontrol OS/WebView
- **THEN** aplikasi mendeteksi event track ended, melepas track dari koneksi peer, dan memberitahu peserta lain bahwa screen-share telah berakhir

### Requirement: Configurable STUN and TURN servers
Sistem SHALL menggunakan daftar STUN publik default dan mengizinkan konfigurasi server TURN (URL, username, credential) opsional melalui pengaturan aplikasi atau konfigurasi server agar koneksi tetap berhasil di balik symmetric NAT/CGNAT.

#### Scenario: Custom TURN configured
- **WHEN** pengguna atau server menyediakan konfigurasi TURN yang valid
- **THEN** klien menyertakan server TURN tersebut dalam konfigurasi ICE dan mampu beralih ke jalur relay saat koneksi host/srflx gagal

### Requirement: Ephemeral peer DataChannel
Sistem SHALL menyediakan kanal data P2P (DataChannel) untuk trafik ephemeral berlatensi rendah seperti indikator typing, reaksi singkat, dan pengukuran ping antar peer, tanpa memblokir fitur sync utama jika P2P gagal tersambung.

#### Scenario: Ephemeral event sent over DataChannel
- **WHEN** peserta mengirim indikator typing atau reaksi saat DataChannel ke peer terbuka
- **THEN** pesan dikirim langsung antar peer melalui DataChannel dan tidak membebani penyimpanan server

#### Scenario: P2P connection fails
- **WHEN** koneksi WebRTC P2P ke seorang peer gagal (status ICE failed)
- **THEN** UI menandai status P2P peer tersebut terputus sambil memastikan sync playback dan chat via WebSocket tetap berfungsi penuh
