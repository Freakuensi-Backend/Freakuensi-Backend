import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { query } from './db.js';

// Di HTTPS memakai awalan __Host- (cookie terkunci ke domain ini, wajib Secure dan path "/")
export const COOKIE = (config.cookieSecure ? '__Host-' : '') + 'cms_session';
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD_BYTES = 72; // bcrypt memotong diam-diam setelah 72 byte, jadi ditolak saja
const MAKS_SESI_PER_AKUN = 5;

// Hash palsu: dipakai supaya waktu respons login sama baik email ada maupun tidak.
const DUMMY_HASH = bcrypt.hashSync('tidak-dipakai-untuk-apa-apa', 12);

export const hashPassword = (pw) => bcrypt.hash(pw, 12);

const opsiCookie = { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, path: '/' };
const hashToken = (token) => crypto.createHmac('sha256', config.sessionSecret).update(token).digest('hex');

/* ---------- Kekuatan password ---------- */
const TERLARANG = ['password', 'qwerty', '123456', 'abcdef', 'freakuensi', 'frekuensi', 'anggit', 'letmein'];

export function cekKekuatanPassword(pw, email = '') {
  if (typeof pw !== 'string') return 'Password tidak valid';
  if (pw.length < MIN_PASSWORD) return `Password minimal ${MIN_PASSWORD} karakter`;
  if (Buffer.byteLength(pw) > MAX_PASSWORD_BYTES) return `Password maksimal ${MAX_PASSWORD_BYTES} byte (sekitar ${MAX_PASSWORD_BYTES} karakter)`;
  const kecil = pw.toLowerCase();
  const lokal = email.split('@')[0].toLowerCase();
  if (lokal.length >= 4 && kecil.includes(lokal)) return 'Password tidak boleh memuat nama email';
  if (TERLARANG.some((k) => kecil.includes(k))) return 'Password terlalu mudah ditebak (mengandung kata umum atau nama situs)';
  if (new Set(pw).size < 6) return 'Password terlalu monoton, pakai karakter yang lebih beragam';
  return null;
}

/* ---------- Login & penguncian akun ---------- */
/**
 * Mengembalikan { status: 'ok' | 'gagal' | 'terkunci', admin }.
 * bcrypt SELALU dijalankan agar waktu respons tidak membocorkan apakah email terdaftar.
 * 5 kali gagal berturut-turut mengunci akun 15 menit; kunci berikutnya makin lama (maks. 4 jam).
 */
export async function cobaLogin(email, password) {
  const { rows } = await query(
    'select id, email, password_hash, locked_until from admins where email = $1',
    [email]
  );
  const admin = rows[0];
  const terkunci = Boolean(admin?.locked_until && new Date(admin.locked_until) > new Date());
  const cocok = await bcrypt.compare(password, admin ? admin.password_hash : DUMMY_HASH);

  if (admin && !terkunci && cocok) {
    await query('update admins set failed_attempts = 0, locked_until = null where id = $1', [admin.id]);
    return { status: 'ok', admin };
  }
  if (admin && !terkunci) {
    await query(
      `update admins set
         failed_attempts = failed_attempts + 1,
         locked_until = case when (failed_attempts + 1) % 5 = 0
           then now() + make_interval(mins => least(15 * power(2, ((failed_attempts + 1) / 5) - 1)::int, 240))
           else locked_until end
       where id = $1`,
      [admin.id]
    );
  }
  return { status: terkunci ? 'terkunci' : 'gagal', admin: admin ?? null };
}

export async function cekPasswordSaatIni(adminId, password) {
  const { rows } = await query('select password_hash from admins where id = $1', [adminId]);
  return bcrypt.compare(password, rows[0] ? rows[0].password_hash : DUMMY_HASH).then((ok) => Boolean(rows[0]) && ok);
}

/* ---------- Sesi sisi-server ---------- */
export async function buatSesi(req, res, admin) {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(32).toString('base64url');

  await query('delete from sessions where expires_at < now()');
  await query(
    `insert into sessions (admin_id, token_hash, csrf_token, expires_at, ip, user_agent)
     values ($1, $2, $3, now() + make_interval(hours => $4), $5, $6)`,
    [admin.id, hashToken(token), csrf, config.sessionHours, req.ip ?? null, (req.headers['user-agent'] || '').slice(0, 200) || null]
  );
  // simpan hanya sesi terbaru per akun
  await query(
    `delete from sessions where admin_id = $1 and id not in (
       select id from sessions where admin_id = $1 order by created_at desc, id desc limit $2)`,
    [admin.id, MAKS_SESI_PER_AKUN]
  );
  res.cookie(COOKIE, token, opsiCookie); // cookie sesi: hilang saat browser ditutup
  return csrf;
}

export async function cabutSesiDariCookie(req, res, { hapusCookie = true } = {}) {
  const token = req.cookies?.[COOKIE];
  if (hapusCookie) res.clearCookie(COOKIE, opsiCookie);
  if (!token || token.length > 100) return null;
  const { rows } = await query('delete from sessions where token_hash = $1 returning admin_id', [hashToken(token)]);
  return rows[0]?.admin_id ?? null;
}

export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.[COOKIE];
    if (!token || token.length > 100) return res.status(401).json({ error: 'Belum login' });

    const { rows } = await query(
      `select s.id as sid, s.csrf_token, extract(epoch from (now() - s.last_seen_at)) as diam,
              a.id, a.email
         from sessions s join admins a on a.id = s.admin_id
        where s.token_hash = $1 and s.expires_at > now()
          and s.last_seen_at > now() - make_interval(mins => $2)`,
      [hashToken(token), config.sessionIdleMinutes]
    );
    const r = rows[0];
    if (!r) {
      res.clearCookie(COOKIE, opsiCookie);
      return res.status(401).json({ error: 'Sesi tidak valid atau sudah habis' });
    }
    if (Number(r.diam) > 60) await query('update sessions set last_seen_at = now() where id = $1', [r.sid]);

    req.admin = { id: r.id, email: r.email };
    req.session = { id: r.sid, csrf: r.csrf_token };
    next();
  } catch (err) {
    next(err);
  }
}

/* ---------- CSRF ---------- */
// Lapisan 1: request yang mengubah data harus berasal dari host yang sama.
export function sameOriginOnly(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin) {
    let host;
    try { host = new URL(origin).host; } catch { host = ''; }
    const diizinkan = host === req.headers.host ||
      config.corsOrigins.some((o) => {
        try { return new URL(o.trim().replace(/\/+$/, '')).host === host; } catch { return o.trim() === origin; }
      });
    if (!diizinkan) return res.status(403).json({ error: 'Asal request tidak diizinkan' });
  }
  next();
}

// Lapisan 2: token CSRF per sesi wajib dikirim lewat header X-CSRF-Token.
export function csrfCheck(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const kirim = Buffer.from(String(req.headers['x-csrf-token'] || ''));
  const asli = Buffer.from(req.session.csrf);
  if (kirim.length !== asli.length || !crypto.timingSafeEqual(kirim, asli)) {
    return res.status(403).json({ error: 'Token keamanan tidak cocok. Muat ulang halaman lalu coba lagi.' });
  }
  next();
}
