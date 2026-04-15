// api/instagram.js — Vercel Serverless Function
// Fetches view/play count from a public Instagram Reel or video post.
//
// Strategy chain (first win returns):
//   1. Extract shortcode → media_pk → i.instagram.com public media API
//      (x-ig-app-id header, no auth required — most reliable in 2025)
//   2. Instagram embed endpoint /p/{code}/embed/captioned/
//   3. Direct page scrape as last resort
//
// Returns { views, source } on success, or { error, tried } on failure.

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'Missing url param' });

  const shortcode = extractShortcode(url);
  if (!shortcode) {
    return res.status(400).json({ error: 'Could not parse Instagram shortcode from URL' });
  }

  const tried = [];

  // Strategy 1 — public media API via x-ig-app-id
  try {
    const mediaId = shortcodeToMediaId(shortcode);
    const views = await fetchViaMediaApi(mediaId);
    if (views !== null) return res.status(200).json({ views, source: 'api' });
    tried.push('api:no-count');
  } catch (e) {
    tried.push('api:' + truncErr(e));
  }

  // Strategy 2 — embed endpoint
  try {
    const views = await fetchViaEmbed(shortcode);
    if (views !== null) return res.status(200).json({ views, source: 'embed' });
    tried.push('embed:no-count');
  } catch (e) {
    tried.push('embed:' + truncErr(e));
  }

  // Strategy 3 — direct page scrape
  try {
    const views = await fetchViaPage(url);
    if (views !== null) return res.status(200).json({ views, source: 'page' });
    tried.push('page:no-count');
  } catch (e) {
    tried.push('page:' + truncErr(e));
  }

  return res.status(502).json({
    error: 'Instagram did not return a view count. The post may be private, the account may require login, or IG is rate-limiting.',
    tried,
  });
}

// ── URL parsing ───────────────────────────────────────────────
function extractShortcode(url) {
  try {
    const u = new URL(url);
    // /p/{code}, /reel/{code}, /reels/{code}, /tv/{code}
    const m = u.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// Convert Instagram shortcode (base64url) to numeric media_pk.
// BigInt math: id = sum of charIndex * 64^position
function shortcodeToMediaId(shortcode) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let id = 0n;
  for (const c of shortcode) {
    const idx = alphabet.indexOf(c);
    if (idx === -1) throw new Error('invalid shortcode char: ' + c);
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

// ── Strategy 1: public media info API ─────────────────────────
async function fetchViaMediaApi(mediaId) {
  const apiUrl = `https://i.instagram.com/api/v1/media/${mediaId}/info/`;
  const r = await fetch(apiUrl, {
    headers: {
      'x-ig-app-id': '936619743392459', // public web app id
      'User-Agent': 'Instagram 219.0.0.12.117 Android (30/11; 320dpi; 720x1440; samsung; SM-A205F; a20; exynos7884; en_US)',
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!r.ok) throw new Error('status ' + r.status);
  const data = await r.json();
  const item = data?.items?.[0];
  if (!item) return null;
  // Reels + video posts expose play_count; fall back to view_count / ig_play_count
  const count = item.play_count ?? item.ig_play_count ?? item.view_count ?? null;
  return count !== null ? parseInt(count, 10) : null;
}

// ── Strategy 2: embed endpoint ────────────────────────────────
async function fetchViaEmbed(shortcode) {
  const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/captioned/`;
  const r = await fetch(embedUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!r.ok) throw new Error('status ' + r.status);
  const html = await r.text();
  return parseCountFromHtml(html);
}

// ── Strategy 3: direct page scrape ────────────────────────────
async function fetchViaPage(url) {
  const normalized = url.replace(/\/?$/, '/');
  const r = await fetch(normalized, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
  });
  if (!r.ok) throw new Error('status ' + r.status);
  const html = await r.text();
  return parseCountFromHtml(html);
}

// ── HTML parsing helpers ──────────────────────────────────────
function parseCountFromHtml(html) {
  // JSON-LD structured data
  const ldMatches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  for (const m of ldMatches) {
    try {
      const data = JSON.parse(m[1]);
      const stats = data?.interactionStatistic;
      if (Array.isArray(stats)) {
        const w = stats.find(s => (s.interactionType || '').includes('WatchAction'));
        if (w?.userInteractionCount !== undefined) return parseInt(w.userInteractionCount, 10);
      } else if (stats?.userInteractionCount !== undefined) {
        return parseInt(stats.userInteractionCount, 10);
      }
    } catch {}
  }

  // Inline JSON fields
  const patterns = [
    /"video_play_count"\s*:\s*(\d+)/,
    /"play_count"\s*:\s*(\d+)/,
    /"video_view_count"\s*:\s*(\d+)/,
    /"ig_play_count"\s*:\s*(\d+)/,
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m) return parseInt(m[1], 10);
  }

  // og:description sometimes contains "X views"
  const metaDesc = html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/);
  if (metaDesc) {
    const v = metaDesc[1].match(/([\d,]+)\s*(?:views|plays|likes)/i);
    if (v) return parseInt(v[1].replace(/,/g, ''), 10);
  }

  return null;
}

function truncErr(e) {
  return String(e?.message || e).slice(0, 60);
}
