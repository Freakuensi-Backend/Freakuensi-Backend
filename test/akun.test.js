import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { siapkan } from './helpers.js';

const CLIENT_ID = 'uji-client-id.apps.googleusercontent.com';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kunci-uji', alg: 'RS256', use: 'sig' };
const { privateKey: kunciLain } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function idToken(klaim = {}, { kunci = privateKey, kid = 'kunci-uji' } = {}) {
  const sekarang = Math.floor(Date.now() / 1000);
  const p = { iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: 'g-111', email: 'budi@gmail.com', email_verified: true, name: 'Budi', picture: 'https://lh3.example/a.png', iat: sekarang, exp: sekarang + 600, ...klaim };
  const isi = `${b64({ alg: 'RS256', kid, typ: 'JWT' })}.${b64(p)}`;
  return `${isi}.${crypto.sign('RSA-SHA256', Buffer.from(isi), kunci).toString('base64url')}`;
}

let h, jwks, anon;
before(async () => {
  jwks = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'max-age=60'); res.end(JSON.stringify({ keys: [jwk] })); }).listen(0);
  h = await siapkan({ GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_JWKS_URL: `http://127.0.0.1:${jwks.address().port}/` });
  anon = h.klien();
});
after(async () => { await h.tutup(); await new Promise((r) => jwks.close(r)); });

const bukuDb = async (judul, slug) => (await h.pool.query(
  `insert into buku (judul, penulis, kategori, status, tahun, slug, epub_key, hak_cipta, sumber, published)
   values ($1,'Penulis','Fiksi','Terbit','2020',$2,$3,'domain_publik','Uji',true) returning id`,
  [judul, slug, `${crypto.randomUUID()}.epub`])).rows[0].id;
const auth = (t) => ({ authorization: `Bearer ${t}` });
const masuk = async (klaim, body = {}) => anon.req('POST', '/api/akun/google', { credential: idToken(klaim), ...body });

test('config & login Google: token palsu/aud salah/belum verifikasi ditolak', async () => {
  const c = await anon.req('GET', '/api/akun/config');
  assert.equal(c.body.data.googleClientId, CLIENT_ID);
  for (const kasus of [
    { credential: idToken({}, { kunci: kunciLain }) },
    { credential: idToken({ aud: 'lain' }) },
    { credential: idToken({ email_verified: false }) },
    { credential: idToken({ exp: Math.floor(Date.now() / 1000) - 3600 }) },
    { credential: idToken({ iss: 'https://evil.example' }) },
    { credential: idToken({}, { kid: 'tidak-ada' }) },
    { credential: 'bukan.jwt' }, {}
  ]) {
    const r = await anon.req('POST', '/api/akun/google', kasus);
    assert.equal(r.status, 401, JSON.stringify(kasus).slice(0, 60));
  }
  assert.equal((await anon.req('GET', '/api/akun/me')).status, 401);
});

test('login Google membuat akun, sesi, /me, logout', async () => {
  const r = await masuk();
  assert.equal(r.status, 201);
  assert.equal(r.body.data.pengguna.email, 'budi@gmail.com');
  const t = r.body.data.token;
  assert.equal((await anon.req('GET', '/api/akun/me', null, auth(t))).body.data.nama, 'Budi');
  const ulang = await masuk();
  assert.equal(ulang.body.data.pengguna.id, r.body.data.pengguna.id, 'akun sama, tidak dobel');
  assert.equal((await h.pool.query('select jumlah_login from pengguna')).rows[0].jumlah_login, 2);
  assert.equal((await anon.req('POST', '/api/akun/logout', {}, auth(t))).status, 200);
  assert.equal((await anon.req('GET', '/api/akun/me', null, auth(t))).status, 401);
});

