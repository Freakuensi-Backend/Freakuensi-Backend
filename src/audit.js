import { query } from './db.js';

/**
 * Mencatat aktivitas penting. Kegagalan mencatat tidak boleh menggagalkan aksi,
 * tapi tetap tampil di log server.
 */
export async function catat(req, action, { target = null, detail = null, admin = req.admin, email = null } = {}) {
  try {
    await query(
      `insert into audit_log (admin_id, email, action, target, detail, ip, user_agent)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        admin?.id ?? null,
        (admin?.email ?? email ?? null)?.slice(0, 254) ?? null,
        action,
        target,
        detail ? JSON.stringify(detail) : null,
        req.ip ?? null,
        (req.headers['user-agent'] || '').slice(0, 200) || null
      ]
    );
  } catch (err) {
    console.error('Gagal mencatat audit:', err.message);
  }
}
