import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { pool, query } from '../db.js';
import { ApiError, bungkus } from './respons.js';
import { urlBerkas } from './storage.js';

export const hashToken = (t) => crypto.createHmac('sha256', config.sessionSecret).update(t).digest('hex');
const POLA_USERNAME = /^[a-z0-9_.-]{3,40}$/;
const POLA_BEARER = /^Bearer ([A-Za-z0-9_-]{40,60})$/;
const MAKS_SESI_PER_AKUN = 10;
export const AMBANG_TAMAT = 97; // persen baca yang dianggap "tamat"

/* ---------- Sesi pengguna ---------- */
export async function buatSesiPengguna(req, penggunaId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await query('delete from pengguna_sesi where kedaluwarsa_pada < now()');
  await query(
    `insert into pengguna_sesi (pengguna_id, token_hash, kedaluwarsa_pada, ip, user_agent)
     values ($1, $2, now() + make_interval(days => $3), $4, $5)`,
    [penggunaId, hashToken(token), config.sessionAkunHari, req.ip ?? null, (req.headers['user-agent'] || '').slice(0, 200) || null]
  );
  await query(
    `delete from pengguna_sesi where pengguna_id = $1 and id not in (
       select id from pengguna_sesi where pengguna_id = $1 order by dibuat_pada desc, id desc limit $2)`,
    [penggunaId, MAKS_SESI_PER_AKUN]
  );
  return token;
}

/** Mengembalikan pengguna dari header Authorization, atau null. Tidak melempar error. */
export async function penggunaDariRequest(req) {
  const m = POLA_BEARER.exec(req.headers.authorization || '');
  if (!m) return null;
  const { rows } = await query(
    `select s.id as sid, s.terakhir_dipakai, u.id, u.email, u.nama, u.foto, u.dibuat_pada, u.login_terakhir, u.jumlah_login
       from pengguna_sesi s join pengguna u on u.id = s.pengguna_id
      where s.token_hash = $1 and s.kedaluwarsa_pada > now()`,
    [hashToken(m[1])]
  );
  const r = rows[0];
  if (!r) return null;
  // perpanjang sesi (sliding) paling sering sekali sehari
  if (Date.now() - new Date(r.terakhir_dipakai).getTime() > 24 * 3600_000) {
    await query(
      `update pengguna_sesi set terakhir_dipakai = now(), kedaluwarsa_pada = now() + make_interval(days => $2) where id = $1`,
      [r.sid, config.sessionAkunHari]
    );
  }
  return { id: r.id, email: r.email, nama: r.nama, foto: r.foto, dibuatPada: r.dibuat_pada, loginTerakhir: r.login_terakhir, jumlahLogin: r.jumlah_login, sesiId: r.sid };
}

export const wajibLogin = bungkus(async (req, res, next) => {
  const p = await penggunaDariRequest(req);
  if (!p) throw new ApiError(401, 'BELUM_LOGIN', 'Silakan masuk dulu');
  req.pengguna = p;
  next();
});

/* ---------- Identitas pembaca milik akun ---------- */
export async function pembacaMilikPengguna(penggunaId, db = pool) {
  const { rows } = await db.query(
    `insert into pembaca (token_hash, pengguna_id) values ($1, $2)
     on conflict (pengguna_id) do nothing returning id`,
    [`akun:${crypto.randomUUID()}`, penggunaId] // bukan token sungguhan, tidak bisa dipakai login
  );
  if (rows[0]) return rows[0].id;
  return (await db.query('select id from pembaca where pengguna_id = $1', [penggunaId])).rows[0].id;
}

/**
 * Pindahkan data baca dari pembaca anonim ke pembaca milik akun (dipakai saat login pertama di perangkat ini).
 * Aman diulang: pembaca anonim yang sudah digabung diabaikan. Bila bentrok, data yang lebih baru dipakai.
 */
