# room-chat-queue Specification

## Purpose

Menyediakan komunikasi teks yang reliabel serta pengelolaan antrean media bersama di dalam room melalui koneksi WebSocket server sehingga semua peserta selalu menerima urutan pesan dan daftar putar yang konsisten.

## Requirements

### Requirement: Reliable ordered room chat
Sistem SHALL mengirimkan pesan chat teks melalui koneksi WebSocket authoritative server sehingga seluruh peserta menerima urutan pesan yang konsisten termasuk ketika koneksi WebRTC P2P gagal terbentuk.

#### Scenario: Send and broadcast chat message
- **WHEN** peserta mengirim pesan teks non-kosong di dalam batas panjang maksimum
- **THEN** server memvalidasi pesan, menyertakan ID pengirim, nickname, dan timestamp server, lalu menyiarkan pesan ke seluruh peserta di room

#### Scenario: Empty or oversized message rejected
- **WHEN** peserta mencoba mengirim pesan kosong atau melebihi batas panjang yang ditentukan
- **THEN** sistem menolak pengiriman dan menampilkan umpan balik validasi singkat tanpa menyiarkan pesan ke room

#### Scenario: System event notices in chat
- **WHEN** terjadi peristiwa penting room (peserta bergabung/keluar, perpindahan Host, pergantian media, atau perubahan toggle kontrol)
- **THEN** UI menampilkan baris notifikasi sistem yang terpisah secara visual dari pesan chat pengguna

### Requirement: Shared playlist queue management
Sistem SHALL memelihara antrean media bersama di memori room yang mendukung tambah item (URL atau referensi file lokal), hapus item, ubah urutan, dan memilih item untuk diputar sebagai media aktif.

#### Scenario: Add item to queue
- **WHEN** peserta yang berizin menambahkan URL atau metadata file lokal ke antrean
- **THEN** server menambahkan item ke urutan antrean room dan menyiarkan daftar antrean terbaru ke semua peserta

#### Scenario: Remove or play queue item
- **WHEN** peserta yang berizin memilih item antrean untuk diputar atau menghapusnya
- **THEN** server memperbarui media aktif room (atau menghapus item dari antrean) dan menyiarkan state terbaru ke seluruh peserta

#### Scenario: Host-only restriction applies to queue
- **WHEN** mode "Host-only control" aktif dan peserta non-Host mencoba memodifikasi atau memutar item antrean
- **THEN** server menolak aksi tersebut dengan error tidak memiliki izin
