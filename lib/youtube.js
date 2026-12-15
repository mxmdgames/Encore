// YouTube Data API v3 vlogs. Key server-side only; absent key =>
// degraded empty + search link-out, never fabricated videos.
import { normName } from "./itunes.js";
import { fetchSameHost } from "./safe-fetch.js";

export const vlogSearchUrl = (festival, year, city) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(
    `"${festival}" ${year} vlog${city ? ` ${city}` : ""}`)}`;

const SIGNAL = /vlog|my experience|recap|\bpov\b|day [123]|weekend|come with me|what it was like|first time/i;
const EXCLUDE = /official|aftermovie|trailer|lineup announcement|live ?stream|full set|giveaway/i;

export function filterVlogs(items, { festival, year, city }) {
  const festTokens = normName(festival).split(" ").filter(Boolean);
  const cityNorm = city ? normName(city) : null;
  const perChannel = new Map(), out = [];
  for (const it of items ?? []) {
    const id = it?.id?.videoId, s = it?.snippet ?? {};
    if (!id || !s.title) continue;
    const title = s.title, hay = normName(`${title} ${s.description ?? ""}`);
    const years = title.match(/\b20\d\d\b/g) ?? [];
    // Explicit edition year: in title, or description only if title has none.
    if (years.length ? !years.includes(String(year)) : !new RegExp(`\\b${year}\\b`).test(s.description ?? "")) continue;
    if (!festTokens.every((t) => hay.includes(t))) continue;
    if (cityNorm && !hay.includes(cityNorm)) continue; // wrong-city = correctness bug
    if (!SIGNAL.test(`${title} ${s.description ?? ""}`)) continue;
    if (EXCLUDE.test(title) || normName(s.channelTitle) === normName(festival)) continue;
    if ((perChannel.get(s.channelTitle) ?? 0) >= 2) continue;
    perChannel.set(s.channelTitle, (perChannel.get(s.channelTitle) ?? 0) + 1);
    const thumb = s.thumbnails?.high?.url ?? s.thumbnails?.medium?.url ?? `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
    out.push({
      videoId: id, title, channel: s.channelTitle ?? "", channelTitle: s.channelTitle ?? "",
      url: `https://www.youtube.com/watch?v=${id}`, watchUrl: `https://www.youtube.com/watch?v=${id}`,
      embedUrl: `https://www.youtube.com/embed/${id}`,
      thumbnail: thumb, thumbnailUrl: thumb, duration: null,
      publishedAt: s.publishedAt ?? null,
      yearInTitle: years.includes(String(year)),
      cityInTitle: cityNorm ? normName(title).includes(cityNorm) : false,
      _score: 3 * years.includes(String(year)) + 2 * (cityNorm ? normName(title).includes(cityNorm) : 0) + 2 * /vlog/i.test(title),
    });
  }
  return out.sort((a, b) => b._score - a._score).map(({ _score, ...v }) => v);
}

