import crypto from 'node:crypto';
import { Router } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { pool, query } from '../db.js';
import { ApiError, bungkus, ok, penangananError } from '../lib/respons.js';
import { catatAktivitasBaca, pembacaMilikPengguna, penggunaDariRequest } from '../lib/akun.js';

/**
 * Data pembaca: progres, penanda (bookmark), dan anotasi (highlight + catatan).
 * Pembaca bisa anonim (token acak di browser; di database hanya hash-nya) atau masuk dengan akun Google
 * (token sesi akun diterima di sini, jadi progres tersimpan ke akun dan ikut ke perangkat lain). Data pembaca TIDAK pernah ditampilkan ke publik.
 */
const router = Router();
const corsOrigin = '*';
router.use(cors({
  origin: corsOrigin,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type'],
  maxAge: 600
}));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const MAKS_PENANDA = 200;
const MAKS_ANOTASI = 1000;
const WARNA = ['kuning', 'hijau', 'biru', 'pink'];
const POLA_CFI = /^epubcfi\([\w/:!\[\]^,.\-~%()=@ ]{1,560}\)$/;

const hashToken = (t) => crypto.createHmac('sha256', config.sessionSecret).update(t).digest('hex');

// Pembuatan identitas dibatasi supaya tabel tidak bisa dibanjiri
router.post('/session', rateLimit({ windowMs: 60 * 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, error: { code: 'TERLALU_BANYAK', message: 'Terlalu banyak permintaan, coba lagi nanti' } }) }),
bungkus(async (req, res) => {
  const token = crypto.randomBytes(32).toString('base64url');
  await query('insert into pembaca (token_hash) values ($1)', [hashToken(token)]);
  ok(res, { token }, null, 201);
}));

router.use(rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, error: { code: 'TERLALU_BANYAK', message: 'Terlalu banyak permintaan, coba lagi sebentar' } }) }));

const auth = bungkus(async (req, res, next) => {
  const m = /^Bearer ([A-Za-z0-9_-]{40,60})$/.exec(req.headers.authorization || '');
  if (!m) throw new ApiError(401, 'TOKEN_PEMBACA', 'Token pembaca diperlukan');
  const { rows } = await query(
    `update pembaca set terakhir_aktif = case when terakhir_aktif < now() - interval '5 minutes' then now() else terakhir_aktif end
      where token_hash = $1 returning coalesce(digabung_ke, id) as id`,
    [hashToken(m[1])]
  );
  if (rows[0]) { req.pembacaId = rows[0].id; return next(); } // pembaca anonim (atau yang sudah digabung ke akun)
  // Token sesi akun (login Google): data baca milik akun
  const pengguna = await penggunaDariRequest(req);
  if (!pengguna) throw new ApiError(401, 'TOKEN_PEMBACA', 'Token pembaca tidak dikenal');
  req.pembacaId = await pembacaMilikPengguna(pengguna.id);
  next();
});

const bukuDariSlug = bungkus(async (req, res, next) => {
  if (!/^[a-z0-9-]{1,80}$/.test(req.params.slug)) throw new ApiError(404, 'BUKU_TIDAK_ADA', 'Buku tidak ditemukan');
  const { rows } = await query('select id from buku where published and epub_key is not null and slug = $1', [req.params.slug]);
  if (!rows[0]) throw new ApiError(404, 'BUKU_TIDAK_ADA', 'Buku tidak ditemukan');
  req.bukuId = rows[0].id;
  next();
});

const gagalValidasi = (fields) => new ApiError(400, 'VALIDASI', 'Data tidak valid', fields);
const teks = (v, maks) => (typeof v === 'string' ? v.trim().slice(0, maks) : '');
const cfiValid = (v) => typeof v === 'string' && v.length <= 600 && POLA_CFI.test(v);
const persenValid = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const idParam = (v) => (/^\d{1,15}$/.test(v) ? v : null);

