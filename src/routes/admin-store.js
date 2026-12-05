import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { sameOriginOnly } from '../auth.js';
import { catat } from '../audit.js';
import { pool, query } from '../db.js';
import { ApiError, bungkus, ok, penangananError } from '../lib/respons.js';
import { prosesGambar, GambarError } from '../lib/gambar.js';
import { hapusMediaById, hapusMediaOwner, simpanMedia } from '../lib/media.js';
import { slugUnik } from '../lib/slug.js';
import { kembalikanStok, LABEL_STATUS } from '../lib/pesanan.js';
import { KATEGORI } from './store.js';

/** Admin Store: produk (+varian, +gambar di database) dan pesanan. Dipasang di /api/admin/produk & /api/admin/pesanan. */
export const produkRouter = Router();
export const pesananRouter = Router();
produkRouter.use(sameOriginOnly);
pesananRouter.use(sameOriginOnly);

const MB = 1024 * 1024;
const MAKS_GAMBAR_PRODUK = 8;
const unggah = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxImageMb * MB, files: MAKS_GAMBAR_PRODUK, fields: 40, fieldSize: 64 * 1024 }
}).array('gambar', MAKS_GAMBAR_PRODUK);
const parse = (req, res, next) => (req.is('multipart/form-data') ? unggah(req, res, next) : next());

const gagalValidasi = (fields) => new ApiError(400, 'VALIDASI', 'Data tidak valid', fields);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const jsonAman = (v, cadangan) => { try { return typeof v === 'string' ? JSON.parse(v) : (v ?? cadangan); } catch { return undefined; } };
const bool = (v, def) => (v === undefined ? def : v === true || ['true', 'on', '1'].includes(String(v)));
const bulat = (v) => (typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN));

function validasiProduk(b, { parsial = false } = {}) {
  const f = {};
  const d = {};
  const butuh = (k) => !parsial || b[k] !== undefined;
  if (butuh('nama')) { d.nama = str(b.nama); if (!d.nama || d.nama.length > 200) f.nama = 'Nama produk wajib (maks. 200 karakter)'; }
  if (butuh('kategori')) { d.kategori = str(b.kategori); if (!Object.hasOwn(KATEGORI, d.kategori)) f.kategori = `Pilih salah satu: ${Object.keys(KATEGORI).join(', ')}`; }
  if (butuh('subkategori')) { d.subkategori = str(b.subkategori); if (d.subkategori.length > 60) f.subkategori = 'Maksimal 60 karakter'; }
  if (butuh('artis_merek')) { d.artis_merek = str(b.artis_merek); if (d.artis_merek.length > 120) f.artis_merek = 'Maksimal 120 karakter'; }
  if (butuh('deskripsi')) { d.deskripsi = str(b.deskripsi); if (d.deskripsi.length > 4000) f.deskripsi = 'Maksimal 4000 karakter'; }
  if (b.published !== undefined || !parsial) d.published = bool(b.published, true);

  let varian;
  if (!parsial || b.varian !== undefined) {
    const arr = jsonAman(b.varian, []);
    if (!Array.isArray(arr) || arr.length < 1 || arr.length > 30) f.varian = 'Minimal 1 varian (maks. 30)';
    else {
      varian = [];
      for (const [i, v] of arr.entries()) {
        const e = {};
        const nama = str(v?.nama) || 'Standar';
        const harga = bulat(v?.harga), stok = bulat(v?.stok), berat = bulat(v?.beratGram);
        if (nama.length > 80) e.nama = 'Maks. 80 karakter';
        if (!Number.isSafeInteger(harga) || harga < 0 || harga > 100_000_000) e.harga = 'Harga 0–100.000.000 (rupiah, tanpa desimal)';
        if (!Number.isSafeInteger(stok) || stok < 0 || stok > 1_000_000) e.stok = 'Stok 0–1.000.000';
        if (!Number.isSafeInteger(berat) || berat < 1 || berat > 100_000) e.beratGram = 'Berat 1–100.000 gram';
        if (str(v?.sku).length > 60) e.sku = 'Maks. 60 karakter';
        if (v?.id !== undefined && v?.id !== null && !/^\d{1,15}$/.test(String(v.id))) e.id = 'id tidak valid';
        if (Object.keys(e).length) f[`varian.${i}`] = e;
        else varian.push({ id: v?.id != null ? String(v.id) : null, nama, sku: str(v?.sku), harga, stok, beratGram: berat });
      }
    }
  }
  if (Object.keys(f).length) throw gagalValidasi(f);
  return { d, varian };
}

