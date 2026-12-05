/**
 * Email bukti pembelian (nodemailer). Tanpa SMTP_HOST, email tidak dikirim (dicatat di log server)
 * — pembeli tetap mendapat bukti dari Midtrans bila email dasbornya aktif.
 */
import nodemailer from 'nodemailer';
import { config } from '../config.js';

let transport = null;
export const aturTransport = (t) => { transport = t; }; // untuk pengujian

function ambilTransport() {
  if (transport) return transport;
  if (!config.smtp.host) return null;
  transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined
  });
  return transport;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const rupiah = (n) => 'Rp' + Number(n).toLocaleString('id-ID');

export async function kirimBukti(p, items) {
  const t = ambilTransport();
  if (!t) {
    console.warn(`[mail] SMTP belum diatur; bukti pembelian ${p.kode} tidak dikirim ke ${p.email}`);
    return false;
  }
  const baris = items.map((i) => `${i.produk_nama} (${i.varian_nama}) × ${i.qty} — ${rupiah(i.harga * i.qty)}`);
  const teks = [
    `Halo ${p.nama},`, '', `Pembayaran pesananmu di Store Freakuensi sudah kami terima. Terima kasih!`, '',
    `Kode pesanan: ${p.kode}`, '', ...baris, '',
    `Subtotal: ${rupiah(p.subtotal)}`,
    `Ongkir (${p.kurir_nama} ${p.layanan_nama}${p.estimasi ? `, ${p.estimasi}` : ''}): ${rupiah(p.ongkir)}`,
    `Biaya layanan aplikasi: ${rupiah(p.biaya_layanan)}`,
    `TOTAL: ${rupiah(p.total)}`, '',
    `Dikirim ke: ${p.nama}, ${p.alamat}, ${p.kode_pos}`, `WhatsApp: ${p.telepon}`, '',
    'Simpan email ini sebagai bukti pembelian. Nomor resi akan kami kabarkan setelah barang dikirim.'
  ].join('\n');
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#12191f">
<h2 style="margin:0 0 8px">Bukti pembelian — Store Freakuensi</h2>
<p>Halo ${esc(p.nama)}, pembayaranmu sudah kami terima. Terima kasih!</p>
<p><b>Kode pesanan:</b> ${esc(p.kode)}</p>
<table style="width:100%;border-collapse:collapse">
${items.map((i) => `<tr><td style="padding:6px 0;border-bottom:1px solid #ddd">${esc(i.produk_nama)} <small>(${esc(i.varian_nama)})</small> × ${i.qty}</td><td style="text-align:right;border-bottom:1px solid #ddd">${rupiah(i.harga * i.qty)}</td></tr>`).join('')}
<tr><td style="padding-top:10px">Subtotal</td><td style="text-align:right;padding-top:10px">${rupiah(p.subtotal)}</td></tr>
<tr><td>Ongkir (${esc(p.kurir_nama)} ${esc(p.layanan_nama)}${p.estimasi ? ', ' + esc(p.estimasi) : ''})</td><td style="text-align:right">${rupiah(p.ongkir)}</td></tr>
<tr><td>Biaya layanan aplikasi</td><td style="text-align:right">${rupiah(p.biaya_layanan)}</td></tr>
<tr><td style="padding-top:8px"><b>Total</b></td><td style="text-align:right;padding-top:8px"><b>${rupiah(p.total)}</b></td></tr>
</table>
<p><b>Dikirim ke:</b><br>${esc(p.nama)}<br>${esc(p.alamat)}<br>${esc(p.kode_pos)}<br>WhatsApp ${esc(p.telepon)}</p>
<p style="color:#555">Simpan email ini sebagai bukti pembelian. Nomor resi akan kami kabarkan setelah barang dikirim.</p></div>`;
  await t.sendMail({
    from: config.smtp.from || config.smtp.user || 'store@localhost',
    to: p.email,
    subject: `Bukti pembelian ${p.kode} — Store Freakuensi`,
    text: teks,
    html
  });
  return true;
}
