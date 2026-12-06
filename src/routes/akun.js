import { Router } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { pool, query } from '../db.js';
import { ApiError, bungkus, ok, penangananError } from '../lib/respons.js';
import { GoogleError, verifikasiIdToken } from '../lib/google.js';
import {
  buatSesiPengguna, gabungkanPembaca, hashToken, hitungPencapaian, pembacaMilikPengguna, wajibLogin,
  buatPenggunaSandi, cobaLoginSandi
} from '../lib/akun.js';
import { LABEL_STATUS, samaToken } from '../lib/pesanan.js';

/**
 * Akun pengguna (login Google). Format respons seragam { ok, data }.
 * Sesi = token acak di browser (header Authorization), sama seperti pembaca anonim, karena
 * landing dan backend beda domain (cookie lintas-situs sering diblokir browser).
 * Token sesi akun juga diterima oleh /api/reader, jadi progres baca otomatis tersimpan ke akun.
 */
const router = Router();
router.use(cors({
  origin: '*', methods: ['GET', 'POST', 'DELETE', 'OPTIONS'], allowedHeaders: ['Authorization', 'Content-Type'], maxAge: 600
}));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const batas = (windowMs, limit, pesan) => rateLimit({
  windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, error: { code: 'TERLALU_BANYAK', message: pesan } })
});
router.use(batas(60_000, 120, 'Terlalu banyak permintaan, coba lagi sebentar'));

const bentukPengguna = (p) => ({
  id: p.id, email: p.email, nama: p.nama, foto: p.foto, bergabungPada: p.dibuatPada, loginTerakhir: p.loginTerakhir
});

router.get('/config', (req, res) => ok(res, { googleClientId: config.google.clientId || null, aktif: Boolean(config.google.clientId) }));

// Masuk dengan Google: browser mengirim ID token (credential) dari Google Identity Services
router.post('/google', batas(15 * 60_000, 30, 'Terlalu banyak percobaan masuk, coba lagi nanti'), bungkus(async (req, res) => {
  if (!config.google.clientId) throw new ApiError(503, 'GOOGLE_BELUM_SIAP', 'Login Google belum diaktifkan');
  let g;
  try {
    g = await verifikasiIdToken(req.body?.credential);
  } catch (err) {
    if (err instanceof GoogleError) throw new ApiError(401, 'GOOGLE_TIDAK_SAH', 'Login Google gagal diverifikasi. Coba lagi.');
    console.error('[google]', err.message);
    throw new ApiError(502, 'GOOGLE_GAGAL', 'Google belum bisa dihubungi. Coba lagi sebentar.');
  }

  const { rows } = await query(
    `insert into pengguna (google_sub, email, nama, foto) values ($1, $2, $3, $4)
     on conflict (google_sub) do update set
       email = excluded.email, nama = excluded.nama, foto = excluded.foto,
       login_terakhir = now(), jumlah_login = pengguna.jumlah_login + 1
     returning id, email, nama, foto, dibuat_pada, login_terakhir, jumlah_login`,
    [g.sub, g.email, g.nama, g.foto]
  );
  const u = rows[0];
  const pembacaId = await pembacaMilikPengguna(u.id);

  // progres baca anonim di perangkat ini ikut pindah ke akun
  const tokenAnonim = typeof req.body?.tokenPembaca === 'string' ? req.body.tokenPembaca : '';
  const digabung = await gabungkanPembaca(tokenAnonim, pembacaId).catch((e) => { console.error('[gabung]', e.message); return false; });

  // tautkan perangkat ini (pengunjung) ke akun supaya admin tahu siapa saja yang sudah masuk
  const vid = typeof req.body?.vid === 'string' && /^[A-Za-z0-9_-]{22,64}$/.test(req.body.vid) ? req.body.vid : null;
  if (vid) {
    await query(
      `insert into pengunjung (vid_hash, pengguna_id) values ($1, $2)
       on conflict (vid_hash) do update set pengguna_id = excluded.pengguna_id`,
      [hashToken(`vid:${vid}`), u.id]
    ).catch(() => {});
  }

  const token = await buatSesiPengguna(req, u.id);
  ok(res, {
    token, digabung,
    pengguna: bentukPengguna({ id: u.id, email: u.email, nama: u.nama, foto: u.foto, dibuatPada: u.dibuat_pada, loginTerakhir: u.login_terakhir })
  }, null, 201);
}));

// Daftar akun baru dengan username + sandi
router.post('/register', bungkus(async (req, res) => {
  const { username, email, sandi, nama } = req.body || {};
  const u = await buatPenggunaSandi(username, email, sandi, nama);
  const pembacaId = await pembacaMilikPengguna(u.id);
  const token = await buatSesiPengguna(req, u.id);
  ok(res, {
    token, pengguna: bentukPengguna({ id: u.id, email: u.email, nama: u.nama, foto: u.foto, dibuatPada: u.dibuat_pada, loginTerakhir: u.login_terakhir })
  }, null, 201);
}));

// Masuk dengan username/email + sandi
router.post('/login', bungkus(async (req, res) => {
  const { username, email, sandi } = req.body || {};
  const identifier = username || email || '';
  const u = await cobaLoginSandi(identifier, sandi);
  if (!u) throw new ApiError(401, 'LOGIN_GAGAL', 'Username/email atau sandi tidak sesuai');
  const pembacaId = await pembacaMilikPengguna(u.id);
  const token = await buatSesiPengguna(req, u.id);
  ok(res, {
    token, pengguna: bentukPengguna({ id: u.id, email: u.email, nama: u.nama, foto: u.foto, dibuatPada: u.dibuat_pada, loginTerakhir: u.login_terakhir })
  });
}));