async function olahFile(files) {
  const hasil = [];
  for (const f of files || []) {
    try { hasil.push(await prosesGambar(f.buffer)); } catch (e) {
      if (e instanceof GambarError) throw gagalValidasi({ gambar: `${f.originalname}: ${e.message}` });
      throw e;
    }
  }
  return hasil;
}

async function muatProduk(db, ids) {
  if (!ids.length) return [];
  const [p, v, m] = await Promise.all([
    db.query('select * from produk where id = any($1) order by urutan, id', [ids]),
    db.query('select * from produk_varian where produk_id = any($1) order by urutan, id', [ids]),
    db.query(`select id, owner_id, varian, urutan from media where owner = 'produk' and owner_id = any($1) order by urutan, dibuat_pada`, [ids])
  ]);
  return p.rows.map((x) => ({
    ...x,
    varian: v.rows.filter((y) => y.produk_id === x.id).map((y) => ({ id: Number(y.id), nama: y.nama, sku: y.sku, harga: y.harga, stok: y.stok, beratGram: y.berat_gram })),
    gambar: m.rows.filter((y) => y.owner_id === x.id && y.varian === 'penuh').map((y) => ({ id: y.id, mini: (m.rows.find((z) => z.owner_id === x.id && z.varian === 'mini' && z.urutan === y.urutan) || y).id }))
  }));
}

produkRouter.get('/', bungkus(async (req, res) => {
  const { rows } = await query('select id from produk order by urutan, id');
  ok(res, await muatProduk({ query }, rows.map((r) => r.id)));
}));

produkRouter.post('/reorder', bungkus(async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((i) => Number.isSafeInteger(i) && i > 0) || new Set(ids).size !== ids.length) {
    throw gagalValidasi({ ids: 'ids harus berupa daftar id unik' });
  }
  for (let i = 0; i < ids.length; i++) await query('update produk set urutan = $1 where id = $2', [i + 1, ids[i]]);
  await catat(req, 'urutkan', { target: 'produk' });
  ok(res, { ok: true });
}));

async function simpanVarian(client, produkId, varian) {
  const ada = (await client.query('select id from produk_varian where produk_id = $1', [produkId])).rows.map((r) => String(r.id));
  const dipertahankan = new Set();
  let urutan = 0;
  for (const v of varian) {
    urutan++;
    if (v.id && ada.includes(v.id)) {
      await client.query(
        'update produk_varian set nama=$2, sku=$3, harga=$4, stok=$5, berat_gram=$6, urutan=$7 where id=$1 and produk_id=$8',
        [v.id, v.nama, v.sku, v.harga, v.stok, v.beratGram, urutan, produkId]
      );
      dipertahankan.add(v.id);
    } else {
      await client.query(
        'insert into produk_varian (produk_id, nama, sku, harga, stok, berat_gram, urutan) values ($1,$2,$3,$4,$5,$6,$7)',
        [produkId, v.nama, v.sku, v.harga, v.stok, v.beratGram, urutan]
      );
    }
  }
  const buang = ada.filter((id) => !dipertahankan.has(id));
  if (buang.length) await client.query('delete from produk_varian where produk_id = $1 and id = any($2::bigint[])', [produkId, buang]);
}

async function tambahGambar(client, produkId, hasil) {
  let { rows: [{ urutan }] } = await client.query(
    `select coalesce(max(urutan), 0) as urutan from media where owner = 'produk' and owner_id = $1`, [produkId]);
  for (const g of hasil) { urutan++; await simpanMedia(client, 'produk', produkId, g, urutan); }
}

