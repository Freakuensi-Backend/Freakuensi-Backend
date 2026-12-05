/**
 * Pemeriksaan & pembacaan metadata EPUB.
 * Tujuan utama: memastikan berkas yang diunggah BENAR-BENAR EPUB (bukan sekadar berekstensi .epub),
 * aman dari zip-bomb, lalu mengambil metadata, sampul, dan jumlah kata.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';
import { XMLParser } from 'fast-xml-parser';

export class EpubError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
    this.code = 'EPUB_TIDAK_VALID';
  }
}

const MB = 1024 * 1024;
export const BATAS_BAWAAN = {
  entri: 3000,            // jumlah berkas di dalam EPUB
  totalByte: 400 * MB,    // total ukuran setelah dibuka
  satuBerkasByte: 60 * MB,
  xmlByte: 2 * MB,        // container.xml / OPF
  bacaTeksByte: 5 * MB,   // satu bab saat menghitung kata
  totalTeksByte: 60 * MB, // semua bab untuk hitung kata
  coverByte: 12 * MB
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  processEntities: false, // jangan memproses entitas DOCTYPE (cegah entity expansion); entitas dasar didekode manual
  trimValues: true
});

function dekode(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}
const teksDari = (x) => {
  if (x == null) return '';
  if (Array.isArray(x)) return teksDari(x[0]);
  if (typeof x === 'object') return teksDari(x['#text']);
  return dekode(String(x)).trim();
};
const daftarDari = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);

function bukaZip(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true, autoClose: false }, (err, zip) => {
      if (err) return reject(new EpubError('Berkas bukan arsip EPUB/ZIP yang valid'));
      resolve(zip);
    });
  });
}

function petaEntri(zip, batas) {
  return new Promise((resolve, reject) => {
    const peta = new Map();
    let total = 0;
    zip.on('error', () => reject(new EpubError('Arsip EPUB rusak')));
    zip.on('end', () => resolve(peta));
    zip.on('entry', (e) => {
      if (peta.size >= batas.entri) return reject(new EpubError('EPUB berisi terlalu banyak berkas'));
      if (!e.fileName.endsWith('/')) {
        if (e.uncompressedSize > batas.satuBerkasByte) return reject(new EpubError('Ada berkas di dalam EPUB yang terlalu besar'));
        total += e.uncompressedSize;
        if (total > batas.totalByte) return reject(new EpubError('Isi EPUB setelah dibuka terlalu besar'));
        peta.set(e.fileName, e);
      }
      zip.readEntry();
    });
    zip.readEntry();
  });
}

function bacaEntri(zip, entri, maksByte) {
  return new Promise((resolve, reject) => {
    if (entri.uncompressedSize > maksByte) return reject(new EpubError(`Berkas "${entri.fileName}" terlalu besar`));
    zip.openReadStream(entri, (err, stream) => {
      if (err) return reject(new EpubError('Gagal membaca isi EPUB'));
      const bagian = [];
      let n = 0;
      stream.on('data', (c) => {
        n += c.length;
        if (n > maksByte) { stream.destroy(); reject(new EpubError(`Berkas "${entri.fileName}" terlalu besar`)); } else bagian.push(c);
      });
      stream.on('end', () => resolve(Buffer.concat(bagian)));
      stream.on('error', () => reject(new EpubError('Isi EPUB rusak')));
    });
  });
}

const ambil = (peta, nama) => peta.get(nama) || peta.get(nama.replace(/^\//, ''));

export function hitungKata(html) {
  const teks = String(html)
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const kata = dekode(teks).match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu);
  return kata ? kata.length : 0;
}

export async function sha256Berkas(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

/**
 * Periksa berkas EPUB di disk. Melempar EpubError kalau tidak valid.
 * @returns {{metadata, cover, jumlahKata, jumlahBab, ukuran}}
 */
