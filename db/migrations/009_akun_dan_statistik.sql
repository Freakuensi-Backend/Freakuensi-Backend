-- 009: akun pengguna (login Google), pencapaian membaca, statistik pengunjung

-- Akun pengguna. Identitas utama = "sub" dari Google (stabil), bukan email.
create table pengguna (
  id              uuid primary key default gen_random_uuid(),
  google_sub      text not null unique check (char_length(google_sub) between 1 and 64),
  email           text not null check (char_length(email) <= 254),
  nama            text not null default '' check (char_length(nama) <= 200),
  foto            text not null default '' check (char_length(foto) <= 500),
  dibuat_pada     timestamptz not null default now(),
  login_terakhir  timestamptz not null default now(),
  jumlah_login    integer not null default 1
);
create index pengguna_email_idx on pengguna (lower(email));

-- Sesi login pengguna (token acak di browser; yang disimpan hanya hash-nya)
create table pengguna_sesi (
  id               bigint generated always as identity primary key,
  pengguna_id      uuid not null references pengguna (id) on delete cascade,
  token_hash       text not null unique,
  dibuat_pada      timestamptz not null default now(),
  terakhir_dipakai timestamptz not null default now(),
  kedaluwarsa_pada timestamptz not null,
  ip               text,
  user_agent       text
);
create index pengguna_sesi_pengguna_idx on pengguna_sesi (pengguna_id);

-- Identitas pembaca milik akun. Data baca (progres, penanda, anotasi) tetap di tabel lama,
-- hanya "pemiliknya" yang kini bisa berupa akun. Token anonim lama tetap berlaku.
alter table pembaca
  add column pengguna_id uuid unique references pengguna (id) on delete cascade,
  add column digabung_ke uuid references pembaca (id) on delete set null;

-- Penanda bahwa sebuah buku sudah tamat dibaca (persen >= 97)
alter table progres_baca add column selesai_pada timestamptz;
update progres_baca set selesai_pada = diperbarui_pada where persen >= 97;

-- Catatan aktivitas membaca per hari (untuk pencapaian: seberapa sering membaca)
create table aktivitas_baca (
  pembaca_id     uuid not null references pembaca (id) on delete cascade,
  tanggal        date not null,
  detik          integer not null default 0,
  jumlah_update  integer not null default 0,
  terakhir_catat timestamptz not null default now(),
  primary key (pembaca_id, tanggal)
);

-- Pesanan bisa dimiliki akun
alter table pesanan add column pengguna_id uuid references pengguna (id) on delete set null;
create index pesanan_pengguna_idx on pesanan (pengguna_id, dibuat_pada desc);
create index pesanan_email_idx on pesanan (lower(email));

-- Pengunjung situs (anonim). Hanya hash dari ID acak di browser yang disimpan.
create table pengunjung (
  id               bigint generated always as identity primary key,
  vid_hash         text not null unique,
  pertama_dilihat  timestamptz not null default now(),
  terakhir_dilihat timestamptz not null default now(),
  jumlah_kunjungan integer not null default 1,
  pengguna_id      uuid references pengguna (id) on delete set null,
  diabaikan        boolean not null default false  -- ditandai admin (uji/internal), tidak ikut dihitung
);
create index pengunjung_aktif_idx on pengunjung (terakhir_dilihat) where not diabaikan;
create index pengunjung_pengguna_idx on pengunjung (pengguna_id);

create table kunjungan_harian (
  tanggal         date primary key,
  pengunjung_unik integer not null default 0,
  kunjungan       integer not null default 0
);

-- Pengaturan situs (kunci → nilai JSON)
create table pengaturan (
  kunci text primary key,
  nilai jsonb not null,
  diperbarui_pada timestamptz not null default now()
);
insert into pengaturan (kunci, nilai) values
  ('statistik_tampil', 'true'::jsonb),
  ('statistik_ambang', '0'::jsonb);