router.get('/me', wajibLogin, bungkus(async (req, res) => ok(res, bentukPengguna(req.pengguna))));

router.post('/logout', wajibLogin, bungkus(async (req, res) => {
  await query('delete from pengguna_sesi where id = $1', [req.pengguna.sesiId]);
  ok(res, { keluar: true });
}));

// Hapus akun beserta seluruh data bacanya (hak pengguna). Riwayat pesanan tetap ada untuk keperluan toko.
router.delete('/me', wajibLogin, bungkus(async (req, res) => {
  if (req.body?.konfirmasi !== 'HAPUS') throw new ApiError(400, 'VALIDASI', 'Ketik HAPUS untuk mengonfirmasi', { konfirmasi: 'Ketik HAPUS' });
  await pool.query('delete from pembaca where pengguna_id = $1', [req.pengguna.id]);
  await pool.query('delete from pengguna where id = $1', [req.pengguna.id]);
  ok(res, { dihapus: true });
}));

router.get('/pencapaian', wajibLogin, bungkus(async (req, res) => {
  ok(res, await hitungPencapaian(await pembacaMilikPengguna(req.pengguna.id)));
}));

// Peta slug → persen untuk katalog buku (tanda "Lanjutkan" dan bilah progres)
router.get('/progres', wajibLogin, bungkus(async (req, res) => {
  const id = await pembacaMilikPengguna(req.pengguna.id);
  const { rows } = await query(
    `select b.slug, p.persen, p.selesai_pada is not null as selesai, p.diperbarui_pada
       from progres_baca p join buku b on b.id = p.buku_id
      where p.pembaca_id = $1 and b.published and b.epub_key is not null order by p.diperbarui_pada desc`, [id]);
  ok(res, rows.map((r) => ({ slug: r.slug, persen: Math.round(r.persen * 10) / 10, selesai: r.selesai, diperbaruiPada: r.diperbarui_pada })));
}));

/* ---------- Pesanan milik akun ---------- */
// Pesanan terkait akun: dibuat saat login, atau memakai email yang sama dengan akun Google (email sudah terverifikasi).
// Alamat dan nomor telepon TIDAK dikirim di sini.
const KOLOM_PESANAN = `p.id, p.kode, p.status, p.status_token, p.subtotal, p.ongkir, p.biaya_layanan, p.total,
  p.kurir_nama, p.layanan_nama, p.estimasi, p.resi, p.metode_bayar, p.dibuat_pada, p.dibayar_pada, p.kedaluwarsa_pada`;

function bentukPesanan(p, items) {
  const menunggu = p.status === 'menunggu_pembayaran';
  return {
    kode: p.kode, status: p.status, statusNama: LABEL_STATUS[p.status] || p.status,
    items: items.map((i) => ({ produk: i.produk_nama, varian: i.varian_nama, harga: i.harga, qty: i.qty })),
    rincian: { subtotal: p.subtotal, ongkir: p.ongkir, biayaLayanan: p.biaya_layanan, total: p.total },
    pembayaran: { metode: p.metode_bayar || null, dibayarPada: p.dibayar_pada || null, menunggu, kedaluwarsaPada: p.kedaluwarsa_pada },
    pengiriman: { kurir: p.kurir_nama, layanan: p.layanan_nama, estimasi: p.estimasi, resi: p.resi || null },
    dibuatPada: p.dibuat_pada,
    // tautan status yang sudah ada (store.html?order=&t=) dipakai juga untuk melanjutkan pembayaran
    tautanStatus: `store.html?order=${encodeURIComponent(p.kode)}&t=${encodeURIComponent(p.status_token)}`
  };
}

router.get('/pesanan', wajibLogin, bungkus(async (req, res) => {
  const { rows } = await query(
    `select ${KOLOM_PESANAN} from pesanan p
      where p.pengguna_id = $1 or lower(p.email) = lower($2)
      order by p.dibuat_pada desc limit 100`,
    [req.pengguna.id, req.pengguna.email]
  );
  if (!rows.length) return ok(res, []);
  const items = (await query('select pesanan_id, produk_nama, varian_nama, harga, qty from pesanan_item where pesanan_id = any($1) order by id', [rows.map((r) => r.id)])).rows;
  ok(res, rows.map((p) => bentukPesanan(p, items.filter((i) => i.pesanan_id === p.id))));
}));

// Pesanan lama yang dibeli tanpa login dengan email lain: klaim dengan kode + token dari tautan status pesanan
router.post('/pesanan/klaim', batas(15 * 60_000, 20, 'Terlalu banyak percobaan, coba lagi nanti'), wajibLogin, bungkus(async (req, res) => {
  const kode = typeof req.body?.kode === 'string' ? req.body.kode.trim().toUpperCase() : '';
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!/^FRK-\d{6}-[A-Z0-9]{6}$/.test(kode) || !token) throw new ApiError(400, 'VALIDASI', 'Kode pesanan atau token tidak valid', { kode: 'Periksa kembali kode dan tautan pesananmu' });
  const p = (await query('select id, status_token, pengguna_id from pesanan where kode = $1', [kode])).rows[0];
  if (!p || !samaToken(p.status_token, token)) throw new ApiError(404, 'PESANAN_TIDAK_ADA', 'Pesanan tidak ditemukan');
  if (p.pengguna_id && p.pengguna_id !== req.pengguna.id) throw new ApiError(409, 'SUDAH_DIKLAIM', 'Pesanan ini sudah terhubung ke akun lain');
  await query('update pesanan set pengguna_id = $2 where id = $1', [p.id, req.pengguna.id]);
  ok(res, { terhubung: true });
}));

router.use((req, res) => { throw new ApiError(404, 'TIDAK_DITEMUKAN', 'Endpoint tidak ditemukan'); });
router.use(penangananError);

export default router;
