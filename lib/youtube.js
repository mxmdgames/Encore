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

export async function getVlogs({ festival, year, city = null }, { apiKey, fetchImpl = fetch, limit = 6 } = {}) {
  const searchUrl = vlogSearchUrl(festival, year, city);
  const base = { festival, year: Number(year), city, searchUrl };
  if (!apiKey) return { ...base, videos: [], coverage: "unconfigured", warnings: ["youtube_unconfigured"] };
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
