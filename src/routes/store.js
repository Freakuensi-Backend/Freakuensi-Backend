import crypto from 'node:crypto';
import { Router } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { pool, query } from '../db.js';
import { ApiError, bungkus, ok, penangananError } from '../lib/respons.js';
import { ambilTarif, modeTarif, NAMA_TIPE } from '../lib/shipping.js';
import { buatTransaksi, siap as midtransSiap, signatureSah, snapBase, urlSnapJs } from '../lib/midtrans.js';
import { kodePesanan, LABEL_STATUS, samaToken, terapkanNotifikasi, tokenStatus } from '../lib/pesanan.js';
import { penggunaDariRequest } from '../lib/akun.js';

/**
 * API Store untuk landing. Format respons seragam { ok, data }.
 * Harga, berat, dan total SELALU dihitung ulang di server dari database; angka dari browser tidak dipercaya.
 */
const router = Router();
export const KATEGORI = {
  apparel: 'Apparel (kaos, celana, dll)',
  kopi: 'Kopi (beans)',
  kaset: 'Kaset (cassette)',
  vinyl: 'Vinyl records'
};

// Webhook Midtrans: tanpa CORS dan tanpa cache (dipanggil server-ke-server)
router.post('/midtrans/notification', bungkus(async (req, res) => {
  const n = req.body;
  const sah = signatureSah(n);
  await query('insert into midtrans_notifikasi (order_id, sah, payload) values ($1, $2, $3)', [
    typeof n?.order_id === 'string' ? n.order_id.slice(0, 80) : null,
    sah,
    JSON.stringify({ transaction_status: n?.transaction_status, status_code: n?.status_code, gross_amount: n?.gross_amount, payment_type: n?.payment_type, fraud_status: n?.fraud_status })
  ]);
  if (!sah) throw new ApiError(403, 'SIGNATURE_TIDAK_SAH', 'Signature tidak sah');
  const hasil = await terapkanNotifikasi(n);
  if (hasil.status === 'tidak_ada') throw new ApiError(404, 'PESANAN_TIDAK_ADA', 'Pesanan tidak ditemukan');
  if (hasil.status === 'nominal_beda') throw new ApiError(400, 'NOMINAL_TIDAK_COCOK', 'Nominal tidak cocok dengan pesanan');
  ok(res, { diproses: true });
}));

const corsOrigin = '*';
router.use(cors({ origin: corsOrigin, methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization'], maxAge: 600 }));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const batas = (windowMs, limit, pesan) => rateLimit({
  windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, error: { code: 'TERLALU_BANYAK', message: pesan } })
});
router.use(batas(60_000, 120, 'Terlalu banyak permintaan, coba lagi sebentar'));

/* ---------- Katalog ---------- */
router.get('/config', bungkus(async (req, res) => {
  const { rows } = await query(`select count(*)::int as n from produk p where p.published and exists (select 1 from produk_varian v where v.produk_id = p.id)`);
  ok(res, {
    adaProduk: rows[0].n > 0,
    biayaLayanan: config.appFee,
    kategori: KATEGORI,
    pembayaran: { siap: midtransSiap(), clientKey: midtransSiap() ? config.midtrans.clientKey : null, snapJsUrl: urlSnapJs(), produksi: config.midtrans.production, snapBase: snapBase() },
    ongkir: { mode: modeTarif(), catatan: modeTarif() === 'perkiraan' ? 'Tarif perkiraan (mode uji). Sambungkan Biteship untuk tarif asli.' : null },
    namaTipe: NAMA_TIPE
  });
}));

router.get('/products', bungkus(async (req, res) => {
  const p = (await query(
    `select id, slug, nama, kategori, subkategori, artis_merek, deskripsi from produk
      where published and exists (select 1 from produk_varian v where v.produk_id = produk.id)
      order by urutan, id`
  )).rows;
  if (!p.length) return ok(res, [], { total: 0 });
  const ids = p.map((x) => x.id);
  const [v, m] = await Promise.all([
    query('select id, produk_id, nama, harga, stok, berat_gram from produk_varian where produk_id = any($1) order by urutan, id', [ids]),
    query(`select id, owner_id, varian, urutan from media where owner = 'produk' and owner_id = any($1) order by urutan, dibuat_pada`, [ids])
  ]);
  ok(res, p.map((x) => {
    const varian = v.rows.filter((y) => y.produk_id === x.id).map((y) => ({ id: Number(y.id), nama: y.nama, harga: y.harga, stok: y.stok, beratGram: y.berat_gram }));
    const gambar = [];
    for (const row of m.rows.filter((y) => y.owner_id === x.id && y.varian === 'penuh')) {
      const mini = m.rows.find((y) => y.owner_id === x.id && y.varian === 'mini' && y.urutan === row.urutan);
      gambar.push({ penuh: `/api/public/media/${row.id}`, mini: `/api/public/media/${mini ? mini.id : row.id}` });
    }
    return {
      id: Number(x.id), slug: x.slug, nama: x.nama, kategori: x.kategori, kategoriNama: KATEGORI[x.kategori],
      subkategori: x.subkategori, artisMerek: x.artis_merek, deskripsi: x.deskripsi,
      hargaMulai: Math.min(...varian.map((y) => y.harga)), stokTotal: varian.reduce((a, y) => a + y.stok, 0),
      varian, gambar
    };
  }), { total: p.length });
}));

