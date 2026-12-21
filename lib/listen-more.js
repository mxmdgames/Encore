// Listen-more direct-profile resolution (dynamic, no hardcoded artists).
//
// Identity comes from lib/artist-identity.js (iTunes exact/dominance
// -> Apple ID anchor -> Wikidata P2850 join -> MusicBrainz, with a
// MusicBrainz-direct fallback for artists with no Wikidata entity,
// accepted only when its relations carry the same Apple ID). This
// module turns that identity into links, fail-closed:
//   - Apple direct only for an artist page matching the anchor ID.
//   - Spotify direct only for a candidate ID whose oEmbed title
//     exactly matches, and only when exactly one candidate does
//     (duplicate profiles / source conflicts disambiguate here; two
//     exact titles stay ambiguous and fail closed to search).
// Anything uncorroborated degrades that leg to an honest
// exact-artist search fallback; it never guesses a same-name act.
// Folded into the existing artist-info function (?listen=1) —
// Vercel Hobby caps at 12 functions and the tree is at the cap.
// Web-standard only; fetchImpl injectable.
import {
  resolveArtistIdentity, exactArtistName,
} from "./artist-identity.js";
import { fetchSameHost } from "./safe-fetch.js";

export { normArtistName } from "./artist-identity.js";

const UA = "Encore/1.0 (https://encoreroo.com)";
const TIMEOUT_MS = 4500;

// Search fallbacks use the actual artist name, unquoted. Spotify
// search is /search/<artist> — never a /artists suffix.
export function listenFallbackLinks(artist) {
  const q = encodeURIComponent(String(artist ?? "").trim());
  return {
    spotify: { href: `https://open.spotify.com/search/${q}`, direct: false },
    apple: { href: `https://music.apple.com/us/search?term=${q}`, direct: false },
    youtube: { href: `https://www.youtube.com/results?search_query=${q}`, direct: false },
  };
}

// Apple direct URL only when it is an artist page for the anchor ID.
function appleDirectUrl(appleUrl, appleId) {
  if (typeof appleUrl !== "string" || appleId == null) return null;
  let u;
  try { u = new URL(appleUrl); } catch { return null; }
  if (u.protocol !== "https:" || u.hostname !== "music.apple.com") return null;
  const m = /^\/[a-z]{2}\/artist\/[^/]+\/(\d+)\/?$/.exec(u.pathname);
  if (!m || m[1] !== String(appleId)) return null;
  return `https://music.apple.com${u.pathname.replace(/\/$/, "")}`;
}

async function fetchJson(fetchImpl, url) {
  const { res } = await fetchSameHost(fetchImpl, url, {
    headers: { accept: "application/json", "user-agent": UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    try { await res.body?.cancel?.(); } catch { /* mock/closed */ }
    const err = new Error(`upstream ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// Spotify oEmbed: the profile must exist and its title must be the
// exact artist. This is the final identity gate before a direct link.
async function spotifyOembedExact(spotifyId, artist, fetchImpl) {
  const url = `https://open.spotify.com/artist/${spotifyId}`;
  const data = await fetchJson(fetchImpl,
    `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`);
  if (!exactArtistName(data?.title, artist)) return false;
  if (typeof data?.iframe_url === "string" &&
      !data.iframe_url.includes(`/embed/artist/${spotifyId}`)) return false;
  return true;
}

// Among candidate Spotify IDs, the direct profile is the one whose
// oEmbed title exactly matches — and only when exactly one does.
async function spotifyDirectFromIds(ids, artist, fetchImpl) {
  const exact = [];
  for (const id of [...new Set(ids)].slice(0, 4))
    if (await spotifyOembedExact(id, artist, fetchImpl)) exact.push(id);
  return exact.length === 1 ? exact[0] : null;
}

// -> { artist, status, degraded, links: {spotify, apple, youtube} }
// status: ok (both direct) | partial (one direct) | fallback (search
// only, genuinely unresolved) | down (upstream failure, search only).
// degraded=true whenever an upstream leg failed and a direct link is
// missing, so the route short-caches instead of cementing the miss.
export async function resolveListenMore(artist, {
  fetchImpl = fetch, flags, country = "US",
  sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const name = String(artist ?? "").trim();
  const links = listenFallbackLinks(name);
  const done = (status, degraded) => ({ artist: name, status, degraded, links });
  if (!name) return done("fallback", false);

  let identity;
  try {
    identity = await resolveArtistIdentity(name,
      { fetchImpl, flags, country, sleepImpl });
  } catch {
    return done("down", true);
  }
  let degraded = identity.degraded;
  if (!identity.appleId)
    return done(degraded ? "down" : "fallback", degraded);

  const apple = appleDirectUrl(identity.appleUrl, identity.appleId);
  if (apple) links.apple = { href: apple, direct: true };

  if (identity.spotifyIds.length) {
    try {
      const spotifyId =
        await spotifyDirectFromIds(identity.spotifyIds, name, fetchImpl);
      if (spotifyId)
        links.spotify = {
          href: `https://open.spotify.com/artist/${spotifyId}`, direct: true,
        };
    } catch { degraded = true; }
  }

  const directCount = (links.spotify.direct ? 1 : 0) + (links.apple.direct ? 1 : 0);
  if (directCount === 2) return done("ok", false);
  if (directCount === 1) return done("partial", degraded);
  return done(degraded ? "down" : "fallback", degraded);
}
