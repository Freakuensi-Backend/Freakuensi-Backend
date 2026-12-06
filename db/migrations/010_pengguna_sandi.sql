-- 010: pendaftaran dan login dengan username + password (tanpa Google)
-- google_sub menjadi nullable karena pengguna sandi tidak punya akun Google.
alter table pengguna alter column google_sub drop not null;
alter table pengguna add column username text unique check (char_length(username) between 3 and 40);
alter table pengguna add column password_hash text;
create index pengguna_username_idx on pengguna (lower(username));

-- Komentar: pengguna yang daftar lewat sandi memiliki google_sub NULL dan password_hash terisi.
-- Pengguna Google memiliki google_sub terisi dan password_hash NULL.
