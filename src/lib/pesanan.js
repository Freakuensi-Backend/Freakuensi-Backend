import crypto from 'node:crypto';
import { pool } from '../db.js';
import { kirimBukti } from './mail.js';
import { petakanStatus } from './midtrans.js';

export const LABEL_STATUS = {
  menunggu_pembayaran: 'Menunggu pembayaran',
  dibayar: 'Sudah dibayar',
  diproses: 'Sedang diproses',
  dikirim: 'Dikirim',
  selesai: 'Selesai',
  batal: 'Dibatalkan',
  kedaluwarsa: 'Kedaluwarsa'
};

const ABJAD = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // tanpa huruf/angka yang mudah tertukar

export function kodePesanan() {
  const d = new Date();
  const tgl = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const acak = [...crypto.randomBytes(6)].map((b) => ABJAD[b % ABJAD.length]).join('');
  return `FRK-${tgl}-${acak}`;
}

export const tokenStatus = () => crypto.randomBytes(24).toString('base64url');

export function samaToken(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export async function kembalikanStok(client, pesananId) {
  await client.query(
    `update produk_varian v set stok = v.stok + i.qty
       from pesanan_item i where i.pesanan_id = $1 and i.varian_id = v.id`,
    [pesananId]
  );
}

/**
 * Terapkan notifikasi Midtrans ke pesanan (idempotent). Mengembalikan { diterapkan, status }.
 * Email bukti pembelian dikirim sekali saat pesanan menjadi "dibayar".
 */
export async function terapkanNotifikasi(n) {
  const baru = petakanStatus(n);
  if (!baru) return { diterapkan: false, status: null };

  const client = await pool.connect();
  let pesanan, kirimEmail = false, items = [];
  try {
    await client.query('begin');
    pesanan = (await client.query('select * from pesanan where kode = $1 for update', [n.order_id])).rows[0];
    if (!pesanan) { await client.query('rollback'); return { diterapkan: false, status: 'tidak_ada' }; }

    const nominal = Math.round(Number.parseFloat(n.gross_amount));
    if (nominal !== pesanan.total) { await client.query('rollback'); return { diterapkan: false, status: 'nominal_beda' }; }

    const sekarang = pesanan.status;
    if (baru === 'dibayar' && ['menunggu_pembayaran', 'batal', 'kedaluwarsa'].includes(sekarang)) {
      if (sekarang !== 'menunggu_pembayaran') {
        // pembayaran masuk setelah stok dilepas: ambil lagi stok sebisanya
        await client.query(
          `update produk_varian v set stok = greatest(v.stok - i.qty, 0)
             from pesanan_item i where i.pesanan_id = $1 and i.varian_id = v.id`, [pesanan.id]);
      }
      await client.query(
        `update pesanan set status = 'dibayar', dibayar_pada = now(), metode_bayar = $2, diperbarui_pada = now() where id = $1`,
        [pesanan.id, String(n.payment_type || '').slice(0, 40) || null]
      );
      kirimEmail = !pesanan.email_terkirim_pada;
      pesanan.status = 'dibayar';
    } else if ((baru === 'batal' || baru === 'kedaluwarsa') && sekarang === 'menunggu_pembayaran') {
      await kembalikanStok(client, pesanan.id);
      await client.query('update pesanan set status = $2, diperbarui_pada = now() where id = $1', [pesanan.id, baru]);
      pesanan.status = baru;
    } // status lain: abaikan (idempotent / sudah diproses admin)
    items = (await client.query('select * from pesanan_item where pesanan_id = $1 order by id', [pesanan.id])).rows;
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (kirimEmail) {
    try {
      const terkirim = await kirimBukti(pesanan, items);
      if (terkirim) await pool.query('update pesanan set email_terkirim_pada = now() where id = $1', [pesanan.id]);
    } catch (err) {
      console.error(`[mail] gagal mengirim bukti ${pesanan.kode}:`, err.message);
    }
  }
  return { diterapkan: true, status: pesanan.status };
}

/** Pesanan yang tidak dibayar sampai lewat batas: tandai kedaluwarsa dan kembalikan stok */
export async function bersihkanKedaluwarsa() {
  const { rows } = await pool.query(
    `select id from pesanan where status = 'menunggu_pembayaran' and kedaluwarsa_pada < now() - interval '15 minutes' limit 100`
  );
  for (const { id } of rows) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const p = (await client.query(`select id, status from pesanan where id = $1 for update`, [id])).rows[0];
      if (p?.status === 'menunggu_pembayaran') {
        await kembalikanStok(client, id);
        await client.query(`update pesanan set status = 'kedaluwarsa', diperbarui_pada = now() where id = $1`, [id]);
      }
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => {});
      console.error('Gagal membersihkan pesanan kedaluwarsa:', err.message);
    } finally {
      client.release();
    }
  }
  return rows.length;
}