test('progres anonim ikut ke akun saat login; token sesi dipakai di API pembaca; pencapaian terhitung', async () => {
  const b1 = await bukuDb('Buku Satu', 'buku-satu');
  const b2 = await bukuDb('Buku Dua', 'buku-dua');
  const cfi = 'epubcfi(/6/4!/4/2/1:0)';

  // pembaca anonim membaca buku satu sampai tamat
  const tok = (await anon.req('POST', '/api/reader/session')).body.data.token;
  assert.equal((await anon.req('PUT', '/api/reader/books/buku-satu/progress', { cfi, persen: 50 }, auth(tok))).status, 200);
  assert.equal((await anon.req('PUT', '/api/reader/books/buku-satu/progress', { cfi, persen: 98 }, auth(tok))).status, 200);
  await anon.req('POST', '/api/reader/books/buku-satu/bookmarks', { cfi, label: 'tanda', persen: 98 }, auth(tok));

  const r = await masuk({ sub: 'g-222', email: 'sari@gmail.com', name: 'Sari' }, { tokenPembaca: tok });
  assert.equal(r.body.data.digabung, true);
  const sesi = r.body.data.token;

  // token anonim lama tetap berlaku dan mengarah ke akun
  const lama = await anon.req('GET', '/api/reader/books/buku-satu/state', null, auth(tok));
  assert.equal(lama.body.data.progres.persen, 98);
  // token sesi akun diterima API pembaca
  const baru = await anon.req('GET', '/api/reader/books/buku-satu/state', null, auth(sesi));
  assert.equal(baru.body.data.progres.persen, 98);
  assert.equal(baru.body.data.penanda.length, 1);
  // menggabung ulang tidak menggandakan
  const ulang = await masuk({ sub: 'g-222', email: 'sari@gmail.com', name: 'Sari' }, { tokenPembaca: tok });
  assert.equal(ulang.body.data.digabung, false);

  await anon.req('PUT', '/api/reader/books/buku-dua/progress', { cfi, persen: 10 }, auth(sesi));

  const p = (await anon.req('GET', '/api/akun/pencapaian', null, auth(sesi))).body.data;
  assert.equal(p.ringkasan.bukuSelesai, 1);
  assert.equal(p.ringkasan.bukuDimulai, 2);
  assert.equal(p.ringkasan.bukuSedangDibaca, 1);
  assert.equal(p.ringkasan.hariMembaca, 1);
  assert.equal(p.ringkasan.rentetanSaatIni, 1);
  assert.ok(p.lencana.find((l) => l.kode === 'tamat-pertama').diraih);
  assert.ok(!p.lencana.find((l) => l.kode === 'kutu-buku').diraih);
  assert.equal(p.buku.length, 2);

  const peta = (await anon.req('GET', '/api/akun/progres', null, auth(sesi))).body.data;
  assert.deepEqual(peta.map((x) => x.slug).sort(), ['buku-dua', 'buku-satu']);

  // pembaca anonim lain tidak melihat data akun
  const lain = (await anon.req('POST', '/api/reader/session')).body.data.token;
  assert.equal((await anon.req('GET', '/api/reader/books/buku-satu/state', null, auth(lain))).body.data.progres, null);
  void b1; void b2;
});

