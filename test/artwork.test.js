import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { siapkan } from './helpers.js';

let h;
before(async () => { h = await siapkan({ MAX_IMAGE_MB: '2' }); });
after(async () => { await h.tutup(); });

const gambarPng = (w = 3000, hgt = 2000, warna = '#ee5a9c') => sharp({ create: { width: w, height: hgt, channels: 3, background: warna } }).png().toBuffer();
function form(file, nama, isi = {}) {
  const f = new FormData();
  if (file) f.append('gambar', new Blob([file]), nama);
  for (const [k, v] of Object.entries(isi)) f.append(k, v);
  return f;
}
let id, mediaPenuh, mediaMini;

test('art work: wajib login, gambar wajib, format divalidasi', async () => {
  assert.equal((await h.klien().req('POST', '/api/admin/artwork', form(await gambarPng(100, 100), 'a.png', { judul: 'X' }))).status, 401);
  const c = h.klien();
  await c.login();
  const tanpa = await c.req('POST', '/api/admin/artwork', form(null, '', { judul: 'Tanpa gambar' }));
  assert.equal(tanpa.status, 400);
  assert.ok(tanpa.body.errors.gambar);
  const teks = await c.req('POST', '/api/admin/artwork', form(Buffer.from('ini bukan gambar'), 'a.png', { judul: 'Palsu' }));
  assert.equal(teks.status, 400);
  const svg = await c.req('POST', '/api/admin/artwork', form(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><script>alert(1)</script><rect width="50" height="50"/></svg>'), 'a.svg', { judul: 'SVG' }));
  assert.equal(svg.status, 400, 'SVG ditolak (risiko XSS)');
  const besar = await c.req('POST', '/api/admin/artwork', form(Buffer.alloc(3 * 1024 * 1024, 7), 'b.png', { judul: 'Besar' }));
  assert.equal(besar.status, 413);
  const burukIg = await c.req('POST', '/api/admin/artwork', form(await gambarPng(100, 100), 'a.png', { judul: 'IG', instagram: 'nama dengan spasi!' }));
  assert.equal(burukIg.status, 400);
  assert.ok(burukIg.body.errors.instagram);
  assert.equal((await h.pool.query('select count(*)::int n from artwork')).rows[0].n, 0);
  assert.equal((await h.pool.query('select count(*)::int n from media')).rows[0].n, 0, 'tidak ada gambar yatim');
});

test('art work: tersimpan di database (bytea), diperkecil ke WebP, tampil di API publik', async () => {
  const c = h.klien();
  await c.login();
  const r = await c.req('POST', '/api/admin/artwork', form(await gambarPng(), 'karya.png', { judul: 'Monster Kecil', pencipta: 'Anggit Putera', instagram: '@anggit.putera', tahun: '2026', deskripsi: 'Digital painting' }));
  assert.equal(r.status, 201, r.text);
  id = r.body.id;
  assert.equal(r.body.instagram, 'anggit.putera', '@ dibuang');
  assert.ok(r.body.gambar_id && r.body.mini_id);

  const { rows } = await h.pool.query('select varian, mime, lebar, tinggi, length(data) as ukuran from media where owner_id = $1 order by varian', [id]);
  assert.equal(rows.length, 2);
  const penuh = rows.find((x) => x.varian === 'penuh'), mini = rows.find((x) => x.varian === 'mini');
  assert.equal(penuh.mime, 'image/webp');
  assert.equal(penuh.lebar, 1800, 'sisi terpanjang diperkecil ke 1800');
  assert.equal(penuh.tinggi, 1200);
  assert.equal(mini.lebar, 480);
  assert.ok(Number(penuh.ukuran) > 0);

  const pub = (await h.klien().req('GET', '/api/public/karya')).body.artwork;
  assert.equal(pub.length, 1);
  assert.equal(pub[0].judul, 'Monster Kecil');
  assert.equal(pub[0].instagram, 'anggit.putera');
  assert.match(pub[0].gambar, /^\/api\/public\/media\/[0-9a-f-]{36}$/);
  assert.equal(pub[0].lebar, 1800);
  assert.equal(pub[0].id, undefined);
  assert.equal(pub[0].gambar_id, undefined);
  mediaPenuh = pub[0].gambar; mediaMini = pub[0].mini;

  const img = await fetch(h.base + mediaPenuh, { headers: { Origin: 'http://landing.test' } });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/webp');
  assert.match(img.headers.get('cache-control'), /immutable/);
  assert.equal(img.headers.get('cross-origin-resource-policy'), 'cross-origin');
  const meta = await sharp(Buffer.from(await img.arrayBuffer())).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.width, 1800);
  assert.equal((await fetch(h.base + '/api/public/media/bukan-uuid')).status, 404);
  assert.equal((await fetch(h.base + '/api/public/media/00000000-0000-0000-0000-000000000000')).status, 404);
});

test('art work: disembunyikan → gambar tidak bisa diakses publik, tetap bisa dilihat admin', async () => {
  const c = h.klien();
  await c.login();
  await c.req('PATCH', `/api/admin/artwork/${id}`, { published: false });
  assert.equal((await h.klien().req('GET', '/api/public/artwork')).body.length, 0);
  assert.equal((await fetch(h.base + mediaPenuh)).status, 404);
  const praview = await c.mentah('GET', mediaPenuh.replace('/api/public/media/', '/api/admin/media/'));
  assert.equal(praview.status, 200);
  assert.equal((await h.klien().mentah('GET', mediaPenuh.replace('/api/public/media/', '/api/admin/media/'))).status, 401);
  await c.req('PATCH', `/api/admin/artwork/${id}`, { published: true });
  assert.equal((await fetch(h.base + mediaPenuh)).status, 200);
});

test('art work: ubah tanpa gambar baru mempertahankan gambar; gambar baru menggantikan yang lama; hapus membersihkan media', async () => {
  const c = h.klien();
  await c.login();
  const tanpa = await c.req('PUT', `/api/admin/artwork/${id}`, form(null, '', { judul: 'Monster Kecil (revisi)', pencipta: 'Anggit', instagram: '', tahun: '', deskripsi: '', published: 'true' }));
  assert.equal(tanpa.status, 200, tanpa.text);
  assert.equal(tanpa.body.judul, 'Monster Kecil (revisi)');
  assert.equal((await fetch(h.base + mediaPenuh)).status, 200, 'gambar lama masih ada');

  const baru = await c.req('PUT', `/api/admin/artwork/${id}`, form(await gambarPng(800, 800, '#6cc9ea'), 'baru.png', { judul: 'Monster Kecil (revisi)', published: 'true' }));
  assert.equal(baru.status, 200, baru.text);
  assert.equal((await fetch(h.base + mediaPenuh)).status, 404, 'gambar lama dihapus');
  assert.equal((await h.pool.query('select count(*)::int n from media')).rows[0].n, 2);
  const pub = (await h.klien().req('GET', '/api/public/artwork')).body[0];
  assert.equal((await fetch(h.base + pub.mini)).status, 200);

  assert.equal((await c.req('DELETE', `/api/admin/artwork/${id}`)).status, 204);
  assert.equal((await h.pool.query('select count(*)::int n from media')).rows[0].n, 0);
  assert.equal((await fetch(h.base + pub.mini)).status, 404);
});
