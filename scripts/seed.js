/**
 * Mengisi database dengan konten awal.
 *   npm run seed                              → dari db/seed-data.json (isi landing-mu saat ini)
 *   npm run seed -- --dari=../Landing/data.js → dari file data.js landing manapun
 * Aman dijalankan berulang: tabel yang sudah berisi tidak disentuh.
 * Setiap baris diperiksa dengan aturan validasi yang sama seperti CMS.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/db.js';
import { profilSpec, resources } from '../src/resources.js';
import { validate, ValidationError } from '../src/validate.js';

const akar = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dari = process.argv.find((a) => a.startsWith('--dari='))?.slice(7);
const sumber = dari ? path.resolve(dari) : path.join(akar, 'db', 'seed-data.json');

function muat(file) {
  const isi = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.json')) return JSON.parse(isi);
  const w = {};
  vm.runInNewContext(isi, { window: w });
  return w.KARYA;
}

const DATA = muat(sumber);
console.log(`Sumber data: ${sumber}`);

async function kosong(client, tabel) {
  const { rows } = await client.query(`select count(*)::int as n from ${tabel}`);
  return rows[0].n === 0;
}

async function isi(client, key) {
  const r = resources[key];
  const daftar = DATA[key] || [];
  if (!(await kosong(client, r.table))) return console.log(`- ${key}: sudah ada isi, dilewati`);
  const cols = [...r.fields.map((f) => f.name), 'published'];
  let urutan = 1;
  for (const item of daftar) {
    const mentah = typeof item === 'string' ? { nama: item } : item;
    let bersih;
    try {
      bersih = validate(r, mentah);
    } catch (err) {
      if (err instanceof ValidationError) {
        throw new Error(`Data "${key}" tidak valid (${JSON.stringify(mentah).slice(0, 80)}...): ${JSON.stringify(err.errors)}`);
      }
      throw err;
    }
    await client.query(
      `insert into ${r.table} (${cols.join(', ')}, urutan)
       values (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1})`,
      [...cols.map((c) => bersih[c]), urutan++]
    );
  }
  console.log(`- ${key}: ${daftar.length} data ditambahkan`);
}

const client = await pool.connect();
try {
  await client.query('begin');
  for (const key of Object.keys(resources)) await isi(client, key);

  // Profil hanya diisi kalau masih kosong/default
  const kolomProfil = profilSpec.fields.map((f) => f.name);
  const { rows } = await client.query(`select ${kolomProfil.join(', ')} from profil where id = 1`);
  const p = rows[0];
  if (DATA.profil && !p.soundcloud && !p.email && !p.lagu_beranda) {
    const bersih = validate(profilSpec, DATA.profil, { withPublished: false });
    await client.query(
      `update profil set ${kolomProfil.map((c, i) => `${c} = $${i + 1}`).join(', ')}, updated_at = now() where id = 1`,
      kolomProfil.map((c) => bersih[c])
    );
    console.log('- profil: diisi dari sumber data');
  } else {
    console.log('- profil: sudah ada isi, dilewati');
  }
  await client.query('commit');
  console.log('Seed selesai.');
} catch (err) {
  await client.query('rollback');
  console.error(err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
