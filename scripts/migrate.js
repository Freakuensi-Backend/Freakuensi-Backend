/**
 * Menjalankan migrasi database.
 * Memakai MIGRATE_DATABASE_URL (user pemilik database) kalau diisi, kalau tidak DATABASE_URL.
 * Dengan begitu aplikasi sehari-hari bisa memakai user berhak terbatas (lihat db/roles.sql).
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const url = process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL;
if (!url) {
  console.error('Isi DATABASE_URL (atau MIGRATE_DATABASE_URL) di .env');
  process.exit(1);
}

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

const pool = new pg.Pool({
  connectionString: url,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : undefined,
  max: 1
});
const client = await pool.connect();
try {
  await client.query(`create table if not exists schema_migrations (
    nama text primary key, dijalankan_pada timestamptz not null default now())`);
  const { rows } = await client.query('select nama from schema_migrations');
  const sudah = new Set(rows.map((r) => r.nama));

  let jumlah = 0;
  for (const f of files) {
    if (sudah.has(f)) continue;
    console.log(`Menjalankan ${f} ...`);
    await client.query('begin');
    try {
      await client.query(fs.readFileSync(path.join(dir, f), 'utf8'));
      await client.query('insert into schema_migrations (nama) values ($1)', [f]);
      await client.query('commit');
      jumlah++;
    } catch (err) {
      await client.query('rollback');
      throw err;
    }
  }
  console.log(jumlah ? `Selesai: ${jumlah} migrasi dijalankan.` : 'Database sudah up to date.');
  if (jumlah && process.env.MIGRATE_DATABASE_URL) {
    console.log('Ingat: jalankan ulang db/roles.sql supaya user aplikasi mendapat hak atas tabel baru.');
  }
} finally {
  client.release();
  await pool.end();
}
