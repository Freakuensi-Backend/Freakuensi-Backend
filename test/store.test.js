import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import sharp from 'sharp';
import { siapkan } from './helpers.js';

const SERVER_KEY = 'SB-Mid-server-UJI';
const CLIENT_KEY = 'SB-Mid-client-UJI';

// Midtrans tiruan: memeriksa autentikasi dan kecocokan jumlah, seperti Snap sungguhan
const diterima = [];
let midtransGagal = false;
const midtrans = http.createServer((req, res) => {
  let isi = '';
  req.on('data', (c) => { isi += c; });
  req.on('end', () => {
    const body = isi ? JSON.parse(isi) : {};
    diterima.push({ url: req.url, auth: req.headers.authorization, body });
    const kirim = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (midtransGagal) return kirim(500, { error_messages: ['gagal sengaja'] });
    if (req.url !== '/snap/v1/transactions') return kirim(404, {});
    if (req.headers.authorization !== `Basic ${Buffer.from(`${SERVER_KEY}:`).toString('base64')}`) return kirim(401, { error_messages: ['unauthorized'] });
    const jumlah = body.item_details.reduce((a, d) => a + d.price * d.quantity, 0);
    if (jumlah !== body.transaction_details.gross_amount) return kirim(400, { error_messages: ['gross_amount tidak sama dengan item_details'] });
    return kirim(201, { token: `snap-${body.transaction_details.order_id}`, redirect_url: `https://pay.test/${body.transaction_details.order_id}` });
  });
});
await new Promise((r) => midtrans.listen(0, '127.0.0.1', r));

let h, mail, shipping, pesananLib, emails;
before(async () => {
  h = await siapkan({
    MIDTRANS_SERVER_KEY: SERVER_KEY, MIDTRANS_CLIENT_KEY: CLIENT_KEY,
    MIDTRANS_SNAP_BASE_URL: `http://127.0.0.1:${midtrans.address().port}`,
    SHIPPING_PROVIDER: 'mock', STORE_ORIGIN_POSTAL_CODE: '10110', STORE_PUBLIC_URL: 'http://landing.test'
  });
  mail = await import('../src/lib/mail.js');
  shipping = await import('../src/lib/shipping.js');
  pesananLib = await import('../src/lib/pesanan.js');
  emails = [];
  mail.aturTransport({ sendMail: async (m) => { emails.push(m); return {}; } });
});
after(async () => { await h.tutup(); midtrans.close(); });

const gambar = (warna) => sharp({ create: { width: 900, height: 900, channels: 3, background: warna } }).png().toBuffer();
async function formProduk(o, gambarN = 0) {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.append(k, typeof v === 'string' ? v : JSON.stringify(v));
  for (let i = 0; i < gambarN; i++) f.append('gambar', new Blob([await gambar(['#ee5a9c', '#6cc9ea', '#ffc83d'][i % 3])]), `g${i}.png`);
  return f;
}
const PEMBELI = { nama: 'Budi Santoso', alamat: 'Jl. Merdeka No. 10, Kel. Gambir, Kec. Gambir, Jakarta Pusat', kodePos: '10110', telepon: '0812-3456-7890', email: 'Budi@Contoh.id', catatan: 'Tolong dibungkus rapi' };
const sig = (n) => crypto.createHash('sha512').update(n.order_id + n.status_code + n.gross_amount + SERVER_KEY).digest('hex');
const notif = (kode, total, status, ekstra = {}) => {
  const n = { order_id: kode, status_code: '200', gross_amount: `${total}.00`, transaction_status: status, payment_type: 'bank_transfer', fraud_status: 'accept', ...ekstra };
  return { ...n, signature_key: sig(n) };
};
const stokVarian = async (id) => (await h.pool.query('select stok from produk_varian where id = $1', [id])).rows[0].stok;

let kaos, kopi, M, L, BERAT;