// Keyless fallback ported from the artifact: scrape YouTube search
// results (ytInitialData videoRenderers), same vlog filters/ranking.
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const parseDuration = (text) => {
  if (!text) return null;
  const parts = text.split(":").map(Number);
  return parts.some(Number.isNaN) ? null : parts.reduce((a, n) => a * 60 + n, 0);
};
function collectVideos(node, out, seen) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const i of node) collectVideos(i, out, seen); return; }
  const vr = node.videoRenderer;
  if (vr && typeof vr.videoId === "string" && !seen.has(vr.videoId)) {
    const title = (vr.title?.runs ?? []).map((r) => r.text ?? "").join("");
    const channel = vr.ownerText?.runs?.[0]?.text ?? "";
    const lengthText = vr.lengthText?.simpleText ?? null;
    const thumbs = vr.thumbnail?.thumbnails;
    const isLive = /LIVE|live now/i.test(JSON.stringify(vr.badges ?? "")) || lengthText === null;
    if (title && !isLive) {
      seen.add(vr.videoId);
      out.push({ videoId: vr.videoId, title, channel,
        durationSec: parseDuration(lengthText), duration: lengthText,
        thumbnail: thumbs?.[thumbs.length - 1]?.url ?? null });
    }
  }
  for (const v of Object.values(node)) collectVideos(v, out, seen);
}
async function youtubeSearchScrape(query, fetchImpl) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { res } = await fetchSameHost(fetchImpl,
        `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
        { headers: { "user-agent": UA, accept: "text/html" },
          signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined });
      if (!res.ok) continue;
      const text = await res.text();
      const i = text.indexOf("var ytInitialData =");
      if (i < 0) continue;
      const start = text.indexOf("{", i);
      let depth = 0, end = -1, inStr = false, esc = false;
      for (let j = start; j < text.length; j++) {
        const c = text[j];
        if (esc) { esc = false; continue; }
        if (c === "\\") { esc = true; continue; }
        if (c === '"') inStr = !inStr;
        if (inStr) continue;
        if (c === "{") depth++;
        else if (c === "}" && --depth === 0) { end = j; break; }
      }
      if (end < 0) continue;
      const out = [];
      collectVideos(JSON.parse(text.slice(start, end + 1)), out, new Set());
      if (out.length) return out;
    } catch { /* retry once */ }
  }
  return [];
}
async function vlogsScrape({ festival, year, city, state }, fetchImpl, limit) {
  // Upcoming edition vlogs are past editions: search year-1 first.
  const queries = [`${festival} ${Number(year) - 1} vlog`, `${festival} vlog`,
    ...(state ? [`${festival} ${state} vlog`] : [])];
  const festNorm = normName(festival).replace(/^the /, "");
  let best = [];
  for (const q of queries) {
    const raw = await youtubeSearchScrape(q, fetchImpl);
    const picked = raw
      .filter((v) => v.durationSec >= 180 && v.durationSec <= 35 * 60 &&
        !/\b(full set|full show|full concert|multicam|live stream|livestream|4k full)\b/i.test(v.title))
      .sort((a, b) => {
        const score = (v) => (normName(v.title).includes(festNorm) ? -2 : 0) +
          (/\b(vlog|recap|experience|after ?movie|highlights)\b/i.test(v.title) ? -2 : 0);
        return score(a) - score(b);
      })
      .slice(0, Math.min(limit, 4));
    if (picked.length > best.length) best = picked;
    if (best.length >= 2) break;
  }
  return best.map((v) => ({
    videoId: v.videoId, title: v.title, channel: v.channel, channelTitle: v.channel,
    url: `https://www.youtube.com/watch?v=${v.videoId}`,
    watchUrl: `https://www.youtube.com/watch?v=${v.videoId}`,
    embedUrl: `https://www.youtube.com/embed/${v.videoId}`,
    thumbnail: v.thumbnail, thumbnailUrl: v.thumbnail, duration: v.duration,
  }));
}

export async function getVlogs({ festival, year, city = null, state = null }, { apiKey, fetchImpl = fetch, limit = 6 } = {}) {
  const searchUrl = vlogSearchUrl(festival, year, city);
  const base = { festival, year: Number(year), city, searchUrl };
  if (!apiKey) {
    const videos = await vlogsScrape({ festival, year, city, state }, fetchImpl, limit)
      .catch(() => []);
    return { ...base, videos,
      coverage: videos.length >= 4 ? "full" : videos.length ? "partial" : "none",
      warnings: videos.length ? [] : ["youtube_unavailable"] };
  }
  try {
    const params = new URLSearchParams({
      part: "snippet", type: "video", maxResults: "25", order: "relevance",
      safeSearch: "moderate", q: `"${festival}" ${year} vlog${city ? ` ${city}` : ""}`, key: apiKey,
    });
    // Manual same-host HTTPS redirects only (source-security residual):
    // the API key rides in this URL's query, so an off-host redirect
    // must never be followed (default fetch would re-send the key to
    // the target). fetchSameHost throws reason:"redirect" before
    // fetching any off-host/downgrade hop; the catch below degrades
    // to youtube_unavailable. A same-host Location is authoritative,
    // so the key is not re-appended on later hops either.
    const { res } = await fetchSameHost(fetchImpl, `https://www.googleapis.com/youtube/v3/search?${params}`, {
      headers: { accept: "application/json" },
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined,
      cf: { cacheTtl: 86400, cacheEverything: true },
    });
    if (!res.ok) throw new Error(`youtube ${res.status}`); // key never logged/echoed
    const body = await res.json();
    const videos = filterVlogs(body?.items, { festival, year, city }).slice(0, limit);
    return { ...base, videos, coverage: videos.length >= 4 ? "full" : videos.length ? "partial" : "none", warnings: [] };
  } catch {
    return { ...base, videos: [], coverage: "none", warnings: ["youtube_unavailable"] };
  }
}
