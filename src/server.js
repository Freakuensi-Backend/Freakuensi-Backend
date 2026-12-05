import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { siapkanStorage } from './lib/storage.js';
import { bersihkanKedaluwarsa } from './lib/pesanan.js';

await siapkanStorage();

const app = createApp();
const server = app.listen(config.port, () => {
  console.log(`Backend Frekuensi berjalan di http://localhost:${config.port}  (API publik: /api/public/karya)`);
});

// Pesanan yang tidak dibayar: stok dikembalikan otomatis
const jam = setInterval(() => bersihkanKedaluwarsa().catch((e) => console.error('Pembersihan pesanan gagal:', e.message)), 10 * 60_000);
jam.unref();
bersihkanKedaluwarsa().catch(() => {});

function matikan() {
  server.close(() => pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', matikan);
process.on('SIGINT', matikan);
