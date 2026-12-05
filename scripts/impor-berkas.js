/**
 * Memindahkan EPUB dan sampul lama dari folder ./storage (masa penyimpanan disk) ke tabel `berkas`.
 *   npm run impor-berkas -- ./storage
 * Aman dijalankan ulang: berkas yang sudah ada dilewati. Hapus skrip ini setelah semua pindah.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pool, query } from '../src/db.js';
import { POLA_KEY, simpanBuffer } from '../src/lib/storage.js';

const akar = path.resolve(process.argv[2] || './storage');
let pindah = 0;
let lewat = 0;
for (const jenis of ['epub', 'cover']) {
  const folder = path.join(akar, jenis);
  if (!fs.existsSync(folder)) continue;
  for (const key of fs.readdirSync(folder).filter((f) => POLA_KEY[jenis].test(f))) {
    if ((await query('select 1 from berkas where jenis = $1 and key = $2', [jenis, key])).rowCount) { lewat++; continue; }
    await simpanBuffer(fs.readFileSync(path.join(folder, key)), jenis, key);
    pindah++;
  }
}
console.log(`Selesai: ${pindah} berkas dipindahkan, ${lewat} sudah ada.`);
await pool.end();
