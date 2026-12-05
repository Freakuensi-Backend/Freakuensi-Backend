// Bantuan bersama untuk tes integrasi. Menyetel env SEBELUM aplikasi diimpor.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EMAIL = 'admin@test.id';
export const PASS = 'kata-sandi-panjang-9x';

export async function siapkan(envTambahan = {}) {
  const TEST_DB = process.env.TEST_DATABASE_URL;
  if (!TEST_DB) {
    console.error('Isi TEST_DATABASE_URL (database khusus uji, isinya akan dihapus).');
    process.exit(1);
  }
  // folder sementara untuk berkas contoh tes (EPUB asli disimpan di database)
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-uji-'));
  fs.mkdirSync(path.join(storage, 'tmp'));
  Object.assign(process.env, {
    DATABASE_URL: TEST_DB, SESSION_SECRET: 'test-secret-test-secret-test-secret-1234',
    CORS_ORIGINS: 'http://landing.test', NODE_ENV: 'test',
    PUBLIC_BASE_URL: 'http://cms.test', ...envTambahan
  });
  const { createApp } = await import('../src/app.js');
  const { pool } = await import('../src/db.js');
  const { hashPassword } = await import('../src/auth.js');
  const { siapkanStorage } = await import('../src/lib/storage.js');

  await pool.query('drop schema public cascade; create schema public;');
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    await pool.query(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
  await pool.query('insert into admins (email, password_hash) values ($1, $2)', [EMAIL, await hashPassword(PASS)]);
  await siapkanStorage();

  const server = createApp().listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  // Klien yang membawa cookie sesi + token CSRF seperti browser
  function klien() {
    let cookie = '';
    const k = { csrf: '' };
    k.mentah = async (method, url, { body, headers = {}, csrf = true } = {}) => {
      const h = { ...(cookie ? { cookie } : {}), ...(k.csrf && csrf && method !== 'GET' ? { 'X-CSRF-Token': k.csrf } : {}), ...headers };
      let isi = body;
      if (body && !(body instanceof FormData) && typeof body !== 'string') { isi = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
      const res = await fetch(base + url, { method, headers: h, body: isi });
      const set = res.headers.get('set-cookie');
      if (set) { const c = set.split(';')[0]; cookie = c.endsWith('=') ? '' : c; }
      return res;
    };
    k.req = async (method, url, body, headers, opsi) => {
      const res = await k.mentah(method, url, { body, headers, ...opsi });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* bukan JSON */ }
      return { status: res.status, headers: res.headers, body: json, text };
    };
    k.login = async () => {
      const r = await k.req('POST', '/api/auth/login', { email: EMAIL, password: PASS });
      if (r.status === 200) k.csrf = r.body.csrf;
      return r;
    };
    return k;
  }

  const tutup = async () => { await new Promise((r) => server.close(r)); await pool.end(); fs.rmSync(storage, { recursive: true, force: true }); };
  return { base, pool, klien, tutup, storage };
}
