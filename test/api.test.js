// Uji integrasi: butuh PostgreSQL. Database uji DIKOSONGKAN setiap kali dijalankan.
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/CMS_freakuensi_test npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  console.error('Isi TEST_DATABASE_URL (database khusus uji, isinya akan dihapus).');
  process.exit(1);
}
process.env.DATABASE_URL = TEST_DB;
process.env.SESSION_SECRET = 'test-secret-test-secret-test-secret-1234';
process.env.CORS_ORIGINS = 'http://landing.test';
process.env.NODE_ENV = 'test';

const { createApp } = await import('../src/app.js');
const { pool } = await import('../src/db.js');
const { hashPassword, cekKekuatanPassword } = await import('../src/auth.js');
const { buatIpGuard } = await import('../src/security.js');

const EMAIL = 'admin@test.id';
const PASS = 'kata-sandi-panjang-9x';
let server, base;

// Klien kecil yang membawa cookie sesi + token CSRF seperti browser
function klien() {
  let cookie = '';
  const k = { csrf: '' };
  k.req = async (method, url, body, headers = {}, { tanpaCsrf = false } = {}) => {
    const h = {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...(k.csrf && !tanpaCsrf && method !== 'GET' ? { 'X-CSRF-Token': k.csrf } : {}),
      ...headers
    };
    const res = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) { const c = set.split(';')[0]; cookie = c.endsWith('=') ? '' : c; }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* bukan JSON */ }
    return { status: res.status, headers: res.headers, body: json, text };
  };
  k.login = async (email = EMAIL, password = PASS) => {
    const r = await k.req('POST', '/api/auth/login', { email, password });
    if (r.status === 200) k.csrf = r.body.csrf;
    return r;
  };
  return k;
}

async function bersihkanKunci() {
  await pool.query('update admins set failed_attempts = 0, locked_until = null');
}

before(async () => {
  await pool.query('drop schema public cascade; create schema public;');
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    await pool.query(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
  await pool.query('insert into admins (email, password_hash) values ($1, $2)', [EMAIL, await hashPassword(PASS)]);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  await pool.end();
});

test('health check', async () => {
  const r = await klien().req('GET', '/api/health');
  assert.equal(r.status, 200);
});

test('API publik: bentuk sama dengan window.KARYA, CORS terbatas, memuat lagu_beranda', async () => {
  const c = klien();
  const r = await c.req('GET', '/api/public/karya', null, { Origin: 'http://landing.test' });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['Narasi', 'artwork', 'buku', 'kolaborasi', 'lagu', 'musik', 'partnership', 'profil', 'project', 'toko']);
  assert.deepEqual(Object.keys(r.body.profil).sort(), ['email', 'lagu_beranda', 'nama', 'soundcloud']);
  assert.equal(r.headers.get('access-control-allow-origin'), 'http://landing.test');
  const lain = await c.req('GET', '/api/public/karya', null, { Origin: 'http://jahat.test' });
  assert.notEqual(lain.headers.get('access-control-allow-origin'), 'http://jahat.test');
});

test('header keamanan: CSP ketat, tanpa x-powered-by, admin tidak di-cache', async () => {
  const r = await klien().req('GET', '/api/admin/schema'); // tanpa login: 401, tapi header tetap dipasang
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
});

test('endpoint admin menolak request tanpa login', async () => {
  const c = klien();
  for (const [m, u] of [['GET', '/api/admin/Narasi'], ['POST', '/api/admin/Narasi'], ['GET', '/api/admin/schema'], ['PUT', '/api/admin/profil'], ['GET', '/api/admin/audit']]) {
    assert.equal((await c.req(m, u, m === 'GET' ? null : {})).status, 401, `${m} ${u}`);
  }
});

