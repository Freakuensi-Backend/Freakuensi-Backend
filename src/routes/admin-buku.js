import crypto from 'node:crypto';
import fs from 'node:fs';
import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { query } from '../db.js';
import { catat } from '../audit.js';
import { resources } from '../resources.js';
import { validate, ValidationError } from '../validate.js';
import { ApiError, bungkus, ok, penangananError } from '../lib/respons.js';
import { periksaEpub, sha256Berkas, EpubError } from '../lib/epub.js';
import { prosesSampul } from '../lib/gambar.js';
import { slugUnik } from '../lib/slug.js';
import { dir, hapus, hapusTmp, keyBaru, pindahkan, simpanBuffer } from '../lib/storage.js';

/**
 * Unggah EPUB oleh admin CMS:
 *   berkas → pemeriksaan (benar-benar EPUB?) → simpan .epub + sampul ke storage → catat metadata di DB.
 * Dipasang di /api/admin/upload (sudah lewat login + CSRF + pembatas IP).
 */
const router = Router();
const MB = 1024 * 1024;

const unggah = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => fs.mkdir(dir.tmp, { recursive: true }, (err) => cb(err, dir.tmp)),
    filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}.upload`)
  }),
  limits: { fileSize: config.maxEpubMb * MB, files: 2, fields: 30, fieldSize: 16 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.fieldname === 'epub') {
      return /\.epub$/i.test(file.originalname || '')
        ? cb(null, true)
        : cb(new ApiError(400, 'EPUB_TIDAK_VALID', 'Berkas harus berekstensi .epub'));
    }
    if (file.fieldname === 'sampul') {
      return /^image\/(jpeg|png|webp)$/.test(file.mimetype)
        ? cb(null, true)
        : cb(new ApiError(400, 'GAMBAR_TIDAK_VALID', 'Sampul harus JPG, PNG, atau WebP'));
    }
    return cb(new ApiError(400, 'UPLOAD_TIDAK_VALID', 'Field berkas tidak dikenal'));
  }
}).fields([{ name: 'epub', maxCount: 1 }, { name: 'sampul', maxCount: 1 }]);

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const kosong = (v) => v === undefined || v === null || String(v).trim() === '';

router.post('/epub', (req, res, next) => unggah(req, res, (err) => (err ? next(err) : next())), bungkus(async (req, res) => {
  const fEpub = req.files?.epub?.[0];
  const fSampul = req.files?.sampul?.[0];
  const sementara = [fEpub?.path, fSampul?.path].filter(Boolean);
  let keyEpub = null;
  let keyCover = null;
  let sukses = false;

  try {
    if (!fEpub) throw new ApiError(400, 'VALIDASI', 'Data tidak valid', { epub: 'Berkas EPUB wajib diunggah' });
    if (fSampul && fSampul.size > config.maxImageMb * MB) {
      throw new ApiError(400, 'GAMBAR_TIDAK_VALID', `Sampul maksimal ${config.maxImageMb} MB`);
    }
    const b = req.body || {};
    const idLama = kosong(b.id) ? null : (/^\d{1,15}$/.test(String(b.id)) ? String(b.id) : null);
    if (!kosong(b.id) && !idLama) throw new ApiError(400, 'VALIDASI', 'Data tidak valid', { id: 'id buku tidak valid' });

    // 1. Pastikan benar-benar EPUB (tanda tangan ZIP, mimetype, container.xml, OPF, spine) dan aman dari zip-bomb
    let info;
    try {
      info = await periksaEpub(fEpub.path);
    } catch (e) {
      if (e instanceof EpubError) throw new ApiError(400, 'EPUB_TIDAK_VALID', e.message);
      throw e;
    }
    const sha = await sha256Berkas(fEpub.path);

    // 2. Susun data buku: isian admin diutamakan, yang kosong diisi metadata dari EPUB
    let lama = null;
    if (idLama) {
      lama = (await query('select * from buku where id = $1', [idLama])).rows[0];
      if (!lama) throw new ApiError(404, 'BUKU_TIDAK_ADA', 'Buku tidak ditemukan');
    }
    const pilih = (nama, dariEpub = '') => (!kosong(b[nama]) ? str(b[nama]) : (lama ? (lama[nama] || dariEpub) : dariEpub));
    const tahunEpub = /^\d{4}/.test(info.metadata.tanggal) ? info.metadata.tanggal.slice(0, 4) : '';
    const gabung = {
      judul: pilih('judul', info.metadata.judul).slice(0, 200),
      penulis: pilih('penulis', info.metadata.penulis.join(', ')).slice(0, 120),
      kategori: pilih('kategori'),
      status: pilih('status', 'Terbit'),
      tahun: pilih('tahun', tahunEpub),
      warna: lama?.warna || 'sun',
      sampul: lama?.sampul || '',
      ringkas: pilih('ringkas', info.metadata.deskripsi).slice(0, 2000),
      tautan: lama?.tautan || '',
      hak_cipta: pilih('hak_cipta'),
      sumber: pilih('sumber'),
      lisensi: pilih('lisensi'),
      contoh: lama ? lama.contoh : false,
      published: b.published === undefined ? (lama ? lama.published : true) : ['true', 'on', '1'].includes(String(b.published))
    };
    // Kebijakan hak cipta: hanya naskah domain publik/berlisensi terbuka/seizin, dengan sumber yang jelas
    const galat = {};
    let data;
    try {
      data = validate(resources.buku, gabung);
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      Object.assign(galat, e.errors);
    }
    if (!gabung.hak_cipta || gabung.hak_cipta === 'belum_ditentukan') galat.hak_cipta = 'Pilih status hak cipta (domain publik, lisensi terbuka, seizin penulis, atau karya sendiri)';
    if (!gabung.sumber) galat.sumber = 'Sumber naskah wajib diisi';
    if (Object.keys(galat).length) throw new ApiError(400, 'VALIDASI', 'Data tidak valid', galat);

    // 3. Tolak berkas yang sama persis dengan buku lain
    const dup = await query('select id, judul from buku where epub_sha256 = $1 and ($2::bigint is null or id <> $2)', [sha, idLama]);
    if (dup.rows[0]) throw new ApiError(409, 'EPUB_DUPLIKAT', `EPUB yang sama sudah diunggah untuk buku "${dup.rows[0].judul}"`);

    // 4. Sampul: unggahan admin → sampul bawaan EPUB → tidak ada
    let sampulWebp = null;
    if (fSampul) {
      sampulWebp = await prosesSampul(await fs.promises.readFile(fSampul.path));
    } else if (info.cover) {
      try { sampulWebp = await prosesSampul(info.cover.buffer); } catch { sampulWebp = null; }
    }

    // 5. Simpan berkas ke storage, lalu catat di DB
    keyEpub = keyBaru('epub');
    await pindahkan(fEpub.path, 'epub', keyEpub);
    if (sampulWebp) { keyCover = keyBaru('webp'); await simpanBuffer(sampulWebp, 'cover', keyCover); }

    const cols = Object.keys(data);
    const ekstra = {
      epub_key: keyEpub, epub_size: info.ukuran, epub_sha256: sha, jumlah_kata: info.jumlahKata,
      bahasa: info.metadata.bahasa.slice(0, 20), penerbit: info.metadata.penerbit.slice(0, 200), identifier: info.metadata.identifier.slice(0, 200)
    };
    if (keyCover) ekstra.cover_key = keyCover;

    let row;
    if (lama) {
      const set = [...cols.map((c) => data[c]), ...Object.values(ekstra)];
      const nama = [...cols, ...Object.keys(ekstra)];
      const { rows } = await query(
        `update buku set ${nama.map((c, i) => `${c} = $${i + 1}`).join(', ')}, epub_versi = epub_versi + 1, updated_at = now()
          where id = $${nama.length + 1} returning id, slug, judul, jumlah_kata`,
        [...set, lama.id]
      );
      row = rows[0];
    } else {
      const slug = await slugUnik('buku', data.judul, { cadangan: 'buku' });
      const nama = [...cols, ...Object.keys(ekstra), 'slug', 'epub_versi'];
      const nilai = [...cols.map((c) => data[c]), ...Object.values(ekstra), slug, 1];
      const { rows } = await query(
        `insert into buku (${nama.join(', ')}, urutan)
         values (${nama.map((_, i) => `$${i + 1}`).join(', ')}, (select coalesce(max(urutan), 0) + 1 from buku))
         returning id, slug, judul, jumlah_kata`,
        nilai
      );
      row = rows[0];
    }
    sukses = true;

    // 6. Bersihkan berkas lama (setelah DB berhasil)
    if (lama) {
      await hapus('epub', lama.epub_key).catch(() => {});
      if (keyCover) await hapus('cover', lama.cover_key).catch(() => {});
    }
    await catat(req, 'unggah_epub', { target: `buku#${row.id}`, detail: { judul: row.judul, kata: row.jumlah_kata, ukuran: info.ukuran } });
    ok(res, { id: Number(row.id), slug: row.slug, judul: row.judul, jumlahKata: row.jumlah_kata, jumlahBab: info.jumlahBab, adaSampul: Boolean(keyCover || lama?.cover_key) }, null, lama ? 200 : 201);
  } catch (err) {
    if (!sukses) {
      await hapus('epub', keyEpub).catch(() => {});
      await hapus('cover', keyCover).catch(() => {});
    }
    throw err;
  } finally {
    await Promise.all(sementara.map((p) => hapusTmp(p).catch(() => {})));
  }
}));

// Hapus berkas EPUB dari sebuah buku (buku tetap ada di katalog tapi tidak bisa dibaca lagi)
router.delete('/epub/:id', bungkus(async (req, res) => {
  if (!/^\d{1,15}$/.test(req.params.id)) throw new ApiError(404, 'BUKU_TIDAK_ADA', 'Buku tidak ditemukan');
  const { rows } = await query('select id, judul, epub_key, cover_key from buku where id = $1', [req.params.id]);
  const b = rows[0];
  if (!b) throw new ApiError(404, 'BUKU_TIDAK_ADA', 'Buku tidak ditemukan');
  await query(
    `update buku set epub_key = null, epub_size = null, epub_sha256 = null, jumlah_kata = null, cover_key = null,
            bahasa = '', penerbit = '', identifier = '', epub_versi = epub_versi + 1, updated_at = now() where id = $1`,
    [b.id]
  );
  await hapus('epub', b.epub_key).catch(() => {});
  await hapus('cover', b.cover_key).catch(() => {});
  await catat(req, 'hapus_epub', { target: `buku#${b.id}`, detail: { judul: b.judul } });
  ok(res, { dihapus: true });
}));

router.use(penangananError);
export default router;
