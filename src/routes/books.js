import { Router } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { query } from '../db.js';
import { urlBerkas } from '../lib/storage.js';
import { ApiError, bungkus, ok, penangananError } from '../lib/respons.js';

/** Metadata buku untuk pembaca & katalog. Respons memakai format seragam { ok, data, meta }. */
const router = Router();
const corsOrigin = config.corsOrigins.includes('*') ? '*' : config.corsOrigins;
router.use(cors({ origin: corsOrigin, methods: ['GET', 'HEAD', 'OPTIONS'], maxAge: 600 }));
router.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }));
router.use((req, res, next) => {
  res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});

export const LABEL_HAK_CIPTA = {
  belum_ditentukan: 'Belum ditentukan',
  domain_publik: 'Domain publik',
  lisensi_terbuka: 'Lisensi terbuka',
  izin_penulis: 'Seizin penulis/pemegang hak',
  karya_sendiri: 'Karya sendiri'
};

const KOLOM = `id, slug, judul, penulis, kategori, status, tahun, ringkas, sampul, warna, bahasa, penerbit,
  jumlah_kata, hak_cipta, sumber, lisensi, epub_key, epub_size, epub_versi, cover_key, epub_sha256`;

export function bentukBuku(b) {
  const bisaDibaca = Boolean(b.epub_key);
  return {
    id: Number(b.id),
    slug: b.slug,
    judul: b.judul,
    penulis: b.penulis,
    kategori: b.kategori,
    status: b.status,
    tahun: b.tahun,
    ringkas: b.ringkas,
    warna: b.warna,
    bahasa: b.bahasa,
    penerbit: b.penerbit,
    jumlahKata: b.jumlah_kata,
    estimasiMenitBaca: b.jumlah_kata ? Math.max(1, Math.round(b.jumlah_kata / 200)) : null, // ±200 kata/menit
    hakCipta: { kode: b.hak_cipta, label: LABEL_HAK_CIPTA[b.hak_cipta] || b.hak_cipta },
    sumber: b.sumber,
    lisensi: b.lisensi,
    coverUrl: b.cover_key ? urlBerkas('cover', b.cover_key) : (b.sampul || null),
    bisaDibaca,
    fileUrl: bisaDibaca ? urlBerkas('epub', b.epub_key) : null,
    fileSize: bisaDibaca ? Number(b.epub_size) : null,
    versi: b.epub_versi,
    fileSha256: bisaDibaca ? b.epub_sha256 : null
  };
}

// Daftar buku: ?q= &kategori= &bisaDibaca=1 &halaman= &per=
router.get('/', bungkus(async (req, res) => {
  const per = Math.min(50, Math.max(1, Number.parseInt(req.query.per, 10) || 24));
  const halaman = Math.max(1, Number.parseInt(req.query.halaman, 10) || 1);
  const where = ['published'];
  const param = [];
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) {
    param.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
    where.push(`(judul ilike $${param.length} or penulis ilike $${param.length} or kategori ilike $${param.length})`);
  }
  const kategori = String(req.query.kategori || '').trim().slice(0, 60);
  if (kategori) { param.push(kategori); where.push(`kategori = $${param.length}`); }
  if (req.query.bisaDibaca === '1') where.push('epub_key is not null');

  const total = (await query(`select count(*)::int as n from buku where ${where.join(' and ')}`, param)).rows[0].n;
  const { rows } = await query(
    `select ${KOLOM} from buku where ${where.join(' and ')} order by urutan, id limit ${per} offset ${(halaman - 1) * per}`,
    param
  );
  ok(res, rows.map(bentukBuku), { total, halaman, per, jumlahHalaman: Math.max(1, Math.ceil(total / per)) });
}));

router.get('/:slug', bungkus(async (req, res) => {
  if (!/^[a-z0-9-]{1,80}$/.test(req.params.slug)) throw new ApiError(404, 'BUKU_TIDAK_ADA', 'Buku tidak ditemukan');
  const { rows } = await query(`select ${KOLOM} from buku where published and slug = $1`, [req.params.slug]);
  if (!rows[0]) throw new ApiError(404, 'BUKU_TIDAK_ADA', 'Buku tidak ditemukan');
  ok(res, bentukBuku(rows[0]));
}));

router.use((req, res) => { throw new ApiError(404, 'TIDAK_DITEMUKAN', 'Endpoint tidak ditemukan'); });
router.use(penangananError);

export default router;
