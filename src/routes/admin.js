import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { sameOriginOnly } from '../auth.js';
import { catat } from '../audit.js';
import { pool, query } from '../db.js';
import { profilSpec, publicSchema, resources } from '../resources.js';
import { validate, ValidationError } from '../validate.js';
import { prosesGambar, GambarError } from '../lib/gambar.js';
import { hapusMediaOwner, simpanMedia } from '../lib/media.js';
import { adalahTautanLagu, ambilJudul, kanonikkan } from '../lib/soundcloud.js';
import { slugUnik } from '../lib/slug.js';
import { hapus as hapusBerkas } from '../lib/storage.js';

const router = Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

router.use(sameOriginOnly);

// Skema form untuk CMS
router.get('/schema', (req, res) => res.json({ ...publicSchema(), batas: { epubMb: config.maxEpubMb, imageMb: config.maxImageMb } }));

// Log aktivitas (200 terakhir)
router.get('/audit', wrap(async (req, res) => {
  const { rows } = await query(
    'select id, at, email, action, target, ip from audit_log order by id desc limit 200'
  );
  res.json(rows);
}));

// Pratinjau gambar di CMS (termasuk karya/produk yang disembunyikan dari publik)
router.get('/media/:id', wrap(async (req, res) => {
  if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return res.status(404).end();
  const { rows } = await query('select mime, data from media where id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).end();
  res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
  res.send(rows[0].data);
}));

// ---------- Profil (satu baris) ----------
const kolomProfil = profilSpec.fields.map((f) => f.name);

router.get('/profil', wrap(async (req, res) => {
  const { rows } = await query(`select ${kolomProfil.join(', ')}, updated_at from profil where id = 1`);
  res.json(rows[0]);
}));

router.put('/profil', wrap(async (req, res) => {
  const data = validate(profilSpec, req.body, { withPublished: false });
  const lama = (await query(`select ${kolomProfil.join(', ')} from profil where id = 1`)).rows[0];
  const sets = kolomProfil.map((c, i) => `${c} = $${i + 1}`);
  const { rows } = await query(
    `update profil set ${sets.join(', ')}, updated_at = now() where id = 1
     returning ${kolomProfil.join(', ')}, updated_at`,
    kolomProfil.map((c) => data[c])
  );
  await catat(req, 'ubah_profil', { target: 'profil', detail: { diubah: kolomProfil.filter((c) => lama[c] !== data[c]) } });
  res.json(rows[0]);
}));

// ---------- CRUD generik ----------
function ambilResource(req, res, next) {
  const key = req.params.resource;
  if (!Object.hasOwn(resources, key)) return res.status(404).json({ error: 'Jenis data tidak ditemukan' });
  req.res_ = resources[key];
  next();
}

function ambilId(req, res, next) {
  if (!/^\d{1,15}$/.test(req.params.id)) return res.status(404).json({ error: 'Data tidak ditemukan' });
  req.rid = req.params.id;
  next();
}

const namaKolom = (r) => [...r.fields.map((f) => f.name), 'published'];
const judulDari = (r, row) => String(row?.[r.titleField] ?? '').slice(0, 120);

// Unggahan gambar untuk resource ber-upload (art work): multipart, disimpan di memori lalu diproses
const unggahGambar = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxImageMb * 1024 * 1024, files: 1, fields: 30, fieldSize: 16 * 1024 }
}).single('gambar');

function parseUpload(req, res, next) {
  if (!req.res_.upload || !req.is('multipart/form-data')) return next();
  unggahGambar(req, res, next);
}

// Field multipart selalu berupa teks; ubah "true"/"false" menjadi boolean
function normalisasi(r, body = {}) {
  const out = { ...body };
  for (const f of [...r.fields, { name: 'published', type: 'bool' }]) {
    if (f.type === 'bool' && typeof out[f.name] === 'string') out[f.name] = ['true', 'on', '1'].includes(out[f.name]);
  }
  return out;
}

// Hook: daftar lagu — kanonikkan tautan, pastikan satu lagu, ambil judul otomatis bila kosong
async function hookLagu(data) {
  const kanonik = await kanonikkan(data.url);
  if (!kanonik || !adalahTautanLagu(kanonik)) {
    throw new ValidationError({ url: 'Tautan harus satu lagu SoundCloud, mis. https://soundcloud.com/akun/judul-lagu' });
  }
  data.url = kanonik;
  if (!data.judul) {
    const j = await ambilJudul(kanonik);
    if (!j) throw new ValidationError({ judul: 'Judul tidak bisa diambil otomatis dari SoundCloud. Isi judul secara manual.' });
    data.judul = j;
  }
}

async function jalankanHook(r, data, partial) {
  if (r.hook === 'lagu' && (!partial || 'url' in data)) await hookLagu(data);
}

async function olahGambar(file, wajib) {
  if (!file) {
    if (wajib) throw new ValidationError({ gambar: 'Gambar wajib diunggah' });
    return null;
  }
  try {
    return await prosesGambar(file.buffer);
  } catch (e) {
    if (e instanceof GambarError) throw new ValidationError({ gambar: e.message });
    throw e;
  }
}

// Pelanggaran aturan database yang dikenal → pesan yang ramah
function terjemahkanDb(err) {
  if (err.constraint === 'buku_epub_hak_cipta_chk') {
    return new ValidationError({ hak_cipta: 'Buku yang punya berkas EPUB wajib punya status hak cipta (bukan "Belum ditentukan") dan sumber' });
  }
  return err;
}

router.get('/:resource', ambilResource, wrap(async (req, res) => {
  const r = req.res_;
  const { rows } = await query(`select * from ${r.table} order by ${r.adminOrder}`);
  res.json(rows);
}));

