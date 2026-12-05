/**
 * Definisi semua jenis karya. Dipakai bersama oleh validasi, CRUD admin,
 * API publik, dan form di CMS (lewat GET /api/admin/schema).
 * Nama tabel & kolom di SQL HANYA berasal dari file ini, tidak pernah dari input pengguna.
 *
 * Tipe field: text | textarea | url | image | soundcloud | instagram | email | year | date | select | bool | tags
 *
 * Properti khusus resource:
 *   upload: { field, label, wajib }  → form memakai multipart dan gambar disimpan di tabel media (database)
 *   hook: nama hook sebelum simpan (lihat routes/admin.js)
 */
const WARNA = ['sun', 'pink', 'sky', 'mint', 'orange'];

export const PUBLISHED = { name: 'published', label: 'Tampilkan di situs', type: 'bool', default: true };

export const resources = {
  Narasi: {
    table: 'Narasi',
    label: 'Narasi',
    titleField: 'judul',
    summaryField: 'jenis',
    sortable: false, // diurutkan dari tanggal terbaru
    publicOrder: 'tanggal desc, id desc',
    adminOrder: 'tanggal desc, id desc',
    fields: [
      { name: 'judul', label: 'Judul', type: 'text', required: true, max: 200 },
      { name: 'jenis', label: 'Jenis', type: 'text', required: true, max: 40, suggestions: ['Esai', 'Puisi', 'Catatan'], help: 'Jenis baru otomatis menjadi tombol filter di landing.' },
      { name: 'tanggal', label: 'Tanggal', type: 'date', required: true },
      { name: 'ringkas', label: 'Ringkasan', type: 'textarea', max: 2000 },
      { name: 'tautan', label: 'Tautan', type: 'url', max: 500, help: 'Boleh kosong. Kalau kosong, tombol "Support!" tidak muncul.' },
      { name: 'contoh', label: 'Tandai sebagai contoh', type: 'bool', help: 'Menampilkan stiker "contoh" di landing.' }
    ]
  },
  buku: {
    table: 'buku',
    label: 'Buku',
    titleField: 'judul',
    summaryField: 'status',
    sortable: true,
    publicOrder: 'urutan, id',
    adminOrder: 'urutan, id',
    fields: [
      { name: 'judul', label: 'Judul', type: 'text', required: true, max: 200 },
      { name: 'penulis', label: 'Penulis', type: 'text', max: 120 },
      { name: 'kategori', label: 'Kategori', type: 'text', max: 60, suggestions: ['Novel', 'Puisi', 'Esai', 'Zine', 'Non-fiksi', 'Sejarah', 'Filsafat'], help: 'Kategori baru otomatis menjadi tombol filter di halaman Buku.' },
      { name: 'status', label: 'Status', type: 'select', required: true, options: ['Terbit', 'Sedang ditulis', 'Segera'] },
      { name: 'tahun', label: 'Tahun', type: 'year' },
      { name: 'warna', label: 'Warna sampul', type: 'select', required: true, options: WARNA, default: 'sun', help: 'Dipakai kalau tidak ada gambar sampul.' },
      { name: 'sampul', label: 'Gambar sampul (URL)', type: 'image', max: 500, help: 'Boleh kosong. Tempel tautan gambar (https://...). Kalau kosong, sampul doodle dengan warna di atas dipakai.' },
      { name: 'ringkas', label: 'Ringkasan / sinopsis', type: 'textarea', max: 2000 },
      { name: 'tautan', label: 'Tautan baca / unduh', type: 'url', max: 500, help: 'Untuk buku yang diunggah sebagai EPUB, tombol "Baca" otomatis mengarah ke pembaca di situs ini.' },
      {
        name: 'hak_cipta', label: 'Status hak cipta', type: 'select', required: true, default: 'belum_ditentukan',
        options: ['belum_ditentukan', 'domain_publik', 'lisensi_terbuka', 'izin_penulis', 'karya_sendiri'],
        labels: { belum_ditentukan: 'Belum ditentukan', domain_publik: 'Domain publik', lisensi_terbuka: 'Lisensi terbuka (CC dsb.)', izin_penulis: 'Seizin penulis/pemegang hak', karya_sendiri: 'Karya sendiri' },
        help: 'Wajib diisi (bukan "Belum ditentukan") untuk buku yang punya berkas EPUB.'
      },
      { name: 'sumber', label: 'Sumber naskah', type: 'text', max: 500, help: 'Dari mana naskah ini berasal (tautan, arsip, atau keterangan). Wajib untuk buku ber-EPUB.' },
      { name: 'lisensi', label: 'Lisensi / catatan hak', type: 'text', max: 200, help: 'Mis. "CC BY-SA 4.0" atau "Wafat 1950, domain publik".' },
      { name: 'contoh', label: 'Tandai sebagai contoh', type: 'bool' }
    ],
    // kolom tambahan yang ikut ke API publik (tidak diedit lewat form umum)
    publicExtra: 'slug, (epub_key is not null) as bisa_dibaca, jumlah_kata, bahasa, penerbit, cover_key'
  },
  musik: {
    table: 'musik',
    label: 'Musik',
    titleField: 'judul',
    summaryField: 'jenis',
    sortable: true,
    publicOrder: 'urutan, id',
    adminOrder: 'urutan, id',
    fields: [
      { name: 'judul', label: 'Judul', type: 'text', required: true, max: 200 },
      { name: 'jenis', label: 'Jenis', type: 'text', required: true, max: 40, suggestions: ['Single', 'EP', 'Album', 'Sesi', 'Katalog'] },
      { name: 'tahun', label: 'Tahun', type: 'year' },
      { name: 'ringkas', label: 'Ringkasan', type: 'textarea', max: 2000 },
      { name: 'tautan', label: 'Tautan', type: 'url', max: 500 },
      { name: 'contoh', label: 'Tandai sebagai contoh', type: 'bool' }
    ]
  },
  lagu: {
    table: 'lagu',
    label: 'Daftar lagu',
    titleField: 'judul',
    summaryField: null,
    sortable: true,
    publicOrder: 'urutan, id',
    adminOrder: 'urutan, id',
    hook: 'lagu',
    fields: [
      { name: 'url', label: 'Tautan lagu SoundCloud', type: 'soundcloud', required: true, max: 500, help: 'Tautan satu lagu, mis. https://soundcloud.com/akun/judul-lagu (tautan pendek on.soundcloud.com juga boleh).' },
      { name: 'judul', label: 'Judul yang ditampilkan', type: 'text', max: 200, help: 'Boleh kosong: judul diambil otomatis dari SoundCloud. Isi kalau mau judul sendiri.' }
    ]
  },
  artwork: {
    table: 'artwork',
    label: 'Art Work',
    titleField: 'judul',
    summaryField: 'pencipta',
    sortable: true,
    publicOrder: 'urutan, id',
    adminOrder: 'urutan, id',
    upload: { field: 'gambar', label: 'Gambar (JPG, PNG, atau WebP)', owner: 'artwork', wajib: true },
    publicExtra: 'gambar_id, mini_id, lebar, tinggi',
    fields: [
      { name: 'judul', label: 'Judul karya', type: 'text', required: true, max: 200 },
      { name: 'pencipta', label: 'Nama pencipta', type: 'text', max: 120 },
      { name: 'instagram', label: 'Username Instagram pencipta', type: 'instagram', max: 60, help: 'Tanpa @, mis. freakuensi.svg Menjadi tautan ke profil Instagram di galeri.' },
      { name: 'tahun', label: 'Tahun', type: 'year' },
      { name: 'deskripsi', label: 'Deskripsi', type: 'textarea', max: 2000 }
    ]
  },
  project: {
    table: 'project',
    label: 'Project',
    titleField: 'nama',
    summaryField: 'peran',
    sortable: true,
    publicOrder: 'urutan, id',
    adminOrder: 'urutan, id',
    fields: [
      { name: 'nama', label: 'Nama project', type: 'text', required: true, max: 200 },
      { name: 'peran', label: 'Peran', type: 'text', max: 80 },
      { name: 'tahun', label: 'Tahun', type: 'year' },
      { name: 'tag', label: 'Tag', type: 'tags', help: 'Pisahkan dengan koma. Maksimal 10 tag.' },
      { name: 'ringkas', label: 'Ringkasan', type: 'textarea', max: 2000 },
      { name: 'tautan', label: 'Tautan', type: 'url', max: 500 },
      { name: 'contoh', label: 'Tandai sebagai contoh', type: 'bool' }
    ]
  },
  partnership: {
    table: 'partnership',
    label: 'Partnership',
    titleField: 'nama',
    summaryField: 'bentuk',
    sortable: true,
    publicOrder: 'urutan, id',
    adminOrder: 'urutan, id',
    fields: [
      { name: 'nama', label: 'Nama mitra', type: 'text', required: true, max: 200 },
      { name: 'bentuk', label: 'Bentuk kerja sama', type: 'text', max: 80 },
      { name: 'warna', label: 'Warna logo', type: 'select', required: true, options: WARNA, default: 'sun' },
      { name: 'gambar', label: 'Logo (URL gambar)', type: 'image', max: 500, help: 'Opsional. Tempel tautan gambar logo mitra (https://...). Kosongkan untuk pakai doodle huruf nama.' },
      { name: 'ringkas', label: 'Ringkasan', type: 'textarea', max: 2000 },
      { name: 'tautan', label: 'Tautan', type: 'url', max: 500 },
      { name: 'contoh', label: 'Tandai sebagai contoh', type: 'bool' }
    ]
  },
  kolaborasi: {
    table: 'kolaborasi',
    label: 'Bisa diajak untuk',
    titleField: 'nama',
    summaryField: null,
    sortable: true,
    publicOrder: 'urutan, id',
    adminOrder: 'urutan, id',
    fields: [{ name: 'nama', label: 'Nama kolaborasi', type: 'text', required: true, max: 80 }]
  }
};

export const profilSpec = {
  table: 'profil',
  label: 'Profil situs',
  fields: [
    { name: 'nama', label: 'Nama', type: 'text', required: true, max: 120 },
    { name: 'soundcloud', label: 'Tautan profil SoundCloud', type: 'soundcloud', max: 500, help: 'Dipakai untuk tombol "Buka profil" di halaman Musik.' },
    { name: 'email', label: 'Email kontak', type: 'email', max: 254, help: 'Tampil publik di tombol "email". Kosongkan kalau tidak mau menampilkan.' }
  ]
};

export const resourceNames = Object.keys(resources);

// Bentuk yang dikirim ke form CMS (tanpa detail internal SQL)
export function publicSchema() {
  const out = {};
  for (const [key, r] of Object.entries(resources)) {
    out[key] = {
      label: r.label,
      titleField: r.titleField,
      summaryField: r.summaryField,
      sortable: r.sortable,
      upload: r.upload || null,
      fields: [...r.fields, PUBLISHED]
    };
  }
  return { resources: out, profil: { label: profilSpec.label, fields: profilSpec.fields } };
}
