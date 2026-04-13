// api/tiktok.js — Vercel Serverless Function
// Scrapes view count from a public TikTok video page

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'Missing url param' });

  try {
    // TikTok uses oEmbed which reliably returns structured data
    const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`;
    const r = await fetch(oembedUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        'Accept': 'application/json',
      }
    });

    if (!r.ok) throw new Error(`TikTok oEmbed returned ${r.status}`);
    const data = await r.json();

    // oEmbed doesn't return views — fall back to page scrape
    const views = await scrapeTikTokViews(url);
    return res.status(200).json({
      views,
      title: data.title || '',
      author: data.author_name || '',
    });
  } catch (e) {
    // Last resort: try page scrape directly
    try {
      const views = await scrapeTikTokViews(url);
      return res.status(200).json({ views });
    } catch (e2) {
      return res.status(500).json({ error: 'Could not fetch TikTok views. The video may be private or TikTok may be blocking requests.' });
    }
  }
}

async function scrapeTikTokViews(url) {
  const r = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
  });
  const html = await r.text();

  // TikTok embeds stats in a JSON blob inside a <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"> tag
  const jsonMatch = html.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
  if (jsonMatch) {
    try {
      const jsonData = JSON.parse(jsonMatch[1]);
      // Navigate nested structure to find playCount
      const itemModule = findDeep(jsonData, 'statsV2') || findDeep(jsonData, 'stats');
      if (itemModule) {
        const count = itemModule.playCount || itemModule.play_count;
        if (count !== undefined) return parseInt(count, 10);
      }
    } catch {}
  }

  // Fallback: regex search for playCount in raw HTML
  const playCountMatch = html.match(/"playCount"\s*:\s*"?(\d+)"?/) ||
                         html.match(/"play_count"\s*:\s*"?(\d+)"?/) ||
                         html.match(/playCount['":\s]+(\d+)/);
  if (playCountMatch) return parseInt(playCountMatch[1], 10);

  throw new Error('Could not parse view count from TikTok page');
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
