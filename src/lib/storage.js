/**
 * Penyimpanan berkas (EPUB & sampul) di tabel `berkas` PostgreSQL.
 * Vercel/Cloudflare tidak punya disk permanen, dan dengan begini seluruh data karya ada di satu tempat.
 * Berkas diberi nama acak (uuid); mengganti berkas = nama baru, sehingga aman di-cache lama oleh CDN.
 * Unggahan sementara ditulis ke folder temp sistem (di Vercel: /tmp), lalu dipindah ke database.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { query } from '../db.js';

export const dir = { tmp: path.join(os.tmpdir(), 'frekuensi-unggah') };
export const POLA_KEY = { epub: /^[0-9a-f-]{36}\.epub$/, cover: /^[0-9a-f-]{36}\.webp$/ };
const MIME = { epub: 'application/epub+zip', cover: 'image/webp' };

const periksa = (jenis, key) => {
  if (!POLA_KEY[jenis]?.test(key)) throw new Error('Nama berkas tidak valid');
};

export const siapkanStorage = () => fs.promises.mkdir(dir.tmp, { recursive: true });
export const keyBaru = (ekstensi) => `${crypto.randomUUID()}.${ekstensi}`;
export const urlBerkas = (jenis, key) => `${config.publicBaseUrl}/files/${jenis}/${key}`;

export async function simpanBuffer(buffer, jenis, key) {
  periksa(jenis, key);
  await query('insert into berkas (jenis, key, mime, ukuran, data) values ($1, $2, $3, $4, $5)', [jenis, key, MIME[jenis], buffer.length, buffer]);
}
export async function pindahkan(tmpPath, jenis, key) {
  await simpanBuffer(await fs.promises.readFile(tmpPath), jenis, key);
  await fs.promises.rm(tmpPath, { force: true });
}
export async function hapus(jenis, key) {
  if (!key) return;
  periksa(jenis, key);
  await query('delete from berkas where jenis = $1 and key = $2', [jenis, key]);
}
export async function hapusTmp(tmpPath) {
  if (tmpPath) await fs.promises.rm(tmpPath, { force: true });
}
