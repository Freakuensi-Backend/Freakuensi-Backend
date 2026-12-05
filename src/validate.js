import { PUBLISHED } from './resources.js';

export class ValidationError extends Error {
  constructor(errors) {
    super('Data tidak valid');
    this.status = 400;
    this.errors = errors;
  }
}

const NULL_BYTE = /\u0000/;
const SOUNDCLOUD_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function nilaiDefault(f) {
  if (f.type === 'bool') return f.default ?? false;
  if (f.type === 'tags') return [];
  if (f.type === 'select' && f.default) return f.default;
  return '';
}

function bersihkan(f, raw) {
  // mengembalikan { value } atau { error }
  const label = f.label || f.name;

  if (f.type === 'bool') {
    return typeof raw === 'boolean' ? { value: raw } : { error: 'Harus berupa true/false' };
  }

  if (f.type === 'tags') {
    if (!Array.isArray(raw)) return { error: 'Harus berupa daftar' };
    if (raw.length > 10) return { error: 'Maksimal 10 tag' };
    const hasil = [];
    for (const t of raw) {
      if (typeof t !== 'string') return { error: 'Tag harus berupa teks' };
      const s = t.trim();
      if (!s) continue;
      if (s.length > 40) return { error: 'Satu tag maksimal 40 karakter' };
      if (NULL_BYTE.test(s)) return { error: 'Mengandung karakter tidak valid' };
      if (!hasil.includes(s)) hasil.push(s);
    }
    return { value: hasil };
  }

  if (typeof raw === 'number' && f.type === 'year') raw = String(raw);
  if (typeof raw !== 'string') return { error: 'Harus berupa teks' };
  const s = raw.trim();
  if (NULL_BYTE.test(s)) return { error: 'Mengandung karakter tidak valid' };

  if (s === '') {
    return f.required ? { error: `${label} wajib diisi` } : { value: nilaiDefault(f) };
  }

  const max = f.max ?? (f.type === 'textarea' ? 2000 : 200);
  if (s.length > max) return { error: `Maksimal ${max} karakter` };

  switch (f.type) {
    case 'select':
      return f.options.includes(s) ? { value: s } : { error: `Pilih salah satu: ${f.options.join(', ')}` };
    case 'year':
      return /^\d{4}$/.test(s) ? { value: s } : { error: 'Isi 4 digit tahun, mis. 2026' };
    case 'date': {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { error: 'Format tanggal harus YYYY-MM-DD' };
      const d = new Date(`${s}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
        ? { value: s }
        : { error: 'Tanggal tidak valid' };
    }
    case 'url':
    case 'image': {
      try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error();
        return { value: s };
      } catch {
        return { error: 'Harus berupa tautan http:// atau https://' };
      }
    }
    case 'soundcloud': {
      try {
        const u = new URL(s);
        if (u.protocol !== 'https:' || !SOUNDCLOUD_HOSTS.has(u.hostname) || u.pathname.length < 3) throw new Error();
        return { value: s };
      } catch {
        return { error: 'Harus tautan SoundCloud, mis. https://soundcloud.com/akun/judul-lagu' };
      }
    }
    case 'instagram': {
      const nama = s.replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '');
      return /^[A-Za-z0-9._]{1,30}$/.test(nama) ? { value: nama } : { error: 'Username Instagram hanya huruf, angka, titik, dan garis bawah (maks. 30)' };
    }
    case 'email':
      return EMAIL.test(s) ? { value: s } : { error: 'Format email tidak valid' };
    default:
      return { value: s };
  }
}

/**
 * Validasi body terhadap daftar field.
 * partial=true  → hanya field yang dikirim yang diperiksa (PATCH)
 * partial=false → semua field wajib lengkap; yang opsional diisi nilai default (POST/PUT)
 * Field yang tidak dikenal diabaikan.
 */
export function validate(spec, body, { partial = false, withPublished = true } = {}) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ValidationError({ _: 'Body harus berupa objek JSON' });
  }
  const fields = withPublished ? [...spec.fields, PUBLISHED] : spec.fields;
  const errors = {};
  const out = {};

  for (const f of fields) {
    const ada = Object.prototype.hasOwnProperty.call(body, f.name);
    if (!ada) {
      if (partial) continue;
      if (f.required && f.type !== 'bool' && f.default === undefined) errors[f.name] = `${f.label || f.name} wajib diisi`;
      else out[f.name] = nilaiDefault(f);
      continue;
    }
    const r = bersihkan(f, body[f.name]);
    if ('error' in r) errors[f.name] = r.error;
    else out[f.name] = r.value;
  }

  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (partial && Object.keys(out).length === 0) {
    throw new ValidationError({ _: 'Tidak ada field yang diubah' });
  }
  return out;
}
