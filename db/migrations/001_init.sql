-- Skema awal CMS Frekuensi (Anggit Putera)
-- Dijalankan lewat:  npm run migrate

-- Akun admin CMS. password_changed_at dipakai untuk membatalkan sesi lama setelah ganti password.
create table admins (
  id                  bigint generated always as identity primary key,
  email               text not null unique check (email = lower(email) and char_length(email) <= 254),
  password_hash       text not null,
  password_changed_at timestamptz not null default now(),
  created_at          timestamptz not null default now()
);

-- Profil situs: selalu tepat satu baris (id = 1).
create table profil (
  id         smallint primary key default 1 check (id = 1),
  nama       text not null default 'Anggit Putera' check (char_length(nama) between 1 and 120),
  soundcloud text not null default '' check (char_length(soundcloud) <= 500),
  email      text not null default '' check (char_length(email) <= 254),
  updated_at timestamptz not null default now()
);
insert into profil (id) values (1);

create table Narasi (
  id         bigint generated always as identity primary key,
  judul      text    not null check (char_length(judul) between 1 and 200),
  jenis      text    not null check (char_length(jenis) between 1 and 40),
  tanggal    date    not null,
  ringkas    text    not null default '' check (char_length(ringkas) <= 2000),
  tautan     text    not null default '' check (char_length(tautan) <= 500),
  contoh     boolean not null default false,
  published  boolean not null default true,
  urutan     integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index Narasi_publik_idx on Narasi (published, tanggal desc);

create table buku (
  id         bigint generated always as identity primary key,
  judul      text    not null check (char_length(judul) between 1 and 200),
  status     text    not null check (char_length(status) between 1 and 40),
  tahun      text    not null default '' check (tahun = '' or tahun ~ '^[0-9]{4}$'),
  warna      text    not null default 'sun' check (warna in ('sun','pink','sky','mint','orange')),
  ringkas    text    not null default '' check (char_length(ringkas) <= 2000),
  tautan     text    not null default '' check (char_length(tautan) <= 500),
  contoh     boolean not null default false,
  published  boolean not null default true,
  urutan     integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index buku_publik_idx on buku (published, urutan);

create table musik (
  id         bigint generated always as identity primary key,
  judul      text    not null check (char_length(judul) between 1 and 200),
  jenis      text    not null check (char_length(jenis) between 1 and 40),
  tahun      text    not null default '' check (tahun = '' or tahun ~ '^[0-9]{4}$'),
  ringkas    text    not null default '' check (char_length(ringkas) <= 2000),
  tautan     text    not null default '' check (char_length(tautan) <= 500),
  contoh     boolean not null default false,
  published  boolean not null default true,
  urutan     integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index musik_publik_idx on musik (published, urutan);

create table project (
  id         bigint generated always as identity primary key,
  nama       text    not null check (char_length(nama) between 1 and 200),
  peran      text    not null default '' check (char_length(peran) <= 80),
  tahun      text    not null default '' check (tahun = '' or tahun ~ '^[0-9]{4}$'),
  tag        text[]  not null default '{}' check (cardinality(tag) <= 10),
  ringkas    text    not null default '' check (char_length(ringkas) <= 2000),
  tautan     text    not null default '' check (char_length(tautan) <= 500),
  contoh     boolean not null default false,
  published  boolean not null default true,
  urutan     integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index project_publik_idx on project (published, urutan);

create table partnership (
  id         bigint generated always as identity primary key,
  nama       text    not null check (char_length(nama) between 1 and 200),
  bentuk     text    not null default '' check (char_length(bentuk) <= 80),
  ringkas    text    not null default '' check (char_length(ringkas) <= 2000),
  tautan     text    not null default '' check (char_length(tautan) <= 500),
  warna      text    not null default 'sun' check (warna in ('sun','pink','sky','mint','orange')),
  contoh     boolean not null default false,
  published  boolean not null default true,
  urutan     integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index partnership_publik_idx on partnership (published, urutan);

-- Daftar "Bisa diajak untuk ..." di halaman Partnership
create table kolaborasi (
  id         bigint generated always as identity primary key,
  nama       text    not null check (char_length(nama) between 1 and 80),
  published  boolean not null default true,
  urutan     integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index kolaborasi_publik_idx on kolaborasi (published, urutan);
