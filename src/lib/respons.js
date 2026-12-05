/**
 * Format respons seragam untuk API baru (buku, pembaca, store, art work):
 *   sukses: { ok: true,  data: ..., meta?: {...} }
 *   gagal : { ok: false, error: { code, message, fields? } }
 * (API lama /api/public/karya sengaja tidak diubah supaya landing tetap kompatibel.)
 */
export const ok = (res, data, meta, status = 200) =>
  res.status(status).json(meta ? { ok: true, data, meta } : { ok: true, data });

export const gagal = (res, status, code, message, fields) =>
  res.status(status).json({ ok: false, error: { code, message, ...(fields ? { fields } : {}) } });

// Kelas error yang diterjemahkan otomatis oleh penanganan error pada router ber-envelope
export class ApiError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const bungkus = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Middleware penutup untuk router ber-envelope: 404 dan error terpusat
export function penangananError(err, req, res, next) { // eslint-disable-line no-unused-vars
  if (err instanceof ApiError) return gagal(res, err.status, err.code, err.message, err.fields);
  if (err.status === 400 && err.errors) return gagal(res, 400, 'VALIDASI', err.message, err.errors);
  if (err.type === 'entity.parse.failed') return gagal(res, 400, 'JSON_RUSAK', 'JSON tidak valid');
  if (err.type === 'entity.too.large') return gagal(res, 413, 'TERLALU_BESAR', 'Data terlalu besar');
  if (err.code === 'LIMIT_FILE_SIZE') return gagal(res, 413, 'BERKAS_TERLALU_BESAR', 'Ukuran berkas melebihi batas');
  if (err.name === 'MulterError') return gagal(res, 400, 'UPLOAD_TIDAK_VALID', 'Upload tidak valid');
  console.error(err);
  return gagal(res, 500, 'KESALAHAN_SERVER', 'Terjadi kesalahan di server');
}
