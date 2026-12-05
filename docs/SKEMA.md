# Skema database (PostgreSQL)

Skema lengkap ada di `db/migrations/` (dijalankan `npm run migrate`, berurutan, sekali per berkas):

| Berkas | Isi |
| --- | --- |
| `001_init.sql` … `004_*.sql` | Akun admin, profil, Narasi, buku (katalog), musik, project, partnership, kolaborasi |
| `005_perpustakaan.sql` | Kolom EPUB di `buku` + `pembaca`, `progres_baca`, `penanda`, `anotasi` |
| `006_artwork_dan_lagu.sql` | `media` (gambar di database), `artwork`, `lagu` |
| `007_store.sql` | `produk`, `produk_varian`, `pesanan`, `pesanan_item`, `midtrans_notifikasi` |

## Perpustakaan (buku + pembaca)

```mermaid
erDiagram
  buku ||--o{ progres_baca : "dibaca"
  buku ||--o{ penanda : "ditandai"
  buku ||--o{ anotasi : "disorot"
  pembaca ||--o{ progres_baca : ""
  pembaca ||--o{ penanda : ""
  pembaca ||--o{ anotasi : ""

  buku {
    bigint id PK
    text slug UK "untuk /baca.html?slug="
    text judul
    text penulis
    text kategori
    text status "Terbit | Sedang ditulis | Segera"
    text epub_key "nama berkas di storage (uuid.epub)"
    bigint epub_size
    text epub_sha256 "cegah unggahan ganda"
    int epub_versi "naik tiap ganti berkas (cache locations)"
    text cover_key "uuid.webp di storage"
    int jumlah_kata
    text hak_cipta "domain_publik | lisensi_terbuka | izin_penulis | karya_sendiri"
    text sumber "wajib bila ada EPUB"
    text lisensi
    bool published
  }
  pembaca {
    uuid id PK
    text token_hash UK "hash token acak di browser pembaca"
  }
  progres_baca {
    uuid pembaca_id PK,FK
    bigint buku_id PK,FK
    text cfi "posisi EPUB CFI"
    real persen
  }
  penanda {
    bigint id PK
    uuid pembaca_id FK
    bigint buku_id FK
    text cfi UK "unik per pembaca+buku"
    text label
    real persen
  }
  anotasi {
    bigint id PK
    uuid pembaca_id FK
    bigint buku_id FK
    text cfi_range
    text teks "kutipan yang disorot"
    text catatan
    text warna "kuning | hijau | biru | pink"
  }
```

Aturan yang dijaga database: `CHECK (epub_key IS NULL OR (hak_cipta <> 'belum_ditentukan' AND sumber <> ''))` —
buku ber-EPUB wajib punya status hak cipta dan sumber. Semua data pembaca terhapus otomatis (`ON DELETE CASCADE`)
bila bukunya dihapus atau pembaca menghapus datanya (`DELETE /api/reader/me`).

## Art Work, lagu, dan gambar di database

```mermaid
erDiagram
  artwork ||--o{ media : "pemilik (owner='artwork')"
  produk ||--o{ media : "pemilik (owner='produk')"
  media {
    uuid id PK
    text owner "artwork | produk"
    bigint owner_id
    text varian "penuh | mini"
    text mime "image/webp"
    int lebar
    int tinggi
    bytea data "gambar disimpan di database"
    int urutan
  }
  artwork {
    bigint id PK
    text judul
    text pencipta
    text instagram "username, divalidasi ^[A-Za-z0-9._]{1,30}$"
    uuid gambar_id
    uuid mini_id
    bool published
  }
  lagu {
    bigint id PK
    text judul
    text url "tautan lagu SoundCloud"
    int urutan
    bool published
  }
```

Gambar selalu dibaca ulang dan dikodekan ke WebP di server (ukuran penuh maks. 1800 px, mini 480 px),
sehingga metadata EXIF/GPS terbuang dan isi benar-benar gambar.

## Store

```mermaid
erDiagram
  produk ||--|{ produk_varian : "punya"
  pesanan ||--|{ pesanan_item : "berisi"
  produk_varian ||--o{ pesanan_item : "dibeli (SET NULL)"
  produk {
    bigint id PK
    text slug UK
    text nama
    text kategori "apparel | kopi | kaset | vinyl"
    text subkategori
    text artis_merek
    bool published
  }
  produk_varian {
    bigint id PK
    bigint produk_id FK
    text nama "M / 250g / Standar"
    int harga "rupiah"
    int stok
    int berat_gram "untuk ongkir"
  }
  pesanan {
    bigint id PK
    text kode UK "FRK-YYMMDD-XXXXXX"
    text status "menunggu_pembayaran | dibayar | diproses | dikirim | selesai | batal | kedaluwarsa"
    text nama
    text alamat
    text kode_pos
    text telepon "62xxxxxxxxxx"
    text email
    text kurir_kode
    text layanan_kode
    text layanan_tipe "reguler | ekspres | kargo | hemat"
    text estimasi
    int subtotal
    int ongkir
    int biaya_layanan "5000"
    int total
    text status_token "akses halaman status (tanpa data pribadi)"
    text snap_token
    text resi
  }
  pesanan_item {
    bigint id PK
    bigint pesanan_id FK
    bigint varian_id FK
    text produk_nama "salinan saat dibeli"
    int harga "salinan saat dibeli"
    int qty
  }
```

`midtrans_notifikasi` mencatat setiap notifikasi Midtrans (sah atau tidak) untuk telusur masalah pembayaran.
`pesanan` memuat data pribadi pembeli: hanya admin yang bisa membacanya; hapus berkala sesuai kebutuhan.
