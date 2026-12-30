# room-management Specification

## Purpose

Mengelola room watch party ephemeral in-memory sehingga pengguna dapat membuat atau bergabung ke sesi bersama menggunakan kode room, nickname, dan opsional password tanpa memerlukan akun atau database.

## Requirements

### Requirement: Create ephemeral room
Sistem SHALL mengizinkan pengguna membuat room baru dengan nickname dan password opsional, lalu menghasilkan kode room unik serta menetapkan pembuat room sebagai Host pertama.

#### Scenario: Successful room creation
- **WHEN** pengguna mengirim permintaan buat room dengan nickname valid dan tanpa password
- **THEN** server membuat room baru in-memory, mengembalikan kode room unik, menetapkan pengguna sebagai Host, dan memasukkan pengguna ke daftar peserta room

#### Scenario: Room creation with password
- **WHEN** pengguna membuat room dengan password non-kosong
- **THEN** server menyimpan hash password in-memory dan menolak peserta baru yang tidak menyertakan password yang cocok

### Requirement: Join existing room
Sistem SHALL mengizinkan pengguna bergabung ke room aktif menggunakan kode room, nickname, dan password jika room diproteksi, selama kapasitas room belum penuh.

#### Scenario: Successful join
- **WHEN** pengguna mengirim kode room yang aktif, nickname valid, dan password sesuai (jika disyaratkan)
- **THEN** pengguna menerima snapshot state room terkini (daftar peserta, Host aktif, pengaturan kontrol, state playback, dan antrean playlist) dan peserta lain menerima notifikasi kehadiran

#### Scenario: Invalid room code or password
- **WHEN** pengguna mencoba bergabung dengan kode room yang tidak ditemukan atau password yang salah
- **THEN** server menolak koneksi room dengan kode error terstruktur tanpa mengubah state room

#### Scenario: Duplicate nickname handling
- **WHEN** pengguna mencoba bergabung dengan nickname yang sudah dipakai di room tersebut
- **THEN** server mengembalikan error konflik nickname atau membedakannya secara deterministik sesuai kontrak pesan agar identitas peserta tetap unik di UI

#### Scenario: Room capacity enforcement
- **WHEN** room sudah mencapai batas kapasitas peserta (soft cap 8 peserta untuk mode voice/MVP)
- **THEN** server menolak peserta baru dengan pesan kapasitas penuh

### Requirement: Host assignment and transfer
Sistem SHALL selalu memiliki tepat satu Host aktif selama room berisi minimal satu peserta, dan SHALL memindahkan peran Host secara otomatis jika Host saat ini keluar atau terputus.

#### Scenario: Host disconnects
- **WHEN** Host keluar atau koneksi WebSocket Host terputus melewati batas timeout
- **THEN** server mempromosikan peserta aktif tertua berikutnya menjadi Host dan menyiarkan perubahan Host ke seluruh peserta

#### Scenario: Last participant leaves
- **WHEN** peserta terakhir meninggalkan room
- **THEN** server menghapus seluruh state room dan password dari memori

### Requirement: Host-only control toggle
Sistem SHALL menyediakan mode kontrol demokratis sebagai default (semua peserta boleh mengendalikan playback dan playlist) dan mengizinkan Host mengaktifkan atau menonaktifkan mode "Host-only control" per room.

#### Scenario: Host toggles control mode
- **WHEN** Host mengaktifkan mode "Host-only control"
- **THEN** server memperbarui state room, menyiarkan status terbaru ke semua peserta, dan menolak perintah playback atau perubahan antrean dari peserta non-Host

#### Scenario: Non-host attempts toggle
- **WHEN** peserta non-Host mencoba mengubah mode "Host-only control"
- **THEN** server menolak permintaan tersebut dengan error tidak memiliki izin
