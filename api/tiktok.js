// api/tiktok.js — Vercel Serverless Function
// Scrapes view count from a public TikTok video page.
//
// Strategy chain:
//   1. Resolve short URLs (vm.tiktok.com / vt.tiktok.com) via redirect
//   2. Fetch the canonical page with desktop-browser headers
//   3. Parse in order: __UNIVERSAL_DATA_FOR_REHYDRATION__ → SIGI_STATE
//      → inline playCount regex → og:description fallback

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'Missing url param' });

  const tried = [];

  try {
    const canonical = await resolveShortUrl(url);
    const html = await fetchPage(canonical);
    const views = parseViews(html);
    if (views !== null) return res.status(200).json({ views, source: 'page' });
    tried.push('page:no-count');
  } catch (e) {
    tried.push('page:' + truncErr(e));
  }

  // Fallback — try oEmbed for metadata only (doesn't return views but
  // confirms the URL is reachable, and sometimes returns a parseable thumbnail page)
  try {
    const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`;
    const r = await fetch(oembedUrl, { headers: { 'User-Agent': desktopUA() } });
    if (r.ok) {
      tried.push('oembed:reachable-but-no-views');
    } else {
      tried.push('oembed:' + r.status);
    }
  } catch (e) {
    tried.push('oembed:' + truncErr(e));
  }

  return res.status(502).json({
    error: 'TikTok did not return a view count. TikTok may be rate-limiting or serving a bot challenge to the serverless IP.',
    tried,
  });
}

// ── URL resolution ────────────────────────────────────────────
async function resolveShortUrl(url) {
  if (!/vm\.tiktok\.com|vt\.tiktok\.com/.test(url)) return url;
  try {
    const r = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers: { 'User-Agent': desktopUA() },
    });
    return r.url || url;
  } catch {
    return url;
  }
}

// ── Page fetch ────────────────────────────────────────────────
async function fetchPage(url) {
  const r = await fetch(url, {
    headers: {
      'User-Agent': desktopUA(),
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept-Encoding': 'gzip, deflate, br',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
      'Sec-Ch-Ua': '"Chromium";v="121", "Not A(Brand";v="99", "Google Chrome";v="121"',
      'Sec-Ch-Ua-Mobile': '?0',
      'Sec-Ch-Ua-Platform': '"macOS"',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1',
    },
    redirect: 'follow',
  });
  if (!r.ok) throw new Error('status ' + r.status);
  return r.text();
}

function desktopUA() {
  return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';
}

// ── Parsing ──────────────────────────────────────────────────
function parseViews(html) {
  // 1. __UNIVERSAL_DATA_FOR_REHYDRATION__ (current TikTok blob)
  const uniMatch = html.match(
    /<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/
  );
  if (uniMatch) {
    try {
      const json = JSON.parse(uniMatch[1]);
      const stats = findDeep(json, 'statsV2') || findDeep(json, 'stats');
      const count = stats?.playCount ?? stats?.play_count;
      if (count !== undefined && count !== null) return parseInt(count, 10);
    } catch {}
  }

  // 2. SIGI_STATE (older TikTok blob, still served to some UAs)
  const sigiMatch = html.match(
    /<script[^>]*id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/
  );
  if (sigiMatch) {
    try {
      const json = JSON.parse(sigiMatch[1]);
      const stats = findDeep(json, 'stats') || findDeep(json, 'statsV2');
      const count = stats?.playCount ?? stats?.play_count;
      if (count !== undefined && count !== null) return parseInt(count, 10);
    } catch {}
  }

  // 3. Inline regex fallbacks
  const patterns = [
    /"playCount"\s*:\s*"?(\d+)"?/,
    /"play_count"\s*:\s*"?(\d+)"?/,
    /playCount['":\s]+(\d+)/,
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m) return parseInt(m[1], 10);
  }

  // 4. og:description fallback ("N views")
  const metaDesc = html.match(/<meta[^>]+(?:property|name)="og:description"[^>]+content="([^"]+)"/);
  if (metaDesc) {
    const v = metaDesc[1].match(/([\d,.]+[KMB]?)\s*(?:views|plays)/i);
    if (v) return parseHumanNumber(v[1]);
  }

  return null;
}

function parseHumanNumber(s) {
  const cleaned = s.replace(/,/g, '');
  const m = cleaned.match(/^([\d.]+)([KMB])?$/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
  return Math.round(n * mult);
}

function findDeep(obj, key) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj[key] !== undefined) return obj[key];
  for (const v of Object.values(obj)) {
    const found = findDeep(v, key);
    if (found !== null) return found;
  }
  return null;
}

function truncErr(e) {
  return String(e?.message || e).slice(0, 60);
}
