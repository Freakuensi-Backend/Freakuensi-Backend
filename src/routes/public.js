import { Router } from 'express';
import { query } from '../db.js';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { resources } from '../resources.js';
import { ambilProfil, ambilResource, bangunPayloadPublik } from '../public-data.js';

const router = Router();

// API publik: hanya-baca, tanpa login. Hanya domain di CORS_ORIGINS yang boleh membaca dari browser.
const corsOrigin = config.corsOrigins.includes('*') ? '*' : config.corsOrigins;
router.use(cors({ origin: corsOrigin, methods: ['GET', 'HEAD', 'OPTIONS'], maxAge: 600 }));

router.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));

router.use((req, res, next) => {
  res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
  res.set('Vary', 'Origin');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

// Seluruh data sekaligus, bentuknya sama dengan window.KARYA di landing
router.get('/karya', wrap(async (req, res) => {
  res.json(await bangunPayloadPublik());
}));

router.get('/profil', wrap(async (req, res) => {
  res.json(await ambilProfil());
}));

// Gambar (art work & produk) yang disimpan di database. Hanya milik item yang sedang ditampilkan (published).
// id berupa UUID acak, jadi aman di-cache selamanya oleh browser/CDN.
const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
router.get('/media/:id', wrap(async (req, res) => {
  if (!POLA_UUID.test(req.params.id)) return res.status(404).end();
  const { rows } = await query(
    `select m.mime, m.data from media m
      where m.id = $1 and (
        (m.owner = 'artwork' and exists (select 1 from artwork a where a.id = m.owner_id and a.published))
        or (m.owner = 'produk' and exists (select 1 from produk p where p.id = m.owner_id and p.published)))`,
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).end();
  res.set({
    'Content-Type': rows[0].mime,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline'
  });
  res.send(rows[0].data);
}));

router.get('/:resource', wrap(async (req, res) => {
  const key = req.params.resource;
  if (!Object.hasOwn(resources, key)) return res.status(404).json({ error: 'Data tidak ditemukan' });
  res.json(await ambilResource(key));
}));

export default router;