test('login: cookie aman, token CSRF dikirim, /me bekerja', async () => {
  const c = klien();
  assert.equal((await c.login(EMAIL, 'salah-salah-1')).status, 401);
  assert.equal((await c.login('tidak@ada.id', PASS)).status, 401);
  const ok = await c.req('POST', '/api/auth/login', { email: 'ADMIN@test.id', password: PASS });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.csrf && ok.body.csrf.length >= 40);
  const sc = ok.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/i);
  assert.match(sc, /SameSite=Strict/i);
  c.csrf = ok.body.csrf;
  const me = await c.req('GET', '/api/auth/me');
  assert.equal(me.body.email, EMAIL);
  assert.equal(me.body.csrf, c.csrf);
  // token sesi tidak disimpan mentah di database
  const { rows } = await pool.query('select token_hash from sessions');
  const token = decodeURIComponent(sc.split(';')[0].split('=')[1]);
  assert.ok(rows.every((x) => x.token_hash !== token));
});

test('CSRF: perubahan data tanpa/ dengan token salah ditolak', async () => {
  const c = klien();
  await c.login();
  const tanpa = await c.req('POST', '/api/admin/kolaborasi', { nama: 'x' }, {}, { tanpaCsrf: true });
  assert.equal(tanpa.status, 403);
  const salah = await c.req('POST', '/api/admin/kolaborasi', { nama: 'x' }, { 'X-CSRF-Token': 'salah' }, { tanpaCsrf: true });
  assert.equal(salah.status, 403);
  assert.equal((await c.req('POST', '/api/admin/kolaborasi', { nama: 'x' })).status, 201);
  const asing = await c.req('POST', '/api/admin/kolaborasi', { nama: 'y' }, { Origin: 'http://jahat.test' });
  assert.equal(asing.status, 403);
});

test('logout benar-benar mencabut sesi (cookie lama tidak bisa dipakai lagi)', async () => {
  const c = klien();
  await c.login();
  const cookieLama = (await (async () => {
    const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASS }) });
    return r.headers.get('set-cookie').split(';')[0];
  })());
  const pakai = (ck) => fetch(base + '/api/auth/me', { headers: { cookie: ck } }).then((r) => r.status);
  assert.equal(await pakai(cookieLama), 200);
  await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie: cookieLama } });
  assert.equal(await pakai(cookieLama), 401, 'cookie yang sudah di-logout harus ditolak');
});

test('CRUD Narasi + validasi + publish/unpublish tampil di API publik', async () => {
  const c = klien();
  await c.login();

  const buruk = await c.req('POST', '/api/admin/Narasi', { judul: '', jenis: 'Esai', tanggal: '2026-02-30', tautan: 'javascript:alert(1)' });
  assert.equal(buruk.status, 400);
  assert.ok(buruk.body.errors.judul && buruk.body.errors.tanggal && buruk.body.errors.tautan);

  const baru = await c.req('POST', '/api/admin/Narasi', { judul: 'Tes <b>Narasi</b>', jenis: 'Esai', tanggal: '2026-10-01', ringkas: 'Isi', tautan: 'https://contoh.id/a' });
  assert.equal(baru.status, 201);
  const id = baru.body.id;

  let pub = (await c.req('GET', '/api/public/karya')).body;
  assert.equal(pub.Narasi.length, 1);
  assert.equal(pub.Narasi[0].tanggal, '2026-10-01');
  assert.equal(pub.Narasi[0].id, undefined, 'id internal tidak boleh bocor');
  assert.equal(pub.Narasi[0].published, undefined);

  assert.equal((await c.req('PATCH', `/api/admin/Narasi/${id}`, { published: false })).status, 200);
  assert.equal((await c.req('GET', '/api/public/Narasi')).body.length, 0);
  assert.equal((await c.req('PUT', `/api/admin/Narasi/${id}`, { judul: 'Judul baru', jenis: 'Puisi', tanggal: '2026-10-02' })).status, 200);
  assert.equal((await c.req('DELETE', `/api/admin/Narasi/${id}`)).status, 204);
  assert.equal((await c.req('GET', `/api/admin/Narasi/${id}`)).status, 404);
});

