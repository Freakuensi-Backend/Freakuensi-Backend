import { Router } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { query } from '../db.js';
import { ApiError, bungkus, ok, penangananError } from '../lib/respons.js';
import { hashToken, penggunaDariRequest } from '../lib/akun.js';

/**
 * Statistik pengunjung untuk beranda: jumlah pengunjung unik dan yang sedang online.
 * Semua angka dihitung dari data nyata. Pengunjung dikenali lewat ID acak di browser (hanya hash-nya yang disimpan).
 * Browser yang mengaktifkan Do Not Track / Global Privacy Control tidak dihitung (diatur di sisi landing).
 */
const router = Router();
router.use(cors({ origin: '*', methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Authorization', 'Content-Type'], maxAge: 600 }));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

export const JENDELA_ONLINE_DETIK = 150;     // dianggap online bila terakhir terlihat < 2,5 menit lalu
const KUNJUNGAN_BARU_MENIT = 30;              // jeda lebih dari ini dihitung kunjungan baru
const POLA_BOT = /bot|crawl|spider|slurp|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python-requests|axios|node-fetch|go-http|facebookexternalhit|preview/i;

const batas = (windowMs, limit) => rateLimit({
  windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, error: { code: 'TERLALU_BANYAK', message: 'Terlalu banyak permintaan' } })
});

export const hashVid = (vid) => hashToken(`vid:${vid}`);

/* ---------- Pengaturan tampilan (diatur admin) ---------- */
export async function ambilPengaturan() {
  const { rows } = await query(`select kunci, nilai from pengaturan where kunci in ('statistik_tampil','statistik_ambang')`);
  const m = Object.fromEntries(rows.map((r) => [r.kunci, r.nilai]));
  return { tampil: m.statistik_tampil !== false, ambang: Number(m.statistik_ambang) || 0 };
}

/* ---------- Angka ringkas (cache singkat di memori) ---------- */
let cache = { at: 0, data: null };
export const buangCacheStatistik = () => { cache = { at: 0, data: null }; };

export async function hitungAngka() {
  const { rows } = await query(
    `select count(*)::int as total,
            count(*) filter (where terakhir_dilihat > now() - make_interval(secs => $1))::int as online,
            min(pertama_dilihat) as sejak
       from pengunjung where not diabaikan`,
    [JENDELA_ONLINE_DETIK]
  );
  return rows[0];
}

router.get('/', batas(60_000, 120), bungkus(async (req, res) => {
  if (Date.now() - cache.at > 10_000) {
    const [a, p] = await Promise.all([hitungAngka(), ambilPengaturan()]);
    cache = { at: Date.now(), data: { a, p } };
  }
  const { a, p } = cache.data;
  // Di bawah ambang (atau dimatikan admin) angka tidak ditampilkan sama sekali. Angka yang tampil selalu angka sebenarnya.
  const tampil = p.tampil && a.total >= p.ambang;
  res.set('Cache-Control', 'public, max-age=10, s-maxage=10');
  ok(res, tampil ? { tampil: true, pengunjung: a.total, online: a.online, sejak: a.sejak } : { tampil: false });
}));

/* ---------- Denyut: dipanggil browser saat halaman dibuka dan tiap ±60 detik selama tab terlihat ---------- */
router.post('/ping', batas(60_000, 20), bungkus(async (req, res) => {
  const vid = req.body?.vid;
  if (typeof vid !== 'string' || !/^[A-Za-z0-9_-]{22,64}$/.test(vid)) throw new ApiError(400, 'VALIDASI', 'ID pengunjung tidak valid');
  if (POLA_BOT.test(req.headers['user-agent'] || '')) return ok(res, { dicatat: false });

  const pengguna = await penggunaDariRequest(req).catch(() => null);
  const h = hashVid(vid);

  // satu pernyataan: baca keadaan lama (snapshot) sekaligus upsert baru
  const { rows } = await query(
    `with lama as (select terakhir_dilihat, diabaikan,
                          to_char(terakhir_dilihat at time zone 'Asia/Jakarta', 'YYYY-MM-DD') as hari
                     from pengunjung where vid_hash = $1),
          up as (
            insert into pengunjung (vid_hash, pengguna_id) values ($1, $2)
            on conflict (vid_hash) do update set
              terakhir_dilihat = now(),
              pengguna_id = coalesce(excluded.pengguna_id, pengunjung.pengguna_id),
              jumlah_kunjungan = pengunjung.jumlah_kunjungan +
                (case when pengunjung.terakhir_dilihat < now() - make_interval(mins => $3) then 1 else 0 end)
            returning 1)
     select (select count(*) from lama)::int as ada,
            (select terakhir_dilihat < now() - make_interval(mins => $3) from lama) as kunjungan_baru,
            (select hari from lama) as hari_lama,
            (select diabaikan from lama) as diabaikan,
            to_char(now() at time zone 'Asia/Jakarta', 'YYYY-MM-DD') as hari_ini`,
    [h, pengguna?.id ?? null, KUNJUNGAN_BARU_MENIT]
  );
  const r = rows[0];
  if (!r.diabaikan) {
    const baru = r.ada === 0;
    const kunjunganBaru = baru || r.kunjungan_baru === true;
    const unikHariIni = baru || r.hari_lama !== r.hari_ini;
    if (kunjunganBaru || unikHariIni) {
      await query(
        `insert into kunjungan_harian (tanggal, pengunjung_unik, kunjungan) values ($1::date, $2, $3)
         on conflict (tanggal) do update set
           pengunjung_unik = kunjungan_harian.pengunjung_unik + excluded.pengunjung_unik,
           kunjungan = kunjungan_harian.kunjungan + excluded.kunjungan`,
        [r.hari_ini, unikHariIni ? 1 : 0, kunjunganBaru ? 1 : 0]
      );
    }
  }
  ok(res, { dicatat: true });
}));

router.use((req, res) => { throw new ApiError(404, 'TIDAK_DITEMUKAN', 'Endpoint tidak ditemukan'); });
router.use(penangananError);

export default router;
