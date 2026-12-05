-- 002: sesi sisi-server, kunci akun, log aktivitas, lagu beranda, dan kolom katalog buku

-- Lagu beranda (tautan SoundCloud) yang diputar otomatis di beranda landing
alter table profil
  add column lagu_beranda text not null default '' check (char_length(lagu_beranda) <= 500);

-- Katalog buku (penulis, kategori, gambar sampul opsional)
alter table buku
  add column penulis  text not null default '' check (char_length(penulis) <= 120),
  add column kategori text not null default '' check (char_length(kategori) <= 60),
  add column sampul   text not null default '' check (char_length(sampul) <= 500);

-- Pembatasan percobaan login per akun
alter table admins
  add column failed_attempts integer not null default 0,
  add column locked_until    timestamptz;

-- Sesi login disimpan di server: logout benar-benar mencabut sesi, dan bisa dicabut kapan saja.
-- Yang disimpan hanya hash token, bukan token aslinya.
create table sessions (
  id           bigint generated always as identity primary key,
  admin_id     bigint not null references admins (id) on delete cascade,
  token_hash   text   not null unique,
  csrf_token   text   not null,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  ip           text,
  user_agent   text
);
create index sessions_admin_idx on sessions (admin_id);
create index sessions_expires_idx on sessions (expires_at);

-- Catatan aktivitas: login, ganti password, tambah/ubah/hapus data
create table audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  admin_id   bigint references admins (id) on delete set null,
  email      text,
  action     text not null,
  target     text,
  detail     jsonb,
  ip         text,
  user_agent text
);
create index audit_log_at_idx on audit_log (at desc);
