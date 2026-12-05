-- EPUB dan sampul disimpan di database (Vercel/Cloudflare tidak punya disk permanen).
-- Kolom buku.epub_key / buku.cover_key tetap menjadi penunjuk ke baris di sini.
create table if not exists berkas (
  jenis      text        not null check (jenis in ('epub', 'cover')),
  key        text        not null,
  mime       text        not null,
  ukuran     bigint      not null,
  data       bytea       not null,
  created_at timestamptz not null default now(),
  primary key (jenis, key)
);
-- EPUB/WebP sudah terkompresi: simpan apa adanya supaya pembacaan sebagian (Range) cepat
alter table berkas alter column data set storage external;
