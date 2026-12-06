# Backend Frekuensi (Express + PostgreSQL)

Satu-satunya pemilik data. **CMS** menulis ke sini, **Landing** membaca dari sini.

```
CMS (admin)  ──/api/auth, /api/admin/*──▶  Backend  ◀──▶  PostgreSQL
Landing      ──/api/public, /api/books, /api/store, /api/reader, /files──▶  Backend
```

Semua data, termasuk gambar, EPUB, dan sampul, disimpan di database (tabel `media` dan `berkas`).
Tidak ada penyimpanan disk, jadi aman di Vercel/serverless.

## Lokal
```
cp .env.example .env        # isi DATABASE_URL dan SESSION_SECRET
npm install
npm run migrate             # buat/ perbarui tabel
npm run create-admin -- --email=kamu@contoh.com
npm run dev                 # http://localhost:4000
npm test                    # butuh TEST_DATABASE_URL (isinya DIHAPUS saat tes, jangan arahkan ke database asli)
```

## Vercel
Root Directory `Backend`. `api/index.js` + `vercel.json` menjalankan Express sebagai satu fungsi.

| Variabel | Isi |
|---|---|
| `DATABASE_URL` | connection string **pooled** dari penyedia database |
| `DATABASE_SSL` | `true` untuk database cloud |
| `SESSION_SECRET` | acak, minimal 32 karakter |
| `CORS_ORIGINS` | domain **Landing**, pisahkan koma (CMS tidak perlu: ia lewat proxy same-origin) |
| `STORE_PUBLIC_URL` | alamat Landing (tujuan kembali setelah bayar) |
| `MIDTRANS_*`, `BITESHIP_API_KEY`, `SMTP_*` | opsional, sesuai fitur toko |

Otomatis di Vercel: `TRUST_PROXY=1`, `PUBLIC_BASE_URL` = domain produksi proyek, batas unggah EPUB/sampul 4 MB
(fungsi Vercel hanya menerima isi request 4,5 MB; untuk file lebih besar perlu object storage seperti R2).

## Akun pengguna, pencapaian, dan statistik
Migrasi `009_akun_dan_statistik.sql` menambah tabel akun Google, sesi, aktivitas baca, pengunjung, dan pengaturan.
Jalankan `npm run migrate`, lalu (bila memakai user terbatas) `db/roles.sql` ulang.

| Endpoint | Fungsi |
|---|---|
| `GET /api/akun/config` | Client ID Google untuk landing |
| `POST /api/akun/google` | Masuk: kirim `credential` dari Google; opsional `tokenPembaca` (progres anonim ikut digabung) dan `vid` |
| `GET /api/akun/me`, `POST /api/akun/logout`, `DELETE /api/akun/me` | Profil, keluar, hapus akun |
| `GET /api/akun/pencapaian`, `GET /api/akun/progres` | Pencapaian membaca, progres per buku |
| `GET /api/akun/pesanan`, `POST /api/akun/pesanan/klaim` | Pesanan milik akun (tanpa alamat/telepon) |
| `GET /api/stats`, `POST /api/stats/ping` | Jumlah pengunjung & yang online (angka nyata) |
| `/api/admin/statistik/*` | Menu CMS: ringkasan, daftar akun & pengunjung, pengaturan tampilan, tandai uji, bersihkan data |

Token sesi akun dikirim lewat header `Authorization: Bearer …` dan juga diterima `/api/reader`, jadi progres baca
otomatis tersimpan ke akun. Token pembaca anonim lama tetap berlaku. Google ID token diverifikasi di server
(tanda tangan RS256, `aud`, `iss`, `exp`, `email_verified`).

Migrasi dijalankan dari komputer lokal ke database produksi: `npm run migrate` dengan `DATABASE_URL` produksi.
