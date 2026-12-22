// SoundCloud + Bandcamp full tracks — ported from the artifact.
// Exact-artist guards (slug + oEmbed for SoundCloud; exact band_name
// + own-slug host for Bandcamp).
//
// Native-stream resolution (2026-12-15, iOS autoplay fix):
// cross-origin embed iframes cannot autoplay on iOS Safari no matter
// the delegation, so full tracks resolve to the same public stream
// the platforms serve anonymous web listeners and play in the native
// <audio> element (autoplay/advance/lock-screen all work there).
// Bandcamp track pages carry an mp3-128 stream URL in data-tralbum;
// SoundCloud track pages carry hydration transcodings (progressive
// mp3 or plain HLS — iOS plays HLS natively). Encrypted-HLS-only
// SoundCloud tracks (DRM) and non-streaming Bandcamp tracks keep the
// official embed as fallback; nothing paywalled/DRM is circumvented.
// Stream URLs are signed and short-lived (SC ~2h, BC ~24h) while
// sampler bodies cache for a day, so tracks carry a same-origin
// /api/sampler?stream=1&url=<pageUrl> audioUrl that re-resolves
// fresh and 302s at play time.
import { normName } from "./itunes.js";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const stripThe = (s) => normName(s).replace(/^the /, "");
const JUNK = /karaoke|tribute|cover version|instrumental version|ringtone|slowed|sped up|nightcore|made famous by|originally performed by/i;
const decodeEntities = (s) => s
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const str = (v) => (typeof v === "string" && v ? v : null);

export async function soundcloudAudio(artist, { fetchImpl = fetch, onUpstreamError } = {}) {
  const res = await fetchImpl(
    `https://soundcloud.com/search/sounds?q=${encodeURIComponent(artist)}`,
    { headers: { "user-agent": UA, accept: "text/html" },
      signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined },
  ).catch(() => null);
  if (!res?.ok) {
    if (res && (res.status === 429 || res.status >= 500))
      onUpstreamError?.(res.status);
    return [];
  }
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
      streamType: null,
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
  return enrichNative(verified.filter(Boolean).slice(0, 4), fetchImpl);
}

export async function bandcampAudio(artist, knownTitles = new Set(), { fetchImpl = fetch } = {}) {
  // Edge challenge intermittently eats this call too; one retry.
  let data = null;
  for (let attempt = 0; attempt < 2 && !data?.auto; attempt++) {
    const res = await fetchImpl("https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic", {
      method: "POST",
      headers: { "user-agent": UA, "content-type": "application/json" },
      body: JSON.stringify({ search_text: artist, search_filter: "t", full_page: false, fan_id: null }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined,
    }).catch(() => null);
    data = res?.ok ? await res.json().catch(() => null) : null;
  }
  if (!data?.auto) return [];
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
      altAudioUrl: null, altSource: null, streamType: null,
      embedUrl: `https://bandcamp.com/EmbeddedPlayer/v=2/track=${r.id}/size=large` +
        "/bgcol=181818/linkcol=1db954/tracklist=false/artwork=small/transparent=true/autoplay=true/",
      pageUrl: url,
    });
    if (tracks.length >= 3) break;
  }
  return enrichNative(tracks, fetchImpl);
}

// ------------------------------------------------------------------
// Native stream resolution
// ------------------------------------------------------------------

const timeout = (ms) =>
  AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;

// Only exact track-page shapes may resolve — this is also the SSRF /
// open-redirect guard for the stream endpoint. Returns
// { provider: "soundcloud" | "bandcamp", pageUrl } or null.
export function parseStreamPageUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? ""));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password)
    return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (url.hostname === "soundcloud.com") {
    const RESERVED = new Set([
      "search", "discover", "stream", "upload", "you", "settings",
      "messages", "notifications", "charts", "tags", "pages",
    ]);
    if (parts.length !== 2 || RESERVED.has(parts[0])) return null;
    if (!/^[a-z0-9_-]+$/i.test(parts[0]) || !/^[a-z0-9_-]+$/i.test(parts[1]))
      return null;
    return {
      provider: "soundcloud",
      pageUrl: `https://soundcloud.com/${parts[0]}/${parts[1]}`,
    };
  }
  if (/^[a-z0-9-]+\.bandcamp\.com$/i.test(url.hostname)) {
    if (parts.length !== 2 || (parts[0] !== "track" && parts[0] !== "album"))
      return null;
    if (!/^[a-z0-9-]+$/i.test(parts[1])) return null;
    return {
      provider: "bandcamp",
      pageUrl: `https://${url.hostname.toLowerCase()}/${parts[0]}/${parts[1]}`,
    };
  }
  return null;
}