/* ---------- Validasi & perhitungan ---------- */
const gagalValidasi = (fields) => new ApiError(400, 'VALIDASI', 'Data tidak valid', fields);

function validasiItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 10) throw gagalValidasi({ items: 'Pilih 1–10 barang' });
  const gabung = new Map();
  for (const it of items) {
    const id = it?.varianId, qty = it?.qty;
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(qty) || qty < 1 || qty > 20) {
      throw gagalValidasi({ items: 'Barang atau jumlah tidak valid (jumlah 1–20)' });
    }
    gabung.set(id, (gabung.get(id) || 0) + qty);
  }
  return [...gabung].map(([varianId, qty]) => ({ varianId, qty }));
}

async function muatItems(items, db = { query }) {
  const { rows } = await db.query(
    `select v.id, v.nama as varian, v.harga, v.stok, v.berat_gram, p.nama, p.kategori
       from produk_varian v join produk p on p.id = v.produk_id
      where v.id = any($1) and p.published`,
    [items.map((i) => i.varianId)]
  );
  return items.map((i) => {
    const r = rows.find((x) => Number(x.id) === i.varianId);
    if (!r) throw new ApiError(404, 'BARANG_TIDAK_ADA', 'Salah satu barang sudah tidak tersedia');
    return { varianId: i.varianId, qty: i.qty, nama: r.nama, varian: r.varian, kategori: r.kategori, harga: r.harga, stok: r.stok, beratGram: r.berat_gram };
  });
}

const hitung = (rinci) => ({
  subtotal: rinci.reduce((a, i) => a + i.harga * i.qty, 0),
  berat: rinci.reduce((a, i) => a + i.beratGram * i.qty, 0)
});

const POS = /^\d{5}$/;

function tarifError(err) {
  if (err instanceof ApiError) return err;
  console.error('[ongkir]', err.message);
  return new ApiError(502, 'ONGKIR_GAGAL', 'Ongkir belum bisa dihitung saat ini. Coba lagi sebentar.');
}

router.post('/shipping/rates', batas(60_000, 30, 'Terlalu banyak cek ongkir, coba lagi sebentar'), bungkus(async (req, res) => {
  const items = validasiItems(req.body?.items);
  const kodePos = typeof req.body?.kodePos === 'string' ? req.body.kodePos.trim() : '';
  if (!POS.test(kodePos)) throw gagalValidasi({ kodePos: 'Kode pos harus 5 digit' });
  const rinci = await muatItems(items);
  const { subtotal, berat } = hitung(rinci);
  let opsi;
  try { opsi = await ambilTarif({ kodePosTujuan: kodePos, items: rinci }); } catch (e) { throw tarifError(e); }
  ok(res, { mode: modeTarif(), beratGram: berat, subtotal, opsi: opsi.map((o) => ({ ...o, tipeNama: NAMA_TIPE[o.tipe] })) });
}));

/** nomor WhatsApp → format 62xxxxxxxxxx */
export function normalisasiTelepon(v) {
  if (typeof v !== 'string') return null;
  let d = v.replace(/[\s().-]/g, '');
  if (!/^\+?\d{8,16}$/.test(d)) return null;
  d = d.replace(/^\+/, '');
  if (d.startsWith('0')) d = `62${d.slice(1)}`;
  else if (d.startsWith('8')) d = `62${d}`;
  return /^62\d{8,13}$/.test(d) ? d : null;
}

