import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { buatEpub } from './epub-contoh.js';
import { siapkan } from './helpers.js';

let h, periksaEpub;
before(async () => {
  h = await siapkan();
  ({ periksaEpub } = await import('../src/lib/epub.js'));
});
after(async () => { await h.tutup(); });

const KONTEN = (buf, nama = 'buku.epub') => { const f = new FormData(); f.append('epub', new Blob([buf]), nama); return f; };
const isi = (f, o) => { for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const ada = async (jenis, key) => (await h.pool.query('select 1 from berkas where jenis = $1 and key = $2', [jenis, key])).rowCount === 1;
const HAK = { hak_cipta: 'domain_publik', sumber: 'Arsip uji', lisensi: 'Domain publik' };

test('lib epub: metadata, jumlah kata (tanpa script/style), sampul', async () => {
  const f = path.join(h.storage, 'tmp', 'uji.epub');
  fs.writeFileSync(f, await buatEpub({ judul: 'Salah Asuhan', penulis: 'Abdoel Moeis' }));
  const r = await periksaEpub(f);
  assert.equal(r.metadata.judul, 'Salah Asuhan');
  assert.deepEqual(r.metadata.penulis, ['Abdoel Moeis']);
  assert.equal(r.metadata.bahasa, 'id');
  assert.equal(r.metadata.deskripsi, 'Deskripsi & contoh');
  assert.equal(r.jumlahBab, 2);
  assert.equal(r.jumlahKata, 15, 'h1 + isi paragraf; head, script, dan style tidak dihitung');
  assert.ok(r.cover && r.cover.mime === 'image/png');
});

test('lib epub: menolak berkas palsu, mimetype salah, tanpa container, dan zip-bomb', async () => {
  const tulis = (nama, buf) => { const f = path.join(h.storage, 'tmp', nama); fs.writeFileSync(f, buf); return f; };
  await assert.rejects(periksaEpub(tulis('a.epub', Buffer.from('ini cuma teks biasa'))), /bukan EPUB|bukan arsip/i);
  await assert.rejects(periksaEpub(tulis('b.epub', await buatEpub({ mimetype: 'application/zip' }))), /mimetype/);
  await assert.rejects(periksaEpub(tulis('c.epub', await buatEpub({ tanpaContainer: true }))), /container\.xml/);
  const bom = new JSZip();
  bom.file('mimetype', 'application/epub+zip');
  bom.file('besar.bin', Buffer.alloc(5 * 1024 * 1024), { compression: 'DEFLATE' });
  const f = tulis('d.epub', await bom.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  assert.ok(fs.statSync(f).size < 100 * 1024, 'terkompresi kecil');
  await assert.rejects(periksaEpub(f, { totalByte: 1024 * 1024 }), /terlalu besar/);
});

test('unggah EPUB: wajib login, wajib hak cipta + sumber, menolak berkas palsu', async () => {
  const anon = h.klien();
  assert.equal((await anon.req('POST', '/api/admin/upload/epub', KONTEN(await buatEpub()))).status, 401);

  const c = h.klien();
  await c.login();
  const epub = await buatEpub();

  const tanpaHak = await c.req('POST', '/api/admin/upload/epub', KONTEN(epub));
  assert.equal(tanpaHak.status, 400);
  assert.equal(tanpaHak.body.ok, false);
  assert.ok(tanpaHak.body.error.fields.hak_cipta && tanpaHak.body.error.fields.sumber);

  const palsu = await c.req('POST', '/api/admin/upload/epub', isi(KONTEN(Buffer.from('bukan epub sama sekali')), HAK));
  assert.equal(palsu.status, 400);
  assert.equal(palsu.body.error.code, 'EPUB_TIDAK_VALID');

  const salahEkstensi = await c.req('POST', '/api/admin/upload/epub', isi(KONTEN(epub, 'buku.pdf'), HAK));
  assert.equal(salahEkstensi.status, 400);

  const tanpaCsrf = await c.req('POST', '/api/admin/upload/epub', isi(KONTEN(epub), HAK), {}, { csrf: false });
  assert.equal(tanpaCsrf.status, 403);

  const { rows } = await h.pool.query('select count(*)::int as n from buku');
  assert.equal(rows[0].n, 0, 'tidak ada buku tercatat dari upload yang ditolak');
  assert.equal((await h.pool.query('select count(*)::int as n from berkas')).rows[0].n, 0, 'tidak ada berkas tersisa di database');
  const tmpUnggah = path.join(os.tmpdir(), 'frekuensi-unggah');
  const sisa = fs.existsSync(tmpUnggah) ? fs.readdirSync(tmpUnggah).filter((x) => x.endsWith('.upload')) : [];
  assert.deepEqual(sisa, [], 'berkas sementara dibersihkan');
});

let slug, fileUrl, bukuId, coverUrl;
test('unggah EPUB berhasil: metadata dari EPUB, slug, sampul, tampil di API buku', async () => {
  const c = h.klien();
  await c.login();
  const r = await c.req('POST', '/api/admin/upload/epub', isi(KONTEN(await buatEpub({ judul: 'Salah Asuhan', penulis: 'Abdoel Moeis' })), { ...HAK, kategori: 'Novel' }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.data.slug, 'salah-asuhan');
  assert.equal(r.body.data.jumlahKata, 15);
  bukuId = r.body.data.id;
  slug = r.body.data.slug;

  const pub = await h.klien().req('GET', `/api/books/${slug}`, null, { Origin: 'http://landing.test' });
  assert.equal(pub.status, 200);
  const b = pub.body.data;
  assert.equal(b.judul, 'Salah Asuhan');
  assert.equal(b.penulis, 'Abdoel Moeis');
  assert.equal(b.tahun, '1928');
  assert.equal(b.kategori, 'Novel');
  assert.equal(b.bisaDibaca, true);
  assert.equal(b.hakCipta.kode, 'domain_publik');
  assert.equal(b.sumber, 'Arsip uji');
  assert.match(b.fileUrl, /^http:\/\/cms\.test\/files\/epub\/[0-9a-f-]{36}\.epub$/);
  assert.match(b.coverUrl, /^http:\/\/cms\.test\/files\/cover\/[0-9a-f-]{36}\.webp$/);
  assert.equal(b.estimasiMenitBaca, 1);
  assert.equal(pub.headers.get('access-control-allow-origin'), 'http://landing.test');
  fileUrl = b.fileUrl.replace('http://cms.test', '');
  coverUrl = b.coverUrl.replace('http://cms.test', '');

  const daftar = (await h.klien().req('GET', '/api/books?bisaDibaca=1')).body;
  assert.equal(daftar.ok, true);
  assert.equal(daftar.meta.total, 1);
  assert.equal((await h.klien().req('GET', '/api/books/tidak-ada')).body.error.code, 'BUKU_TIDAK_ADA');
  assert.equal((await h.klien().req('GET', '/api/books/Salah..')).status, 404);

  // landing lama (API publik) ikut mendapat penanda bisa dibaca + sampul dari EPUB
  const karya = (await h.klien().req('GET', '/api/public/karya')).body;
  const k = karya.buku.find((x) => x.slug === slug);
  assert.equal(k.bisa_dibaca, true);
  assert.match(k.sampul, /\/files\/cover\//);
  assert.equal(k.epub_key, undefined);
  assert.equal(k.cover_key, undefined);
});

test('berkas EPUB disajikan dengan CORS, Range, dan cache panjang; sampul WebP', async () => {
  const res = await fetch(h.base + fileUrl, { headers: { Origin: 'http://landing.test' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/epub+zip');
  assert.equal(res.headers.get('access-control-allow-origin'), 'http://landing.test');
  assert.match(res.headers.get('cache-control'), /immutable/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const penuh = Buffer.from(await res.arrayBuffer());
  assert.equal(penuh.subarray(0, 2).toString(), 'PK');

  const rentang = await fetch(h.base + fileUrl, { headers: { Range: 'bytes=0-9' } });
  assert.equal(rentang.status, 206);
  assert.equal((await rentang.arrayBuffer()).byteLength, 10);

  const lain = await fetch(h.base + fileUrl, { headers: { Origin: 'http://jahat.test' } });
  assert.notEqual(lain.headers.get('access-control-allow-origin'), 'http://jahat.test');

  const cover = await fetch(h.base + coverUrl);
  assert.equal(cover.headers.get('content-type'), 'image/webp');
  assert.equal((await fetch(h.base + '/files/epub/..%2f..%2fetc%2fpasswd')).status, 404);
  assert.equal((await fetch(h.base + '/files/epub/00000000-0000-0000-0000-000000000000.epub')).status, 404);
});

test('EPUB yang sama persis ditolak (duplikat); mengganti berkas menaikkan versi dan menghapus berkas lama', async () => {
  const c = h.klien();
  await c.login();
  const sama = await c.req('POST', '/api/admin/upload/epub', isi(KONTEN(await buatEpub({ judul: 'Salah Asuhan', penulis: 'Abdoel Moeis' })), HAK));
  // JSZip memberi tanggal berbeda sehingga biner bisa berbeda; unggah ulang berkas yang persis sama dari disk
  const asli = (await h.pool.query('select data from berkas where key = $1', [fileUrl.split('/').pop()])).rows[0].data;
  const dup = await c.req('POST', '/api/admin/upload/epub', isi(KONTEN(asli), HAK));
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'EPUB_DUPLIKAT');
  assert.ok([201, 409].includes(sama.status));
  await h.pool.query('delete from buku where id <> $1', [bukuId]); // bersihkan buku tambahan dari percobaan di atas
  await h.pool.query("delete from berkas where jenis = 'epub' and key not in (select epub_key from buku where epub_key is not null)");

  const lama = (await h.pool.query('select epub_key, epub_versi from buku where id = $1', [bukuId])).rows[0];
  const ganti = await c.req('POST', '/api/admin/upload/epub', isi(KONTEN(await buatEpub({ judul: 'Salah Asuhan', penulis: 'Abdoel Moeis', bab: ['Edisi baru dengan isi berbeda total.'] })), { ...HAK, id: String(bukuId) }));
  assert.equal(ganti.status, 200, JSON.stringify(ganti.body));
  const baru = (await h.pool.query('select epub_key, epub_versi, jumlah_kata from buku where id = $1', [bukuId])).rows[0];
  assert.notEqual(baru.epub_key, lama.epub_key);
  assert.equal(baru.epub_versi, lama.epub_versi + 1);
  assert.equal(await ada('epub', lama.epub_key), false, 'berkas lama dihapus');
  assert.equal(await ada('epub', baru.epub_key), true);
  fileUrl = `/files/epub/${baru.epub_key}`;
});

test('API pembaca: wajib token, progres, penanda, anotasi, dan isolasi antar pembaca', async () => {
  const api = h.klien();
  const sesi = async () => (await api.req('POST', '/api/reader/session')).body.data.token;
  const A = await sesi(), B = await sesi();
  const bearer = (t) => ({ Authorization: `Bearer ${t}` });
  const CFI = 'epubcfi(/6/4[b0]!/4/2/1:0)';
  const CFI2 = 'epubcfi(/6/4[b0]!/4/2,/1:0,/1:12)';

  assert.equal((await api.req('GET', `/api/reader/books/${slug}/state`)).status, 401);
  assert.equal((await api.req('GET', `/api/reader/books/${slug}/state`, null, bearer('x'.repeat(43)))).body.error.code, 'TOKEN_PEMBACA');
  assert.equal((await api.req('GET', `/api/reader/books/${slug}/state`, null, { Authorization: 'Bearer pendek' })).status, 401);
  const { rows } = await h.pool.query('select token_hash from pembaca');
  assert.ok(rows.every((r) => r.token_hash !== A && r.token_hash !== B), 'token tidak disimpan mentah');

  let s = (await api.req('GET', `/api/reader/books/${slug}/state`, null, bearer(A))).body.data;
  assert.deepEqual(s, { progres: null, penanda: [], anotasi: [] });
  assert.equal((await api.req('GET', '/api/reader/books/tidak-ada/state', null, bearer(A))).status, 404);

  // progres
  const bad = await api.req('PUT', `/api/reader/books/${slug}/progress`, { cfi: 'bukan-cfi', persen: 120 }, bearer(A));
  assert.equal(bad.status, 400);
  assert.ok(bad.body.error.fields.cfi && bad.body.error.fields.persen);
  assert.equal((await api.req('PUT', `/api/reader/books/${slug}/progress`, { cfi: CFI, persen: 12.5 }, bearer(A))).body.data.tersimpan, true);
  assert.equal((await api.req('PUT', `/api/reader/books/${slug}/progress`, { cfi: CFI2, persen: 40 }, bearer(A))).status, 200);
  s = (await api.req('GET', `/api/reader/books/${slug}/state`, null, bearer(A))).body.data;
  assert.equal(s.progres.cfi, CFI2);
  assert.equal(s.progres.persen, 40);

  // penanda
  const p1 = await api.req('POST', `/api/reader/books/${slug}/bookmarks`, { cfi: CFI, label: 'Bab 1', persen: 5 }, bearer(A));
  assert.equal(p1.status, 201);
  await api.req('POST', `/api/reader/books/${slug}/bookmarks`, { cfi: CFI, label: 'Bab 1 (ubah)', persen: 5 }, bearer(A));
  s = (await api.req('GET', `/api/reader/books/${slug}/state`, null, bearer(A))).body.data;
  assert.equal(s.penanda.length, 1, 'CFI sama tidak digandakan');
  assert.equal(s.penanda[0].label, 'Bab 1 (ubah)');

  // anotasi
  const a1 = await api.req('POST', `/api/reader/books/${slug}/annotations`, { cfiRange: CFI2, teks: 'kutipan', catatan: 'bagus', warna: 'hijau' }, bearer(A));
  assert.equal(a1.status, 201);
  assert.equal((await api.req('POST', `/api/reader/books/${slug}/annotations`, { cfiRange: CFI2, warna: 'ungu' }, bearer(A))).status, 400);
  const ubah = await api.req('PATCH', `/api/reader/books/${slug}/annotations/${a1.body.data.id}`, { catatan: 'revisi', warna: 'biru' }, bearer(A));
  assert.equal(ubah.body.data.catatan, 'revisi');
  assert.equal(ubah.body.data.warna, 'biru');

  // pembaca lain tidak bisa melihat atau menyentuh data A
  const sB = (await api.req('GET', `/api/reader/books/${slug}/state`, null, bearer(B))).body.data;
  assert.deepEqual(sB, { progres: null, penanda: [], anotasi: [] });
  assert.equal((await api.req('DELETE', `/api/reader/books/${slug}/annotations/${a1.body.data.id}`, null, bearer(B))).status, 404);
  assert.equal((await api.req('PATCH', `/api/reader/books/${slug}/annotations/${a1.body.data.id}`, { catatan: 'x' }, bearer(B))).status, 404);
  assert.equal((await api.req('DELETE', `/api/reader/books/${slug}/bookmarks/${p1.body.data.id}`, null, bearer(B))).status, 404);

  // hapus oleh pemilik
  assert.equal((await api.req('DELETE', `/api/reader/books/${slug}/annotations/${a1.body.data.id}`, null, bearer(A))).status, 200);
  assert.equal((await api.req('DELETE', `/api/reader/books/${slug}/bookmarks/${p1.body.data.id}`, null, bearer(A))).status, 200);
  s = (await api.req('GET', `/api/reader/books/${slug}/state`, null, bearer(A))).body.data;
  assert.equal(s.penanda.length + s.anotasi.length, 0);

  // CORS pembaca: boleh dari landing, header Authorization diizinkan
  const pre = await fetch(h.base + `/api/reader/books/${slug}/progress`, { method: 'OPTIONS', headers: { Origin: 'http://landing.test', 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'authorization,content-type' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), 'http://landing.test');
  assert.match(pre.headers.get('access-control-allow-headers'), /authorization/i);

  // hapus semua data pembaca
  assert.equal((await api.req('DELETE', '/api/reader/me', null, bearer(B))).status, 200);
  assert.equal((await api.req('GET', `/api/reader/books/${slug}/state`, null, bearer(B))).status, 401);
});

test('buku disembunyikan: metadata, berkas, dan data pembaca tidak bisa diakses publik', async () => {
  const c = h.klien();
  await c.login();
  assert.equal((await c.req('PATCH', `/api/admin/buku/${bukuId}`, { published: false })).status, 200);
  assert.equal((await h.klien().req('GET', `/api/books/${slug}`)).status, 404);
  assert.equal((await fetch(h.base + fileUrl)).status, 404);
  const t = (await h.klien().req('POST', '/api/reader/session')).body.data.token;
  assert.equal((await h.klien().req('GET', `/api/reader/books/${slug}/state`, null, { Authorization: `Bearer ${t}` })).status, 404);
  await c.req('PATCH', `/api/admin/buku/${bukuId}`, { published: true });
  assert.equal((await fetch(h.base + fileUrl)).status, 200);
});

test('aturan hak cipta di database & penghapusan: EPUB tidak bisa tanpa hak cipta; hapus buku membersihkan storage', async () => {
  const c = h.klien();
  await c.login();
  const lama = (await c.req('GET', `/api/admin/buku/${bukuId}`)).body;
  const salah = await c.req('PUT', `/api/admin/buku/${bukuId}`, { judul: lama.judul, status: 'Terbit', warna: 'pink', hak_cipta: 'belum_ditentukan', sumber: '' });
  assert.equal(salah.status, 400);
  assert.ok(salah.body.errors.hak_cipta);

  const tanpaEpub = await c.req('POST', '/api/admin/buku', { judul: 'Buku Biasa', status: 'Terbit', warna: 'sun' });
  assert.equal(tanpaEpub.status, 201, JSON.stringify(tanpaEpub.body));
  assert.ok(tanpaEpub.body.slug.startsWith('buku-biasa'));
  const pubK = (await h.klien().req('GET', '/api/public/karya')).body.buku.find((b) => b.judul === 'Buku Biasa');
  assert.equal(pubK.bisa_dibaca, false);

  const baris = (await h.pool.query('select epub_key, cover_key from buku where id = $1', [bukuId])).rows[0];
  assert.equal((await c.req('DELETE', `/api/admin/buku/${bukuId}`)).status, 204);
  assert.equal(await ada('epub', baris.epub_key), false);
  if (baris.cover_key) assert.equal(await ada('cover', baris.cover_key), false);
  assert.equal((await h.klien().req('GET', `/api/books/${slug}`)).status, 404);
});
