import 'dotenv/config';

const env = process.env;

function wajib(nama) {
  if (!env[nama]) throw new Error(`Env ${nama} wajib diisi (lihat .env.example)`);
  return env[nama];
}

const isProd = env.NODE_ENV === 'production';
const isVercel = Boolean(env.VERCEL);

// SESSION_SECRET dipakai untuk "membumbui" hash token sesi. JWT_SECRET lama tetap diterima.
const sessionSecret = env.SESSION_SECRET || wajib('JWT_SECRET');
if (sessionSecret.length < 32) throw new Error('SESSION_SECRET / JWT_SECRET minimal 32 karakter');
if (isProd && /ganti|changeme|dev-only|isi-/i.test(sessionSecret)) {
  throw new Error('SESSION_SECRET masih berupa placeholder. Buat yang acak (lihat .env.example).');
}

const daftar = (v) => (v || '').split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '').replace(/\/+$/, '')).filter(Boolean);

export const config = {
  port: Number(env.PORT || 4000),
  isProd,
  databaseUrl: wajib('DATABASE_URL'),
  databaseSsl: env.DATABASE_SSL === 'true',
  // Serverless: tiap instance dibatasi kecil supaya jatah koneksi database tidak habis
  dbPoolMax: Number(env.DB_POOL_MAX || (isVercel ? 3 : 10)),
  sessionSecret,
  // Masa berlaku mutlak sesi (jam) dan batas diam (menit) sebelum sesi otomatis habis
  sessionHours: Number(env.SESSION_HOURS || 8),
  sessionIdleMinutes: Number(env.SESSION_IDLE_MINUTES || 120),
  // Cookie wajib Secure (HTTPS) di produksi. Matikan HANYA kalau CMS diakses lewat HTTP di jaringan lokal.
  cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProd,
  corsOrigins: (daftar(env.CORS_ORIGINS).length ? daftar(env.CORS_ORIGINS) : ['*']),
  // Di Vercel semua request lewat proxy: tanpa ini IP semua pengunjung tampak sama (rate limit salah sasaran)
  trustProxy: env.TRUST_PROXY || (isVercel ? '1' : ''),
  // Kosong = panel admin bisa diakses dari mana saja. Isi untuk membatasi ke IP/CIDR tertentu.
  adminAllowedIps: daftar(env.ADMIN_ALLOWED_IPS),

  // ---- Perpustakaan ----
  // Alamat publik backend ini (dipakai membentuk tautan berkas EPUB/sampul yang dibaca browser).
  // Di Vercel otomatis memakai domain produksi proyek; isi PUBLIC_BASE_URL kalau memakai domain sendiri.
  publicBaseUrl: 'https://freakuensi-backend.vercel.app',
  // Fungsi Vercel menerima isi request maksimal 4,5 MB, jadi batas unggahan di sana dibuat 4 MB
  maxEpubMb: Number(env.MAX_EPUB_MB || (isVercel ? 4 : 50)),
  maxImageMb: Number(env.MAX_IMAGE_MB || (isVercel ? 4 : 8)),

  // ---- Login Google (Sign in with Google) ----
  // Client ID dari Google Cloud Console → APIs & Services → Credentials → OAuth client ID (Web application).
  // Boleh publik. Kosong = tombol login Google dinonaktifkan.
  google: {
    clientId: (env.GOOGLE_CLIENT_ID || '').trim(),
    // hanya untuk pengujian: arahkan ke JWKS tiruan
    jwksUrl: env.GOOGLE_JWKS_URL || 'https://www.googleapis.com/oauth2/v3/certs'
  },
  sessionAkunHari: Number(env.AKUN_SESSION_DAYS || 30),

  // ---- Store ----
  appFee: Number(env.APP_FEE_IDR || 5000),
  storePublicUrl: (env.STORE_PUBLIC_URL || '').replace(/\/+$/, ''), // alamat store.html di landing, untuk redirect setelah bayar
  midtrans: {
    serverKey: env.MIDTRANS_SERVER_KEY || '',
    clientKey: env.MIDTRANS_CLIENT_KEY || '',
    production: env.MIDTRANS_IS_PRODUCTION === 'true',
    // untuk pengujian: arahkan ke server tiruan
    snapBaseUrl: (env.MIDTRANS_SNAP_BASE_URL || '').replace(/\/+$/, ''),
    apiBaseUrl: (env.MIDTRANS_API_BASE_URL || '').replace(/\/+$/, '')
  },
  shipping: {
    provider: env.SHIPPING_PROVIDER || (env.BITESHIP_API_KEY ? 'biteship' : 'mock'),
    biteshipKey: env.BITESHIP_API_KEY || '',
    biteshipBaseUrl: (env.BITESHIP_BASE_URL || 'https://api.biteship.com').replace(/\/+$/, ''),
    originPostalCode: env.STORE_ORIGIN_POSTAL_CODE || '10110',
    couriers: daftar(env.SHIPPING_COURIERS || 'jne,jnt,sicepat,gojek')
  },
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    secure: env.SMTP_SECURE === 'true',
    from: env.MAIL_FROM || ''
  }
};
