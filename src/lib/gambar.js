/**
 * Pemrosesan gambar unggahan (art work, produk).
 * Gambar dibaca ulang dengan sharp lalu dikodekan ke WebP: memastikan isinya benar-benar gambar,
 * membuang metadata (EXIF/GPS), dan menghasilkan dua ukuran (penuh & mini).
 */
import sharp from 'sharp';

export class GambarError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
    this.code = 'GAMBAR_TIDAK_VALID';
  }
}

const FORMAT_BOLEH = new Set(['jpeg', 'png', 'webp']);
const SISI_PENUH = 1800;
const SISI_MINI = 480;

export async function prosesGambar(buffer) {
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: 60_000_000 }).metadata();
  } catch {
    throw new GambarError('Berkas bukan gambar yang valid (gunakan JPG, PNG, atau WebP)');
  }
  if (!FORMAT_BOLEH.has(meta.format)) throw new GambarError('Format gambar harus JPG, PNG, atau WebP');
  if (!meta.width || !meta.height || meta.width < 16 || meta.height < 16) throw new GambarError('Ukuran gambar terlalu kecil');
  if (meta.pages && meta.pages > 1) throw new GambarError('Gambar beranimasi tidak didukung');

  const buat = async (sisi, kualitas) => {
    const { data, info } = await sharp(buffer, { limitInputPixels: 60_000_000 })
      .rotate() // putar sesuai EXIF, lalu metadata dibuang
      .resize({ width: sisi, height: sisi, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: kualitas })
      .toBuffer({ resolveWithObject: true });
    return { data, mime: 'image/webp', lebar: info.width, tinggi: info.height, ukuran: data.length };
  };
  return { penuh: await buat(SISI_PENUH, 85), mini: await buat(SISI_MINI, 78) };
}

// Sampul buku: satu ukuran, rasio 3:4.2 dipertahankan (tidak dipotong)
export async function prosesSampul(buffer) {
  try {
    return await sharp(buffer, { limitInputPixels: 60_000_000 })
      .rotate()
      .resize({ width: 800, height: 1120, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new GambarError('Sampul bukan gambar yang valid (gunakan JPG, PNG, atau WebP)');
  }
}