test('toko kosong: konfigurasi & produk menandakan belum ada barang', async () => {
  const c = h.klien();
  const cfg = (await c.req('GET', '/api/store/config')).body.data;
  assert.equal(cfg.adaProduk, false);
  assert.equal(cfg.biayaLayanan, 5000);
  assert.equal(cfg.pembayaran.clientKey, CLIENT_KEY, 'client key dikirim ke browser');
  assert.equal(JSON.stringify(cfg).includes(SERVER_KEY), false, 'SERVER KEY tidak boleh bocor');
  assert.deepEqual((await c.req('GET', '/api/store/products')).body.data, []);
  assert.equal((await c.req('GET', '/api/public/karya')).body.toko.jumlah, 0);
});

test('admin: produk divalidasi, varian wajib, gambar disimpan di database', async () => {
  const c = h.klien();
  assert.equal((await h.klien().req('GET', '/api/admin/produk')).status, 401);
  await c.login();
  const buruk = await c.req('POST', '/api/admin/produk', await formProduk({ nama: '', kategori: 'mobil', varian: [{ nama: 'M', harga: -5, stok: 1.5, beratGram: 0 }] }));
  assert.equal(buruk.status, 400);
  assert.ok(buruk.body.error.fields.nama && buruk.body.error.fields.kategori && buruk.body.error.fields['varian.0']);
  assert.equal((await c.req('POST', '/api/admin/produk', await formProduk({ nama: 'X', kategori: 'kaset', varian: [] }))).status, 400);
  const gambarPalsu = new FormData();
  gambarPalsu.append('nama', 'X'); gambarPalsu.append('kategori', 'kaset'); gambarPalsu.append('varian', JSON.stringify([{ nama: 'A', harga: 1000, stok: 1, beratGram: 100 }]));
  gambarPalsu.append('gambar', new Blob(['bukan gambar']), 'a.png');
  assert.equal((await c.req('POST', '/api/admin/produk', gambarPalsu)).status, 400);
  assert.equal((await h.pool.query('select count(*)::int n from produk')).rows[0].n, 0);

  const r = await c.req('POST', '/api/admin/produk', await formProduk({
    nama: 'Kaos Freakuensi', kategori: 'apparel', subkategori: 'Kaos', artis_merek: 'Freakuensi', deskripsi: 'Katun combed 30s', published: 'true',
    varian: [{ nama: 'M', harga: 150000, stok: 5, beratGram: 250 }, { nama: 'L', harga: 150000, stok: 0, beratGram: 270 }]
  }, 2));
  assert.equal(r.status, 201, r.text);
  kaos = r.body.data;
  assert.equal(kaos.slug, 'kaos-freakuensi');
  assert.equal(kaos.gambar.length, 2);
  [M, L] = kaos.varian.map((v) => v.id);

  const k = await c.req('POST', '/api/admin/produk', await formProduk({
    nama: 'Kopi Beans Gayo 250g', kategori: 'kopi', subkategori: 'Medium roast', varian: [{ nama: '250g', harga: 85000, stok: 20, beratGram: 300 }, { nama: '1kg', harga: 300000, stok: 3, beratGram: 1100 }]
  }));
  assert.equal(k.status, 201, k.text);
  kopi = k.body.data;
  const kargo = await c.req('POST', '/api/admin/produk', await formProduk({ nama: 'Vinyl Box Set', kategori: 'vinyl', varian: [{ nama: 'Box 5 LP', harga: 1500000, stok: 3, beratGram: 5200 }] }));
  BERAT = kargo.body.data.varian[0].id;
  assert.equal((await h.pool.query(`select count(*)::int n from media where owner = 'produk'`)).rows[0].n, 4, '2 gambar × (penuh + mini)');
});

