// api/instagram.js — Vercel Serverless Function
// Fetches view/play count from a public Instagram Reel or video post

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'Missing url param' });

  try {
    // Instagram oEmbed — works for public posts without auth
    const oembedUrl = `https://graph.facebook.com/v18.0/instagram_oembed?url=${encodeURIComponent(url)}&omitscript=true`;

    // Try scraping the page for view count (oEmbed doesn't include stats)
    const views = await scrapeInstagramViews(url);
    return res.status(200).json({ views });
  } catch (e) {
    return res.status(500).json({
      error: 'Could not fetch Instagram views. The post may be private, or Instagram is rate-limiting. Try again in a moment.',
    });
  }
}

async function scrapeInstagramViews(url) {
  // Normalize URL — ensure it ends with / for IG redirects
  const normalizedUrl = url.replace(/\/?$/, '/');

  const r = await fetch(normalizedUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Cache-Control': 'no-cache',
    },
    redirect: 'follow',
  });

  const html = await r.text();

  // Instagram embeds data in <script type="application/ld+json"> and window.__additionalDataLoaded
  // Try structured JSON-LD first
  const ldMatches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  for (const m of ldMatches) {
    try {
      const data = JSON.parse(m[1]);
      const count = data?.interactionStatistic?.find?.(s => s.interactionType?.includes('WatchAction'))?.userInteractionCount;
      if (count !== undefined) return parseInt(count, 10);
    } catch {}
  }

  // Try extracting from shared_data / inline script blobs
  const viewPatterns = [
    /"video_view_count"\s*:\s*(\d+)/,
    /"play_count"\s*:\s*(\d+)/,
    /"video_play_count"\s*:\s*(\d+)/,
    /video_view_count['":\s]+(\d+)/,
  ];

  for (const pattern of viewPatterns) {
    const match = html.match(pattern);
    if (match) return parseInt(match[1], 10);
  }

  // Try meta tags as last resort (sometimes contains view count in description)
  const metaDesc = html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/);
  if (metaDesc) {
    const viewsInDesc = metaDesc[1].match(/([\d,]+)\s*(?:views|plays)/i);
    if (viewsInDesc) return parseInt(viewsInDesc[1].replace(/,/g, ''), 10);
  }

  throw new Error('Could not parse Instagram view count. Post may require login or Instagram blocked the request.');
}