// Urutkan ulang: body { ids: [3, 1, 2] }
router.post('/:resource/reorder', ambilResource, wrap(async (req, res) => {
  const r = req.res_;
  if (!r.sortable) return res.status(400).json({ error: 'Jenis data ini diurutkan otomatis' });
  const ids = req.body?.ids;
  const valid = Array.isArray(ids) && ids.length > 0 && ids.length <= 500 &&
    ids.every((i) => Number.isSafeInteger(i) && i > 0) && new Set(ids).size === ids.length;
  if (!valid) return res.status(400).json({ error: 'ids harus berupa daftar id unik' });

  const client = await pool.connect();
  try {
    await client.query('begin');
    for (let i = 0; i < ids.length; i++) {
      await client.query(`update ${r.table} set urutan = $1 where id = $2`, [i + 1, ids[i]]);
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
  await catat(req, 'urutkan', { target: req.params.resource });
  res.json({ ok: true });
}));

router.post('/:resource', ambilResource, parseUpload, wrap(async (req, res) => {
  const r = req.res_;
  const data = validate(r, r.upload ? normalisasi(r, req.body) : req.body);
  await jalankanHook(r, data, false);
  const gambar = r.upload ? await olahGambar(req.file, r.upload.wajib) : null;

  const cols = namaKolom(r);
  const nilai = cols.map((c) => data[c]);
  if (r.table === 'buku') { cols.push('slug'); nilai.push(await slugUnik('buku', data.judul, { cadangan: 'buku' })); }
  const sisip = `insert into ${r.table} (${cols.join(', ')}, urutan)
     values (${cols.map((_, i) => `$${i + 1}`).join(', ')}, (select coalesce(max(urutan), 0) + 1 from ${r.table}))
     returning *`;

  let row;
  if (gambar) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      row = (await client.query(sisip, nilai)).rows[0];
      const m = await simpanMedia(client, r.upload.owner, row.id, gambar);
      row = (await client.query(
        `update ${r.table} set gambar_id = $1, mini_id = $2, lebar = $3, tinggi = $4 where id = $5 returning *`,
        [m.penuh, m.mini, m.lebar, m.tinggi, row.id]
      )).rows[0];
      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw terjemahkanDb(err);
    } finally {
      client.release();
    }
  } else {
    try { row = (await query(sisip, nilai)).rows[0]; } catch (err) { throw terjemahkanDb(err); }
  }
  await catat(req, 'tambah', { target: `${req.params.resource}#${row.id}`, detail: { judul: judulDari(r, row) } });
  res.status(201).json(row);
}));

router.get('/:resource/:id', ambilResource, ambilId, wrap(async (req, res) => {
  const { rows } = await query(`select * from ${req.res_.table} where id = $1`, [req.rid]);
  if (!rows[0]) return res.status(404).json({ error: 'Data tidak ditemukan' });
  res.json(rows[0]);
}));

async function ubah(req, res, partial) {
  const r = req.res_;
  const data = validate(r, r.upload ? normalisasi(r, req.body) : req.body, { partial });
  await jalankanHook(r, data, partial);
  const gambar = r.upload ? await olahGambar(req.file, false) : null;

  const cols = Object.keys(data);
  const nilai = cols.map((c) => data[c]);
  const sets = cols.map((c, i) => `${c} = $${i + 1}`);
  const client = await pool.connect();
  let row;
  try {
    await client.query('begin');
    if (gambar) {
      await hapusMediaOwner(client, r.upload.owner, req.rid);
      const m = await simpanMedia(client, r.upload.owner, req.rid, gambar);
      sets.push(`gambar_id = $${sets.length + 1}`, `mini_id = $${sets.length + 2}`, `lebar = $${sets.length + 3}`, `tinggi = $${sets.length + 4}`);
      nilai.push(m.penuh, m.mini, m.lebar, m.tinggi);
    }
    const hasil = await client.query(
      `update ${r.table} set ${sets.join(', ')}, updated_at = now() where id = $${nilai.length + 1} returning *`,
      [...nilai, req.rid]
    );
    row = hasil.rows[0];
    if (!row) { await client.query('rollback'); return res.status(404).json({ error: 'Data tidak ditemukan' }); }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw terjemahkanDb(err);
  } finally {
    client.release();
  }
  await catat(req, 'ubah', { target: `${req.params.resource}#${row.id}`, detail: { judul: judulDari(r, row), kolom: cols, gambar: Boolean(gambar) } });
  res.json(row);
}

router.put('/:resource/:id', ambilResource, ambilId, parseUpload, wrap((req, res) => ubah(req, res, false)));
router.patch('/:resource/:id', ambilResource, ambilId, parseUpload, wrap((req, res) => ubah(req, res, true)));

router.delete('/:resource/:id', ambilResource, ambilId, wrap(async (req, res) => {
  const r = req.res_;
  const client = await pool.connect();
  let row;
  try {
    await client.query('begin');
    row = (await client.query(`delete from ${r.table} where id = $1 returning *`, [req.rid])).rows[0];
    if (!row) { await client.query('rollback'); return res.status(404).json({ error: 'Data tidak ditemukan' }); }
    if (r.upload) await hapusMediaOwner(client, r.upload.owner, req.rid);
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  // berkas di storage dibersihkan setelah database berhasil
  if (r.table === 'buku') {
    await hapusBerkas('epub', row.epub_key).catch(() => {});
    await hapusBerkas('cover', row.cover_key).catch(() => {});
  }
  await catat(req, 'hapus', { target: `${req.params.resource}#${req.rid}`, detail: { judul: judulDari(r, row) } });
  res.status(204).end();
}));

export default router;
