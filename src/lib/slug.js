import { query } from '../db.js';

export function buatSlug(teks, cadangan = 'item') {
  const dasar = String(teks || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 60).replace(/-+$/g, '');
  return dasar || cadangan;
}

// Slug unik per tabel: judul, judul-2, judul-3, ...
export async function slugUnik(tabel, teks, { kecualiId = null, cadangan = 'item', db = { query } } = {}) {
  const dasar = buatSlug(teks, cadangan);
  for (let i = 1; i < 500; i++) {
    const kandidat = i === 1 ? dasar : `${dasar}-${i}`;
    const { rowCount } = await db.query(
      `select 1 from ${tabel} where slug = $1 ${kecualiId ? 'and id <> $2' : ''}`,
      kecualiId ? [kandidat, kecualiId] : [kandidat]
    );
    if (!rowCount) return kandidat;
  }
  throw new Error('Gagal membuat slug unik');
}
