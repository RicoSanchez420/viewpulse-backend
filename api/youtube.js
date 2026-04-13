// api/youtube.js — Vercel Serverless Function
// Fetches view count for a YouTube video using the Data API v3

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'Missing url param' });

  const videoId = extractYouTubeId(url);
  if (!videoId) return res.status(400).json({ error: 'Could not parse YouTube video ID' });

  const apiKey = process.env.YOUTUBE_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'YOUTUBE_API_KEY not set in environment' });

  try {
    const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${videoId}&key=${apiKey}`;
    const r = await fetch(apiUrl);
    const data = await r.json();

    if (!data.items || data.items.length === 0) {
      return res.status(404).json({ error: 'Video not found' });
    }

    const views = parseInt(data.items[0].statistics.viewCount, 10);
    const title = data.items[0].snippet?.title || '';
    return res.status(200).json({ views, title, videoId });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

function extractYouTubeId(url) {
  try {
    const u = new URL(url);
    // youtu.be/ID
    if (u.hostname === 'youtu.be') return u.pathname.slice(1).split('?')[0];
    // youtube.com/watch?v=ID
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    // youtube.com/shorts/ID
    const shortsMatch = u.pathname.match(/\/shorts\/([^/?]+)/);
    if (shortsMatch) return shortsMatch[1];
    // youtube.com/embed/ID
    const embedMatch = u.pathname.match(/\/embed\/([^/?]+)/);
    if (embedMatch) return embedMatch[1];
  } catch {}
  return null;
}
