/** Gambar yang disimpan di database (tabel media). */
import { query } from '../db.js';

export async function simpanMedia(client, owner, ownerId, hasil, urutan = 0) {
  const sisip = async (varian, g) => (await client.query(
    `insert into media (owner, owner_id, varian, mime, lebar, tinggi, data, urutan)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [owner, ownerId, varian, g.mime, g.lebar, g.tinggi, g.data, urutan]
  )).rows[0].id;
  return {
    penuh: await sisip('penuh', hasil.penuh),
    mini: await sisip('mini', hasil.mini),
    lebar: hasil.penuh.lebar,
    tinggi: hasil.penuh.tinggi
  };
}

export const hapusMediaOwner = (client, owner, ownerId) =>
  (client || { query }).query('delete from media where owner = $1 and owner_id = $2', [owner, ownerId]);

export const hapusMediaById = (client, owner, ownerId, ids) =>
  (client || { query }).query('delete from media where owner = $1 and owner_id = $2 and id = any($3::uuid[])', [owner, ownerId, ids]);