function validasiPembeli(p) {
  const f = {};
  const nama = typeof p?.nama === 'string' ? p.nama.trim() : '';
  const alamat = typeof p?.alamat === 'string' ? p.alamat.trim() : '';
  const kodePos = typeof p?.kodePos === 'string' ? p.kodePos.trim() : '';
  const email = typeof p?.email === 'string' ? p.email.trim().toLowerCase() : '';
  const catatan = typeof p?.catatan === 'string' ? p.catatan.trim() : '';
  const telepon = normalisasiTelepon(p?.telepon);
  if (nama.length < 2 || nama.length > 100) f.nama = 'Nama penerima 2–100 karakter';
  if (alamat.length < 10 || alamat.length > 400) f.alamat = 'Isi alamat lengkap (jalan, nomor, kelurahan, kecamatan, kota) 10–400 karakter';
  if (!POS.test(kodePos)) f.kodePos = 'Kode pos harus 5 digit';
  if (!telepon) f.telepon = 'Nomor WhatsApp tidak valid, mis. 081234567890';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) f.email = 'Email tidak valid';
  if (catatan.length > 200) f.catatan = 'Catatan maksimal 200 karakter';
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(nama + alamat + catatan)) f.alamat = 'Mengandung karakter tidak valid';
  if (Object.keys(f).length) throw gagalValidasi(f);
  return { nama, alamat, kodePos, telepon, email, catatan };
}

