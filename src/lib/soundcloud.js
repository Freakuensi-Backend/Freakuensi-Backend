/**
 * Bantuan SoundCloud: mengubah tautan pendek jadi kanonik dan mengambil judul lagu (oEmbed).
 * Semua panggilan keluar punya batas waktu dan hanya ke soundcloud.com.
 */
let fetcher = (...a) => fetch(...a);
export const aturFetch = (fn) => { fetcher = fn; }; // untuk pengujian

const HOST_SC = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
const RESERVED = new Set(['sets', 'likes', 'tracks', 'albums', 'reposts', 'popular-tracks', 'following', 'followers', 'comments', 'discover', 'stream', 'you', 'search', 'upload']);

async function denganBatas(url, opsi = {}, ms = 5000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetcher(url, { ...opsi, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

/** on.soundcloud.com/xxxx → https://soundcloud.com/akun/judul (tanpa query). Gagal → null. */
export async function kanonikkan(u) {
  let x;
  try { x = new URL(u); } catch { return null; }
  if (x.protocol !== 'https:') return null;
  if (HOST_SC.has(x.hostname)) return `https://soundcloud.com${x.pathname.replace(/\/+$/, '')}`;
  if (x.hostname !== 'on.soundcloud.com') return null;
  try {
    const res = await denganBatas(u, { redirect: 'follow' });
    const f = new URL(res.url);
    return HOST_SC.has(f.hostname) ? `https://soundcloud.com${f.pathname.replace(/\/+$/, '')}` : null;
  } catch {
    return null;
  }
}

/** Hanya tautan satu lagu: /akun/judul (bukan profil, playlist /sets/, dsb.) */
export function adalahTautanLagu(kanonik) {
  try {
    const seg = new URL(kanonik).pathname.split('/').filter(Boolean);
    return seg.length === 2 && !RESERVED.has(seg[1]) && seg[0] !== 'discover';
  } catch {
    return false;
  }
}

/** Judul lagu lewat oEmbed publik SoundCloud (tanpa API key). Gagal → null. */
export async function ambilJudul(kanonik) {
  try {
    const res = await denganBatas(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(kanonik)}`);
    if (!res.ok) return null;
    const j = await res.json();
    const judul = String(j.title || '').trim().slice(0, 200);
    return judul || null;
  } catch {
    return null;
  }
}