test('katalog publik: kategori jelas, harga/stok/varian, gambar dari database; produk tersembunyi tidak tampil', async () => {
  const c = h.klien();
  const p = (await c.req('GET', '/api/store/products')).body.data;
  assert.equal(p.length, 3);
  const kaosPub = p.find((x) => x.slug === 'kaos-freakuensi');
  assert.equal(kaosPub.kategori, 'apparel');
  assert.match(kaosPub.kategoriNama, /Apparel/);
  assert.equal(kaosPub.hargaMulai, 150000);
  assert.equal(kaosPub.stokTotal, 5);
  assert.equal(kaosPub.varian.length, 2);
  assert.equal(kaosPub.gambar.length, 2);
  assert.equal((await fetch(h.base + kaosPub.gambar[0].mini)).status, 200);
  assert.equal(JSON.stringify(p).includes('published'), false);
  assert.equal((await c.req('GET', '/api/store/config')).body.data.adaProduk, true);

  const adm = h.klien();
  await adm.login();
  await adm.req('PATCH', `/api/admin/produk/${kopi.id}`, { published: false });
  assert.equal((await c.req('GET', '/api/store/products')).body.data.length, 2);
  assert.equal((await fetch(h.base + `/api/public/media/${kaos.gambar[0].id}`)).status, 200);
  await adm.req('PATCH', `/api/admin/produk/${kopi.id}`, { published: true });
});

test('ongkir: kategori layanan (reguler, ekspres/sameday, kargo, hemat), estimasi, harga mengikuti berat & jarak', async () => {
  const c = h.klien();
  assert.equal((await c.req('POST', '/api/store/shipping/rates', { kodePos: '12', items: [{ varianId: M, qty: 1 }] })).status, 400);
  assert.equal((await c.req('POST', '/api/store/shipping/rates', { kodePos: '10110', items: [] })).status, 400);
  assert.equal((await c.req('POST', '/api/store/shipping/rates', { kodePos: '10110', items: [{ varianId: 999999, qty: 1 }] })).status, 404);

  const dekat = (await c.req('POST', '/api/store/shipping/rates', { kodePos: '10120', items: [{ varianId: M, qty: 1 }] })).body.data;
  assert.equal(dekat.mode, 'perkiraan');
  assert.equal(dekat.beratGram, 250);
  const tipe = new Set(dekat.opsi.map((o) => o.tipe));
  for (const t of ['reguler', 'ekspres', 'hemat']) assert.ok(tipe.has(t), `ada tipe ${t}`);
  assert.ok(dekat.opsi.some((o) => o.kurirKode === 'gojek'), 'GoSend untuk jarak dekat');
  assert.ok(dekat.opsi.every((o) => o.estimasi && Number.isInteger(o.harga) && o.tipeNama));
  assert.ok(!dekat.opsi.some((o) => o.tipe === 'kargo'), 'barang ringan tanpa kargo');

  const jauh = (await c.req('POST', '/api/store/shipping/rates', { kodePos: '80361', items: [{ varianId: M, qty: 1 }] })).body.data;
  const reg = (d) => d.opsi.find((o) => o.kurirKode === 'jne' && o.layananKode === 'reg').harga;
  assert.ok(reg(jauh) > reg(dekat), 'lebih jauh → lebih mahal');
  assert.ok(!jauh.opsi.some((o) => o.kurirKode === 'gojek'), 'GoSend tidak tersedia untuk jarak jauh');

  const berat = (await c.req('POST', '/api/store/shipping/rates', { kodePos: '10120', items: [{ varianId: BERAT, qty: 2 }] })).body.data;
  assert.equal(berat.beratGram, 10400);
  assert.ok(berat.opsi.some((o) => o.tipe === 'kargo'), 'barang berat ≥10 kg → kargo');
  assert.ok(reg(berat) > reg(dekat), 'lebih berat → lebih mahal');
});