produkRouter.post('/', parse, bungkus(async (req, res) => {
  const { d, varian } = validasiProduk(req.body || {});
  const gambar = await olahFile(req.files);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const slug = await slugUnik('produk', d.nama, { cadangan: 'produk', db: client });
    const { rows } = await client.query(
      `insert into produk (slug, nama, kategori, subkategori, artis_merek, deskripsi, published, urutan)
       values ($1,$2,$3,$4,$5,$6,$7,(select coalesce(max(urutan), 0) + 1 from produk)) returning id`,
      [slug, d.nama, d.kategori, d.subkategori, d.artis_merek, d.deskripsi, d.published]
    );
    const id = rows[0].id;
    await simpanVarian(client, id, varian);
    await tambahGambar(client, id, gambar);
    await client.query('commit');
    await catat(req, 'tambah', { target: `produk#${id}`, detail: { judul: d.nama } });
    ok(res, (await muatProduk({ query }, [id]))[0], null, 201);
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

produkRouter.put('/:id', parse, bungkus(async (req, res) => {
  if (!/^\d{1,15}$/.test(req.params.id)) throw new ApiError(404, 'PRODUK_TIDAK_ADA', 'Produk tidak ditemukan');
  const { d, varian } = validasiProduk(req.body || {});
  const hapusIds = jsonAman(req.body?.hapus_gambar, []);
  if (!Array.isArray(hapusIds) || !hapusIds.every((x) => typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x))) throw gagalValidasi({ hapus_gambar: 'Daftar gambar yang dihapus tidak valid' });
  const baru = await olahFile(req.files);

  const client = await pool.connect();
  try {
    await client.query('begin');
    const ada = (await client.query('select id from produk where id = $1 for update', [req.params.id])).rows[0];
    if (!ada) { await client.query('rollback'); throw new ApiError(404, 'PRODUK_TIDAK_ADA', 'Produk tidak ditemukan'); }
    await client.query(
      `update produk set nama=$2, kategori=$3, subkategori=$4, artis_merek=$5, deskripsi=$6, published=$7, updated_at=now() where id=$1`,
      [req.params.id, d.nama, d.kategori, d.subkategori, d.artis_merek, d.deskripsi, d.published]
    );
    await simpanVarian(client, req.params.id, varian);
    if (hapusIds.length) {
      // hapus pasangan penuh+mini dengan urutan yang sama
      await client.query(
        `delete from media where owner = 'produk' and owner_id = $1 and urutan in (
           select urutan from media where owner = 'produk' and owner_id = $1 and id = any($2::uuid[]))`,
        [req.params.id, hapusIds]
      );
    }
    const sisa = (await client.query(`select count(*)::int as n from media where owner = 'produk' and owner_id = $1 and varian = 'penuh'`, [req.params.id])).rows[0].n;
    if (sisa + baru.length > MAKS_GAMBAR_PRODUK) throw gagalValidasi({ gambar: `Maksimal ${MAKS_GAMBAR_PRODUK} gambar per produk` });
    await tambahGambar(client, req.params.id, baru);
    await client.query('commit');
    await catat(req, 'ubah', { target: `produk#${req.params.id}`, detail: { judul: d.nama } });
    ok(res, (await muatProduk({ query }, [req.params.id]))[0]);
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

produkRouter.patch('/:id', bungkus(async (req, res) => {
  if (!/^\d{1,15}$/.test(req.params.id)) throw new ApiError(404, 'PRODUK_TIDAK_ADA', 'Produk tidak ditemukan');
  if (typeof req.body?.published !== 'boolean') throw gagalValidasi({ published: 'Harus true/false' });
  const { rowCount } = await query('update produk set published = $2, updated_at = now() where id = $1', [req.params.id, req.body.published]);
  if (!rowCount) throw new ApiError(404, 'PRODUK_TIDAK_ADA', 'Produk tidak ditemukan');
  await catat(req, 'ubah', { target: `produk#${req.params.id}`, detail: { kolom: ['published'] } });
  ok(res, { published: req.body.published });
}));

produkRouter.delete('/:id', bungkus(async (req, res) => {
  if (!/^\d{1,15}$/.test(req.params.id)) throw new ApiError(404, 'PRODUK_TIDAK_ADA', 'Produk tidak ditemukan');
  const client = await pool.connect();
  try {
    await client.query('begin');
    const r = (await client.query('delete from produk where id = $1 returning nama', [req.params.id])).rows[0];
    if (!r) { await client.query('rollback'); throw new ApiError(404, 'PRODUK_TIDAK_ADA', 'Produk tidak ditemukan'); }
    await hapusMediaOwner(client, 'produk', req.params.id);
    await client.query('commit');
    await catat(req, 'hapus', { target: `produk#${req.params.id}`, detail: { judul: r.nama } });
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  ok(res, { dihapus: true });
}));

produkRouter.use(penangananError);

/* ---------------- Pesanan ---------------- */
pesananRouter.get('/', bungkus(async (req, res) => {
  const status = str(req.query.status);
  const param = [];
  let where = '';
  if (status) {
    if (!Object.hasOwn(LABEL_STATUS, status)) throw gagalValidasi({ status: 'Status tidak dikenal' });
    param.push(status); where = 'where status = $1';
  }
  const { rows } = await query(
    `select id, kode, status, nama, email, telepon, total, kurir_nama, layanan_nama, resi, dibuat_pada, dibayar_pada
       from pesanan ${where} order by dibuat_pada desc limit 200`, param);
  ok(res, rows.map((r) => ({ ...r, id: Number(r.id), statusNama: LABEL_STATUS[r.status] })));
}));

pesananRouter.get('/:id', bungkus(async (req, res) => {
  if (!/^\d{1,15}$/.test(req.params.id)) throw new ApiError(404, 'PESANAN_TIDAK_ADA', 'Pesanan tidak ditemukan');
  const p = (await query('select * from pesanan where id = $1', [req.params.id])).rows[0];
  if (!p) throw new ApiError(404, 'PESANAN_TIDAK_ADA', 'Pesanan tidak ditemukan');
  const items = (await query('select produk_nama, varian_nama, harga, qty, berat_gram from pesanan_item where pesanan_id = $1 order by id', [p.id])).rows;
  const { status_token: _t, snap_token: _s, ...aman } = p;
  ok(res, { ...aman, id: Number(p.id), statusNama: LABEL_STATUS[p.status], items });
}));

// Peralihan status oleh admin
const ALUR = {
  menunggu_pembayaran: ['batal'],
  dibayar: ['diproses', 'dikirim', 'batal'],
  diproses: ['dikirim'],
  dikirim: ['selesai']
};

pesananRouter.patch('/:id', bungkus(async (req, res) => {
  if (!/^\d{1,15}$/.test(req.params.id)) throw new ApiError(404, 'PESANAN_TIDAK_ADA', 'Pesanan tidak ditemukan');
  const baru = str(req.body?.status);
  const resi = str(req.body?.resi).slice(0, 80);
  if (!Object.hasOwn(LABEL_STATUS, baru)) throw gagalValidasi({ status: 'Status tidak dikenal' });
  if (baru === 'dikirim' && !resi) throw gagalValidasi({ resi: 'Nomor resi wajib diisi saat menandai dikirim' });

  const client = await pool.connect();
  try {
    await client.query('begin');
    const p = (await client.query('select * from pesanan where id = $1 for update', [req.params.id])).rows[0];
    if (!p) { await client.query('rollback'); throw new ApiError(404, 'PESANAN_TIDAK_ADA', 'Pesanan tidak ditemukan'); }
    if (!(ALUR[p.status] || []).includes(baru)) {
      await client.query('rollback');
      throw new ApiError(409, 'PERALIHAN_TIDAK_BOLEH', `Status "${LABEL_STATUS[p.status]}" tidak bisa diubah ke "${LABEL_STATUS[baru]}"`);
    }
    // Pembatalan pesanan yang belum dibayar mengembalikan stok. Pesanan yang sudah dibayar dibatalkan
    // oleh admin: stok dikembalikan, refund dilakukan manual lewat dasbor Midtrans.
    if (baru === 'batal') await kembalikanStok(client, p.id);
    await client.query(
      `update pesanan set status = $2, resi = case when $3 <> '' then $3 else resi end, diperbarui_pada = now() where id = $1`,
      [p.id, baru, resi]
    );
    await client.query('commit');
    await catat(req, 'ubah_pesanan', { target: `pesanan#${p.id}`, detail: { dari: p.status, ke: baru } });
    ok(res, { status: baru, statusNama: LABEL_STATUS[baru] });
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

pesananRouter.use(penangananError);
export { hapusMediaById };
