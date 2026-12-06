import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { query } from './db.js';
import { csrfCheck, requireAuth } from './auth.js';
import { buatIpGuard, noStore, requireJson } from './security.js';
import publicRouter from './routes/public.js';
import authRouter from './routes/auth.js';
import adminRouter from './routes/admin.js';
import adminBukuRouter from './routes/admin-buku.js';
import { produkRouter, pesananRouter } from './routes/admin-store.js';
import booksRouter from './routes/books.js';
import readerRouter from './routes/reader.js';
import storeRouter from './routes/store.js';
import filesRouter from './routes/files.js';
import akunRouter from './routes/akun.js';
import statistikRouter from './routes/statistik.js';
import adminStatistikRouter from './routes/admin-statistik.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) {
    app.set('trust proxy', /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);
  }

  // Header keamanan. CSP ketat: panel admin tidak memakai skrip/gaya inline maupun sumber luar.
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", "http://localhost:*", "http://127.0.0.1:*"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(config.isProd && config.cookieSecure ? { upgradeInsecureRequests: [] } : {})
      }
    },
    hsts: config.isProd && config.cookieSecure ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginOpenerPolicy: { policy: 'same-origin' }
  }));
  app.use((req, res, next) => {
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', async (req, res) => {
    try {
      await query('select 1');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  // ---- API publik (hanya-baca, terbuka untuk landing) ----
  app.use('/api/public', publicRouter);

  // ---- API perpustakaan, pembaca, dan store (format respons seragam) + penyaji berkas ----
  app.use('/api/books', booksRouter);
  app.use('/api/reader', readerRouter);
  app.use('/api/store', storeRouter);
  app.use('/files', filesRouter);
  app.use('/api/akun', akunRouter);       // login Google, pencapaian, pesanan milik akun
  app.use('/api/stats', statistikRouter); // jumlah pengunjung & yang sedang online

  // ---- Area admin: dibatasi IP (bila diatur), tidak di-cache, wajib JSON ----
  const ipGuard = buatIpGuard(config.adminAllowedIps);
  const batasAdmin = rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false });

  const rantaiAdmin = [ipGuard, noStore, batasAdmin, requireJson, requireAuth, csrfCheck];
  app.use('/api/auth', ipGuard, noStore, requireJson, authRouter);
  app.use('/api/admin/upload', ...rantaiAdmin, adminBukuRouter);
  app.use('/api/admin/produk', ...rantaiAdmin, produkRouter);
  app.use('/api/admin/pesanan', ...rantaiAdmin, pesananRouter);
  app.use('/api/admin/statistik', ...rantaiAdmin, adminStatistikRouter);
  app.use('/api/admin', ...rantaiAdmin, adminRouter);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan' }));

  // Penanganan error terpusat: detail internal tidak pernah bocor ke klien
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON tidak valid' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Data terlalu besar' });
    if (err.status === 400 && err.errors) return res.status(400).json({ error: err.message, errors: err.errors });
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Ukuran berkas melebihi batas' });
    if (err.name === 'MulterError') return res.status(400).json({ error: 'Unggahan tidak valid' });
    if (err.code === 'GAMBAR_TIDAK_VALID' || err.code === 'EPUB_TIDAK_VALID') return res.status(400).json({ error: err.message, errors: { gambar: err.message } });
    console.error(err);
    res.status(500).json({ error: 'Terjadi kesalahan di server' });
  });

  return app;
}

export default createApp();