test('adapter Biteship: permintaan benar, tarif dinormalisasi ke kategori layanan', async () => {
  const { config } = await import('../src/config.js');
  const asli = { ...config.shipping };
  let dikirim;
  shipping.aturFetch(async (url, opsi) => {
    dikirim = { url, opsi, body: JSON.parse(opsi.body) };
    return { ok: true, status: 200, json: async () => ({ success: true, pricing: [
      { courier_name: 'JNE', courier_code: 'jne', courier_service_name: 'Reguler', courier_service_code: 'reg', type: 'reg', service_type: 'standard', shipping_type: 'parcel', duration: '2 - 3 days', price: 18000 },
      { courier_name: 'JNE', courier_code: 'jne', courier_service_name: 'Yes', courier_service_code: 'yes', type: 'yes', service_type: 'overnight', shipping_type: 'parcel', duration: '1 days', price: 32000 },
      { courier_name: 'J&T Express', courier_code: 'jnt', courier_service_name: 'Cargo', courier_service_code: 'jtr', type: 'jtr', service_type: 'standard', shipping_type: 'freight', duration: '3 - 5 days', price: 90000 },
      { courier_name: 'SiCepat', courier_code: 'sicepat', courier_service_name: 'Halu', courier_service_code: 'halu', type: 'halu', service_type: 'standard', shipping_type: 'parcel', duration: '4 days', price: 9000 },
      { courier_name: 'GoSend', courier_code: 'gojek', courier_service_name: 'Same Day', courier_service_code: 'same_day', service_type: 'same_day', shipping_type: 'parcel', duration: '6 hours', price: 25000 }
    ] }) };
  });
  Object.assign(config.shipping, { provider: 'biteship', biteshipKey: 'biteship_test.kunci', originPostalCode: '10110' });
  try {
    const hasil = await shipping.ambilTarif({ kodePosTujuan: '40111', items: [{ nama: 'Kaos', varian: 'M', kategori: 'apparel', harga: 150000, qty: 2, beratGram: 250 }] });
    assert.equal(dikirim.url, 'https://api.biteship.com/v1/rates/couriers');
    assert.equal(dikirim.opsi.headers.authorization, 'biteship_test.kunci');
    assert.equal(dikirim.body.origin_postal_code, 10110);
    assert.equal(dikirim.body.destination_postal_code, 40111);
    assert.equal(dikirim.body.couriers, 'jne,jnt,sicepat,gojek');
    assert.deepEqual(dikirim.body.items[0], { name: 'Kaos', description: 'M', category: 'fashion', value: 150000, quantity: 2, weight: 250 });
    const tipe = Object.fromEntries(hasil.map((o) => [`${o.kurirKode}:${o.layananKode}`, o.tipe]));
    assert.deepEqual(tipe, { 'sicepat:halu': 'hemat', 'jne:reg': 'reguler', 'jne:yes': 'ekspres', 'gojek:same_day': 'ekspres', 'jnt:jtr': 'kargo' });
    assert.equal(hasil.find((o) => o.layananKode === 'reg').estimasi, '2–3 hari');
    assert.equal(hasil.find((o) => o.layananKode === 'same_day').estimasi, '6 jam');

    shipping.aturFetch(async () => ({ ok: false, status: 400, json: async () => ({ success: false, code: 40001 }) }));
    const gagal = await h.klien().req('POST', '/api/store/shipping/rates', { kodePos: '40111', items: [{ varianId: M, qty: 1 }] });
    assert.equal(gagal.status, 502);
    assert.equal(gagal.body.error.code, 'ONGKIR_GAGAL');
  } finally {
    Object.assign(config.shipping, asli);
    shipping.aturFetch((...a) => fetch(...a));
  }
});

