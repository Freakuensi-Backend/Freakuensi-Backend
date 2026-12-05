/**
 * Midtrans Snap. Server key HANYA dipakai di sini (backend). Client key dikirim ke browser lewat /api/store/config.
 * Endpoint: sandbox https://app.sandbox.midtrans.com, produksi https://app.midtrans.com
 */
import crypto from 'node:crypto';
import { config } from '../config.js';

let fetcher = (...a) => fetch(...a);
export const aturFetch = (fn) => { fetcher = fn; };

const m = () => config.midtrans;
export const snapBase = () => m().snapBaseUrl || (m().production ? 'https://app.midtrans.com' : 'https://app.sandbox.midtrans.com');
export const apiBase = () => m().apiBaseUrl || (m().production ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com');
export const siap = () => Boolean(m().serverKey && m().clientKey);
export const urlSnapJs = () => `${snapBase()}/snap/snap.js`;

const basic = () => `Basic ${Buffer.from(`${m().serverKey}:`).toString('base64')}`;

async function panggil(url, opsi = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    return await fetcher(url, { ...opsi, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function buatTransaksi(payload) {
  if (!m().serverKey) throw new Error('MIDTRANS_SERVER_KEY belum diisi');
  const res = await panggil(`${snapBase()}/snap/v1/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: basic() },
    body: JSON.stringify(payload)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.token) {
    const e = new Error(`Midtrans menolak transaksi (${res.status}): ${(body.error_messages || []).join('; ') || 'tanpa pesan'}`);
    e.layanan = true;
    throw e;
  }
  return { token: body.token, redirectUrl: body.redirect_url };
}

export async function statusTransaksi(orderId) {
  const res = await panggil(`${apiBase()}/v2/${encodeURIComponent(orderId)}/status`, {
    headers: { accept: 'application/json', authorization: basic() }
  });
  return res.json().catch(() => ({}));
}

/** SHA512(order_id + status_code + gross_amount + serverKey) — dibandingkan dengan waktu konstan */
export function signatureSah(n) {
  if (!m().serverKey || !n || typeof n !== 'object') return false;
  const { order_id: o, status_code: s, gross_amount: g, signature_key: sig } = n;
  if ([o, s, g, sig].some((v) => typeof v !== 'string' || !v)) return false;
  const harapan = crypto.createHash('sha512').update(o + s + g + m().serverKey).digest('hex');
  const a = Buffer.from(harapan), b = Buffer.from(sig.toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Terjemahkan status Midtrans ke status pesanan kita */
export function petakanStatus(n) {
  const ts = n.transaction_status;
  if (ts === 'settlement') return 'dibayar';
  if (ts === 'capture') return n.fraud_status === 'challenge' ? 'menunggu_pembayaran' : 'dibayar';
  if (ts === 'pending') return 'menunggu_pembayaran';
  if (ts === 'expire') return 'kedaluwarsa';
  if (ts === 'deny' || ts === 'cancel' || ts === 'failure') return 'batal';
  return null; // refund dsb. ditangani manual di dashboard
}
