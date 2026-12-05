/**
 * Ongkos kirim.
 *  - provider "biteship": tarif nyata JNE, J&T, SiCepat, dll lewat Biteship (butuh BITESHIP_API_KEY).
 *  - provider "mock"    : tarif PERKIRAAN lokal untuk pengembangan/pengujian (tanpa API key).
 * Hasil dinormalisasi ke bentuk yang sama:
 *   { kurirKode, kurirNama, layananKode, layananNama, tipe, estimasi, harga }
 *   tipe ∈ 'reguler' | 'ekspres' (termasuk sameday) | 'kargo' | 'hemat'
 */
import { config } from '../config.js';

let fetcher = (...a) => fetch(...a);
export const aturFetch = (fn) => { fetcher = fn; };

export const NAMA_TIPE = { reguler: 'Reguler', ekspres: 'Ekspres/Sameday', kargo: 'Kargo', hemat: 'Hemat/Ekonomis' };
const URUTAN_TIPE = { hemat: 0, reguler: 1, ekspres: 2, kargo: 3 };

const KATEGORI_BITESHIP = { apparel: 'fashion', kopi: 'groceries', kaset: 'collection', vinyl: 'collection' };

export function tentukanTipe(p) {
  const t = `${p.service_type || ''} ${p.type || ''} ${p.courier_service_code || ''} ${p.courier_service_name || ''} ${p.description || ''}`.toLowerCase();
  if (p.shipping_type === 'freight' || /cargo|trucking|kargo|jtr|gokil/.test(t)) return 'kargo';
  if (/same.?day|instant|sameday|sds|gosend|overnight|express|\byes\b|\bbest\b|\bons\b|one.?day|next.?day|besok/.test(t)) return 'ekspres';
  if (/\beco|ekonomi|hemat|halu|\bcod\b-?hemat/.test(t)) return 'hemat';
  return 'reguler';
}

export function rapikanEstimasi(p) {
  const d = String(p.duration || '').trim();
  if (!d) return '';
  return d.replace(/\s*-\s*/g, '–').replace(/\bdays?\b/i, 'hari').replace(/\bhours?\b/i, 'jam').replace(/\bminutes?\b/i, 'menit');
}

async function tarifBiteship({ kodePosTujuan, items }) {
  if (!config.shipping.biteshipKey) throw new Error('BITESHIP_API_KEY belum diisi');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  let res;
  try {
    res = await fetcher(`${config.shipping.biteshipBaseUrl}/v1/rates/couriers`, {
      method: 'POST',
      headers: { authorization: config.shipping.biteshipKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        origin_postal_code: Number(config.shipping.originPostalCode),
        destination_postal_code: Number(kodePosTujuan),
        couriers: config.shipping.couriers.join(','),
        items: items.map((i) => ({
          name: String(i.nama).slice(0, 80),
          description: i.varian || '',
          category: KATEGORI_BITESHIP[i.kategori] || 'others',
          value: i.harga,
          quantity: i.qty,
          weight: i.beratGram
        }))
      }),
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(t);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    const e = new Error(`Biteship menolak permintaan (${res.status}${body.code ? `/${body.code}` : ''})`);
    e.layanan = true;
    throw e;
  }
  return (body.pricing || [])
    .filter((p) => Number.isFinite(Number(p.price)) && Number(p.price) >= 0)
    .map((p) => ({
      kurirKode: String(p.courier_code),
      kurirNama: String(p.courier_name || p.courier_code),
      layananKode: String(p.courier_service_code),
      layananNama: String(p.courier_service_name || p.courier_service_code),
      tipe: tentukanTipe(p),
      estimasi: rapikanEstimasi(p),
      harga: Math.round(Number(p.price))
    }));
}

/* ---------- Mode perkiraan (tanpa API key) ---------- */
// Jarak diperkirakan dari kedekatan kode pos: 2 digit sama = dekat, 1 digit sama = sedang, selain itu jauh
function zona(asal, tujuan) {
  if (asal.slice(0, 2) === tujuan.slice(0, 2)) return 1;
  if (asal[0] === tujuan[0]) return 2;
  return 3;
}

function tarifMock({ kodePosTujuan, beratGram }) {
  const z = zona(String(config.shipping.originPostalCode), String(kodePosTujuan));
  const kg = Math.max(1, Math.ceil(beratGram / 1000));
  const hari = { 1: ['1–2', '1'], 2: ['2–3', '1–2'], 3: ['3–5', '2–3'] }[z];
  const o = [];
  const tambah = (kurirKode, kurirNama, layananKode, layananNama, tipe, estimasi, harga) =>
    o.push({ kurirKode, kurirNama, layananKode, layananNama, tipe, estimasi: `${estimasi} hari`, harga: Math.round(harga / 500) * 500 });

  tambah('jne', 'JNE', 'reg', 'Reguler', 'reguler', hari[0], (9000 + (z - 1) * 4500) * kg);
  tambah('jne', 'JNE', 'yes', 'Yes (Yakin Esok Sampai)', 'ekspres', '1', (16000 + (z - 1) * 7000) * kg);
  tambah('jnt', 'J&T Express', 'ez', 'EZ', 'reguler', hari[0], (8500 + (z - 1) * 4000) * kg);
  tambah('sicepat', 'SiCepat', 'reg', 'Reguler', 'reguler', hari[0], (8000 + (z - 1) * 4200) * kg);
  tambah('sicepat', 'SiCepat', 'halu', 'Halu (Hemat)', 'hemat', z === 3 ? '4–6' : '3–4', (6000 + (z - 1) * 3000) * kg);
  if (z === 1) {
    tambah('sicepat', 'SiCepat', 'sds', 'Same Day Service', 'ekspres', '0–1', 20000 + 4000 * (kg - 1));
    if (beratGram <= 20000) tambah('gojek', 'GoSend', 'same_day', 'Same Day', 'ekspres', '0–1', 18000 + 3000 * (kg - 1));
  }
  if (kg >= 10) tambah('sicepat', 'SiCepat', 'gokil', 'Gokil (Kargo)', 'kargo', hari[0], 4000 * kg + 15000);
  return o;
}

export function modeTarif() {
  return config.shipping.provider === 'biteship' ? 'biteship' : 'perkiraan';
}

/**
 * @param {{kodePosTujuan: string, items: {nama, varian, kategori, harga, qty, beratGram}[]}} p
 */
export async function ambilTarif(p) {
  const beratGram = p.items.reduce((a, i) => a + i.beratGram * i.qty, 0);
  const hasil = config.shipping.provider === 'biteship'
    ? await tarifBiteship(p)
    : tarifMock({ ...p, beratGram });
  return hasil.sort((a, b) => URUTAN_TIPE[a.tipe] - URUTAN_TIPE[b.tipe] || a.harga - b.harga);
}
