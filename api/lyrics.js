// Lyrics aggregator — priority: Musixmatch richsync (WORD-synced) → Unison
// (Better Lyrics community, may be word-synced TTML) → LRCLib (line-synced).
// Client calls: /api/lyrics?title=...&artist=...&duration=...
// Returns { synced, plain, source }; synced may contain enhanced LRC
// (<mm:ss.xx> word tags). Cached ~30 days.
function send(res, data) {
  res.setHeader('Cache-Control', 's-maxage=2592000, stale-while-revalidate=2592000');
  return res.status(200).json(data);
}
function fmtTs(sec) {
  const m = Math.floor(sec / 60), s = sec - m * 60;
  return String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0');
}

// ---- Musixmatch (unofficial desktop API): word-level "richsync" ----
let mxmToken = null, mxmTokenTs = 0;
const MXM_BASE = 'https://apic-desktop.musixmatch.com/ws/1.1/';
const MXM_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  'Cookie': 'AWSELB=0; AWSELBCORS=0'
};
async function mxmGetToken() {
  if (mxmToken && Date.now() - mxmTokenTs < 3600e3) return mxmToken;
  const r = await fetch(MXM_BASE + 'token.get?app_id=web-desktop-app-v1.0', { headers: MXM_HEADERS });
  const j = await r.json();
  const tok = j?.message?.body?.user_token;
  if (tok && tok !== 'UpgradeOnlyUpgradeOnlyUpgradeOnlyUpgradeOnly') {
    mxmToken = tok; mxmTokenTs = Date.now();
    return tok;
  }
  return null;
}
// richsync JSON → enhanced LRC: [line ts] <word ts>word ...
function richsyncToLrc(rich) {
  try {
    const arr = typeof rich === 'string' ? JSON.parse(rich) : rich;
    if (!Array.isArray(arr) || !arr.length) return null;
    const out = arr.map(line => {
      const ts = line.ts;
      const words = (line.l || [])
        .filter(w => w.c && w.c.trim())
        .map(w => '<' + fmtTs(ts + (w.o || 0)) + '>' + w.c.trim())
        .join(' ');
      if (!words) return null;
      // Richsync gives no per-word end, but `te` bounds the line. Emitting it
      // stops the last word wiping on until the next line starts — which on a
      // line before an instrumental break is several seconds of smear.
      const te = typeof line.te === 'number' && line.te > ts ? ' <' + fmtTs(line.te) + '>' : '';
      return '[' + fmtTs(ts) + '] ' + words + te;
    }).filter(Boolean);
    return out.length ? out.join('\n') : null;
  } catch (e) { return null; }
}
async function tryMusixmatch(title, artist, duration) {
  const token = await mxmGetToken();
  if (!token) return null;
  const q = 'q_track=' + encodeURIComponent(title) + '&q_artist=' + encodeURIComponent(artist) +
    (duration ? '&q_duration=' + duration + '&f_subtitle_length=' + duration + '&f_subtitle_length_max_deviation=40' : '') +
    '&namespace=lyrics_richsynched&subtitle_format=lrc&app_id=web-desktop-app-v1.0&usertoken=' + token;
  const r = await fetch(MXM_BASE + 'macro.subtitles.get?format=json&' + q, { headers: MXM_HEADERS });
  if (!r.ok) return null;
  const j = await r.json();
  const macro = j?.message?.body?.macro_calls;
  if (!macro) return null;
  const rich = macro['track.richsync.get']?.message?.body?.richsync?.richsync_body;
  const richLrc = rich && richsyncToLrc(rich);
  if (richLrc) return { synced: richLrc, plain: '', source: 'musixmatch-richsync' };
  const sub = macro['track.subtitles.get']?.message?.body?.subtitle_list?.[0]?.subtitle?.subtitle_body;
  if (sub && sub.trim()) return { synced: sub, plain: '', source: 'musixmatch-synced' };
  const plain = macro['track.lyrics.get']?.message?.body?.lyrics?.lyrics_body;
  if (plain && plain.trim()) return { synced: '', plain, source: 'musixmatch' };
  return null;
}

