-- 006: Art Work (gambar disimpan di database) dan daftar lagu SoundCloud

-- Gambar disimpan sebagai bytea. Setiap gambar punya dua varian (penuh & mini) yang sudah
-- diperkecil dan dikodekan ulang ke WebP di server (metadata EXIF/GPS ikut terbuang).
create table media (
  id          uuid primary key default gen_random_uuid(),
  owner       text   not null check (owner in ('artwork', 'produk')),
  owner_id    bigint not null,
  varian      text   not null check (varian in ('penuh', 'mini')),
  mime        text   not null check (mime in ('image/webp', 'image/jpeg', 'image/png')),
  lebar       integer not null,
  tinggi      integer not null,
  data        bytea  not null,
  urutan      integer not null default 0,
  dibuat_pada timestamptz not null default now()
);
create index media_owner_idx on media (owner, owner_id, varian, urutan);

create table artwork (
  id         bigint generated always as identity primary key,
  judul      text not null check (char_length(judul) between 1 and 200),
  pencipta   text not null default '' check (char_length(pencipta) <= 120),
  instagram  text not null default '' check (instagram = '' or instagram ~ '^[A-Za-z0-9._]{1,30}$'),
  deskripsi  text not null default '' check (char_length(deskripsi) <= 2000),
  tahun      text not null default '' check (tahun = '' or tahun ~ '^[0-9]{4}$'),
  gambar_id  uuid,
  mini_id    uuid,
  lebar      integer,
  tinggi     integer,
  published  boolean not null default true,
  urutan     integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index artwork_publik_idx on artwork (published, urutan);

-- Daftar lagu SoundCloud untuk pemutar (judul ditampilkan di beranda)
create table lagu (
  id         bigint generated always as identity primary key,
  judul      text not null check (char_length(judul) between 1 and 200),
  url        text not null check (char_length(url) <= 500),
  published  boolean not null default true,
  urutan     integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index lagu_publik_idx on lagu (published, urutan);

-- Lagu beranda lama (satu tautan) dipindahkan menjadi lagu pertama dalam daftar
insert into lagu (judul, url, urutan)
select initcap(replace(regexp_replace(lagu_beranda, '^.*/', ''), '-', ' ')), lagu_beranda, 1
  from profil
 where lagu_beranda <> '' and not exists (select 1 from lagu);