const bentukPenanda = (r) => ({ id: Number(r.id), cfi: r.cfi, label: r.label, persen: r.persen, dibuatPada: r.dibuat_pada });
const bentukAnotasi = (r) => ({ id: Number(r.id), cfiRange: r.cfi_range, teks: r.teks, catatan: r.catatan, warna: r.warna, dibuatPada: r.dibuat_pada, diperbaruiPada: r.diperbarui_pada });

const rute = '/books/:slug';

// Semua data pembaca untuk satu buku sekaligus (satu panggilan saat membuka pembaca)
router.get(`${rute}/state`, auth, bukuDariSlug, bungkus(async (req, res) => {
  const a = [req.pembacaId, req.bukuId];
  const [p, b, n] = await Promise.all([
    query('select cfi, persen, diperbarui_pada from progres_baca where pembaca_id = $1 and buku_id = $2', a),
    query('select id, cfi, label, persen, dibuat_pada from penanda where pembaca_id = $1 and buku_id = $2 order by persen nulls last, id', a),
    query('select id, cfi_range, teks, catatan, warna, dibuat_pada, diperbarui_pada from anotasi where pembaca_id = $1 and buku_id = $2 order by id', a)
  ]);
  ok(res, {
    progres: p.rows[0] ? { cfi: p.rows[0].cfi, persen: p.rows[0].persen, diperbaruiPada: p.rows[0].diperbarui_pada } : null,
    penanda: b.rows.map(bentukPenanda),
    anotasi: n.rows.map(bentukAnotasi)
  });
}));

// Progres: dipanggil setiap pindah halaman (browser menunda 2 detik / debounce)
router.put(`${rute}/progress`, auth, bukuDariSlug, bungkus(async (req, res) => {
  const { cfi, persen } = req.body || {};
  const f = {};
  if (!cfiValid(cfi)) f.cfi = 'CFI tidak valid';
  if (!persenValid(persen)) f.persen = 'Persen harus angka 0–100';
  if (Object.keys(f).length) throw gagalValidasi(f);
  await query(
    `insert into progres_baca (pembaca_id, buku_id, cfi, persen) values ($1, $2, $3, $4)
     on conflict (pembaca_id, buku_id) do update set cfi = excluded.cfi, persen = excluded.persen, diperbarui_pada = now()`,
    [req.pembacaId, req.bukuId, cfi, persen]
  );
  await catatAktivitasBaca(req.pembacaId, req.bukuId, persen); // untuk pencapaian di menu Akun
  ok(res, { tersimpan: true });
}));

// ---- Penanda ----
router.post(`${rute}/bookmarks`, auth, bukuDariSlug, bungkus(async (req, res) => {
  const { cfi, label, persen } = req.body || {};
  const f = {};
  if (!cfiValid(cfi)) f.cfi = 'CFI tidak valid';
  if (persen != null && !persenValid(persen)) f.persen = 'Persen harus angka 0–100';
  if (Object.keys(f).length) throw gagalValidasi(f);

  const jumlah = (await query('select count(*)::int as n from penanda where pembaca_id = $1 and buku_id = $2', [req.pembacaId, req.bukuId])).rows[0].n;
  const { rows } = await query(
    `insert into penanda (pembaca_id, buku_id, cfi, label, persen)
     select $1, $2, $3, $4, $5 where $6 < ${MAKS_PENANDA}
     on conflict (pembaca_id, buku_id, cfi) do update set label = excluded.label
     returning id, cfi, label, persen, dibuat_pada`,
    [req.pembacaId, req.bukuId, cfi, teks(label, 200), persen ?? null, jumlah]
  );
  if (!rows[0]) throw new ApiError(409, 'BATAS_PENANDA', `Maksimal ${MAKS_PENANDA} penanda per buku`);
  ok(res, bentukPenanda(rows[0]), null, 201);
}));