export async function periksaEpub(file, batasPilihan = {}) {
  const batas = { ...BATAS_BAWAAN, ...batasPilihan };
  const stat = await fs.promises.stat(file);

  // 1. Tanda tangan ZIP ("PK\x03\x04")
  const fd = await fs.promises.open(file, 'r');
  const kepala = Buffer.alloc(4);
  await fd.read(kepala, 0, 4, 0);
  await fd.close();
  if (!(kepala[0] === 0x50 && kepala[1] === 0x4b && kepala[2] === 0x03 && kepala[3] === 0x04)) {
    throw new EpubError('Berkas bukan EPUB (bukan arsip ZIP)');
  }

  const zip = await bukaZip(file);
  try {
    const peta = await petaEntri(zip, batas);

    // 2. Berkas "mimetype" wajib ada dan bernilai application/epub+zip
    const mt = ambil(peta, 'mimetype');
    if (!mt) throw new EpubError('Bukan EPUB: berkas "mimetype" tidak ditemukan');
    if ((await bacaEntri(zip, mt, 256)).toString('utf8').trim() !== 'application/epub+zip') {
      throw new EpubError('Bukan EPUB: isi "mimetype" bukan application/epub+zip');
    }

    // 3. META-INF/container.xml → lokasi berkas OPF
    const cont = ambil(peta, 'META-INF/container.xml');
    if (!cont) throw new EpubError('Bukan EPUB: META-INF/container.xml tidak ditemukan');
    const xmlCont = parser.parse((await bacaEntri(zip, cont, batas.xmlByte)).toString('utf8'));
    const rootfile = daftarDari(xmlCont?.container?.rootfiles?.rootfile)[0];
    const opfPath = rootfile?.['@_full-path'];
    if (!opfPath || /(^|\/)\.\.(\/|$)/.test(opfPath)) throw new EpubError('Bukan EPUB: berkas OPF tidak ditemukan');
    const opfEntri = ambil(peta, opfPath);
    if (!opfEntri) throw new EpubError('Bukan EPUB: berkas OPF tidak ditemukan');

    // 4. OPF: metadata, manifest, spine
    const opf = parser.parse((await bacaEntri(zip, opfEntri, batas.xmlByte)).toString('utf8'))?.package;
    if (!opf?.metadata || !opf?.manifest || !opf?.spine) throw new EpubError('Bukan EPUB: struktur OPF tidak lengkap');
    const dirOpf = path.posix.dirname(opfPath);
    const resolve = (href) => path.posix.normalize(path.posix.join(dirOpf === '.' ? '' : dirOpf, decodeURIComponent(String(href).split('#')[0])));

    const manifest = new Map();
    for (const it of daftarDari(opf.manifest.item)) {
      if (it?.['@_id'] && it?.['@_href']) manifest.set(it['@_id'], it);
    }
    const spine = daftarDari(opf.spine.itemref).map((r) => manifest.get(r?.['@_idref'])).filter(Boolean);
    if (!spine.length) throw new EpubError('Bukan EPUB: tidak ada bab (spine kosong)');

    const md = opf.metadata;
    const metadata = {
      judul: teksDari(md.title),
      penulis: daftarDari(md.creator).map(teksDari).filter(Boolean),
      bahasa: teksDari(md.language),
      penerbit: teksDari(md.publisher),
      identifier: teksDari(md.identifier),
      deskripsi: teksDari(md.description).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      tanggal: teksDari(md.date)
    };

    // 5. Hitung kata dari semua bab
    let jumlahKata = 0;
    let totalTeks = 0;
    for (const it of spine) {
      if (!/x?html/i.test(it['@_media-type'] || '')) continue;
      const e = ambil(peta, resolve(it['@_href']));
      if (!e) continue;
      totalTeks += e.uncompressedSize;
      if (totalTeks > batas.totalTeksByte) throw new EpubError('Isi teks EPUB terlalu besar');
      jumlahKata += hitungKata((await bacaEntri(zip, e, batas.bacaTeksByte)).toString('utf8'));
    }

    // 6. Sampul bawaan EPUB (kalau ada)
    let cover = null;
    const metas = daftarDari(md.meta);
    const idCover = metas.find((m) => m?.['@_name'] === 'cover')?.['@_content'];
    const itemCover = (idCover && manifest.get(idCover)) ||
      [...manifest.values()].find((it) => String(it['@_properties'] || '').split(/\s+/).includes('cover-image'));
    if (itemCover && /^image\//i.test(itemCover['@_media-type'] || '')) {
      const e = ambil(peta, resolve(itemCover['@_href']));
      if (e) {
        try { cover = { buffer: await bacaEntri(zip, e, batas.coverByte), mime: itemCover['@_media-type'] }; } catch { cover = null; }
      }
    }

    return { metadata, cover, jumlahKata, jumlahBab: spine.length, ukuran: stat.size };
  } finally {
    zip.close();
  }
}
