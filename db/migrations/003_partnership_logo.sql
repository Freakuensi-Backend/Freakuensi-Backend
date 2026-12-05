-- Logo gambar per mitra partnership.
-- Diganti dari doodle huruf pertama ke gambar/logo asli.
-- Kolom pakai default '' (string kosong) sehingga baris lama otomatis
-- tetap memakai doodle; hanya baris yang diisi gambarnya yang pakai <img>.
ALTER TABLE partnership
  ADD COLUMN IF NOT EXISTS gambar text NOT NULL DEFAULT '',
  ADD CONSTRAINT partnership_gambar_max CHECK (char_length(gambar) <= 500);