router.delete(`${rute}/bookmarks/:id`, auth, bukuDariSlug, bungkus(async (req, res) => {
  const id = idParam(req.params.id);
  const r = id && await query('delete from penanda where id = $1 and pembaca_id = $2 and buku_id = $3', [id, req.pembacaId, req.bukuId]);
  if (!r || !r.rowCount) throw new ApiError(404, 'TIDAK_DITEMUKAN', 'Penanda tidak ditemukan');
  ok(res, { dihapus: true });
}));

// ---- Anotasi (highlight + catatan) ----
router.post(`${rute}/annotations`, auth, bukuDariSlug, bungkus(async (req, res) => {
  const { cfiRange, teks: tks, catatan, warna } = req.body || {};
  const f = {};
  if (!cfiValid(cfiRange)) f.cfiRange = 'CFI tidak valid';
  if (warna != null && !WARNA.includes(warna)) f.warna = `Warna harus salah satu dari: ${WARNA.join(', ')}`;
  if (Object.keys(f).length) throw gagalValidasi(f);

  const jumlah = (await query('select count(*)::int as n from anotasi where pembaca_id = $1 and buku_id = $2', [req.pembacaId, req.bukuId])).rows[0].n;
  if (jumlah >= MAKS_ANOTASI) throw new ApiError(409, 'BATAS_ANOTASI', `Maksimal ${MAKS_ANOTASI} anotasi per buku`);
  const { rows } = await query(
    `insert into anotasi (pembaca_id, buku_id, cfi_range, teks, catatan, warna) values ($1, $2, $3, $4, $5, $6)
     returning id, cfi_range, teks, catatan, warna, dibuat_pada, diperbarui_pada`,
    [req.pembacaId, req.bukuId, cfiRange, teks(tks, 1500), teks(catatan, 2000), warna || 'kuning']
  );
  ok(res, bentukAnotasi(rows[0]), null, 201);
}));

router.patch(`${rute}/annotations/:id`, auth, bukuDariSlug, bungkus(async (req, res) => {
  const id = idParam(req.params.id);
  const { catatan, warna } = req.body || {};
  if (catatan === undefined && warna === undefined) throw gagalValidasi({ _: 'Tidak ada yang diubah' });
  if (warna !== undefined && !WARNA.includes(warna)) throw gagalValidasi({ warna: `Warna harus salah satu dari: ${WARNA.join(', ')}` });
  if (catatan !== undefined && typeof catatan !== 'string') throw gagalValidasi({ catatan: 'Catatan harus teks' });
  const r = id && await query(
    `update anotasi set catatan = coalesce($4, catatan), warna = coalesce($5, warna), diperbarui_pada = now()
      where id = $1 and pembaca_id = $2 and buku_id = $3
      returning id, cfi_range, teks, catatan, warna, dibuat_pada, diperbarui_pada`,
    [id, req.pembacaId, req.bukuId, catatan === undefined ? null : teks(catatan, 2000), warna ?? null]
  );
  if (!r || !r.rows[0]) throw new ApiError(404, 'TIDAK_DITEMUKAN', 'Anotasi tidak ditemukan');
  ok(res, bentukAnotasi(r.rows[0]));
}));

router.delete(`${rute}/annotations/:id`, auth, bukuDariSlug, bungkus(async (req, res) => {
  const id = idParam(req.params.id);
  const r = id && await query('delete from anotasi where id = $1 and pembaca_id = $2 and buku_id = $3', [id, req.pembacaId, req.bukuId]);
  if (!r || !r.rowCount) throw new ApiError(404, 'TIDAK_DITEMUKAN', 'Anotasi tidak ditemukan');
  ok(res, { dihapus: true });
}));

// Hapus seluruh data pembaca ini (hak pembaca)
router.delete('/me', auth, bungkus(async (req, res) => {
  await pool.query('delete from pembaca where id = $1', [req.pembacaId]);
  ok(res, { dihapus: true });
}));

router.use((req, res) => { throw new ApiError(404, 'TIDAK_DITEMUKAN', 'Endpoint tidak ditemukan'); });
router.use(penangananError);

export default router;
