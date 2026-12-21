// Artist identity resolution (dynamic, no hardcoded artists).
//
// Pipeline, fail-closed at every step — an ID is emitted only when
// identity is corroborated end to end; missing beats wrong:
//   1. iTunes exact/dominance resolution (lib/itunes.js, shared with
//      artist-info) -> Apple Music artist ID (the anchor).
//   2. Wikidata entity joined on that Apple ID (P2850, verified on
//      the entity's own claims, never label search) -> MusicBrainz
//      IDs (P434), Spotify (P1902), Bandsintown (P7195), Songkick
//      (P3478), official website (P856).
//   3. MusicBrainz artist(s) named by P434 whose name/alias exactly
//      matches and whose URL relations do not contradict the Apple
//      anchor -> Spotify/Bandsintown/Songkick/official/Facebook/
//      Instagram relations.
//   4. MusicBrainz-direct fallback (artists with no Wikidata entity,
//      or a verified entity with no P434, or an exact MusicBrainz
//      artist with no Spotify relation): search MusicBrainz by exact
//      name and accept a candidate ONLY if its URL relations contain
//      the same Apple Music artist ID and no different one. A
//      same-name/tribute act without that corroboration is rejected.
// Wikidata and MusicBrainz parts are merged; single-valued fields
// that disagree are dropped, and disagreeing Spotify IDs are kept
// as flagged candidates for the caller's exact-title oEmbed gate
// (lib/listen-more.js) — exactly one exact title may win, otherwise
// the caller fails closed to search. `spotifyId` here is only the
// unambiguous single candidate; it is NOT direct-link verified
// until that oEmbed gate passes.
// `degraded=true` means an upstream leg failed, so absent fields may
// be unknown rather than genuinely absent; callers short-cache
// degraded results instead of cementing the miss. Web-standard
// only; fetchImpl/sleepImpl injectable for tests.
import { getArtistInfoDetailed } from "./itunes.js";
import { normalizeFlags } from "./provider-flags.js";
import { fetchSameHost } from "./safe-fetch.js";

const UA = "Encore/1.0 (https://encoreroo.com)";
const TIMEOUT_MS = 4500;
// MusicBrainz asks for ~1 request/second per IP; space direct-lane
// requests (search -> details) and the one busy retry accordingly.
const MB_SPACING_MS = 1100;
const MB_DIRECT_MAX_CANDIDATES = 5;

// Exact-name normalization: diacritics/case/punctuation fold, "&" ->
// "and", leading "the" drops. No feat-tail cut — a collab credit is
// not the solo artist.
export const normArtistName = (s) =>
  String(s ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/^the /, "");

export const exactArtistName = (a, b) => {
  const x = normArtistName(a), y = normArtistName(b);
  return x !== "" && x === y;
};