// Final stream hosts the redirect/proxy may point at — never arbitrary.
export const isStreamHostOk = (host) =>
  host === "t4.bcbits.com" ||
  host.endsWith(".bcbits.com") ||
  host.endsWith(".sndcdn.com") ||
  host === "playback.media-streaming.soundcloud.cloud" ||
  host.endsWith(".soundcloud.cloud");

export function streamRedirectUrl(pageUrl) {
  return `/api/sampler?stream=1&url=${encodeURIComponent(pageUrl)}`;
}

// Bandcamp: data-tralbum JSON in the track page. Pick the trackinfo
// entry whose title_link matches the page slug (album pages carry
// many); a lone entry is unambiguous. streaming=1 + mp3-128 file =
// publicly streamable; anything else stays embed-only.
export function parseBandcampStream(html, pageUrl) {
  const m = String(html ?? "").match(/data-tralbum="([^"]*)"/);
  if (!m) return null;
  let data;
  try {
    data = JSON.parse(decodeEntities(m[1]));
  } catch {
    return null;
  }
  const infos = Array.isArray(data?.trackinfo) ? data.trackinfo : [];
  const slug = new URL(pageUrl).pathname.split("/").filter(Boolean)[1] ?? "";
  const entry =
    infos.find((t) => t?.title_link === `/track/${slug}`) ??
    (infos.length === 1 ? infos[0] : null);
  const file = entry?.file?.["mp3-128"];
  if (!entry || entry.streaming !== 1 || typeof file !== "string") return null;
  let host;
  try {
    host = new URL(file).hostname;
  } catch {
    return null;
  }
  if (!isStreamHostOk(host)) return null;
  return {
    url: file,
    streamType: "mp3",
    durationSec: entry.duration > 0 ? Math.round(entry.duration) : null,
    kind: "full",
    title: str(entry.title),
  };
}

// SoundCloud: __sc_hydration carries the sound + apiClient id the web
// player itself uses. Transcoding choice, best first: progressive
// full mp3, plain-HLS full (native on iOS), progressive snipped
// (30s Go+ preview — honestly kind:"preview"), plain-HLS snipped.
// Encrypted HLS (cbc/ctr) is DRM: never touched, embed fallback.
export function parseSoundcloudSound(html, { progressiveOnly = false } = {}) {
  const m = String(html ?? "").match(
    /window\.__sc_hydration\s*=\s*(\[[\s\S]*?\]);/,
  );
  if (!m) return null;
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return null;
  }
  let sound = null;
  let clientId = null;
  for (const item of Array.isArray(data) ? data : []) {
    if (item?.hydratable === "sound") sound = item.data;
    if (item?.hydratable === "apiClient") clientId = str(item.data?.id);
  }
  if (!sound || !clientId) return null;
  const transcodings = Array.isArray(sound.media?.transcodings)
    ? sound.media.transcodings
    : [];
  const pick = (protocol, snipped) =>
    transcodings.find(
      (t) =>
        t?.format?.protocol === protocol &&
        Boolean(t.snipped) === snipped &&
        typeof t.url === "string" &&
        t.url.startsWith("https://api-v2.soundcloud.com/media/"),
    ) ?? null;
  // progressiveOnly (DJ-deck byte proxy): an HLS playlist proxied
  // alone is useless — its segments live on a no-CORS CDN and
  // decodeAudioData cannot read a playlist — so only a progressive
  // file counts; none available = null = embed fallback.
  const chosen = progressiveOnly
    ? pick("progressive", false) ?? pick("progressive", true)
    : pick("progressive", false) ??
      pick("hls", false) ??
      pick("progressive", true) ??
      pick("hls", true);
  if (!chosen) return null;
  const snipped = Boolean(chosen.snipped);
  return {
    transcodingUrl: chosen.url,
    clientId,
    streamType: chosen.format.protocol === "hls" ? "hls" : "mp3",
    durationSec:
      chosen.duration > 0 ? Math.round(chosen.duration / 1000) : null,
    kind: snipped ? "preview" : "full",
    title: str(sound.title),
    username: str(sound.user?.username),
  };
}