export async function gabungkanPembaca(tokenAnonim, ke) {
  if (typeof tokenAnonim !== 'string' || !POLA_BEARER.test(`Bearer ${tokenAnonim}`)) return false;
  const client = await pool.connect();
  try {
    await client.query('begin');
    const a = (await client.query(
      'select id, pengguna_id, digabung_ke from pembaca where token_hash = $1 for update', [hashToken(tokenAnonim)]
    )).rows[0];
    if (!a || a.pengguna_id || a.digabung_ke || a.id === ke) { await client.query('rollback'); return false; }

    await client.query(
      `insert into progres_baca (pembaca_id, buku_id, cfi, persen, diperbarui_pada, selesai_pada)
       select $2, buku_id, cfi, persen, diperbarui_pada, selesai_pada from progres_baca where pembaca_id = $1
       on conflict (pembaca_id, buku_id) do update set
         cfi = case when excluded.diperbarui_pada > progres_baca.diperbarui_pada then excluded.cfi else progres_baca.cfi end,
         persen = case when excluded.diperbarui_pada > progres_baca.diperbarui_pada then excluded.persen else progres_baca.persen end,
         selesai_pada = coalesce(progres_baca.selesai_pada, excluded.selesai_pada),
         diperbarui_pada = greatest(excluded.diperbarui_pada, progres_baca.diperbarui_pada)`,
      [a.id, ke]
    );
    await client.query(
      `insert into penanda (pembaca_id, buku_id, cfi, label, persen, dibuat_pada)
       select $2, buku_id, cfi, label, persen, dibuat_pada from penanda where pembaca_id = $1
       on conflict (pembaca_id, buku_id, cfi) do nothing`, [a.id, ke]);
    await client.query(
      `insert into anotasi (pembaca_id, buku_id, cfi_range, teks, catatan, warna, dibuat_pada, diperbarui_pada)
       select $2, buku_id, cfi_range, teks, catatan, warna, dibuat_pada, diperbarui_pada from anotasi where pembaca_id = $1`, [a.id, ke]);
    await client.query(
      `insert into aktivitas_baca (pembaca_id, tanggal, detik, jumlah_update, terakhir_catat)
       select $2, tanggal, detik, jumlah_update, terakhir_catat from aktivitas_baca where pembaca_id = $1
       on conflict (pembaca_id, tanggal) do update set
         detik = aktivitas_baca.detik + excluded.detik,
         jumlah_update = aktivitas_baca.jumlah_update + excluded.jumlah_update,
         terakhir_catat = greatest(aktivitas_baca.terakhir_catat, excluded.terakhir_catat)`, [a.id, ke]);

    for (const t of ['progres_baca', 'penanda', 'anotasi', 'aktivitas_baca']) {
      await client.query(`delete from ${t} where pembaca_id = $1`, [a.id]);
    }
    // token anonim lama tetap berlaku: diarahkan ke identitas akun
    await client.query('update pembaca set digabung_ke = $2 where id = $1', [a.id, ke]);
    await client.query('commit');
    return true;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/* ---------- Pendaftaran dan login dengan sandi ---------- */

const MIN_PASSWORD = 8;
const TERLARANG_SANDI = ['password', 'qwerty', '123456', 'abcdef', 'freakuensi', 'frekuensi', 'anggit', 'letmein'];

export function cekKekuatanSandi(pw) {
  if (typeof pw !== 'string') return 'Sandi tidak valid';
  if (pw.length < MIN_PASSWORD) return `Sandi minimal ${MIN_PASSWORD} karakter`;
  const kecil = pw.toLowerCase();
  if (TERLARANG_SANDI.some((k) => kecil.includes(k))) return 'Sandi terlalu mudah ditebak';
  if (new Set(pw).size < 4) return 'Sandi terlalu monoton';
  return null;
}

export async function buatPenggunaSandi(username, email, sandi, nama = '') {
  if (!POLA_USERNAME.test(username)) throw new ApiError(400, 'VALIDASI', 'Username 3–40 karakter, huruf kecil, angka, titik, garis bawah, atau strip.', { username: 'Format username tidak valid' });
  const galat = cekKekuatanSandi(sandi);
  if (galat) throw new ApiError(400, 'VALIDASI', galat, { sandi: galat });
  const emailL = String(email || '').toLowerCase().slice(0, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailL)) throw new ApiError(400, 'VALIDASI', 'Email tidak valid', { email: 'Email tidak valid' });

  const passwordHash = await bcrypt.hash(sandi, 12);
  const { rows } = await query(
    `insert into pengguna (username, email, password_hash, nama, google_sub, foto)
     values ($1, $2, $3, $4, NULL, '')
     returning id, username, email, nama, foto, dibuat_pada, login_terakhir, jumlah_login`,
    [username.toLowerCase(), emailL, passwordHash, nama || username]
  );
  return rows[0];
}

export async function cobaLoginSandi(identifier, sandi) {
  const iden = String(identifier || '').trim().toLowerCase();
  if (!iden || !sandi) return null;
  const byUsername = POLA_USERNAME.test(iden);
  const { rows } = await query(
    `select id, username, email, password_hash, nama, foto, dibuat_pada, login_terakhir, jumlah_login
       from pengguna
      where ${byUsername ? 'lower(username) = $1' : 'lower(email) = $1'}`,
    [iden]
  );
  const u = rows[0];
  if (!u || !u.password_hash) return null;
  const cocok = await bcrypt.compare(sandi, u.password_hash);
  if (!cocok) return null;
  await query('update pengguna set login_terakhir = now(), jumlah_login = jumlah_login + 1 where id = $1', [u.id]);
  return {
    id: u.id, email: u.email, nama: u.nama, foto: u.foto,
    dibuatPada: u.dibuat_pada, loginTerakhir: u.login_terakhir, jumlahLogin: u.jumlah_login
  };
}

export async function resetSandiPengguna(penggunaId, sandiBaru) {
  const galat = cekKekuatanSandi(sandiBaru);
  if (galat) throw new ApiError(400, 'VALIDASI', galat, { sandi: galat });
  const passwordHash = await bcrypt.hash(sandiBaru, 12);
  const { rows } = await query(
    `update pengguna set password_hash = $2 where id = $1 returning id, email, nama`,
    [penggunaId, passwordHash]
  );
  if (!rows[0]) throw new ApiError(404, 'TIDAK_DITEMUKAN', 'Pengguna tidak ditemukan');
  return rows[0];
}

export async function hapusPengguna(penggunaId) {
  await pool.query('delete from pembaca where pengguna_id = $1', [penggunaId]);
  await pool.query('delete from pengguna where id = $1', [penggunaId]);
}

/* ---------- Aktivitas membaca (dipanggil saat progres disimpan) ---------- */
export async function catatAktivitasBaca(pembacaId, bukuId, persen) {
  try {
    // durasi diperkirakan dari jarak antar simpan progres (maks. 5 menit per selang; selang lebih lama dihitung 20 detik)
    await query(
      `insert into aktivitas_baca (pembaca_id, tanggal, detik, jumlah_update, terakhir_catat)
       values ($1, (now() at time zone 'Asia/Jakarta')::date, 20, 1, now())
       on conflict (pembaca_id, tanggal) do update set
         detik = aktivitas_baca.detik + case when now() - aktivitas_baca.terakhir_catat <= interval '5 minutes'
                   then greatest(extract(epoch from now() - aktivitas_baca.terakhir_catat)::int, 1) else 20 end,
         jumlah_update = aktivitas_baca.jumlah_update + 1,
         terakhir_catat = now()`,
      [pembacaId]
    );
    if (persen >= AMBANG_TAMAT) {
      await query(
        'update progres_baca set selesai_pada = now() where pembaca_id = $1 and buku_id = $2 and selesai_pada is null',
        [pembacaId, bukuId]
      );
    }
  } catch (err) {
    console.error('[aktivitas]', err.message); // gagal mencatat tidak boleh mengganggu penyimpanan progres
  }
}

/* ---------- Pencapaian ---------- */
export const DEFINISI_LENCANA = [
  { kode: 'penantang-baru', nama: 'Penantang Baru', deskripsi: 'Mulai membaca buku pertamamu', ukur: 'bukuDimulai', target: 1 },
  { kode: 'tamat-pertama', nama: 'Tamat Pertama', deskripsi: 'Menamatkan 1 buku', ukur: 'bukuSelesai', target: 1 },
  { kode: 'page-slayer', nama: 'Page Slayer', deskripsi: 'Menamatkan 5 buku', ukur: 'bukuSelesai', target: 5 },
  { kode: 'Pembaca-konsisten', nama: 'Pembaca Konsisten', deskripsi: 'Membaca di 10 hari berbeda', ukur: 'hariMembaca', target: 10 },
  { kode: 'rutin-3', nama: 'Mulai Rutin', deskripsi: 'Membaca 3 hari berturut-turut', ukur: 'rentetanTerpanjang', target: 3 },
  { kode: 'rutin-7', nama: 'Seminggu Penuh', deskripsi: 'Membaca 7 hari berturut-turut', ukur: 'rentetanTerpanjang', target: 7 },
  { kode: 'the-goat', nama: 'The Goat', deskripsi: 'Membaca 30 hari berturut-turut', ukur: 'rentetanTerpanjang', target: 30 },
  { kode: 'lost-in-pages', nama: 'Lost in Pages', deskripsi: 'Total 10 jam waktu membaca', ukur: 'detikTotal', target: 36000 },
  { kode: 'yang bertanda', nama: 'yang Bertanda', deskripsi: 'Menandai 10 kutipan', ukur: 'jumlahAnotasi', target: 10 }
];

const hariKe = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

/** Hitung rentetan hari membaca dari daftar tanggal (YYYY-MM-DD) dan tanggal hari ini (WIB). */
export function hitungRentetan(tanggal, hariIni) {
  const hari = [...new Set(tanggal.map(hariKe))].sort((a, b) => a - b);
  let terpanjang = 0, jalan = 0, prev = null;
  for (const h of hari) {
    jalan = prev !== null && h === prev + 1 ? jalan + 1 : 1;
    terpanjang = Math.max(terpanjang, jalan);
    prev = h;
  }
  // rentetan saat ini tetap hidup bila terakhir membaca kemarin (belum putus sampai hari ini berakhir)
  const ujung = hari[hari.length - 1];
  const sekarang = hariKe(hariIni);
  let saatIni = 0;
  if (ujung !== undefined && (ujung === sekarang || ujung === sekarang - 1)) {
    saatIni = 1;
    for (let i = hari.length - 2; i >= 0 && hari[i] === hari[i + 1] - 1; i--) saatIni++;
  }
  return { saatIni, terpanjang };
}

export async function hitungPencapaian(pembacaId) {
  const [agg, hari, buku, anotasi, hariIni] = await Promise.all([
    query(
      `select count(*)::int as hari, coalesce(sum(detik), 0)::int as detik,
              count(*) filter (where tanggal >= (now() at time zone 'Asia/Jakarta')::date - 6)::int as hari7,
              count(*) filter (where tanggal >= (now() at time zone 'Asia/Jakarta')::date - 29)::int as hari30
         from aktivitas_baca where pembaca_id = $1`, [pembacaId]),
    query(`select to_char(tanggal, 'YYYY-MM-DD') as t, detik from aktivitas_baca where pembaca_id = $1 order by tanggal`, [pembacaId]),
    query(
      `select b.slug, b.judul, b.penulis, b.cover_key, b.sampul, p.persen, p.selesai_pada, p.diperbarui_pada
         from progres_baca p join buku b on b.id = p.buku_id
        where p.pembaca_id = $1 and b.published and b.epub_key is not null
        order by p.diperbarui_pada desc`, [pembacaId]),
    query('select count(*)::int as n from anotasi where pembaca_id = $1', [pembacaId]),
    query(`select to_char((now() at time zone 'Asia/Jakarta')::date, 'YYYY-MM-DD') as t`)
  ]);
  const a = agg.rows[0];
  const rentetan = hitungRentetan(hari.rows.map((r) => r.t), hariIni.rows[0].t);
  const bukuSelesai = buku.rows.filter((b) => b.selesai_pada).length;
  const ukuran = {
    bukuDimulai: buku.rows.length, bukuSelesai, hariMembaca: a.hari, rentetanTerpanjang: rentetan.terpanjang,
    detikTotal: a.detik, jumlahAnotasi: anotasi.rows[0].n
  };
  return {
    ringkasan: {
      bukuSelesai, bukuDimulai: buku.rows.length, bukuSedangDibaca: buku.rows.length - bukuSelesai,
      hariMembaca: a.hari, hariMembaca7: a.hari7, hariMembaca30: a.hari30,
      rentetanSaatIni: rentetan.saatIni, rentetanTerpanjang: rentetan.terpanjang,
      menitMembaca: Math.round(a.detik / 60), jumlahAnotasi: ukuran.jumlahAnotasi
    },
    lencana: DEFINISI_LENCANA.map((d) => ({
      kode: d.kode, nama: d.nama, deskripsi: d.deskripsi, target: d.target,
      progres: Math.min(ukuran[d.ukur], d.target), diraih: ukuran[d.ukur] >= d.target
    })),
    aktivitas: hari.rows.slice(-30).map((r) => ({ tanggal: r.t, menit: Math.round(r.detik / 60) })),
    buku: buku.rows.map((b) => ({
      slug: b.slug, judul: b.judul, penulis: b.penulis, persen: Math.round(b.persen * 10) / 10,
      selesai: Boolean(b.selesai_pada), terakhirDibaca: b.diperbarui_pada,
      sampul: b.cover_key ? urlBerkas('cover', b.cover_key) : (b.sampul || null)
    }))
  };
}