test('buku katalog: penulis, kategori, sampul tervalidasi dan tampil di API publik', async () => {
  const c = klien();
  await c.login();
  const ok = await c.req('POST', '/api/admin/buku', { judul: 'Buku A', penulis: 'Penulis A', kategori: 'Novel', status: 'Terbit', warna: 'pink', sampul: 'https://contoh.id/a.jpg', tahun: '2025' });
  assert.equal(ok.status, 201);
  assert.equal((await c.req('POST', '/api/admin/buku', { judul: 'B', status: 'Terbit', warna: 'pink', sampul: 'javascript:alert(1)' })).status, 400);
  assert.equal((await c.req('POST', '/api/admin/buku', { judul: 'B', status: 'Terbit', warna: 'pink', sampul: 'data:image/png;base64,AAAA' })).status, 400);
  const pub = (await c.req('GET', '/api/public/buku')).body[0];
  assert.equal(pub.penulis, 'Penulis A');
  assert.equal(pub.kategori, 'Novel');
  assert.equal(pub.sampul, 'https://contoh.id/a.jpg');
});

test('daftar lagu: hanya satu lagu SoundCloud https; judul otomatis; short link dikanonikkan; muncul di API publik', async () => {
  const c = klien();
  await c.login();
  const sc = await import('../src/lib/soundcloud.js');
  sc.aturFetch(async (url) => {
    if (String(url).startsWith('https://soundcloud.com/oembed')) return { ok: true, json: async () => ({ title: 'Judul Dari oEmbed' }) };
    if (String(url).startsWith('https://on.soundcloud.com/')) return { url: 'https://soundcloud.com/akun-uji/lagu-pendek?si=abc' };
    throw new Error('jaringan mati');
  });
  try {
    for (const buruk of ['http://soundcloud.com/a/b', 'https://soundcloud.com.jahat.test/a/b', 'https://youtube.com/watch?v=1', 'javascript:alert(1)', 'https://soundcloud.com/akun-uji', 'https://soundcloud.com/akun-uji/sets/playlist']) {
      assert.equal((await c.req('POST', '/api/admin/lagu', { url: buruk })).status, 400, buruk);
    }
    const a = await c.req('POST', '/api/admin/lagu', { url: 'https://soundcloud.com/akun-uji/lagu-pertama?si=xyz' });
    assert.equal(a.status, 201);
    assert.equal(a.body.url, 'https://soundcloud.com/akun-uji/lagu-pertama', 'query dibuang');
    assert.equal(a.body.judul, 'Judul Dari oEmbed', 'judul otomatis');
    const b = await c.req('POST', '/api/admin/lagu', { url: 'https://on.soundcloud.com/AbCd', judul: 'Judul Sendiri' });
    assert.equal(b.status, 201);
    assert.equal(b.body.url, 'https://soundcloud.com/akun-uji/lagu-pendek');
    assert.equal(b.body.judul, 'Judul Sendiri');
    const pub = (await c.req('GET', '/api/public/lagu')).body;
    assert.deepEqual(pub.map((x) => x.judul), ['Judul Dari oEmbed', 'Judul Sendiri']);
    assert.equal(pub[0].id, undefined);
    assert.equal((await c.req('GET', '/api/public/profil')).body.lagu_beranda, 'https://soundcloud.com/akun-uji/lagu-pertama', 'kompatibel dengan landing lama');

    // judul tidak bisa diambil & tidak diisi → ditolak dengan pesan jelas
    sc.aturFetch(async () => { throw new Error('mati'); });
    const tanpa = await c.req('POST', '/api/admin/lagu', { url: 'https://soundcloud.com/akun-uji/lagu-ketiga' });
    assert.equal(tanpa.status, 400);
    assert.ok(tanpa.body.errors.judul);

    // urutan ulang dan sembunyikan
    assert.equal((await c.req('POST', '/api/admin/lagu/reorder', { ids: [Number(b.body.id), Number(a.body.id)] })).status, 200);
    assert.deepEqual((await c.req('GET', '/api/public/lagu')).body.map((x) => x.judul), ['Judul Sendiri', 'Judul Dari oEmbed']);
    assert.equal((await c.req('PATCH', `/api/admin/lagu/${a.body.id}`, { published: false })).status, 200);
    assert.equal((await c.req('GET', '/api/public/lagu')).body.length, 1);
  } finally {
    sc.aturFetch((...x) => fetch(...x));
  }
});

