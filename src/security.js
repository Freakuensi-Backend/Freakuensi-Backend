import net from 'node:net';

/**
 * Pembatas IP untuk panel admin (/admin, /api/admin, /api/auth).
 * Daftar berisi IP atau CIDR, mis. "127.0.0.1,::1,192.168.1.0/24".
 * Kalau kosong, tidak ada pembatasan. API publik tidak terpengaruh.
 */
export function buatIpGuard(daftar) {
  if (!daftar.length) return (req, res, next) => next();

  const bl = new net.BlockList();
  for (const entri of daftar) {
    const [alamat, prefix] = entri.split('/');
    const famili = net.isIPv6(alamat) ? 'ipv6' : net.isIPv4(alamat) ? 'ipv4' : null;
    if (!famili) throw new Error(`ADMIN_ALLOWED_IPS berisi alamat tidak valid: "${entri}"`);
    if (prefix !== undefined) {
      const p = Number(prefix);
      if (!Number.isInteger(p) || p < 0 || p > (famili === 'ipv4' ? 32 : 128)) {
        throw new Error(`ADMIN_ALLOWED_IPS berisi prefix tidak valid: "${entri}"`);
      }
      bl.addSubnet(alamat, p, famili);
    } else {
      bl.addAddress(alamat, famili);
    }
  }

  return (req, res, next) => {
    const ip = (req.ip || '').replace(/^::ffff:/, '');
    const famili = net.isIPv6(ip) ? 'ipv6' : 'ipv4';
    if (net.isIP(ip) && bl.check(ip, famili)) return next();
    // 404 (bukan 403) supaya keberadaan panel tidak terlihat dari luar
    res.status(404).type('text/plain').send('Not found');
  };
}

export function noStore(req, res, next) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
}

// Request yang membawa body harus berformat JSON (atau multipart untuk unggahan berkas; hanya route unggahan yang membacanya)
export function requireJson(req, res, next) {
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
    const panjang = Number(req.headers['content-length'] || 0);
    if ((panjang > 0 || req.headers['transfer-encoding']) && !req.is(['application/json', 'multipart/form-data'])) {
      return res.status(415).json({ error: 'Content-Type harus application/json' });
    }
  }
  next();
}
