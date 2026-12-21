// Listen-more direct-profile resolution (dynamic, no hardcoded artists).
//
// Chain, fail-closed at every step — a direct profile link is emitted
// only when identity is corroborated end to end, otherwise the caller
// gets an honest exact-artist search fallback:
//   1. iTunes exact/dominance resolution (lib/itunes.js, shared with
//      artist-info) -> Apple Music artist page + Apple artist ID.
//   2. Wikidata entity joined on that Apple ID (P2850, verified on the
//      entity's own claims, not just the search index) -> MusicBrainz
//      artist ID(s) (P434).
//   3. MusicBrainz artist whose name/alias exactly matches, with a
//      single open.spotify.com/artist/<id> URL relation.
//   4. Spotify oEmbed for that artist URL, title exactly matching.
// Any ambiguity, mismatch, or upstream failure degrades that leg to
// search; it never guesses a same-name act. Folded into the existing
// artist-info function (?listen=1) — Vercel Hobby caps at 12 functions
// and the tree is at the cap. Web-standard only; fetchImpl injectable.
import { getArtistInfoDetailed } from "./itunes.js";
import { normalizeFlags } from "./provider-flags.js";
import { fetchSameHost } from "./safe-fetch.js";

const UA = "Encore/1.0 (https://encoreroo.com)";
const TIMEOUT_MS = 4500;

// Exact-name normalization: diacritics/case/punctuation fold, "&" ->
// "and", leading "the" drops. No feat-tail cut — a collab credit is
// not the solo artist.
export const normArtistName = (s) =>
  String(s ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/^the /, "");

const exactName = (a, b) => {
  const x = normArtistName(a), y = normArtistName(b);
  return x !== "" && x === y;
};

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

const SPOTIFY_ARTIST_RE = /^https:\/\/open\.spotify\.com\/artist\/([A-Za-z0-9]{22})\/?(?:[?#].*)?$/;
const MBID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Apple direct URL only when it is an artist page for the resolved ID.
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

const claimValues = (claims, prop) =>
  (Array.isArray(claims?.[prop]) ? claims[prop] : [])
    .filter((c) => c?.rank !== "deprecated")
    .map((c) => c?.mainsnak?.datavalue?.value)
    .filter((v) => typeof v === "string" && v !== "");

// Wikidata: find entities claiming this Apple ID, verify the claim on
// each entity, and collect their MusicBrainz IDs. Returns
// { mbids, degraded } — degraded marks an upstream failure (vs a
// genuine no-join) so the route does not day-cache a transient miss.
async function wikidataMbids(appleId, fetchImpl) {
  const search = await fetchJson(fetchImpl,
    "https://www.wikidata.org/w/api.php?" + new URLSearchParams({
      action: "query", list: "search",
      srsearch: `haswbstatement:P2850=${appleId}`,
      format: "json", srlimit: "5",
    }));
  if (search?.error) throw new Error("wikidata api error");
  const qids = (search?.query?.search ?? [])
    .map((s) => s?.title)
    .filter((t) => typeof t === "string" && /^Q\d+$/.test(t))
    .slice(0, 5);
  const mbids = [];
  // Single-property wbgetclaims (wbgetentities claims is ~100KB for a
  // famous artist; these are a few hundred bytes each).
  const claimsFor = async (qid, property) => {
    const data = await fetchJson(fetchImpl,
      "https://www.wikidata.org/w/api.php?" + new URLSearchParams({
        action: "wbgetclaims", entity: qid, property, format: "json",
      }));
    if (data?.error) throw new Error("wikidata api error");
    return claimValues(data?.claims, property);
  };
  for (const qid of qids) {
    if (!(await claimsFor(qid, "P2850")).includes(String(appleId))) continue;
    for (const mbid of await claimsFor(qid, "P434"))
      if (MBID_RE.test(mbid) && !mbids.includes(mbid.toLowerCase()))
        mbids.push(mbid.toLowerCase());
  }
  return mbids.slice(0, 3);
}

// MusicBrainz: exact name/alias label + exactly one Spotify artist
// relation. Returns the Spotify artist ID or null.
async function musicBrainzSpotifyId(mbid, artist, fetchImpl) {
  const data = await fetchJson(fetchImpl,
    `https://musicbrainz.org/ws/2/artist/${mbid}?inc=url-rels+aliases&fmt=json`);
  const labels = [data?.name,
    ...(Array.isArray(data?.aliases) ? data.aliases.map((a) => a?.name) : [])];
  if (!labels.some((l) => exactName(l, artist))) return null;
  const ids = new Set();
  for (const rel of Array.isArray(data?.relations) ? data.relations : []) {
    const m = SPOTIFY_ARTIST_RE.exec(rel?.url?.resource ?? "");
    if (m) ids.add(m[1]);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

// Spotify oEmbed: the profile must exist and its title must be the
// exact artist. This is the final identity gate before a direct link.
async function spotifyOembedExact(spotifyId, artist, fetchImpl) {
  const url = `https://open.spotify.com/artist/${spotifyId}`;
  const data = await fetchJson(fetchImpl,
    `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`);
  if (!exactName(data?.title, artist)) return false;
  if (typeof data?.iframe_url === "string" &&
      !data.iframe_url.includes(`/embed/artist/${spotifyId}`)) return false;
  return true;
}

// -> { artist, status, degraded, links: {spotify, apple, youtube} }
// status: ok (both direct) | partial (one direct) | fallback (search
// only, genuinely unresolved) | down (upstream failure, search only).
// degraded=true whenever an upstream leg failed and a direct link is
// missing, so the route short-caches instead of cementing the miss.
export async function resolveListenMore(artist, { fetchImpl = fetch, flags, country = "US" } = {}) {
  const name = String(artist ?? "").trim();
  const links = listenFallbackLinks(name);
  const done = (status, degraded) => ({ artist: name, status, degraded, links });
  if (!name) return done("fallback", false);
  // iTunes flag is the kill switch for this whole chain: off means no
  // upstream request at all, search links only.
  if (!normalizeFlags(flags).itunes) return done("fallback", false);

  let info = null, degraded = false;
  try {
    const detailed = await getArtistInfoDetailed(name,
      { country, fetchImpl, flags });
    info = detailed?.info ?? null;
    if (detailed?.status === "down") degraded = true;
  } catch { degraded = true; }
  if (!info?.itunesArtistId)
    return done(degraded ? "down" : "fallback", degraded);

  const apple = appleDirectUrl(info.appleUrl, info.itunesArtistId);
  if (apple) links.apple = { href: apple, direct: true };

  try {
    const mbids = await wikidataMbids(info.itunesArtistId, fetchImpl);
    for (const mbid of mbids) {
      const spotifyId = await musicBrainzSpotifyId(mbid, name, fetchImpl);
      if (!spotifyId) continue;
      if (await spotifyOembedExact(spotifyId, name, fetchImpl)) {
        links.spotify = {
          href: `https://open.spotify.com/artist/${spotifyId}`, direct: true,
        };
        break;
      }
    }
  } catch { degraded = true; }

  const directCount = (links.spotify.direct ? 1 : 0) + (links.apple.direct ? 1 : 0);
  if (directCount === 2) return done("ok", false);
  if (directCount === 1) return done("partial", degraded);
  return done(degraded ? "down" : "fallback", degraded);
}
