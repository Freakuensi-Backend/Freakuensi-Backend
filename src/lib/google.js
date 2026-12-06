import crypto from 'node:crypto';
import { config } from '../config.js';

/**
 * Verifikasi ID token Google (Sign in with Google) tanpa library tambahan:
 * tanda tangan RS256 dicek dengan kunci publik Google (JWKS), lalu iss, aud, exp, dan email_verified.
 */
export class GoogleError extends Error {}

let cache = { keys: null, sampai: 0 };

async function ambilKunci(paksa = false) {
  if (!paksa && cache.keys && cache.sampai > Date.now()) return cache.keys;
  const res = await fetch(config.google.jwksUrl, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new GoogleError('Kunci Google tidak bisa diambil');
  const j = await res.json();
  if (!Array.isArray(j?.keys)) throw new GoogleError('Format kunci Google tidak dikenali');
  const maks = /max-age=(\d+)/.exec(res.headers.get('cache-control') || '');
  cache = { keys: j.keys, sampai: Date.now() + Math.min(Number(maks?.[1] || 3600), 24 * 3600) * 1000 };
  return cache.keys;
}

const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

export async function verifikasiIdToken(idToken) {
  if (!config.google.clientId) throw new GoogleError('Login Google belum diatur');
  if (typeof idToken !== 'string' || idToken.length > 4096) throw new GoogleError('Token tidak valid');
  const bagian = idToken.split('.');
  if (bagian.length !== 3) throw new GoogleError('Token tidak valid');

  let header, payload;
  try { header = b64json(bagian[0]); payload = b64json(bagian[1]); } catch { throw new GoogleError('Token tidak valid'); }
  if (header.alg !== 'RS256' || !header.kid) throw new GoogleError('Token tidak valid');

  let jwk = (await ambilKunci()).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await ambilKunci(true)).find((k) => k.kid === header.kid); // kunci baru dirotasi
  if (!jwk) throw new GoogleError('Kunci penandatangan tidak dikenal');

  const sah = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${bagian[0]}.${bagian[1]}`),
    crypto.createPublicKey({ key: jwk, format: 'jwk' }),
    Buffer.from(bagian[2], 'base64url')
  );
  if (!sah) throw new GoogleError('Tanda tangan token tidak sah');

  const sekarang = Math.floor(Date.now() / 1000);
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(payload.iss)) throw new GoogleError('Penerbit token tidak sah');
  if (payload.aud !== config.google.clientId) throw new GoogleError('Token bukan untuk situs ini');
  if (typeof payload.exp !== 'number' || payload.exp < sekarang - 30) throw new GoogleError('Token sudah kedaluwarsa');
  if (typeof payload.iat === 'number' && payload.iat > sekarang + 120) throw new GoogleError('Token tidak valid');
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 64) throw new GoogleError('Token tidak valid');
  if (typeof payload.email !== 'string' || payload.email_verified !== true) throw new GoogleError('Email Google belum terverifikasi');

  return {
    sub: payload.sub,
    email: payload.email.toLowerCase().slice(0, 254),
    nama: String(payload.name || '').slice(0, 200),
    foto: /^https:\/\//.test(payload.picture || '') ? String(payload.picture).slice(0, 500) : ''
  };
}
