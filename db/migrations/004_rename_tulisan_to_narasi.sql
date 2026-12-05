DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'tulisan') THEN
    ALTER TABLE tulisan RENAME TO narasi;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'tulisan_publik_idx') THEN
    ALTER INDEX tulisan_publik_idx RENAME TO narasi_publik_idx;
  END IF;
END
$$;
