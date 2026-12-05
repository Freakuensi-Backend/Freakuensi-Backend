/**
 * Membuat (atau mereset password) akun admin CMS.
 *   npm run create-admin -- --email=kamu@contoh.com
 *   npm run create-admin -- --email=kamu@contoh.com --reset     (ganti password akun yang sudah ada)
 * Password diminta lewat prompt (tidak tampil di layar).
 * Untuk otomatisasi, boleh pakai env ADMIN_PASSWORD.
 */
import { Writable } from 'node:stream';
import readline from 'node:readline';
import { cekKekuatanPassword, hashPassword, MIN_PASSWORD } from '../src/auth.js';
import { pool } from '../src/db.js';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? true];
}));

function tanya(pertanyaan, { rahasia = false } = {}) {
  return new Promise((resolve) => {
    const out = new Writable({ write(chunk, enc, cb) { if (!rahasia) process.stdout.write(chunk, enc); cb(); } });
    const rl = readline.createInterface({ input: process.stdin, output: out, terminal: true });
    process.stdout.write(pertanyaan);
    rl.question('', (jawab) => { rl.close(); if (rahasia) process.stdout.write('\n'); resolve(jawab); });
  });
}

const email = String(args.email || (await tanya('Email admin: '))).trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Format email tidak valid.');
  process.exit(1);
}

let password = process.env.ADMIN_PASSWORD;
if (!password) {
  password = await tanya(`Password (minimal ${MIN_PASSWORD} karakter): `, { rahasia: true });
  const ulang = await tanya('Ulangi password: ', { rahasia: true });
  if (password !== ulang) { console.error('Password tidak sama.'); process.exit(1); }
}
const masalah = cekKekuatanPassword(password, email);
if (masalah) {
  console.error(masalah + '.');
  process.exit(1);
}

try {
  const hash = await hashPassword(password);
  const { rows } = await pool.query('select id from admins where email = $1', [email]);
  if (rows[0]) {
    if (!args.reset) {
      console.error('Akun dengan email itu sudah ada. Tambahkan --reset untuk mengganti passwordnya.');
      process.exit(1);
    }
    await pool.query('update admins set password_hash = $1, password_changed_at = now(), failed_attempts = 0, locked_until = null where id = $2', [hash, rows[0].id]);
    await pool.query('delete from sessions where admin_id = $1', [rows[0].id]);
    console.log(`Password ${email} diganti. Semua sesi login lama dibatalkan.`);
  } else {
    await pool.query('insert into admins (email, password_hash) values ($1, $2)', [email, hash]);
    console.log(`Admin ${email} dibuat. Silakan login di /admin/`);
  }
} finally {
  await pool.end();
}
