import { Router } from 'express';
import cors from 'cors';
import { config } from '../config.js';
import rateLimit from 'express-rate-limit';
import {
  buatSesi, cabutSesiDariCookie, cekKekuatanPassword, cekPasswordSaatIni, cobaLogin, csrfCheck,
  hashPassword, MAX_PASSWORD_BYTES, requireAuth, sameOriginOnly
} from '../auth.js';
import { catat } from '../audit.js';
import { query } from '../db.js';

const router = Router();
const corsOrigin = config.corsOrigins.includes('*') ? '*' : config.corsOrigins;
router.use(cors({ origin: corsOrigin, credentials: true, methods: ['GET','POST','OPTIONS'], allowedHeaders: ['Content-Type','X-CSRF-Token'], maxAge: 600 }));
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

router.use(sameOriginOnly);

// Batasi percobaan login GAGAL: 10 kali per 15 menit per IP (login berhasil tidak dihitung).
// Di atas itu ada penguncian per akun (lihat cobaLogin).
const batasLogin = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percobaan login. Coba lagi beberapa menit lagi.' }
});

const PESAN_GAGAL = 'Email atau password salah, atau akun sedang dikunci sementara.';

router.post('/login', batasLogin, wrap(async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password || email.length > 254 || Buffer.byteLength(password) > 200) {
    return res.status(400).json({ error: 'Email dan password wajib diisi' });
  }

  const { status, admin } = await cobaLogin(email, password);
  if (status !== 'ok') {
    await catat(req, status === 'terkunci' ? 'login_terkunci' : 'login_gagal', { admin: admin ?? undefined, email, target: null });
    return res.status(401).json({ error: PESAN_GAGAL });
  }

  await cabutSesiDariCookie(req, res, { hapusCookie: false }); // buang sesi lama bila ada (cegah session fixation)
  const csrf = await buatSesi(req, res, admin);
  req.admin = { id: admin.id, email: admin.email };
  await catat(req, 'login_ok');
  res.json({ email: admin.email, csrf });
}));

router.post('/logout', wrap(async (req, res) => {
  const adminId = await cabutSesiDariCookie(req, res);
  if (adminId) await catat(req, 'logout', { admin: { id: adminId } });
  res.json({ ok: true });
}));

router.get('/me', requireAuth, (req, res) => res.json({ email: req.admin.email, csrf: req.session.csrf }));

// Keluar dari semua perangkat
router.post('/logout-all', requireAuth, csrfCheck, wrap(async (req, res) => {
  await query('delete from sessions where admin_id = $1', [req.admin.id]);
  await catat(req, 'logout_semua');
  await cabutSesiDariCookie(req, res);
  res.json({ ok: true });
}));

router.post('/password', requireAuth, csrfCheck, wrap(async (req, res) => {
  const lama = typeof req.body?.lama === 'string' ? req.body.lama : '';
  const baru = typeof req.body?.baru === 'string' ? req.body.baru : '';

  const masalah = cekKekuatanPassword(baru, req.admin.email);
  if (masalah) return res.status(400).json({ error: masalah });
  if (baru === lama) return res.status(400).json({ error: 'Password baru harus berbeda dari yang lama' });
  if (Buffer.byteLength(lama) > MAX_PASSWORD_BYTES * 3) return res.status(400).json({ error: 'Password lama tidak valid' });

  if (!(await cekPasswordSaatIni(req.admin.id, lama))) {
    await catat(req, 'ganti_password_gagal');
    return res.status(401).json({ error: 'Password lama salah' });
  }

  const hash = await hashPassword(baru);
  await query('update admins set password_hash = $1, password_changed_at = now(), failed_attempts = 0, locked_until = null where id = $2', [hash, req.admin.id]);
  // Semua sesi lain dicabut; sesi ini tetap hidup
  await query('delete from sessions where admin_id = $1 and id <> $2', [req.admin.id, req.session.id]);
  await catat(req, 'ganti_password');
  res.json({ ok: true });
}));

export default router;