// ---- Unison (Better Lyrics community platform) ----
function ttmlClock(v) {
  if (!v) return null;
  v = String(v).trim();
  if (/^[\d.]+s$/.test(v)) return parseFloat(v);
  if (/^[\d.]+ms$/.test(v)) return parseFloat(v) / 1000;
  const p = v.split(':').map(parseFloat);
  if (p.some(isNaN)) return null;
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : p[0];
}
// Mirrors emitWordTags() in public/engine.js — keep the two in step.
// TTML carries a real per-word `end`; enhanced LRC has no end syntax, so we
// encode it as a bare <ts> tag after the word. Without this the player has to
// assume a word runs until the next one starts, which stretches every word
// through the pause that follows it.
const TTML_GAP_EPS = 0.08;
function emitWordTags(toks, lineBegin) {
  const parts = [];
  toks.forEach((w, i) => {
    parts.push('<' + fmtTs(w.t != null ? w.t : lineBegin) + '>' + w.txt);
    if (w.e == null) return;
    const nt = i + 1 < toks.length ? toks[i + 1].t : null;
    // Always close the final word; mid-line, only when a gap follows.
    if (nt == null || nt - w.e > TTML_GAP_EPS) parts.push('<' + fmtTs(w.e) + '>');
  });
  return parts.join(' ');
}
function ttmlToLrc(raw) {
  const out = [];
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let pm;
  while ((pm = pRe.exec(raw)) !== null) {
    const begin = ttmlClock((pm[1].match(/begin="([^"]+)"/) || [])[1]);
    if (begin == null) continue;
    const inner = pm[2];
    const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
    let sm, toks = [];
    while ((sm = spanRe.exec(inner)) !== null) {
      const txt = sm[2].replace(/<[^>]+>/g, '').trim();
      if (!txt) continue;
      toks.push({
        t: ttmlClock((sm[1].match(/begin="([^"]+)"/) || [])[1]),
        e: ttmlClock((sm[1].match(/end="([^"]+)"/) || [])[1]),
        txt,
      });
    }
    const text = toks.length ? emitWordTags(toks, begin) : inner.replace(/<[^>]+>/g, '').trim();
    if (text) out.push('[' + fmtTs(begin) + '] ' + text);
  }
  return out.length ? out.join('\n') : null;
}
async function tryUnison(title, artist, duration) {
  const q = 'song=' + encodeURIComponent(title) + '&artist=' + encodeURIComponent(artist) +
    (duration ? '&duration=' + duration : '');
  const r = await fetch('https://unison.boidu.dev/lyrics?' + q);
  if (!r.ok) return null;
  const j = await r.json();
  const d = j && j.data;
  if (!d || !d.lyrics) return null;
  if (d.format === 'ttml') {
    const lrc = ttmlToLrc(d.lyrics);
    if (lrc) return { synced: lrc, plain: '', source: 'unison-' + (d.syncType || 'ttml') };
  }
  if (d.format === 'lrc') return { synced: d.lyrics, plain: '', source: 'unison' };
  return { synced: '', plain: d.lyrics, source: 'unison-plain' };
}

// ---- Binimum (https://lyrics-api.binimum.org): Better Lyrics' syllable/word
// source. Search by free-text q; results carry timing_type + a TTML URL. ----
function normQ(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
const BIN_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Origin': 'https://music.youtube.com',
  'Referer': 'https://music.youtube.com/'
};
async function tryBinimum(title, artist, duration) {
  const q = encodeURIComponent(normQ(title + ' ' + artist));
  const r = await fetch('https://lyrics-api.binimum.org/?q=' + q, { headers: BIN_HEADERS });
  if (!r.ok) throw new Error('search http ' + r.status);
  const j = await r.json();
  const results = Array.isArray(j?.results) ? j.results : [];
  if (!results.length) throw new Error('no results (' + JSON.stringify(j).slice(0, 80) + ')');
  const dur = parseFloat(duration) || 0;
  // Prefer word-timed; among those, closest duration match (±10s if known).
  const rank = t => t === 'word' || t === 'syllable' ? 2 : t === 'line' ? 1 : 0;
  const cands = results
    .filter(x => x.lyricsUrl)
    .filter(x => !dur || !x.duration || Math.abs(x.duration - dur) <= 10)
    .sort((a, b) => rank(b.timing_type) - rank(a.timing_type) ||
      (dur ? Math.abs((a.duration || dur) - dur) - Math.abs((b.duration || dur) - dur) : 0));
  const best = cands[0];
  if (!best) throw new Error('no candidate (types: ' + results.map(x => x.timing_type).join(',') + ')');
  const tr = await fetch(best.lyricsUrl, { headers: BIN_HEADERS });
  if (!tr.ok) throw new Error('ttml http ' + tr.status);
  const lrc = ttmlToLrc(await tr.text());
  if (!lrc) throw new Error('ttml parse failed');
  return { synced: lrc, plain: '', source: 'binimum-' + (best.timing_type || 'ttml') };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const title = String(req.query.title || '').trim();
  const artist = String(req.query.artist || '').trim();
  // Sanitize to a plain integer — the raw value is interpolated into upstream
  // URLs, so a crafted duration could inject extra query params (and poison the
  // 30-day edge cache for that URL).
  const durInt = parseInt(req.query.duration, 10);
  const duration = Number.isFinite(durInt) && durInt > 0 ? String(durInt) : '';
  if (!title) return res.status(400).json({ error: 'title required' });
  const t = encodeURIComponent(title), a = encodeURIComponent(artist);
  const UA = { 'User-Agent': 'Wavely (https://github.com/) music player' };

  const debug = 'debug' in req.query;
  const errs = [];

  // 1) Binimum — Better Lyrics' word/syllable-synced source (Apple-style TTML)
  try {
    const bin = await tryBinimum(title, artist, duration);
    if (bin) return send(res, bin);
    errs.push('binimum:miss');
  } catch (e) { errs.push('binimum:' + e.message); }

  // 2) Musixmatch — word-synced richsync (often IP-gated by captcha)
  try {
    const mxm = await tryMusixmatch(title, artist, duration);
    if (mxm) { if (debug) mxm.errs = errs; return send(res, mxm); }
    errs.push('musixmatch:miss');
  } catch (e) { errs.push('musixmatch:' + e.message); }

  // 3) Unison — Better Lyrics community DB (sparse but may be word-synced)
  try {
    const uni = await tryUnison(title, artist, duration);
    if (uni) return send(res, uni);
  } catch (e) { /* fall through */ }

  // 4) LRCLib (line-synced)
  try {
    const getUrl = 'https://lrclib.net/api/get?track_name=' + t + '&artist_name=' + a +
      (duration ? '&duration=' + encodeURIComponent(duration) : '');
    let r = await fetch(getUrl, { headers: UA });
    if (r.ok) {
      const j = await r.json();
      if (j && (j.syncedLyrics || j.plainLyrics))
        return send(res, { synced: j.syncedLyrics || '', plain: j.plainLyrics || '', source: 'lrclib' });
    }
    r = await fetch('https://lrclib.net/api/search?track_name=' + t + '&artist_name=' + a, { headers: UA });
    if (r.ok) {
      const arr = await r.json();
      const hit = (Array.isArray(arr) ? arr : []).find(x => x.syncedLyrics || x.plainLyrics);
      if (hit) return send(res, { synced: hit.syncedLyrics || '', plain: hit.plainLyrics || '', source: 'lrclib-search' });
    }
  } catch (e) { /* fall through */ }

  // Total miss: cache only briefly — providers may just be down right now, and
  // a 30-day cached empty result would hide lyrics for a month.
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  return res.status(200).json({ synced: '', plain: '', source: 'none' });
}