/* ---------- Checkout ---------- */
router.post('/checkout', batas(10 * 60_000, 12, 'Terlalu banyak percobaan checkout, coba lagi nanti'), bungkus(async (req, res) => {
  if (!midtransSiap()) throw new ApiError(503, 'PEMBAYARAN_BELUM_SIAP', 'Pembayaran belum aktif. Coba lagi nanti.');
  const items = validasiItems(req.body?.items);
  const pembeli = validasiPembeli(req.body?.pembeli);
  const kurirKode = String(req.body?.pengiriman?.kurirKode || '');
  const layananKode = String(req.body?.pengiriman?.layananKode || '');
  if (!kurirKode || !layananKode) throw gagalValidasi({ pengiriman: 'Pilih kurir dan layanan pengiriman' });

  const client = await pool.connect();
  try {
    await client.query('begin');
    const rinci = await muatItems(items, client);
    const { subtotal, berat } = hitung(rinci);

    // Ongkir dihitung ulang di server dan dicocokkan dengan pilihan pelanggan
    let opsi;
    try { opsi = await ambilTarif({ kodePosTujuan: pembeli.kodePos, items: rinci }); } catch (e) { throw tarifError(e); }
    const pilih = opsi.find((o) => o.kurirKode === kurirKode && o.layananKode === layananKode);
    if (!pilih) throw new ApiError(400, 'PENGIRIMAN_TIDAK_TERSEDIA', 'Layanan pengiriman yang dipilih tidak tersedia untuk tujuan ini');

    const biayaLayanan = config.appFee;
    const total = subtotal + pilih.harga + biayaLayanan;

    // Kunci stok: dikurangi secara atomik; gagal bila stok tidak cukup
    for (const i of rinci) {
      const r = await client.query(
        `update produk_varian v set stok = v.stok - $2
           from produk p where v.id = $1 and p.id = v.produk_id and p.published and v.stok >= $2 returning v.id`,
        [i.varianId, i.qty]
      );
      if (!r.rowCount) throw new ApiError(409, 'STOK_HABIS', `Stok "${i.nama} (${i.varian})" tidak cukup`);
    }

    const kode = kodePesanan();
    const statusToken = tokenStatus();
    const { rows } = await client.query(
      `insert into pesanan (kode, nama, alamat, kode_pos, telepon, email, catatan,
          kurir_kode, kurir_nama, layanan_kode, layanan_nama, layanan_tipe, estimasi,
          subtotal, ongkir, biaya_layanan, total, berat_total_gram, status_token, kedaluwarsa_pada)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, now() + interval '24 hours')
       returning id, kedaluwarsa_pada`,
      [kode, pembeli.nama, pembeli.alamat, pembeli.kodePos, pembeli.telepon, pembeli.email, pembeli.catatan,
        pilih.kurirKode, pilih.kurirNama, pilih.layananKode, pilih.layananNama, pilih.tipe, pilih.estimasi,
        subtotal, pilih.harga, biayaLayanan, total, berat, statusToken]
    );
    const pesananId = rows[0].id;
    // Bila pembeli sedang login, pesanan terhubung ke akunnya (dilihat di menu Akun)
    const pengguna = await penggunaDariRequest(req).catch(() => null);
    if (pengguna) await client.query('update pesanan set pengguna_id = $2 where id = $1', [pesananId, pengguna.id]);
    for (const i of rinci) {
      await client.query(
        `insert into pesanan_item (pesanan_id, varian_id, produk_nama, varian_nama, harga, qty, berat_gram) values ($1,$2,$3,$4,$5,$6,$7)`,
        [pesananId, i.varianId, i.nama, i.varian, i.harga, i.qty, i.beratGram]
      );
    }

    const itemDetails = [
      ...rinci.map((i) => ({ id: `V${i.varianId}`, price: i.harga, quantity: i.qty, name: `${i.nama} - ${i.varian}`.slice(0, 50) })),
      { id: 'ONGKIR', price: pilih.harga, quantity: 1, name: `Ongkir ${pilih.kurirNama} ${pilih.layananNama}`.slice(0, 50) },
      { id: 'BIAYA-LAYANAN', price: biayaLayanan, quantity: 1, name: 'Biaya layanan aplikasi' }
    ];
    const jumlah = itemDetails.reduce((a, d) => a + d.price * d.quantity, 0);
    if (jumlah !== total) throw new Error('Rincian tidak sama dengan total'); // pengaman internal

    let trx;
    try {
      trx = await buatTransaksi({
        transaction_details: { order_id: kode, gross_amount: total },
        item_details: itemDetails,
        customer_details: {
          first_name: pembeli.nama.slice(0, 100), email: pembeli.email, phone: `+${pembeli.telepon}`,
          shipping_address: { first_name: pembeli.nama.slice(0, 100), address: pembeli.alamat.slice(0, 200), postal_code: pembeli.kodePos, phone: `+${pembeli.telepon}`, country_code: 'IDN' }
        },
        expiry: { unit: 'hours', duration: 24 },
        ...(config.storePublicUrl ? { callbacks: { finish: `${config.storePublicUrl}/store.html?order=${kode}&t=${statusToken}` } } : {})
      });
    } catch (e) {
      console.error('[midtrans]', e.message);
      throw new ApiError(502, 'PEMBAYARAN_GAGAL', 'Pembayaran belum bisa dimulai. Coba lagi sebentar.');
    }
    await client.query('update pesanan set snap_token = $2, snap_redirect_url = $3 where id = $1', [pesananId, trx.token, trx.redirectUrl || null]);
    await client.query('commit');

    ok(res, {
      kode, statusToken, snapToken: trx.token, redirectUrl: trx.redirectUrl || null,
      rincian: { subtotal, ongkir: pilih.harga, biayaLayanan, total },
      pengiriman: { kurir: pilih.kurirNama, layanan: pilih.layananNama, tipe: pilih.tipe, estimasi: pilih.estimasi }
    }, null, 201);
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

/* ---------- Status pesanan (tanpa data pribadi) ---------- */
router.get('/orders/:kode', bungkus(async (req, res) => {
  if (!/^FRK-\d{6}-[A-Z0-9]{6}$/.test(req.params.kode)) throw new ApiError(404, 'PESANAN_TIDAK_ADA', 'Pesanan tidak ditemukan');
  const { rows } = await query('select * from pesanan where kode = $1', [req.params.kode]);
  const p = rows[0];
  if (!p || !samaToken(p.status_token, req.query.token)) throw new ApiError(404, 'PESANAN_TIDAK_ADA', 'Pesanan tidak ditemukan');
  const items = (await query('select produk_nama, varian_nama, harga, qty from pesanan_item where pesanan_id = $1 order by id', [p.id])).rows;
  const bisaLanjut = p.status === 'menunggu_pembayaran' && new Date(p.kedaluwarsa_pada) > new Date();
  ok(res, {
    kode: p.kode, status: p.status, statusNama: LABEL_STATUS[p.status],
    items: items.map((i) => ({ produk: i.produk_nama, varian: i.varian_nama, harga: i.harga, qty: i.qty })),
    rincian: { subtotal: p.subtotal, ongkir: p.ongkir, biayaLayanan: p.biaya_layanan, total: p.total },
    pengiriman: { kurir: p.kurir_nama, layanan: p.layanan_nama, estimasi: p.estimasi, resi: p.resi || null },
    dibuatPada: p.dibuat_pada, kedaluwarsaPada: p.kedaluwarsa_pada,
    snapToken: bisaLanjut ? p.snap_token : null
  });
}));

router.use((req, res) => { throw new ApiError(404, 'TIDAK_DITEMUKAN', 'Endpoint tidak ditemukan'); });
router.use(penangananError);

export default router;
