import { Router } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { query } from '../db.js';
import { POLA_KEY } from '../lib/storage.js';

/**
 * Menyajikan EPUB dan sampul dari tabel `berkas`.
 * Hanya berkas milik buku yang sedang ditampilkan (published) yang bisa diunduh.
 * CORS: epub.js di domain landing mengunduh EPUB dari sini, jadi domain landing harus ada di CORS_ORIGINS.
 */
const router = Router();
const corsOrigin = config.corsOrigins.includes('*') ? '*' : config.corsOrigins;
router.use(cors({
  origin: corsOrigin,
  methods: ['GET', 'HEAD', 'OPTIONS'],
  allowedHeaders: ['Range', 'If-None-Match', 'If-Range'],
  exposedHeaders: ['Content-Length', 'Content-Range', 'Accept-Ranges', 'ETag'],
  maxAge: 600
}));
router.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));

const KOLOM = { epub: 'epub_key', cover: 'cover_key' };

// "bytes=a-b", "bytes=a-", "bytes=-n". null = tidak ada/format tak dikenal (layani utuh), 'salah' = di luar ukuran berkas.
function bacaRentang(header, total) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  const awal = m[1] === '' ? Math.max(total - Number(m[2]), 0) : Number(m[1]);
  const akhir = m[1] === '' || m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
  return awal >= total || awal > akhir ? 'salah' : { awal, akhir };
}

router.get('/:jenis/:key', async (req, res, next) => {
  try {
    const { jenis, key } = req.params;
    if (!Object.hasOwn(KOLOM, jenis) || !POLA_KEY[jenis].test(key)) return res.status(404).end();
    // nama kolom berasal dari tabel KOLOM di atas, bukan dari input
    const { rows } = await query(
      `select b.mime, b.ukuran from berkas b
        where b.jenis = $1 and b.key = $2
          and exists (select 1 from buku k where k.published and k.${KOLOM[jenis]} = b.key)`,
      [jenis, key]
    );
    if (!rows[0]) return res.status(404).end();
    const total = Number(rows[0].ukuran);
    const etag = `"${key}"`; // nama acak: berkas baru = nama baru

    res.set({
      'Content-Type': rows[0].mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      'Accept-Ranges': 'bytes',
      ETag: etag
    });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();

    const rentang = bacaRentang(req.headers.range, total);
    if (rentang === 'salah') return res.status(416).set('Content-Range', `bytes */${total}`).end();
    const { awal, akhir } = rentang || { awal: 0, akhir: total - 1 };
    if (rentang) res.status(206).set('Content-Range', `bytes ${awal}-${akhir}/${total}`);
    res.set('Content-Length', String(akhir - awal + 1));
    if (req.method === 'HEAD') return res.end();

    const { rows: isi } = await query(
      'select substring(data from $3::int for $4::int) as data from berkas where jenis = $1 and key = $2',
      [jenis, key, awal + 1, akhir - awal + 1]
    );
    res.end(isi[0].data);
  } catch (err) {
    next(err);
  }
});

export default router;
