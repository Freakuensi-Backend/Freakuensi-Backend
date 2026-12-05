import pg from 'pg';
import { config } from './config.js';

// Kolom DATE dikembalikan apa adanya ("2026-09-28"), bukan objek Date,
// supaya tidak bergeser karena zona waktu.
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: true } : undefined,
  max: config.dbPoolMax,
  idleTimeoutMillis: 30000
});

export const query = (text, params) => pool.query(text, params);