test('hitungRentetan: berturut-turut, putus, dan masih hidup bila terakhir kemarin', async () => {
  const { hitungRentetan } = await import('../src/lib/akun.js');
  assert.deepEqual(hitungRentetan(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05'], '2026-12-05'), { saatIni: 1, terpanjang: 3 });
  assert.deepEqual(hitungRentetan(['2026-12-03', '2026-12-04'], '2026-12-05'), { saatIni: 2, terpanjang: 2 });
  assert.deepEqual(hitungRentetan(['2026-12-01'], '2026-12-05'), { saatIni: 0, terpanjang: 1 });
  assert.deepEqual(hitungRentetan([], '2026-12-05'), { saatIni: 0, terpanjang: 0 });
});

test('statistik: ping dihitung, bot diabaikan, online, ambang & pengaturan admin, tanpa angka palsu', async () => {
  const k = h.klien();
  const vid = (n) => `visitor-uji-${n}`.padEnd(24, 'x');
  assert.equal((await k.req('POST', '/api/stats/ping', { vid: 'pendek' })).status, 400);
  for (const n of [1, 2, 3]) assert.equal((await k.req('POST', '/api/stats/ping', { vid: vid(n) })).status, 200);
  await k.req('POST', '/api/stats/ping', { vid: vid(1) }); // pengunjung sama: tidak dobel
  const bot = await k.req('POST', '/api/stats/ping', { vid: vid(9) }, { 'user-agent': 'Googlebot/2.1' });
  assert.equal(bot.body.data.dicatat, false);

  const s = (await k.req('GET', '/api/stats')).body.data;
  assert.equal(s.tampil, true);
  assert.equal(s.pengunjung, 3);
  assert.equal(s.online, 3);

  // admin
  const a = h.klien();
  assert.equal((await a.req('GET', '/api/admin/statistik')).status, 401);
  await a.login();
  const ring = (await a.req('GET', '/api/admin/statistik')).body;
  assert.equal(ring.pengunjung.total, 3);
  assert.equal(ring.harian.at(-1).unik, 3);

  // ambang tinggi: angka disembunyikan, bukan dipalsukan
  assert.equal((await a.req('PUT', '/api/admin/statistik/pengaturan', { tampil: true, ambang: 100 })).status, 200);
  assert.deepEqual((await k.req('GET', '/api/stats')).body.data, { tampil: false });
  assert.equal((await a.req('PUT', '/api/admin/statistik/pengaturan', { tampil: true, ambang: -1 })).status, 400);
  await a.req('PUT', '/api/admin/statistik/pengaturan', { tampil: true, ambang: 0 });

  // tandai pengunjung uji → tidak dihitung
  const daftar = (await a.req('GET', '/api/admin/statistik/pengunjung')).body.data;
  assert.equal(daftar.length, 3);
  assert.equal((await a.req('PATCH', `/api/admin/statistik/pengunjung/${daftar[0].id}`, { diabaikan: true })).status, 200);
  assert.equal((await k.req('GET', '/api/stats')).body.data.pengunjung, 2);

  // tidak ada endpoint untuk menulis angka sembarang
  assert.equal((await a.req('PUT', '/api/admin/statistik/angka', { total: 99999 })).status, 404);
});

test('admin melihat akun Google & pengunjung yang login; reset butuh konfirmasi', async () => {
  const sesi = (await masuk({ sub: 'g-333', email: 'rina@gmail.com', name: 'Rina' }, { vid: 'perangkat-rina-xxxxxxxxxx' })).body.data.token;
  await anon.req('POST', '/api/stats/ping', { vid: 'perangkat-rina-xxxxxxxxxx' }, auth(sesi));
  const a = h.klien(); await a.login();
  const ring = (await a.req('GET', '/api/admin/statistik')).body;
  assert.ok(ring.akun.total >= 3);
  const login = (await a.req('GET', '/api/admin/statistik/pengunjung?jenis=login')).body.data;
  assert.ok(login.some((x) => x.email === 'rina@gmail.com'));
  const pengguna = (await a.req('GET', '/api/admin/statistik/pengguna?q=sari')).body.data;
  assert.equal(pengguna[0].email, 'sari@gmail.com');
  assert.equal(pengguna[0].buku_selesai, 1);

  assert.equal((await a.req('POST', '/api/admin/statistik/reset', {})).status, 400);
  assert.equal((await a.req('POST', '/api/admin/statistik/reset', { konfirmasi: 'HAPUS' })).status, 200);
  assert.equal((await anon.req('GET', '/api/stats')).body.data.pengunjung, 0);
  assert.ok((await h.pool.query('select count(*)::int as n from pengguna')).rows[0].n >= 3, 'akun tidak ikut terhapus');
});

test('pesanan milik akun: terhubung lewat login/email, tanpa alamat, klaim dengan token', async () => {
  const sesi = (await masuk({ sub: 'g-444', email: 'toni@gmail.com', name: 'Toni' })).body.data.token;
  const lain = (await masuk({ sub: 'g-555', email: 'lain@gmail.com', name: 'Lain' })).body.data.token;
  const buat = async (kode, email, penggunaId) => {
    const p = (await h.pool.query(
      `insert into pesanan (kode,nama,alamat,kode_pos,telepon,email,kurir_kode,kurir_nama,layanan_kode,layanan_nama,layanan_tipe,subtotal,ongkir,biaya_layanan,total,berat_total_gram,status_token,kedaluwarsa_pada,pengguna_id)
       values ($1,'Toni','Jl. Rahasia 1','10110','6281','${email}','jne','JNE','reg','Reguler','reguler',100000,10000,5000,115000,500,'tok-${kode}', now()+interval '1 day', $2) returning id`, [kode, penggunaId])).rows[0].id;
    await h.pool.query(`insert into pesanan_item (pesanan_id,produk_nama,varian_nama,harga,qty,berat_gram) values ($1,'Kaos','M',100000,1,500)`, [p]);
  };
  const toni = (await anon.req('GET', '/api/akun/me', null, auth(sesi))).body.data.id;
  await buat('FRK-261206-AAAAAA', 'x@y.com', toni);          // dibuat saat login
  await buat('FRK-261206-BBBBBB', 'TONI@gmail.com', null);   // email sama dengan akun
  await buat('FRK-261206-CCCCCC', 'orang@lain.com', null);   // milik orang lain

  const d = (await anon.req('GET', '/api/akun/pesanan', null, auth(sesi))).body.data;
  assert.deepEqual(d.map((x) => x.kode).sort(), ['FRK-261206-AAAAAA', 'FRK-261206-BBBBBB']);
  assert.equal(d[0].rincian.total, 115000);
  assert.ok(!JSON.stringify(d).includes('Rahasia'), 'alamat tidak ikut');
  assert.match(d[0].tautanStatus, /^store\.html\?order=FRK-/);
  assert.equal((await anon.req('GET', '/api/akun/pesanan')).status, 401);

  assert.equal((await anon.req('POST', '/api/akun/pesanan/klaim', { kode: 'FRK-261206-CCCCCC', token: 'salah' }, auth(sesi))).status, 404);
  assert.equal((await anon.req('POST', '/api/akun/pesanan/klaim', { kode: 'FRK-261206-CCCCCC', token: 'tok-FRK-261206-CCCCCC' }, auth(sesi))).status, 200);
  assert.equal((await anon.req('GET', '/api/akun/pesanan', null, auth(sesi))).body.data.length, 3);
  assert.equal((await anon.req('POST', '/api/akun/pesanan/klaim', { kode: 'FRK-261206-CCCCCC', token: 'tok-FRK-261206-CCCCCC' }, auth(lain))).status, 409);
});

test('hapus akun menghapus data baca dan sesi', async () => {
  const sesi = (await masuk({ sub: 'g-666', email: 'hapus@gmail.com' })).body.data.token;
  assert.equal((await anon.req('DELETE', '/api/akun/me', {}, auth(sesi))).status, 400);
  assert.equal((await anon.req('DELETE', '/api/akun/me', { konfirmasi: 'HAPUS' }, auth(sesi))).status, 200);
  assert.equal((await anon.req('GET', '/api/akun/me', null, auth(sesi))).status, 401);
  assert.equal((await h.pool.query(`select count(*)::int as n from pengguna where email='hapus@gmail.com'`)).rows[0].n, 0);
});
