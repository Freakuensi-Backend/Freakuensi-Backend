import { Router } from 'express';
import { catat } from '../audit.js';
import { pool, query } from '../db.js';
import { buangCacheStatistik, hitungAngka, JENDELA_ONLINE_DETIK, ambilPengaturan } from './statistik.js';
import { resetSandiPengguna, hapusPengguna } from '../lib/akun.js';

/**
 * Menu CMS "Pengunjung & akun": melihat data nyata pengunjung dan akun Google,
 * mengatur cara angka ditampilkan di beranda, dan merapikan data uji/internal.
 * Angka yang tampil di situs SELALU hasil hitungan sebenarnya; tidak ada fitur menambah/mengarang angka.
 */
const router = Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

router.get('/', wrap(async (req, res) => {
  const [a, p, akun, harian, belumLogin] = await Promise.all([
    hitungAngka(),
    ambilPengaturan(),
    query(`select count(*)::int as total,
                  count(*) filter (where login_terakhir > now() - interval '7 days')::int as aktif7,
                  count(*) filter (where login_terakhir > now() - interval '24 hours')::int as aktif24
             from pengguna`),
    query(`select to_char(tanggal, 'YYYY-MM-DD') as tanggal, pengunjung_unik as unik, kunjungan
             from kunjungan_harian where tanggal >= (now() at time zone 'Asia/Jakarta')::date - 13 order by tanggal`),
    query(`select count(*)::int as n from pengunjung where not diabaikan and pengguna_id is null`)
  ]);
  res.json({
    pengunjung: { total: a.total, online: a.online, sejak: a.sejak, belumLogin: belumLogin.rows[0].n, jendelaOnlineDetik: JENDELA_ONLINE_DETIK },
    akun: akun.rows[0],
    harian: harian.rows,
    pengaturan: p
  });
}));

// Pengaturan tampilan di beranda
router.put('/pengaturan', wrap(async (req, res) => {
  const tampil = req.body?.tampil;
  const ambang = req.body?.ambang;
  if (typeof tampil !== 'boolean' || !Number.isInteger(ambang) || ambang < 0 || ambang > 1_000_000) {
    return res.status(400).json({ error: 'Pengaturan tidak valid', errors: { ambang: 'Isi bilangan bulat 0 – 1.000.000' } });
  }
  await query(
    `insert into pengaturan (kunci, nilai) values ('statistik_tampil', $1::jsonb), ('statistik_ambang', $2::jsonb)
     on conflict (kunci) do update set nilai = excluded.nilai, diperbarui_pada = now()`,
    [JSON.stringify(tampil), JSON.stringify(ambang)]
  );
  buangCacheStatistik();
  await catat(req, 'ubah_pengaturan_statistik', { target: 'statistik', detail: { tampil, ambang } });
  res.json({ tampil, ambang });
}));

