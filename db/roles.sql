-- Hak akses minimal untuk aplikasi CMS (prinsip least privilege).
--
-- Tujuannya: kalau aplikasi suatu hari berhasil dibobol, penyerang TIDAK bisa
-- menghapus/mengubah struktur tabel (DROP/ALTER), dan tidak bisa menghapus atau
-- mengubah log aktivitas. Migrasi tetap dijalankan dengan user pemilik database.
--
-- Cara pakai (sekali saja), sebagai user pemilik/superuser PostgreSQL:
--   1) buat user aplikasi (ganti password):
--        create role cms_app login password 'GANTI-PASSWORD-KUAT';
--   2) sambung ke database, lalu jalankan file ini:
--        psql -d "CMS_freakuensi" -f db/roles.sql
--   3) di .env:  DATABASE_URL=postgres://cms_app:PASSWORD@localhost:5432/CMS_freakuensi
--                MIGRATE_DATABASE_URL=postgres://<user-pemilik>:PASSWORD@localhost:5432/CMS_freakuensi
-- Jalankan ulang file ini setiap kali ada migrasi yang menambah tabel.

revoke all on schema public from public;
grant usage on schema public to cms_app;

grant select, insert, update, delete on all tables in schema public to cms_app;
grant usage, select on all sequences in schema public to cms_app;

-- Tabel baru yang dibuat migrasi berikutnya otomatis ikut mendapat hak ini
alter default privileges in schema public grant select, insert, update, delete on tables to cms_app;
alter default privileges in schema public grant usage, select on sequences to cms_app;

-- Log aktivitas hanya boleh ditambah dan dibaca (tidak bisa diubah atau dihapus oleh aplikasi)
revoke update, delete, truncate on audit_log from cms_app;
-- Riwayat migrasi tidak perlu disentuh aplikasi
revoke all on schema_migrations from cms_app;