const SPOTIFY_ID_RE = /^[A-Za-z0-9]{22}$/;
const SPOTIFY_ARTIST_RE = /^https:\/\/open\.spotify\.com\/artist\/([A-Za-z0-9]{22})\/?(?:[?#].*)?$/;
const MBID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_ID_RE = /^\d+$/;

const parseUrl = (value) => {
  if (typeof value !== "string") return null;
  try {
    const u = new URL(value);
    if ((u.protocol !== "https:" && u.protocol !== "http:") ||
        u.username || u.password) return null;
    return u;
  } catch { return null; }
};

// Apple Music artist ID from a MusicBrainz URL relation. Accepted
// shapes (all seen in the wild):
//   music.apple.com/<cc>/artist/<slug>/<id>
//   music.apple.com/<cc>/artist/<id>
//   itunes.apple.com/<cc>/artist/<slug>/id<id>
//   itunes.apple.com/<cc>/artist/id<id>
// Album/song paths and other hosts are not artist identity.
export function parseAppleArtistId(value) {
  const u = parseUrl(value);
  if (!u) return null;
  if (u.hostname === "music.apple.com") {
    const m = /^(?:\/[a-z]{2})?\/artist\/(?:[^/]+\/)?(\d+)\/?$/.exec(u.pathname);
    return m ? m[1] : null;
  }
  if (u.hostname === "itunes.apple.com") {
    const m = /^(?:\/[a-z]{2})?\/artist\/(?:[^/]+\/)?id(\d+)\/?$/.exec(u.pathname);
    return m ? m[1] : null;
  }
  return null;
}

export function parseSpotifyArtistId(value) {
  const m = SPOTIFY_ARTIST_RE.exec(typeof value === "string" ? value : "");
  return m ? m[1] : null;
}

// Bandsintown artist ID from a relation URL (.../a/<id>) or a bare
// Wikidata P7195 value. Songkick likewise (.../artists/<id>[-slug],
// P3478). Anything else is not an ID we trust.
export function parseBandsintownId(value) {
  if (typeof value === "string" && NUMERIC_ID_RE.test(value)) return value;
  const u = parseUrl(value);
  if (!u || !/(^|\.)bandsintown\.com$/.test(u.hostname)) return null;
  const m = /^\/(?:a|artist)\/(\d+)\/?$/.exec(u.pathname);
  return m ? m[1] : null;
}

export function parseSongkickId(value) {
  if (typeof value === "string" && NUMERIC_ID_RE.test(value)) return value;
  const u = parseUrl(value);
  if (!u || !/(^|\.)songkick\.com$/.test(u.hostname)) return null;
  const m = /^\/artists\/(\d+)(?:-[^/]*)?\/?$/.exec(u.pathname);
  return m ? m[1] : null;
}

const FACEBOOK_RESERVED = new Set([
  "sharer.php", "dialog", "login", "plugins", "tr", "events",
  "groups", "watch", "marketplace", "help",
]);
const INSTAGRAM_RESERVED = new Set([
  "p", "reel", "reels", "explore", "accounts", "stories", "tv",
]);

// Canonical social profile URL, or null. Reserved paths (posts,
// sharers, login) are not artist profiles.
export function normalizeSocialUrl(value) {
  const u = parseUrl(value);
  if (!u) return null;
  const segments = u.pathname.split("/").filter(Boolean);
  if (/(^|\.)facebook\.com$/.test(u.hostname)) {
    if (!segments.length || FACEBOOK_RESERVED.has(segments[0].toLowerCase()))
      return null;
    // facebook.com/pages/<name>/<id> keeps both segments; a plain
    // page keeps its first segment only.
    const path = segments[0].toLowerCase() === "pages" && segments.length >= 3
      ? segments.slice(0, 3).join("/") : segments[0];
    return `https://www.facebook.com/${path}`;
  }
  if (/(^|\.)instagram\.com$/.test(u.hostname)) {
    if (segments.length !== 1 ||
        INSTAGRAM_RESERVED.has(segments[0].toLowerCase())) return null;
    return `https://www.instagram.com/${segments[0]}`;
  }
  return null;
}

// Official-site URL: http(s), no credentials, normalized for
// conflict comparison (host case, trailing slash). Scheme is kept
// as stated — upgrading http could point at a dead vhost.
export function normalizeOfficialUrl(value) {
  const u = parseUrl(value);
  if (!u || u.port) return null;
  u.hash = "";
  u.search = "";
  return u.href.replace(/\/$/, "");
}

const emptyPart = () => ({
  spotifyIds: [], bandsintownIds: [], songkickIds: [],
  officialUrls: [], facebookUrls: [], instagramUrls: [],
});

const pushUnique = (list, value) => {
  if (value && !list.includes(value)) list.push(value);
};

// Pure: MusicBrainz URL relations -> identity part (+ the Apple IDs
// they claim, for anchor corroboration/conflict checks).
export function identityFromMusicBrainzRelations(relations) {
  const part = emptyPart();
  const appleIds = [];
  for (const rel of Array.isArray(relations) ? relations : []) {
    const resource = rel?.url?.resource;
    if (typeof resource !== "string") continue;
    pushUnique(appleIds, parseAppleArtistId(resource));
    pushUnique(part.spotifyIds, parseSpotifyArtistId(resource));
    pushUnique(part.bandsintownIds, parseBandsintownId(resource));
    pushUnique(part.songkickIds, parseSongkickId(resource));
    const social = normalizeSocialUrl(resource);
    if (social?.startsWith("https://www.facebook.com/"))
      pushUnique(part.facebookUrls, social);
    else if (social?.startsWith("https://www.instagram.com/"))
      pushUnique(part.instagramUrls, social);
    else if (rel?.type === "official homepage" &&
        !parseAppleArtistId(resource) && !parseSpotifyArtistId(resource) &&
        !parseBandsintownId(resource) && !parseSongkickId(resource))
      pushUnique(part.officialUrls, normalizeOfficialUrl(resource));
  }
  return { part, appleIds };
}

// Pure: raw Wikidata claim values by property -> identity part +
// MusicBrainz IDs. Values are validated per property; junk drops.
export function identityFromWikidataClaims(claimsByProperty = {}) {
  const part = emptyPart();
  const musicBrainzIds = [];
  for (const v of claimsByProperty.P434 ?? [])
    if (typeof v === "string" && MBID_RE.test(v))
      pushUnique(musicBrainzIds, v.toLowerCase());
  for (const v of claimsByProperty.P1902 ?? [])
    if (typeof v === "string" && SPOTIFY_ID_RE.test(v))
      pushUnique(part.spotifyIds, v);
  for (const v of claimsByProperty.P7195 ?? [])
    pushUnique(part.bandsintownIds, parseBandsintownId(v));
  for (const v of claimsByProperty.P3478 ?? [])
    pushUnique(part.songkickIds, parseSongkickId(v));
  for (const v of claimsByProperty.P856 ?? [])
    pushUnique(part.officialUrls, normalizeOfficialUrl(v));
  return { part, musicBrainzIds };
}

const combineParts = (...parts) => {
  const out = emptyPart();
  for (const part of parts)
    for (const key of Object.keys(out))
      for (const v of part?.[key] ?? []) pushUnique(out[key], v);
  return out;
};

const sameSet = (a, b) =>
  a.length === b.length && a.every((v) => b.includes(v));

// Pure merge of the Wikidata part with the MusicBrainz part(s).
// Single-valued fields: exactly one distinct value across sources
// wins; disagreement drops the field and records the conflict.
// Spotify: candidate union is kept for the oEmbed exact-title
// gate, flagged when the two sources disagree.
export function mergeIdentityParts(wikidataPart, musicBrainzPart) {
  const wiki = combineParts(wikidataPart ?? emptyPart());
  const mb = combineParts(musicBrainzPart ?? emptyPart());
  const conflicts = [];
  const single = (key, label) => {
    const values = [...new Set([...wiki[key], ...mb[key]])];
    if (values.length === 1) return values[0];
    if (values.length > 1) conflicts.push(label);
    return null;
  };
  const spotifyIds = [...new Set([...wiki.spotifyIds, ...mb.spotifyIds])]
    .slice(0, 4);
  const spotifyConflict = wiki.spotifyIds.length > 0 &&
    mb.spotifyIds.length > 0 && !sameSet(wiki.spotifyIds, mb.spotifyIds);
  if (spotifyConflict) conflicts.push("spotify");
  return {
    spotifyIds,
    spotifyId: spotifyIds.length === 1 && !spotifyConflict
      ? spotifyIds[0] : null,
    spotifyConflict,
    bandsintownId: single("bandsintownIds", "bandsintown"),
    songkickId: single("songkickIds", "songkick"),
    officialUrl: single("officialUrls", "official"),
    facebookUrl: single("facebookUrls", "facebook"),
    instagramUrl: single("instagramUrls", "instagram"),
    conflicts,
  };
}

async function fetchJson(fetchImpl, url, timeoutMs = TIMEOUT_MS) {
  const { res } = await fetchSameHost(fetchImpl, url, {
    headers: { accept: "application/json", "user-agent": UA },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    try { await res.body?.cancel?.(); } catch { /* mock/closed */ }
    const err = new Error(`upstream ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// MusicBrainz rate-limits to ~1 req/s per IP and shared cloud
// egress makes 503 "busy" common (the search zone sheds load
// hardest); spaced retries, then throw. Big-relation artists can
// take >5s; the route budget is 30s and the result caches.
async function fetchMusicBrainz(fetchImpl, url, sleepImpl, attempts = 2) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchJson(fetchImpl, url, 8000);
    } catch (err) {
      if ((err?.status !== 503 && err?.status !== 429) ||
          attempt >= attempts) throw err;
      await sleepImpl(MB_SPACING_MS);
    }
  }
}

const claimValues = (claims, prop) =>
  (Array.isArray(claims?.[prop]) ? claims[prop] : [])
    .filter((c) => c?.rank !== "deprecated")
    .map((c) => c?.mainsnak?.datavalue?.value)
    .filter((v) => typeof v === "string" && v !== "");

// Single-property wbgetclaims (wbgetentities claims is ~100KB for a
// famous artist; these are a few hundred bytes each).
async function wikidataClaims(fetchImpl, qid, property) {
  const data = await fetchJson(fetchImpl,
    "https://www.wikidata.org/w/api.php?" + new URLSearchParams({
      action: "wbgetclaims", entity: qid, property, format: "json",
    }));
  if (data?.error) throw new Error("wikidata api error");
  return claimValues(data?.claims, property);
}

// Wikidata join on the Apple ID anchor. Search/verify/P434 failures
// throw (identity-bearing legs; caller marks degraded and emits no
// direct IDs). The extra identity props (Bandsintown/Songkick/
// official) are best-effort: a failure there marks `extraDegraded`
// and leaves those fields unknown without killing a corroborated
// Spotify path. P1902 is fetched separately by the caller, only
// when it can corroborate or conflict-check a candidate — a label
// mismatch must never reach it.
async function wikidataJoin(appleId, fetchImpl) {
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
  const verifiedQids = [];
  const claims = { P434: [], P7195: [], P3478: [], P856: [] };
  let extraDegraded = false;
  for (const qid of qids) {
    if (!(await wikidataClaims(fetchImpl, qid, "P2850")).includes(String(appleId)))
      continue;
    verifiedQids.push(qid);
    claims.P434.push(...await wikidataClaims(fetchImpl, qid, "P434"));
    for (const prop of ["P7195", "P3478", "P856"]) {
      try {
        claims[prop].push(...await wikidataClaims(fetchImpl, qid, prop));
      } catch { extraDegraded = true; }
    }
  }
  const { part, musicBrainzIds } = identityFromWikidataClaims(claims);
  return {
    searchCount: qids.length, verifiedQids,
    musicBrainzIds: musicBrainzIds.slice(0, 3), part, extraDegraded,
  };
}

async function wikidataSpotifyIds(fetchImpl, qids) {
  const ids = [];
  for (const qid of qids)
    for (const id of await wikidataClaims(fetchImpl, qid, "P1902"))
      if (SPOTIFY_ID_RE.test(id)) pushUnique(ids, id);
  return ids;
}

const mbLabels = (data) => [data?.name,
  ...(Array.isArray(data?.aliases) ? data.aliases.map((a) => a?.name) : [])];

const mbArtistUrl = (mbid) =>
  `https://musicbrainz.org/ws/2/artist/${mbid}?inc=url-rels+aliases&fmt=json`;

// Evaluate one MusicBrainz artist record against the anchor.
// Accepted only on exact name/alias and no contradicting Apple ID
// in its relations. `requireApple` (direct lane) additionally
// demands the anchor itself be present in the relations.
function evaluateMusicBrainzArtist(data, artist, appleId, { requireApple }) {
  if (!mbLabels(data).some((l) => exactArtistName(l, artist)))
    return { accepted: false, reason: "label_mismatch", part: emptyPart() };
  const { part, appleIds } = identityFromMusicBrainzRelations(data?.relations);
  if (appleIds.some((id) => id !== String(appleId)))
    return { accepted: false, reason: "apple_conflict", part: emptyPart() };
  if (requireApple && !appleIds.includes(String(appleId)))
    return { accepted: false, reason: "apple_uncorroborated", part: emptyPart() };
  return { accepted: true, reason: null, part };
}

const luceneEscape = (s) =>
  String(s).replace(/([+\-!(){}\[\]^"~*?:\\/]|&&|\|\|)/g, "\\$1");

// MusicBrainz-direct fallback: exact-name search, then each exact
// candidate's relations must corroborate the Apple anchor. More
// than one accepted candidate (or more exact candidates than we
// will inspect) is ambiguity and fails closed with no IDs. Any
// upstream failure throws — a half-inspected candidate set cannot
// prove uniqueness — and the caller marks degraded.
async function musicBrainzDirect(artist, appleId, fetchImpl, sleepImpl) {
  const query = `artist:"${luceneEscape(artist)}"`;
  const search = await fetchMusicBrainz(fetchImpl,
    "https://musicbrainz.org/ws/2/artist/?" + new URLSearchParams({
      query, fmt: "json", limit: "25",
    }), sleepImpl, 3);
  if (!Array.isArray(search?.artists))
    throw new Error("musicbrainz malformed search");
  const seen = new Set();
  const candidates = [];
  for (const entry of search.artists) {
    const mbid = typeof entry?.id === "string" ? entry.id.toLowerCase() : null;
    if (!mbid || !MBID_RE.test(mbid) || seen.has(mbid)) continue;
    seen.add(mbid);
    if (mbLabels(entry).some((l) => exactArtistName(l, artist)))
      candidates.push(mbid);
  }
  if (candidates.length > MB_DIRECT_MAX_CANDIDATES)
    return { acceptedMbid: null, part: emptyPart(), ambiguous: true };
  const accepted = [];
  for (const mbid of candidates) {
    await sleepImpl(MB_SPACING_MS);
    // No fallback behind the direct lane: one extra spaced attempt
    // against MusicBrainz load-shedding before degrading.
    const data = await fetchMusicBrainz(
      fetchImpl, mbArtistUrl(mbid), sleepImpl, 3);
    const verdict = evaluateMusicBrainzArtist(
      data, artist, appleId, { requireApple: true });
    if (verdict.accepted) accepted.push({ mbid, part: verdict.part });
  }
  if (accepted.length !== 1)
    return {
      acceptedMbid: null, part: emptyPart(),
      ambiguous: accepted.length > 1,
    };
  return { acceptedMbid: accepted[0].mbid, part: accepted[0].part, ambiguous: false };
}

// -> { artist, status, degraded, reason, appleId, appleUrl,
//      resolvedName, spotifyIds, spotifyId, spotifyConflict,
//      bandsintownId, songkickId, officialUrl, facebookUrl,
//      instagramUrl, musicBrainzIds, wikidataIds, conflicts,
//      sources: { wikidata, musicBrainz, musicBrainzDirect } }
// status: resolved (anchor + Spotify candidate[s]) | partial
// (anchor, no Spotify candidate) | unresolved (no anchor, genuine)
// | down (no anchor, upstream failure).
export async function resolveArtistIdentity(artist, {
  fetchImpl = fetch, flags, country = "US",
  sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const name = String(artist ?? "").trim();
  const base = {
    artist: name, status: "unresolved", degraded: false, reason: null,
    appleId: null, appleUrl: null, resolvedName: null,
    spotifyIds: [], spotifyId: null, spotifyConflict: false,
    bandsintownId: null, songkickId: null, officialUrl: null,
    facebookUrl: null, instagramUrl: null,
    musicBrainzIds: [], wikidataIds: [], conflicts: [],
    sources: { wikidata: false, musicBrainz: false, musicBrainzDirect: false },
  };
  if (!name) return { ...base, reason: "empty_name" };
  // iTunes flag is the kill switch for this whole chain: off means
  // no upstream request at all.
  if (!normalizeFlags(flags).itunes) return { ...base, reason: "flag_off" };

  let info = null, degraded = false;
  try {
    const detailed = await getArtistInfoDetailed(name,
      { country, fetchImpl, flags });
    info = detailed?.info ?? null;
    if (detailed?.status === "down") degraded = true;
  } catch { degraded = true; }
  if (!info?.itunesArtistId)
    return {
      ...base, degraded,
      status: degraded ? "down" : "unresolved",
      reason: degraded ? "itunes_down" : "artist_unresolved",
    };
  const appleId = String(info.itunesArtistId);
  const anchored = {
    ...base, appleId, appleUrl: info.appleUrl ?? null,
    resolvedName: info.name ?? null,
  };

  let wikidata;
  try {
    wikidata = await wikidataJoin(appleId, fetchImpl);
  } catch {
    // Wikidata leg down: no direct IDs, no MusicBrainz-direct guess
    // around it — degraded so the miss is short-cached.
    return { ...anchored, status: "partial", degraded: true, reason: "wikidata_down" };
  }
  if (wikidata.extraDegraded) degraded = true;
  anchored.wikidataIds = wikidata.verifiedQids;
  anchored.sources.wikidata = wikidata.verifiedQids.length > 0;
  if (wikidata.searchCount > 0 && !wikidata.verifiedQids.length) {
    // The search index claims an entity for this Apple ID but its
    // own claims do not verify: conflicting upstream data, fail
    // closed rather than routing around it.
    return { ...anchored, status: "partial", degraded, reason: "wikidata_unverified" };
  }

  // MusicBrainz artists named by the verified entity.
  let mbPart = emptyPart();
  let labelExactSeen = false, musicBrainzDown = false;
  const usedMbids = [];
  for (const mbid of wikidata.musicBrainzIds) {
    try {
      const data = await fetchMusicBrainz(
        fetchImpl, mbArtistUrl(mbid), sleepImpl);
      const verdict = evaluateMusicBrainzArtist(
        data, name, appleId, { requireApple: false });
      if (verdict.accepted) {
        labelExactSeen = true;
        usedMbids.push(mbid);
        mbPart = combineParts(mbPart, verdict.part);
      }
    } catch { musicBrainzDown = true; degraded = true; }
  }
  anchored.sources.musicBrainz = usedMbids.length > 0;

  // Spotify claim (P1902) from the same verified entity: fetched
  // to corroborate/conflict-check a MusicBrainz candidate, or as
  // the fallback when MusicBrainz is down / exact-but-relationless
  // / unnamed. A pure label mismatch never reaches it.
  const wikidataPart = { ...wikidata.part, spotifyIds: [] };
  const wantP1902 = wikidata.verifiedQids.length > 0 &&
    (mbPart.spotifyIds.length > 0 || musicBrainzDown || labelExactSeen ||
     wikidata.musicBrainzIds.length === 0);
  if (wantP1902) {
    try {
      wikidataPart.spotifyIds =
        await wikidataSpotifyIds(fetchImpl, wikidata.verifiedQids);
    } catch { degraded = true; }
  }

  // MusicBrainz-direct fallback, only when the Wikidata path left
  // Spotify unresolved and MusicBrainz itself is reachable: no
  // entity at all, a verified entity naming no MusicBrainz artist,
  // or an exact MusicBrainz artist with no Spotify relation.
  let directPart = emptyPart(), directMbid = null, reason = null;
  const wantDirect = !musicBrainzDown && mbPart.spotifyIds.length === 0 &&
    (wikidata.searchCount === 0 || wikidata.musicBrainzIds.length === 0 ||
     labelExactSeen);
  if (wantDirect) {
    try {
      const direct = await musicBrainzDirect(name, appleId, fetchImpl, sleepImpl);
      if (direct.acceptedMbid) {
        directMbid = direct.acceptedMbid;
        directPart = direct.part;
        anchored.sources.musicBrainzDirect = true;
      } else if (direct.ambiguous) reason = "musicbrainz_ambiguous";
    } catch { degraded = true; reason = "musicbrainz_down"; }
  }

  const merged = mergeIdentityParts(
    wikidataPart, combineParts(mbPart, directPart));
  if (!merged.spotifyIds.length && !reason)
    reason = musicBrainzDown ? "musicbrainz_down"
      : wikidata.musicBrainzIds.length && !labelExactSeen
        ? "musicbrainz_label_mismatch" : "no_spotify_relation";
  return {
    ...anchored,
    status: merged.spotifyIds.length ? "resolved" : "partial",
    degraded,
    reason: merged.spotifyIds.length ? null : reason,
    ...merged,
    musicBrainzIds: [...new Set([
      ...wikidata.musicBrainzIds,
      ...(directMbid ? [directMbid] : []),
    ])],
  };
}