// Resolve a track page to a fresh signed stream URL, or null.
// { url, streamType, durationSec, kind, title }
export async function resolveNativeStream(pageUrl, { fetchImpl = fetch, onUpstreamError, progressiveOnly = false } = {}) {
  const parsed = parseStreamPageUrl(pageUrl);
  if (!parsed) return null;
  // Bandcamp's edge serves an intermittent client-challenge page
  // (observed alternating with the real page); a bounded retry
  // lands the real page. Same for any transient upstream hiccup.
  let html = "";
  let errorVoted = false;
  const voteOnce = (status) => { if (!errorVoted) { errorVoted = true; onUpstreamError?.(status); } };
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetchImpl(parsed.pageUrl, {
      headers: {
        "user-agent": UA,
        accept: "text/html,application/xhtml+xml",
        "accept-language": "en-US,en;q=0.9",
      },
      signal: timeout(8000),
    }).catch(() => null);
    if (parsed.provider === "soundcloud" && res &&
        (res.status === 429 || res.status >= 500))
      voteOnce(res.status);
    html = res?.ok ? await res.text().catch(() => "") : "";
    const usable =
      parsed.provider === "bandcamp"
        ? html.includes("data-tralbum")
        : html.includes("__sc_hydration");
    if (usable) break;
    html = "";
  }
  if (!html) return null;
  if (parsed.provider === "bandcamp")
    return parseBandcampStream(html, parsed.pageUrl);
  const sound = parseSoundcloudSound(html, { progressiveOnly });
  if (!sound) return null;
  const sep = sound.transcodingUrl.includes("?") ? "&" : "?";
  const media = await fetchImpl(
    `${sound.transcodingUrl}${sep}client_id=${encodeURIComponent(sound.clientId)}`,
    { headers: { "user-agent": UA, accept: "application/json" },
      signal: timeout(6000) },
  ).catch(() => null);
  if (media && (media.status === 429 || media.status >= 500))
    voteOnce(media.status);
  if (!media?.ok) return null;
  const body = await media.json().catch(() => null);
  const url = str(body?.url);
  if (!url) return null;
  let host;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    host = u.hostname;
  } catch {
    return null;
  }
  if (!isStreamHostOk(host)) return null;
  return {
    url,
    streamType: sound.streamType,
    durationSec: sound.durationSec,
    kind: sound.kind,
    title: sound.title,
  };
}

// Enrich discovered tracks in place: where a native stream exists,
// audioUrl becomes the fresh-resolve redirect, duration/kind become
// the platform's own truth (snipped SC = 30s preview, never "full").
// Embed URL stays on the track as the desktop/failure fallback.
async function enrichNative(tracks, fetchImpl) {
  // Concurrency 2: parallel bursts trip Bandcamp's edge challenge.
  let next = 0;
  const worker = async () => {
    while (next < tracks.length) {
      const t = tracks[next++];
      try {
        const stream = await resolveNativeStream(t.pageUrl, { fetchImpl });
        if (!stream) {
          // Bandcamp edge challenge can eat enrichment; a streaming
          // BC track is mp3-128 essentially always, and the play-time
          // redirect re-resolves (502 -> embed fallback if truly
          // non-streaming), so mark native optimistically rather
          // than caching embed-only for a day. SoundCloud kind/type
          // can't be guessed (snipped vs full, HLS vs mp3): no mark.
          if (t.source === "Bandcamp" && parseStreamPageUrl(t.pageUrl)) {
            t.audioUrl = streamRedirectUrl(t.pageUrl);
            t.streamType = "mp3";
          }
          continue;
        }
        t.audioUrl = streamRedirectUrl(t.pageUrl);
        t.streamType = stream.streamType;
        if (stream.durationSec) t.durationSec = stream.durationSec;
        t.kind = stream.kind;
      } catch {
        // native is an enhancement; embed fallback remains
      }
    }
  };
  await Promise.all([worker(), worker()]);
  return tracks;
}
