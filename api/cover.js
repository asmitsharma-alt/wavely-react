// Image proxy + long-cache for cover art. Client calls: /api/cover?url=<encoded>
// Two jobs: (1) fixes CORS so covers can be embedded in downloads, (2) caches
// covers at the edge. Only whitelisted image hosts are allowed.
const ALLOWED = /(^|\.)(saavncdn\.com|mzstatic\.com|dzcdn\.net|theaudiodb\.com|wikimedia\.org|r2\.theaudiodb\.com)$/i;

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const url = String(req.query.url || '');
  let host;
  try { host = new URL(url).hostname; } catch { return res.status(400).json({ error: 'invalid url' }); }
  if (!/^https?:$/.test(new URL(url).protocol)) return res.status(400).json({ error: 'invalid url' });
  if (!ALLOWED.test(host)) return res.status(403).json({ error: 'host not allowed: ' + host });

  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return res.status(502).json({ error: 'upstream HTTP ' + r.status });
    // Don't cache a CDN error page as an "immutable image" for 30 days, and
    // don't buffer arbitrarily large bodies into memory.
    const ctype = r.headers.get('content-type') || 'image/jpeg';
    if (!/^image\//i.test(ctype)) return res.status(502).json({ error: 'not an image: ' + ctype });
    const len = parseInt(r.headers.get('content-length') || '0', 10);
    if (len > 10 * 1024 * 1024) return res.status(502).json({ error: 'image too large' });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 10 * 1024 * 1024) return res.status(502).json({ error: 'image too large' });
    res.setHeader('Content-Type', ctype);
    res.setHeader('Cache-Control', 's-maxage=2592000, stale-while-revalidate=31536000, immutable');
    return res.status(200).send(buf);
  } catch (e) {
    return res.status(502).json({ error: String(e) });
  }
}
