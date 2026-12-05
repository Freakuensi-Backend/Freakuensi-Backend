-- 005: perpustakaan digital — metadata EPUB di tabel buku + data pembaca (progres, penanda, anotasi)

alter table buku
  add column slug         text,
  add column epub_key     text,                                  -- nama berkas di storage (uuid.epub)
  add column epub_size    bigint,
  add column epub_sha256  text,
  add column epub_versi   integer not null default 0,            -- naik tiap ganti berkas; dipakai cache locations di browser
  add column cover_key    text,                                  -- nama berkas sampul di storage (uuid.webp)
  add column bahasa       text not null default '' check (char_length(bahasa) <= 20),
  add column penerbit     text not null default '' check (char_length(penerbit) <= 200),
  add column identifier   text not null default '' check (char_length(identifier) <= 200),
  add column jumlah_kata  integer check (jumlah_kata is null or jumlah_kata >= 0),
  add column hak_cipta    text not null default 'belum_ditentukan'
                          check (hak_cipta in ('belum_ditentukan','domain_publik','lisensi_terbuka','izin_penulis','karya_sendiri')),
  add column sumber       text not null default '' check (char_length(sumber) <= 500),
  add column lisensi      text not null default '' check (char_length(lisensi) <= 200);

-- slug untuk buku yang sudah ada
update buku set slug = trim(both '-' from left(trim(both '-' from lower(regexp_replace(judul, '[^a-zA-Z0-9]+', '-', 'g'))), 60)) || '-' || id;
update buku set slug = 'buku-' || id where slug is null or slug = '' or slug like '-%';
alter table buku alter column slug set not null;
create unique index buku_slug_uq on buku (slug);

-- Buku yang bisa dibaca WAJIB punya status hak cipta dan sumber
alter table buku add constraint buku_epub_hak_cipta_chk
  check (epub_key is null or (hak_cipta <> 'belum_ditentukan' and char_length(sumber) > 0));

-- Pembaca anonim: identitasnya hanya token acak di browser; yang disimpan di sini hanya hash-nya.
create table pembaca (
  id             uuid primary key default gen_random_uuid(),
  token_hash     text not null unique,
  dibuat_pada    timestamptz not null default now(),
  terakhir_aktif timestamptz not null default now()
);

create table progres_baca (
  pembaca_id      uuid   not null references pembaca (id) on delete cascade,
  buku_id         bigint not null references buku (id) on delete cascade,
  cfi             text   not null check (char_length(cfi) between 1 and 600),
  persen          real   not null check (persen between 0 and 100),
  diperbarui_pada timestamptz not null default now(),
  primary key (pembaca_id, buku_id)
);

create table penanda (
  id          bigint generated always as identity primary key,
  pembaca_id  uuid   not null references pembaca (id) on delete cascade,
  buku_id     bigint not null references buku (id) on delete cascade,
  cfi         text   not null check (char_length(cfi) between 1 and 600),
  label       text   not null default '' check (char_length(label) <= 200),
  persen      real   check (persen is null or persen between 0 and 100),
  dibuat_pada timestamptz not null default now()
);
create unique index penanda_unik on penanda (pembaca_id, buku_id, cfi);

create table anotasi (
  id              bigint generated always as identity primary key,
  pembaca_id      uuid   not null references pembaca (id) on delete cascade,
  buku_id         bigint not null references buku (id) on delete cascade,
  cfi_range       text   not null check (char_length(cfi_range) between 1 and 600),
  teks            text   not null default '' check (char_length(teks) <= 1500),
  catatan         text   not null default '' check (char_length(catatan) <= 2000),
  warna           text   not null default 'kuning' check (warna in ('kuning','hijau','biru','pink')),
  dibuat_pada     timestamptz not null default now(),
  diperbarui_pada timestamptz not null default now()
);
create index anotasi_idx on anotasi (pembaca_id, buku_id);
