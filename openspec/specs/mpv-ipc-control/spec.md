# mpv-ipc-control Specification

## Purpose

Mengelola binary media player eksternal, lifecycle window `mpv` yang terkelola, serta komunikasi dua arah berbasis JSON IPC untuk memuat media lokal atau URL dan mengamati atau mengendalikan playback secara andal.

## Requirements

### Requirement: Binary discovery and manual configuration
Sistem SHALL mendeteksi ketersediaan executable `mpv` dan `yt-dlp` secara otomatis dari `PATH` maupun folder lokal aplikasi, mengizinkan pengguna memilih path manual, dan menampilkan status serta panduan unduh jika binary belum ditemukan.

#### Scenario: Binary found on PATH or local folder
- **WHEN** aplikasi melakukan pemeriksaan runtime saat startup atau refresh
- **THEN** aplikasi menampilkan status terdeteksi beserta path lengkap dan versi executable `mpv` serta `yt-dlp`

#### Scenario: Binary missing
- **WHEN** `mpv` tidak ditemukan di `PATH`, folder lokal, maupun path manual yang tersimpan
- **THEN** aplikasi menonaktifkan aksi peluncuran `mpv`, menampilkan peringatan yang jelas beserta tautan/panduan unduh, dan menyediakan tombol pilih path manual

#### Scenario: yt-dlp missing for streaming URL
- **WHEN** pengguna mencoba memuat URL non-direct (misalnya tautan YouTube) sementara `yt-dlp` tidak tersedia
- **THEN** aplikasi menginformasikan bahwa `yt-dlp` diperlukan dan mengarahkan pengguna ke pengaturan binary

### Requirement: Managed external mpv lifecycle
Sistem SHALL meluncurkan proses `mpv` sebagai window eksternal terkelola yang membuka kanal IPC lokal unik (Named Pipe di Windows) dan membersihkan proses tersebut saat sesi ditutup atau aplikasi keluar.

#### Scenario: Launch mpv and establish IPC
- **WHEN** pengguna memulai pemutaran atau membuka `mpv` dari aplikasi
- **THEN** backend menjalankan `mpv` dengan endpoint IPC unik, menunggu hingga kanal IPC siap menerima perintah, dan melaporkan status terhubung ke UI

#### Scenario: User closes external mpv window
- **WHEN** pengguna menutup window `mpv` secara manual
- **THEN** backend mendeteksi penutupan proses/IPC, menghentikan loop observasi dengan bersih, dan memperbarui status player peserta menjadi tidak siap tanpa membuat aplikasi companion crash

#### Scenario: Application exit cleanup
- **WHEN** pengguna menutup aplikasi Nobar
- **THEN** backend menutup kanal IPC dan menghentikan proses `mpv` anak yang diluncurkan oleh aplikasi

### Requirement: Media loading for local files and URLs
Sistem SHALL mendukung pemuatan file media lokal maupun direct URL/`yt-dlp` ke dalam instance `mpv` yang terkelola dan melaporkan error yang dapat dibaca jika media gagal dimuat.

#### Scenario: Load local media file
- **WHEN** pengguna memilih file video lokal
- **THEN** aplikasi mengirim perintah pemuatan file ke `mpv`, mengamati durasi/metadata media, dan memicu perhitungan partial hash file di latar belakang

#### Scenario: Load direct URL or yt-dlp source
- **WHEN** pengguna memasukkan URL media yang valid
- **THEN** aplikasi meneruskan URL ke `mpv` untuk diputar dan mengembalikan status error jika format/URL tidak dapat dibuka

### Requirement: Bidirectional property observation and control
Sistem SHALL mengamati perubahan properti playback (`pause`, `time-pos`, `duration`, `speed`, `paused-for-cache`, `eof-reached`) dari `mpv` secara real-time serta dapat menerapkan perintah `pause`, `seek`, dan `speed` tanpa menimbulkan umpan balik loop (echo loop).

#### Scenario: Remote command applied without echo
- **WHEN** backend menerapkan perintah `seek` atau `pause` yang berasal dari server sync ke `mpv`
- **THEN** backend menandai aksi tersebut sebagai berasal dari remote sehingga event `property-change` yang timbul tidak dikirim ulang ke server sebagai aksi lokal pengguna

#### Scenario: Local user interaction captured
- **WHEN** pengguna menekan pause atau melakukan seek langsung di window `mpv`
- **THEN** backend menangkap perubahan properti, meneruskannya ke engine sync sesuai aturan otoritas room, dan tidak langsung memutar balik aksi pengguna tersebut secara keliru
