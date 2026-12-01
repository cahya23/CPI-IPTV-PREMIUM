CPI IPTV PREMIUM

Developed by Cahya Purna Irawan

CPI IPTV PREMIUM adalah aplikasi pemutar IPTV berbasis web yang dapat dijalankan melalui Android menggunakan Termux dan Node.js.

Fitur

- Live TV
- Movies
- Series
- Video player berbasis web
- Dukungan subtitle
- Konversi video HLS
- Akses melalui browser

Persyaratan

- Android
- Termux
- Node.js
- Koneksi internet
- Akun IPTV pribadi yang kompatibel

Instalasi Termux

Perbarui paket:

pkg update && pkg upgrade -y

Instal kebutuhan:

pkg install git nodejs -y

Izinkan akses penyimpanan:

termux-setup-storage

Download proyek:

git clone https://github.com/cahya23/CPI-IPTV-PREMIUM.git

Masuk folder:

cd CPI-IPTV-PREMIUM

Instal dependensi:

npm install

Menjalankan aplikasi

npm start

Buka browser Android:

http://127.0.0.1:3000

Konfigurasi

Gunakan akun IPTV milik sendiri yang kompatibel dengan aplikasi.

Jangan membagikan username, password, atau alamat server IPTV kepada orang lain.

Catatan

- Pastikan koneksi internet stabil.
- Jangan menghapus file utama aplikasi.
- File sementara akan dibuat saat pemutaran berlangsung.
- Fitur dan kompatibilitas subtitle bergantung pada sumber stream.

Pengembang

Cahya Purna Irawan

Project: CPI IPTV PREMIUM

GitHub: https://github.com/cahya23/CPI-IPTV-PREMIUM

© 2026 CPI IPTV PREMIUM
