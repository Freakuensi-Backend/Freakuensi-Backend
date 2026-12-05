import { pool } from './db.js';
import { resources, resourceNames } from './resources.js';
import { urlBerkas } from './lib/storage.js';

/**
 * Susun data publik dengan bentuk yang SAMA dengan window.KARYA di data.js landing page.
 * Hanya baris published = true yang ikut. Kolom internal (id, urutan, nama berkas storage, dsb.) tidak ikut.
 */
function kolom(r) {
  return [...r.fields.map((f) => f.name), r.publicExtra].filter(Boolean).join(', ');
}

const PATH_MEDIA = '/api/public/media/';

// Rapikan baris dari database menjadi bentuk publik
function rapikan(key, row) {
  if (key === 'buku') {
    const { cover_key: coverKey, ...sisa } = row;
    // Sampul dari EPUB dipakai bila admin tidak mengisi URL sampul sendiri
    if (!sisa.sampul && coverKey) sisa.sampul = urlBerkas('cover', coverKey);
    return sisa;
  }
  if (key === 'artwork') {
    const { gambar_id: g, mini_id: m, ...sisa } = row;
    return { ...sisa, gambar: g ? PATH_MEDIA + g : '', mini: m ? PATH_MEDIA + m : '' };
  }
  return row;
}

export async function ambilResource(key, db = pool) {
  const r = resources[key];
  const { rows } = await db.query(
    `select ${kolom(r)} from ${r.table} where published order by ${r.publicOrder}`
  );
  // kolaborasi dikirim sebagai daftar teks biasa, seperti di data.js
  if (key === 'kolaborasi') return rows.map((x) => x.nama);
  // lagu: tautan pendek on.soundcloud.com (mis. hasil pindahan lagu beranda lama) dikanonikkan agar widget bisa memutarnya
  if (key === 'lagu') return Promise.all(rows.map(async (x) => ({ ...x, url: await resolveSCUrl(x.url) })));
  return rows.map((x) => rapikan(key, x));
}

// on.soundcloud.com short link redirect ke canonical soundcloud.com URL.
// Widget player SoundCloud gagal resolve short link (event READY tak fire),
// jadi harus dikonversi jadi URL kanonik sebelum dipakai sebagai embed.
// Hasil di-cache (in-memory) agar tak fetch ke SoundCloud tiap request API.
const scCache = new Map();
async function resolveSCUrl(u) {
  if (!u) return '';
  try {
    const x = new URL(u);
    if (x.hostname !== 'on.soundcloud.com') return u;
    if (scCache.has(u)) return scCache.get(u);
    const res = await fetch(u, { redirect: 'follow' });
    const f = new URL(res.url);
    let out = u;
    if (f.hostname === 'soundcloud.com' || f.hostname === 'www.soundcloud.com') {
      out = f.origin + f.pathname;
    }
    scCache.set(u, out);
    return out;
  } catch (e) {
    return u;
  }
}

export async function ambilProfil(db = pool) {
  const { rows } = await db.query('select nama, soundcloud, email from profil where id = 1');
  const profil = rows[0];
  if (!profil) return profil;
  profil.soundcloud = await resolveSCUrl(profil.soundcloud);
  // Kompatibilitas landing lama: lagu_beranda = lagu pertama di daftar lagu
  const lagu = await db.query('select url from lagu where published order by urutan, id limit 1');
  profil.lagu_beranda = lagu.rows[0] ? await resolveSCUrl(lagu.rows[0].url) : '';
  return profil;
}

export async function ambilToko(db = pool) {
  const { rows } = await db.query(
    `select count(*)::int as n from produk p
      where p.published and exists (select 1 from produk_varian v where v.produk_id = p.id)`
  );
  return { jumlah: rows[0].n };
}

export async function bangunPayloadPublik(db = pool) {
  const [profil, toko, ...daftar] = await Promise.all([
    ambilProfil(db),
    ambilToko(db),
    ...resourceNames.map((k) => ambilResource(k, db))
  ]);
  const out = { profil, toko };
  resourceNames.forEach((k, i) => { out[k] = daftar[i]; });
  return out;
}