let pesanan;
test('checkout: validasi form, stok, pilihan kurir, rincian total + biaya layanan Rp5.000, Midtrans dipanggil benar', async () => {
  const c = h.klien();
  const rates = (await c.req('POST', '/api/store/shipping/rates', { kodePos: '10120', items: [{ varianId: M, qty: 2 }] })).body.data;
  const jne = rates.opsi.find((o) => o.kurirKode === 'jne' && o.layananKode === 'reg');
  const body = (o = {}) => ({ items: [{ varianId: M, qty: 2 }], pembeli: { ...PEMBELI, kodePos: '10120', ...o.pembeli }, pengiriman: { kurirKode: 'jne', layananKode: 'reg', ...o.pengiriman }, ...(o.items ? { items: o.items } : {}) });

  const buruk = await c.req('POST', '/api/store/checkout', body({ pembeli: { nama: 'B', alamat: 'pendek', telepon: '123', email: 'salah', kodePos: '1' } }));
  assert.equal(buruk.status, 400);
  for (const f of ['nama', 'alamat', 'telepon', 'email', 'kodePos']) assert.ok(buruk.body.error.fields[f], `error ${f}`);
  assert.equal((await c.req('POST', '/api/store/checkout', body({ pengiriman: { kurirKode: 'jne', layananKode: 'tidak-ada' } }))).body.error.code, 'PENGIRIMAN_TIDAK_TERSEDIA');
  const habis = await c.req('POST', '/api/store/checkout', body({ items: [{ varianId: L, qty: 1 }] }));
  assert.equal(habis.status, 409);
  assert.equal(habis.body.error.code, 'STOK_HABIS');
  assert.equal((await c.req('POST', '/api/store/checkout', body({ items: [{ varianId: M, qty: 99 }] }))).status, 400);
  assert.equal(await stokVarian(M), 5, 'checkout gagal tidak mengurangi stok');

  // Midtrans gagal → semuanya dibatalkan, stok utuh, tidak ada pesanan
  midtransGagal = true;
  const gagal = await c.req('POST', '/api/store/checkout', body());
  midtransGagal = false;
  assert.equal(gagal.status, 502);
  assert.equal(gagal.body.error.code, 'PEMBAYARAN_GAGAL');
  assert.equal(await stokVarian(M), 5);
  assert.equal((await h.pool.query('select count(*)::int n from pesanan')).rows[0].n, 0);

  diterima.length = 0;
  const r = await c.req('POST', '/api/store/checkout', body());
  assert.equal(r.status, 201, r.text);
  pesanan = r.body.data;
  assert.match(pesanan.kode, /^FRK-\d{6}-[A-Z2-9]{6}$/);
  assert.equal(pesanan.rincian.subtotal, 300000);
  assert.equal(pesanan.rincian.ongkir, jne.harga);
  assert.equal(pesanan.rincian.biayaLayanan, 5000);
  assert.equal(pesanan.rincian.total, 300000 + jne.harga + 5000);
  assert.equal(pesanan.snapToken, `snap-${pesanan.kode}`);
  assert.equal(await stokVarian(M), 3, 'stok dikunci');

  const kiriman = diterima.at(-1);
  assert.equal(kiriman.auth, `Basic ${Buffer.from(`${SERVER_KEY}:`).toString('base64')}`, 'server key dipakai di backend');
  assert.equal(kiriman.body.transaction_details.gross_amount, pesanan.rincian.total);
  assert.deepEqual(kiriman.body.item_details.map((d) => d.id), [`V${M}`, 'ONGKIR', 'BIAYA-LAYANAN']);
  assert.equal(kiriman.body.customer_details.email, 'budi@contoh.id');
  assert.equal(kiriman.body.customer_details.phone, '+6281234567890');
  assert.equal(kiriman.body.callbacks.finish, `http://landing.test/store.html?order=${pesanan.kode}&t=${pesanan.statusToken}`);

  const row = (await h.pool.query('select * from pesanan where kode = $1', [pesanan.kode])).rows[0];
  assert.equal(row.status, 'menunggu_pembayaran');
  assert.equal(row.telepon, '6281234567890');
  assert.equal(row.kurir_nama, 'JNE');
  assert.equal(row.biaya_layanan, 5000);
});

