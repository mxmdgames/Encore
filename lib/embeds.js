// SoundCloud + Bandcamp full-track embeds — ported from the artifact.
// Official player embeds only, exact-artist guards (slug + oEmbed for
// SoundCloud; exact band_name + own-slug host for Bandcamp).
import { normName } from "./itunes.js";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const stripThe = (s) => normName(s).replace(/^the /, "");
const JUNK = /karaoke|tribute|cover version|instrumental version|ringtone|slowed|sped up|nightcore|made famous by|originally performed by/i;
const decodeEntities = (s) => s
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const str = (v) => (typeof v === "string" && v ? v : null);

export async function soundcloudAudio(artist, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(
    `https://soundcloud.com/search/sounds?q=${encodeURIComponent(artist)}`,
    { headers: { "user-agent": UA, accept: "text/html" },
      signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined },
  ).catch(() => null);
  if (!res?.ok) return [];
  const text = await res.text();
  const compact = stripThe(artist).replace(/ /g, "");
  const tracks = [], seen = new Set();
  for (const m of text.matchAll(/href="\/([a-z0-9_-]+)\/([a-z0-9_-]+)"[^>]*>([^<]{2,90})</g)) {
    const [, user, slug] = m;
    const title = decodeEntities(m[3].trim());
    if (!title || seen.has(slug)) continue;
    const userCompact = user.replace(/[_-]/g, "");
    const isArtist = userCompact === compact ||
      userCompact === `${compact}official` || userCompact === `official${compact}`;
    if (!isArtist || JUNK.test(title)) continue;
    seen.add(slug);
    const pageUrl = `https://soundcloud.com/${user}/${slug}`;
    tracks.push({
      id: `soundcloud:${user}/${slug}`, title, artist, album: null, artwork: null,
      durationSec: null, source: "SoundCloud", kind: "full",
      audioUrl: null, previewUrl: null, altAudioUrl: null, altSource: null,
      embedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(pageUrl)}` +
        "&color=%231db954&auto_play=true&hide_related=true&show_comments=false" +
        "&show_user=true&show_reposts=false&show_teaser=false&visual=false",
      pageUrl,
    });
    if (tracks.length >= 6) break;
  }
  const verified = await Promise.all(tracks.map(async (t) => {
    try {
      const oe = await fetchImpl(
        `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(t.pageUrl)}`,
        { headers: { "user-agent": UA },
          signal: AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined },
      ).then((r) => (r.ok ? r.json() : null));
      return oe?.author_name && stripThe(oe.author_name) === stripThe(artist) ? t : null;
    } catch { return null; }
  }));
  return verified.filter(Boolean).slice(0, 4);
}

export async function bandcampAudio(artist, knownTitles = new Set(), { fetchImpl = fetch } = {}) {
  const res = await fetchImpl("https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic", {
    method: "POST",
    headers: { "user-agent": UA, "content-type": "application/json" },
    body: JSON.stringify({ search_text: artist, search_filter: "t", full_page: false, fan_id: null }),
    signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined,
  }).catch(() => null);
  if (!res?.ok) return [];
  const data = await res.json().catch(() => null);
  const compact = stripThe(artist).replace(/ /g, "");
  const rows = (data?.auto?.results ?? []).filter((r) => {
    const band = str(r.band_name), url = str(r.item_url_path);
    if (!band || !url || stripThe(band) !== stripThe(artist)) return false;
    const host = url.match(/^https:\/\/([a-z0-9-]+)\.bandcamp\.com\//i)?.[1] ?? "";
    return host.replace(/-/g, "") === compact;
  });
  const tracks = [], seen = new Set();
  for (const r of rows) {
    const band = str(r.band_name), name = str(r.name), url = str(r.item_url_path);
    if (!band || !name || !url || typeof r.id !== "number" || JUNK.test(name)) continue;
    if (knownTitles.size > 0 && !knownTitles.has(normName(name)) && rows.length < 2) continue;
    const key = normName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    tracks.push({
      id: `bandcamp:${r.id}`, title: name, artist: band,
      album: str(r.album_name), artwork: str(r.img), durationSec: null,
      source: "Bandcamp", kind: "full", audioUrl: null, previewUrl: null,
      altAudioUrl: null, altSource: null,
      embedUrl: `https://bandcamp.com/EmbeddedPlayer/v=2/track=${r.id}/size=large` +
        "/bgcol=181818/linkcol=1db954/tracklist=false/artwork=small/transparent=true/autoplay=true/",
      pageUrl: url,
    });
    if (tracks.length >= 3) break;
  }
  return tracks;
}
