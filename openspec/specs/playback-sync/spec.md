# playback-sync Specification

## Purpose

Menjaga keseragaman posisi waktu dan status play/pause seluruh peserta di room menggunakan state authoritative di server, estimasi perbedaan jam jaringan, koreksi drift bertingkat, serta verifikasi identitas file lokal.

## Requirements

### Requirement: Authoritative playback state and ordering
Sistem SHALL menjadikan server signaling WebSocket sebagai sumber kebenaran tunggal untuk state playback room (`media`, `is_playing`, `position_secs`, `anchor_server_time_ms`, `revision`) dan menolak perintah dengan revisi usang atau tanpa izin otoritas.

#### Scenario: Authorized control updates revision
- **WHEN** peserta yang berizin mengirim perintah `play`, `pause`, atau `seek`
- **THEN** server menaikkan nilai `revision`, menghitung `anchor_server_time_ms` dari jam monotonik server, dan menyiarkan state authoritative baru ke seluruh peserta

#### Scenario: Unauthorized control rejected
- **WHEN** peserta non-Host mengirim perintah kontrol playback saat mode "Host-only control" aktif
- **THEN** server menolak perintah, mengirim alasan penolakan ke pengirim, dan mengirim ulang state authoritative terkini agar player pengirim kembali selaras

#### Scenario: Late joiner synchronization
- **WHEN** peserta baru bergabung saat media sedang diputar
- **THEN** server mengirim snapshot state authoritative sehingga peserta dapat langsung menghitung posisi target saat ini berdasarkan `anchor_server_time_ms` dan offset jam

### Requirement: NTP-style clock offset and RTT estimation
Sistem SHALL mengukur RTT dan offset jam antara setiap klien dan server secara berkala menggunakan pasangan pesan ping/pong ber-timestamp agar estimasi posisi playback akurat meski jam OS antar komputer berbeda.

#### Scenario: Periodic clock sync
- **WHEN** klien terhubung ke room
- **THEN** klien menjalankan sampel ping/pong berkala, membuang outlier RTT tinggi, dan memperbarui estimasi `clock_offset_ms` serta `rtt_ms` yang ditampilkan di telemetri UI

### Requirement: Tiered drift correction
Sistem SHALL menghitung selisih (drift) antara posisi lokal `mpv` dan posisi target server secara berkala serta mengoreksi drift secara bertingkat agar pemutaran tetap mulus tanpa lonjakan frame berlebihan.

#### Scenario: Small drift within tolerance
- **WHEN** besar drift absolut berada di bawah `0.3` detik
- **THEN** klien mempertahankan kecepatan playback normal `1.0x` tanpa melakukan seek

#### Scenario: Moderate drift uses soft speed
- **WHEN** besar drift absolut berada di antara `0.3` detik hingga `2.0` detik saat video sedang berjalan
- **THEN** klien menyesuaikan kecepatan playback `mpv` secara halus (`1.05x` jika tertinggal, `0.95x` jika mendahului) lalu mengembalikan kecepatan ke `1.0x` setelah drift kembali di bawah ambang toleransi

#### Scenario: Large drift uses hard seek
- **WHEN** besar drift absolut melebihi `2.0` detik
- **THEN** klien melakukan perintah `seek` langsung ke posisi target server dan mengembalikan kecepatan ke `1.0x`

### Requirement: Buffering awareness
Sistem SHALL mendeteksi status buffering (`paused-for-cache`) dari `mpv` peserta dan menampilkannya ke room sehingga peserta lain memahami penyebab jeda atau ketertinggalan.

#### Scenario: Peer starts buffering
- **WHEN** `mpv` milik peserta melaporkan status buffering aktif
- **THEN** klien mengirim pembaruan status buffering ke server agar badge status peserta di room menampilkan indikator buffering dan menahan koreksi drift agresif selama buffering berlangsung

### Requirement: Local file identity verification
Sistem SHALL menghitung identitas parsial file lokal secara non-blocking (nama file, ukuran byte, serta partial hash dari blok awal dan akhir file) untuk mendeteksi ketidakcocokan versi/episode antar peserta.

#### Scenario: Matching local files
- **WHEN** dua atau lebih peserta memuat file lokal dengan ukuran dan partial hash yang sama
- **THEN** UI menampilkan status kecocokan file positif untuk peserta tersebut

#### Scenario: Mismatched local files
- **WHEN** peserta memuat file lokal yang berbeda ukuran, durasi signifikan, atau partial hash dibandingkan referensi media aktif room
- **THEN** UI menampilkan peringatan mismatch yang jelas beserta perbandingan nama file/ukuran/durasi agar peserta dapat memuat file yang benar atau beralih ke mode screen-share fallback
