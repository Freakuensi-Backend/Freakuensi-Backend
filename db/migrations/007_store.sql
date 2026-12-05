-- 007: Store — produk, varian, pesanan

create table produk (
  id          bigint generated always as identity primary key,
  slug        text not null unique,
  nama        text not null check (char_length(nama) between 1 and 200),
  kategori    text not null check (kategori in ('apparel', 'kopi', 'kaset', 'vinyl')),
  subkategori text not null default '' check (char_length(subkategori) <= 60),
  artis_merek text not null default '' check (char_length(artis_merek) <= 120),
  deskripsi   text not null default '' check (char_length(deskripsi) <= 4000),
  published   boolean not null default true,
  urutan      integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index produk_publik_idx on produk (published, kategori, urutan);

-- Setiap produk punya minimal satu varian (ukuran, berat kopi, edisi...) yang menyimpan harga, stok, dan berat
create table produk_varian (
  id         bigint generated always as identity primary key,
  produk_id  bigint not null references produk (id) on delete cascade,
  nama       text not null default 'Standar' check (char_length(nama) between 1 and 80),
  sku        text not null default '' check (char_length(sku) <= 60),
  harga      integer not null check (harga >= 0 and harga <= 100000000),
  stok       integer not null default 0 check (stok >= 0),
  berat_gram integer not null check (berat_gram between 1 and 100000),
  urutan     integer not null default 0
);
create index produk_varian_idx on produk_varian (produk_id, urutan);

create table pesanan (
  id                 bigint generated always as identity primary key,
  kode               text not null unique,
  status             text not null default 'menunggu_pembayaran'
                     check (status in ('menunggu_pembayaran','dibayar','diproses','dikirim','selesai','batal','kedaluwarsa')),
  nama               text not null,
  alamat             text not null,
  kode_pos           text not null check (kode_pos ~ '^[0-9]{5}$'),
  telepon            text not null,
  email              text not null,
  catatan            text not null default '',
  kurir_kode         text not null,
  kurir_nama         text not null,
  layanan_kode       text not null,
  layanan_nama       text not null,
  layanan_tipe       text not null,
  estimasi           text not null default '',
  subtotal           integer not null check (subtotal >= 0),
  ongkir             integer not null check (ongkir >= 0),
  biaya_layanan      integer not null check (biaya_layanan >= 0),
  total              integer not null check (total >= 0),
  berat_total_gram   integer not null,
  status_token       text not null,
  snap_token         text,
  snap_redirect_url  text,
  metode_bayar       text,
  resi               text not null default '',
  email_terkirim_pada timestamptz,
  dibuat_pada        timestamptz not null default now(),
  dibayar_pada       timestamptz,
  kedaluwarsa_pada   timestamptz not null,
  diperbarui_pada    timestamptz not null default now()
);
create index pesanan_status_idx on pesanan (status, dibuat_pada desc);

-- Salinan nama & harga saat dibeli, supaya riwayat tetap benar walau produk diubah/dihapus
create table pesanan_item (
  id           bigint generated always as identity primary key,
  pesanan_id   bigint not null references pesanan (id) on delete cascade,
  varian_id    bigint references produk_varian (id) on delete set null,
  produk_nama  text not null,
  varian_nama  text not null,
  harga        integer not null,
  qty          integer not null check (qty > 0),
  berat_gram   integer not null
);
create index pesanan_item_idx on pesanan_item (pesanan_id);

-- Jejak notifikasi dari Midtrans (untuk telusur masalah pembayaran)
create table midtrans_notifikasi (
  id           bigint generated always as identity primary key,
  order_id     text,
  sah          boolean not null,
  payload      jsonb,
  diterima_pada timestamptz not null default now()
);