// Daftar pengunjung (?jenis=login|anonim|semua &q= &hal=)
router.get('/pengunjung', wrap(async (req, res) => {
  const per = 25;
  const hal = Math.max(1, Number.parseInt(req.query.hal, 10) || 1);
  const jenis = ['login', 'anonim'].includes(req.query.jenis) ? req.query.jenis : 'semua';
  const q = String(req.query.q || '').trim().slice(0, 100);
  const where = [];
  const param = [];
  if (jenis === 'login') where.push('p.pengguna_id is not null');
  if (jenis === 'anonim') where.push('p.pengguna_id is null');
  if (q) { param.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`); where.push(`(u.email ilike $${param.length} or u.nama ilike $${param.length})`); }
  const w = where.length ? `where ${where.join(' and ')}` : '';
  const total = (await query(`select count(*)::int as n from pengunjung p left join pengguna u on u.id = p.pengguna_id ${w}`, param)).rows[0].n;
  const { rows } = await query(
    `select p.id, p.pertama_dilihat, p.terakhir_dilihat, p.jumlah_kunjungan, p.diabaikan,
            (p.terakhir_dilihat > now() - make_interval(secs => ${JENDELA_ONLINE_DETIK})) as online,
            u.email, u.nama
       from pengunjung p left join pengguna u on u.id = p.pengguna_id ${w}
      order by p.terakhir_dilihat desc limit ${per} offset ${(hal - 1) * per}`, param);
  res.json({ total, halaman: hal, per, jumlahHalaman: Math.max(1, Math.ceil(total / per)), data: rows });
}));

// Tandai/ubah-tandai pengunjung sebagai uji/internal (tidak ikut dihitung)
router.patch('/pengunjung/:id', wrap(async (req, res) => {
  const id = /^\d{1,15}$/.test(req.params.id) ? req.params.id : null;
  if (!id || typeof req.body?.diabaikan !== 'boolean') return res.status(400).json({ error: 'Data tidak valid' });
  const r = await query('update pengunjung set diabaikan = $2 where id = $1 returning id', [id, req.body.diabaikan]);
  if (!r.rowCount) return res.status(404).json({ error: 'Pengunjung tidak ditemukan' });
  buangCacheStatistik();
  await catat(req, req.body.diabaikan ? 'abaikan_pengunjung' : 'hitung_pengunjung', { target: `pengunjung:${id}` });
  res.json({ id: Number(id), diabaikan: req.body.diabaikan });
}));

// Daftar akun Google
router.get('/pengguna', wrap(async (req, res) => {
  const per = 25;
  const hal = Math.max(1, Number.parseInt(req.query.hal, 10) || 1);
  const q = String(req.query.q || '').trim().slice(0, 100);
  const param = [];
  let w = '';
  if (q) { param.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`); w = `where u.email ilike $1 or u.nama ilike $1 or u.username ilike $1`; }
  const total = (await query(`select count(*)::int as n from pengguna u ${w}`, param)).rows[0].n;
  const { rows } = await query(
    `select u.id, u.username, u.email, u.nama, u.dibuat_pada, u.login_terakhir, u.jumlah_login,
            coalesce(ab.hari, 0)::int as hari_membaca,
            coalesce(pb.selesai, 0)::int as buku_selesai,
            coalesce(pb.dimulai, 0)::int as buku_dimulai,
            coalesce(ps.n, 0)::int as jumlah_pesanan
       from pengguna u
       left join pembaca pm on pm.pengguna_id = u.id
       left join lateral (select count(*) as hari from aktivitas_baca a where a.pembaca_id = pm.id) ab on true
       left join lateral (select count(*) as dimulai, count(*) filter (where selesai_pada is not null) as selesai
                            from progres_baca x where x.pembaca_id = pm.id) pb on true
       left join lateral (select count(*) as n from pesanan o where o.pengguna_id = u.id) ps on true
       ${w} order by u.login_terakhir desc limit ${per} offset ${(hal - 1) * per}`, param);
  res.json({ total, halaman: hal, per, jumlahHalaman: Math.max(1, Math.ceil(total / per)), data: rows });
}));

// Admin reset password pengguna (tanpa verifikasi email)
router.patch('/pengguna/:id/password', wrap(async (req, res) => {
  const id = /^[0-9a-f-]{36}$/.test(req.params.id) ? req.params.id : null;
  const { sandi } = req.body || {};
  if (!id || !sandi) return res.status(400).json({ error: 'Data tidak valid' });
  const u = await resetSandiPengguna(id, sandi);
  await catat(req, 'reset_sandi_pengguna', { target: `pengguna:${id}` });
  res.json({ id: u.id, email: u.email, nama: u.nama, disandi: true });
}));

// Admin hapus pengguna (data baca ikut terhapus, riwayat pesanan tetap ada)
router.delete('/pengguna/:id', wrap(async (req, res) => {
  const id = /^[0-9a-f-]{36}$/.test(req.params.id) ? req.params.id : null;
  if (!id) return res.status(400).json({ error: 'ID pengguna tidak valid' });
  await hapusPengguna(id);
  buangCacheStatistik();
  await catat(req, 'hapus_pengguna', { target: `pengguna:${id}` });
  res.json({ id, dihapus: true });
}));

// Hapus seluruh data hitungan kunjungan (mis. setelah masa uji). Akun pengguna tidak ikut terhapus.
router.post('/reset', wrap(async (req, res) => {
  if (req.body?.konfirmasi !== 'HAPUS') return res.status(400).json({ error: 'Ketik HAPUS untuk mengonfirmasi', errors: { konfirmasi: 'Ketik HAPUS' } });
  const client = await pool.connect();
  try {
    await client.query('begin');
    const a = await client.query('delete from pengunjung');
    await client.query('delete from kunjungan_harian');
    await client.query('commit');
    buangCacheStatistik();
    await catat(req, 'reset_statistik', { target: 'statistik', detail: { pengunjungDihapus: a.rowCount } });
    res.json({ dihapus: a.rowCount });
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

export default router;