test('urutan ulang buku memengaruhi API publik; Narasi tidak bisa diurutkan manual', async () => {
  const c = klien();
  await c.login();
  await pool.query('delete from buku');
  const ids = [];
  for (const j of ['A', 'B', 'C']) ids.push((await c.req('POST', '/api/admin/buku', { judul: j, status: 'Terbit', warna: 'pink' })).body.id);
  assert.deepEqual((await c.req('GET', '/api/public/buku')).body.map((b) => b.judul), ['A', 'B', 'C']);
  assert.equal((await c.req('POST', '/api/admin/buku/reorder', { ids: [ids[2], ids[0], ids[1]].map(Number) })).status, 200);
  assert.deepEqual((await c.req('GET', '/api/public/buku')).body.map((b) => b.judul), ['C', 'A', 'B']);
  assert.equal((await c.req('POST', '/api/admin/buku/reorder', { ids: [1, 1] })).status, 400);
  assert.equal((await c.req('POST', '/api/admin/Narasi/reorder', { ids: [1] })).status, 400);
});

test('keamanan input: nama resource/id berbahaya ditolak, JSON rusak & Content-Type salah ditolak', async () => {
  const c = klien();
  await c.login();
  assert.equal((await c.req('GET', '/api/admin/Narasi;drop%20table%20admins')).status, 404);
  assert.equal((await c.req('GET', '/api/admin/Narasi/1%20or%201=1')).status, 404);
  assert.equal((await c.req('GET', '/api/public/constructor')).status, 404);
  const rusak = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{rusak' });
  assert.equal(rusak.status, 400);
  const form = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a&password=b' });
  assert.equal(form.status, 415);
  const { rows } = await pool.query("select to_regclass('public.admins') as t");
  assert.ok(rows[0].t);
});

test('aturan password: panjang, 72 byte, kata umum, nama email', () => {
  assert.ok(cekKekuatanPassword('pendek', 'a@b.id'));
  assert.ok(cekKekuatanPassword('a'.repeat(73) + 'bcdefg', 'a@b.id'));
  assert.ok(cekKekuatanPassword('MyPassword-2026-x', 'a@b.id'), 'mengandung kata umum');
  assert.ok(cekKekuatanPassword('budisantoso-rahasia-1', 'budisantoso@mail.id'), 'memuat nama email');
  assert.ok(cekKekuatanPassword('aaaaaaaaaaaaaaaa', 'a@b.id'), 'monoton');
  assert.equal(cekKekuatanPassword('kapal-layar-biru-77', 'a@b.id'), null);
});

test('ganti password: sesi lain gugur, sesi ini tetap hidup, aturan diterapkan, tercatat di log', async () => {
  const a = klien(), b = klien();
  await a.login(); await b.login();
  assert.equal((await a.req('POST', '/api/auth/password', { lama: 'salah-salah-salah', baru: 'kapal-layar-biru-77' })).status, 401);
  assert.equal((await a.req('POST', '/api/auth/password', { lama: PASS, baru: 'password-baru-12345' })).status, 400);
  assert.equal((await a.req('POST', '/api/auth/password', { lama: PASS, baru: 'kapal-layar-biru-77' }, {}, { tanpaCsrf: true })).status, 403);
  assert.equal((await a.req('POST', '/api/auth/password', { lama: PASS, baru: 'kapal-layar-biru-77' })).status, 200);
  assert.equal((await a.req('GET', '/api/auth/me')).status, 200);
  assert.equal((await b.req('GET', '/api/auth/me')).status, 401);
  assert.equal((await klien().login(EMAIL, PASS)).status, 401);
  assert.equal((await klien().login(EMAIL, 'kapal-layar-biru-77')).status, 200);
  const { rows } = await pool.query("select action from audit_log where action = 'ganti_password'");
  assert.equal(rows.length, 1);
});

test('audit log: aktivitas tercatat dan bisa dibaca admin', async () => {
  const c = klien();
  await c.login(EMAIL, 'kapal-layar-biru-77');
  await c.req('POST', '/api/admin/kolaborasi', { nama: 'Catat saya' });
  const log = (await c.req('GET', '/api/admin/audit')).body;
  const aksi = log.map((x) => x.action);
  assert.ok(aksi.includes('login_ok') && aksi.includes('tambah') && aksi.includes('login_gagal'));
  assert.ok(log.every((x) => !('detail' in x) && !('user_agent' in x)));
});

test('IP guard: hanya IP yang diizinkan (IPv4, IPv6, CIDR); lainnya 404', () => {
  const jalan = (guard, ip) => { let lolos = false; let status = null; guard({ ip }, { status(s) { status = s; return { type: () => ({ send() {} }) }; } }, () => { lolos = true; }); return { lolos, status }; };
  const g = buatIpGuard(['127.0.0.1', '::1', '192.168.1.0/24']);
  assert.equal(jalan(g, '127.0.0.1').lolos, true);
  assert.equal(jalan(g, '::ffff:127.0.0.1').lolos, true);
  assert.equal(jalan(g, '::1').lolos, true);
  assert.equal(jalan(g, '192.168.1.77').lolos, true);
  const tolak = jalan(g, '192.168.2.5');
  assert.equal(tolak.lolos, false);
  assert.equal(tolak.status, 404);
  assert.equal(jalan(buatIpGuard([]), '8.8.8.8').lolos, true, 'kosong = tanpa batas');
  assert.throws(() => buatIpGuard(['bukan-ip']));
  assert.throws(() => buatIpGuard(['10.0.0.0/99']));
});

// Dua tes terakhir menghabiskan batas login, jadi diletakkan paling akhir.
test('akun dikunci setelah 5 kali salah berturut-turut; password benar pun ditolak saat dikunci', async () => {
  await bersihkanKunci();
  await pool.query("insert into admins (email, password_hash) values ('korban@test.id', $1)", [await hashPassword('rahasia-korban-xyz-1')]);
  const c = klien();
  for (let i = 0; i < 5; i++) assert.equal((await c.login('korban@test.id', 'tebakan-salah-' + i)).status, 401);
  const { rows } = await pool.query("select failed_attempts, locked_until from admins where email = 'korban@test.id'");
  assert.equal(rows[0].failed_attempts, 5);
  assert.ok(new Date(rows[0].locked_until) > new Date());
  assert.equal((await c.login('korban@test.id', 'rahasia-korban-xyz-1')).status, 401, 'terkunci walau password benar');
  const log = await pool.query("select action from audit_log where email = 'korban@test.id'");
  assert.ok(log.rows.some((x) => x.action === 'login_terkunci'));
  await pool.query("update admins set locked_until = now() - interval '1 minute' where email = 'korban@test.id'");
  assert.equal((await c.login('korban@test.id', 'rahasia-korban-xyz-1')).status, 200, 'bisa login lagi setelah kunci habis');
});

test('login gagal berulang dari satu IP dibatasi (429)', async () => {
  const c = klien();
  const statuses = [];
  for (let i = 0; i < 14; i++) statuses.push((await c.login('tidak.ada@test.id', 'salah-terus-' + i)).status);
  assert.ok(statuses.includes(429), 'harus kena batas: ' + statuses.join(','));
});
