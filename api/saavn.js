// JioSaavn proxy with edge caching + multi-mirror fallback.
// Client calls: /api/saavn?path=/search/songs&query=...
// Caches responses at Vercel's CDN so repeat lookups are near-instant.
const BASES = [
  'https://jiosaavn-api-ten-beryl.vercel.app/api',
  'https://saavn.sumit.co/api',
];

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const { path = '', ...rest } = req.query;
  if (!path || !path.startsWith('/')) return res.status(400).json({ error: 'Missing or invalid ?path' });

  const extra = new URLSearchParams();
  for (const [k, v] of Object.entries(rest)) extra.append(k, Array.isArray(v) ? v[0] : v);
  const qs = extra.toString();
  const suffix = path + (qs ? (path.includes('?') ? '&' : '?') + qs : '');

  let lastErr;
  for (const base of BASES) {
    try {
      // Per-mirror timeout so a hung mirror #1 can't eat the whole request
      // budget and starve mirror #2.
      const r = await fetch(base.replace(/\/+$/, '') + suffix, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      });
      if (!r.ok) { lastErr = 'HTTP ' + r.status + ' @ ' + base; continue; }
      const body = await r.text();
      // Mirrors return HTTP 200 with { success:false } on internal errors —
      // never edge-cache those for 6h; try the next mirror instead.
      try {
        const j = JSON.parse(body);
        if (j && (j.success === false || j.error)) { lastErr = 'upstream error @ ' + base; continue; }
      } catch (e) { lastErr = 'bad JSON @ ' + base; continue; }
      // Suggestions vary per play — cache them briefly; everything else longer.
      const ttl = path.includes('/suggestions') ? 600 : 21600;
      res.setHeader('Cache-Control', `s-maxage=${ttl}, stale-while-revalidate=86400`);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.status(200).send(body);
    } catch (e) { lastErr = String(e) + ' @ ' + base; }
  }
  return res.status(502).json({ error: 'All JioSaavn mirrors failed', detail: lastErr });
}