test('harga dari browser tidak dipercaya: field harga/ongkir/total yang dikirim diabaikan', async () => {
  const c = h.klien();
  const r = await c.req('POST', '/api/store/checkout', {
    items: [{ varianId: M, qty: 1, harga: 1 }], pembeli: { ...PEMBELI, kodePos: '10120' }, pengiriman: { kurirKode: 'jne', layananKode: 'reg', harga: 1 }, total: 1, ongkir: 1
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.rincian.subtotal, 150000);
  assert.ok(r.body.data.rincian.total > 150000);
  // batalkan lewat kedaluwarsa agar stok kembali
  await h.pool.query(`update pesanan set kedaluwarsa_pada = now() - interval '1 hour' where kode = $1`, [r.body.data.kode]);
  assert.equal(await pesananLib.bersihkanKedaluwarsa(), 1);
  assert.equal(await stokVarian(M), 3, 'stok kembali setelah pesanan kedaluwarsa dibersihkan');
  assert.equal((await h.pool.query('select status from pesanan where kode = $1', [r.body.data.kode])).rows[0].status, 'kedaluwarsa');
});

test('status pesanan publik: perlu token, tanpa data pribadi, bisa lanjut bayar', async () => {
  const c = h.klien();
  const ok = await c.req('GET', `/api/store/orders/${pesanan.kode}?token=${pesanan.statusToken}`);
  assert.equal(ok.status, 200);
  const d = ok.body.data;
  assert.equal(d.status, 'menunggu_pembayaran');
  assert.equal(d.snapToken, pesanan.snapToken);
  assert.equal(d.items[0].produk, 'Kaos Freakuensi');
  const teks = JSON.stringify(d);
  for (const rahasia of ['Budi', 'Merdeka', '6281234', 'contoh.id', pesanan.statusToken]) assert.equal(teks.includes(rahasia), false, `tidak membocorkan ${rahasia}`);
  assert.equal((await c.req('GET', `/api/store/orders/${pesanan.kode}?token=salah`)).status, 404);
  assert.equal((await c.req('GET', `/api/store/orders/${pesanan.kode}`)).status, 404);
  assert.equal((await c.req('GET', '/api/store/orders/FRK-000000-AAAAAA?token=x')).status, 404);
});

test('webhook Midtrans: signature wajib sah, nominal dicocokkan, settlement idempotent + email bukti sekali', async () => {
  const c = h.klien();
  const total = pesanan.rincian.total;
  const tanpaSig = await c.req('POST', '/api/store/midtrans/notification', { order_id: pesanan.kode, status_code: '200', gross_amount: `${total}.00`, transaction_status: 'settlement' });
  assert.equal(tanpaSig.status, 403);
  const salah = { ...notif(pesanan.kode, total, 'settlement'), signature_key: 'a'.repeat(128) };
  assert.equal((await c.req('POST', '/api/store/midtrans/notification', salah)).status, 403);
  assert.equal((await c.req('POST', '/api/store/midtrans/notification', 'bukan json', { 'Content-Type': 'application/json' })).status, 400);
  assert.equal((await h.pool.query('select status from pesanan where kode = $1', [pesanan.kode])).rows[0].status, 'menunggu_pembayaran');
  assert.ok((await h.pool.query('select count(*)::int n from midtrans_notifikasi where sah = false')).rows[0].n >= 2, 'percobaan palsu tercatat');

  assert.equal((await c.req('POST', '/api/store/midtrans/notification', notif(pesanan.kode, total + 1000, 'settlement'))).status, 400, 'nominal beda ditolak');
  assert.equal((await c.req('POST', '/api/store/midtrans/notification', notif('FRK-000000-ZZZZZZ', 1000, 'settlement'))).status, 404);
  assert.equal((await c.req('POST', '/api/store/midtrans/notification', notif(pesanan.kode, total, 'pending'))).status, 200);
  assert.equal((await h.pool.query('select status from pesanan where kode = $1', [pesanan.kode])).rows[0].status, 'menunggu_pembayaran');

  emails.length = 0;
  assert.equal((await c.req('POST', '/api/store/midtrans/notification', notif(pesanan.kode, total, 'settlement'))).status, 200);
  assert.equal((await c.req('POST', '/api/store/midtrans/notification', notif(pesanan.kode, total, 'settlement'))).status, 200, 'notifikasi ulang aman');
  const row = (await h.pool.query('select status, dibayar_pada, metode_bayar, email_terkirim_pada from pesanan where kode = $1', [pesanan.kode])).rows[0];
  assert.equal(row.status, 'dibayar');
  assert.ok(row.dibayar_pada && row.email_terkirim_pada);
  assert.equal(row.metode_bayar, 'bank_transfer');
  assert.equal(emails.length, 1, 'bukti pembelian hanya sekali');
  const m = emails[0];
  assert.equal(m.to, 'budi@contoh.id');
  assert.match(m.subject, new RegExp(pesanan.kode));
  assert.match(m.text, /Biaya layanan aplikasi: Rp5\.000/);
  assert.match(m.text, new RegExp(`TOTAL: Rp${total.toLocaleString('id-ID').replace(/\./g, '\\.')}`));
  assert.match(m.text, /Kaos Freakuensi \(M\) × 2/);
  assert.equal(await stokVarian(M), 3);

  // status publik kini "dibayar" dan tidak menawarkan pembayaran ulang
  const st = (await c.req('GET', `/api/store/orders/${pesanan.kode}?token=${pesanan.statusToken}`)).body.data;
  assert.equal(st.status, 'dibayar');
  assert.equal(st.snapToken, null);
});

test('expire/cancel mengembalikan stok sekali; pembayaran terlambat mengambil stok lagi', async () => {
  const c = h.klien();
  const buat = async () => (await c.req('POST', '/api/store/checkout', { items: [{ varianId: M, qty: 1 }], pembeli: { ...PEMBELI, kodePos: '10120' }, pengiriman: { kurirKode: 'jne', layananKode: 'reg' } })).body.data;
  const a = await buat();
  assert.equal(await stokVarian(M), 2);
  assert.equal((await c.req('POST', '/api/store/midtrans/notification', notif(a.kode, a.rincian.total, 'expire'))).status, 200);
  assert.equal(await stokVarian(M), 3);
  await c.req('POST', '/api/store/midtrans/notification', notif(a.kode, a.rincian.total, 'expire'));
  assert.equal(await stokVarian(M), 3, 'tidak dikembalikan dua kali');
  assert.equal((await h.pool.query('select status from pesanan where kode = $1', [a.kode])).rows[0].status, 'kedaluwarsa');

  emails.length = 0;
  await c.req('POST', '/api/store/midtrans/notification', notif(a.kode, a.rincian.total, 'settlement'));
  assert.equal((await h.pool.query('select status from pesanan where kode = $1', [a.kode])).rows[0].status, 'dibayar', 'uang masuk → pesanan dihidupkan lagi');
  assert.equal(await stokVarian(M), 2);
  assert.equal(emails.length, 1);

  const b = await buat();
  await c.req('POST', '/api/store/midtrans/notification', notif(b.kode, b.rincian.total, 'cancel'));
  assert.equal((await h.pool.query('select status from pesanan where kode = $1', [b.kode])).rows[0].status, 'batal');
});

test('admin pesanan: daftar, detail (tanpa token), alur status, resi wajib saat dikirim', async () => {
  assert.equal((await h.klien().req('GET', '/api/admin/pesanan')).status, 401);
  const c = h.klien();
  await c.login();
  const daftar = (await c.req('GET', '/api/admin/pesanan?status=dibayar')).body.data;
  assert.ok(daftar.length >= 2);
  assert.ok(daftar.every((x) => x.status === 'dibayar' && x.statusNama));
  assert.equal((await c.req('GET', '/api/admin/pesanan?status=ngawur')).status, 400);

  const p = (await h.pool.query('select id from pesanan where kode = $1', [pesanan.kode])).rows[0];
  const det = (await c.req('GET', `/api/admin/pesanan/${p.id}`)).body.data;
  assert.equal(det.nama, 'Budi Santoso');
  assert.equal(det.items.length, 1);
  assert.equal(det.status_token, undefined);
  assert.equal(det.snap_token, undefined);

  assert.equal((await c.req('PATCH', `/api/admin/pesanan/${p.id}`, { status: 'selesai' })).status, 409, 'dibayar tidak langsung selesai');
  assert.equal((await c.req('PATCH', `/api/admin/pesanan/${p.id}`, { status: 'dikirim' })).status, 400, 'resi wajib');
  assert.equal((await c.req('PATCH', `/api/admin/pesanan/${p.id}`, { status: 'diproses' })).status, 200);
  assert.equal((await c.req('PATCH', `/api/admin/pesanan/${p.id}`, { status: 'dikirim', resi: 'JNE1234567890' })).status, 200);
  assert.equal((await c.req('PATCH', `/api/admin/pesanan/${p.id}`, { status: 'selesai' })).status, 200);
  assert.equal((await c.req('PATCH', `/api/admin/pesanan/${p.id}`, { status: 'batal' })).status, 409);
  const st = (await h.klien().req('GET', `/api/store/orders/${pesanan.kode}?token=${pesanan.statusToken}`)).body.data;
  assert.equal(st.status, 'selesai');
  assert.equal(st.pengiriman.resi, 'JNE1234567890');
});

test('ubah produk: varian diperbarui tanpa kehilangan riwayat pesanan; hapus produk membersihkan gambar', async () => {
  const c = h.klien();
  await c.login();
  const lama = (await c.req('GET', '/api/admin/produk')).body.data.find((x) => x.id === kaos.id);
  assert.equal(lama.varian.length, 2);
  const ubah = new FormData();
  ubah.append('nama', 'Kaos Freakuensi v2'); ubah.append('kategori', 'apparel'); ubah.append('subkategori', 'Kaos'); ubah.append('published', 'true');
  ubah.append('varian', JSON.stringify([{ id: M, nama: 'M', harga: 160000, stok: 9, beratGram: 250 }]));
  ubah.append('hapus_gambar', JSON.stringify([lama.gambar[0].id]));
  const r = await c.req('PUT', `/api/admin/produk/${kaos.id}`, ubah);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.data.varian.length, 1, 'varian L dihapus');
  assert.equal(r.body.data.varian[0].harga, 160000);
  assert.equal(r.body.data.gambar.length, 1);
  assert.equal((await h.pool.query(`select count(*)::int n from media where owner = 'produk' and owner_id = $1`, [kaos.id])).rows[0].n, 2, 'satu gambar (penuh+mini) tersisa');
  const item = (await h.pool.query('select produk_nama, harga from pesanan_item order by id limit 1')).rows[0];
  assert.equal(item.produk_nama, 'Kaos Freakuensi', 'riwayat pesanan memakai nama & harga saat dibeli');
  assert.equal(item.harga, 150000);

  assert.equal((await c.req('DELETE', `/api/admin/produk/${kaos.id}`)).body.data.dihapus, true);
  assert.equal((await h.pool.query(`select count(*)::int n from media where owner = 'produk' and owner_id = $1`, [kaos.id])).rows[0].n, 0);
  assert.ok((await h.pool.query('select count(*)::int n from pesanan_item where varian_id is null')).rows[0].n >= 1, 'item pesanan tetap ada');
});

test('toko kembali kosong setelah semua produk dihapus', async () => {
  const c = h.klien();
  await c.login();
  for (const p of (await c.req('GET', '/api/admin/produk')).body.data) await c.req('DELETE', `/api/admin/produk/${p.id}`);
  assert.deepEqual((await c.req('GET', '/api/store/products')).body.data, []);
  assert.equal((await c.req('GET', '/api/store/config')).body.data.adaProduk, false);
  assert.equal((await c.req('GET', '/api/public/karya')).body.toko.jumlah, 0);
});
