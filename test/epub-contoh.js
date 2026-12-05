// Membuat EPUB uji di memori (khusus tes)
import JSZip from 'jszip';
import sharp from 'sharp';

export async function buatEpub({ judul = 'Buku Uji', penulis = 'Penulis Uji', bab = ['Bab satu berisi lima kata saja.', 'Bab dua berisi enam kata sekarang juga.'], denganCover = true, mimetype = 'application/epub+zip', tanpaContainer = false, bahasa = 'id' } = {}) {
  const zip = new JSZip();
  zip.file('mimetype', mimetype, { compression: 'STORE' });
  if (!tanpaContainer) {
    zip.file('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  }
  const items = bab.map((_, i) => `<item id="b${i}" href="b${i}.xhtml" media-type="application/xhtml+xml"/>`).join('');
  const spine = bab.map((_, i) => `<itemref idref="b${i}"/>`).join('');
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
 <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:identifier id="uid">urn:uuid:12345</dc:identifier><dc:title>${judul}</dc:title><dc:creator>${penulis}</dc:creator>
  <dc:language>${bahasa}</dc:language><dc:publisher>Penerbit Uji</dc:publisher><dc:date>1928-10-28</dc:date><dc:description>Deskripsi &amp; contoh</dc:description>
  ${denganCover ? '<meta name="cover" content="cov"/>' : ''}
 </metadata>
 <manifest>${items}${denganCover ? '<item id="cov" href="cover.png" media-type="image/png" properties="cover-image"/>' : ''}</manifest>
 <spine>${spine}</spine></package>`);
  bab.forEach((teks, i) => zip.file(`OEBPS/b${i}.xhtml`, `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>b${i}</title><style>p{color:red}</style></head><body><h1>Judul</h1><p>${teks}</p><script>var x = "tidak dihitung";</script></body></html>`));
  if (denganCover) {
    zip.file('OEBPS/cover.png', await sharp({ create: { width: 300, height: 420, channels: 3, background: '#ee5a9c' } }).png().toBuffer());
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
