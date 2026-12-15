// iTunes Search/Lookup adapter — primary sampler + artist-info source.
// No key. Deezer is NEVER called here (flag-gated OFF pending written
// permission); no scraped previews.
// Stage A: gated by lib/provider-flags.js. `flags` omitted = all-off
// (fail closed); with iTunes off, getSampler/getArtistInfo return their
// empty shape BEFORE any fetch. Prod defaults are all-off, so this
// adapter is inert until a recorded decision enables it (plus, for
// iTunes, the badge module — not built in Stage A).
// Web-standard only. fetchImpl injectable for tests.
import { normalizeFlags, flagsFingerprint } from "./provider-flags.js";
import {
  incrementCounter, recordAudioDecision, recordSamplerOutcome,
  audioLatencyBucket, exactCandidatesBucket,
} from "./observability.js";
import {
  fetchAudioJson, audioLegError, classifyAudioError, transientOutcome,
  okOutcome, emptyOutcome, rejectedOutcome, disabledOutcome, legOutcomeMap,
} from "./audio-outcome.js";
import { classifyArtistName, isGenericArtistName } from "./generic-gate.js";
import { audioBreaker, acquireAudioLeg, recordAudioLeg } from "./audio-breaker-live.js";
import { itunesCoalescer, itunesResolveKey, itunesAlbumKey } from "./itunes-coalesce.js";
// Re-exported for existing importers; the classifier itself lives
// ONLY in lib/generic-gate.js (§7.1 — no private stoplist here).
export { classifyArtistName, isGenericArtistName };
const COUNTRIES = new Set(["US", "GB", "CA", "AU", "DE", "FR", "JP", "BR", "MX"]);
export const storefront = (c) => (COUNTRIES.has(String(c || "").toUpperCase()) ? String(c).toUpperCase() : "US");

export const normName = (s) =>
  String(s || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " and ")
    .replace(/\b(feat|featuring|ft)\b.*$/, "")
    .replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/^the /, "");

// Generic-shaped artist names fail closed in every identity-bearing
// leg below (getSampler tracks, getArtistInfo genre/albums/artwork)
// and in lib/photos.js: this tree has one catalog source, so a
// generic-tier name cannot corroborate (§7.2) and an exact-name hit
// is identity-blind. Classifier: lib/generic-gate.js (widened per
// zz-generic-gate-strengthen-1755.md §4 — Equip/Llama/two-common-
// token names included; Chris Lake stays distinctive).

export const artwork600 = (u) =>
  typeof u === "string" && u.startsWith("https://")
    ? u.replace(/\/\d+x\d+bb\./, "/600x600bb.") : null;

async function itunes(path, { fetchImpl = fetch, timeoutMs = 6000, endpoint = "fixed" } = {}) {
  // Shared provider fetch path (lib/audio-outcome.js): manual
  // same-host HTTPS redirects only, single attempt — no blind
  // 403/429 retry — and a typed leg outcome on failure, thrown as
  // audioLegError so status/Retry-After survive callers' catches
  // instead of collapsing into a bare "unavailable".
  const { outcome, body } = await fetchAudioJson("itunes", `https://itunes.apple.com${path}`, {
    fetchImpl, timeoutMs, endpoint,
    init: {
      headers: { accept: "application/json" },
      // Error statuses bounded to 60s upstream so a route-level 60s
      // negative entry cannot refill from a day-old cached error.
      // Ignored off-Cloudflare. cacheTtlByStatus support to be verified
      // on the spike deploy before relying on it.
      cf: { cacheTtl: 86400, cacheEverything: true,
        cacheTtlByStatus: { "200-299": 86400, "403": 60, "429": 60, "500-599": 60 } },
    },
  });
  // Resource 404/410: coherent empty (S0 §3.2), not a failure.
  // Unreachable for "fixed" calls — search never mints empty.
  if (outcome?.kind === "empty") return [];
  if (outcome) throw audioLegError("itunes", outcome);
  // A 200 without a results array is a contract break, not a
  // genuine empty: transient/parse (soft), never cached as empty.
  if (!Array.isArray(body?.results))
    throw audioLegError("itunes", transientOutcome("parse", { status: 200 }));
  return body.results;
}
const q = (o) => new URLSearchParams(o).toString();

// Entity-name normalization WITHOUT normName's feat-tail cut: an artist
// entity billed "A feat. B" is a collab credit, not artist A, and must
// not resolve as A. "&" still folds to "and" on both sides.
const normEntityName = (s) =>
  String(s || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/^the /, "");

// Exact-normalized-match resolution only — never guess a same-name artist.
// Dominance gate: iTunes artist search carries no popularity signal, so
// first-hit order is NOT dominance. Two or more distinct exact-match
// artistIds = ambiguous same-name acts => fail closed (null), never pick
// the first. A unique exact match is the only resolution.
async function resolveArtistDetailed(artist, { country = "US", fetchImpl } = {}) {
  const results = await itunes(`/search?${q({ term: artist, entity: "musicArtist", media: "music", limit: 10, country })}`, { fetchImpl });
  const want = normEntityName(artist);
  const exact = results.filter((r) => r.artistId && normEntityName(r.artistName) === want);
  const byId = new Map(exact.map((r) => [r.artistId, r]));
  const candidates = [...byId.values()].map((r) => ({
    id: r.artistId, name: r.artistName,
    genre: r.primaryGenreName ?? null, appleUrl: r.artistLinkUrl ?? null,
  }));
  if (candidates.length === 0)
    return { status: "none", candidates, resolved: null, reason: "artist_unresolved" };
  if (candidates.length > 1)
    return { status: "ambiguous", candidates, resolved: null, reason: "artist_ambiguous" };
  return { status: "unique", candidates, resolved: candidates[0], reason: null };
}
// Shared-resolve coalescing (zz-itunes-shared-resolve-0141.md): the
// sampler, info and photos-artwork legs share one artist search and
// info/photos share one album lookup per isolate (in-flight + 60 s
// settled-success memo, failures never memoized), cutting an artist
// page 6 -> 3 iTunes calls. Effective coalescer: an explicitly
// injected one (tests), else the singleton — but a caller injecting
// fetchImpl without a coalescer gets NO sharing, so existing test
// stubs can never leak results into each other; prod routes inject
// neither and get the singleton. `coalescer: null` disables sharing.
// The half-open probe bypasses sharing entirely (fresh evidence).
const effectiveCoalescer = (coalescer, fetchImpl) =>
  coalescer !== undefined ? coalescer : fetchImpl ? null : itunesCoalescer;

// Shared values are frozen: joiner legs must never mutate the
// owner's detail/albums (json serialization is unaffected).
const freezeDetail = (d) => {
  for (const c of d.candidates) Object.freeze(c);
  Object.freeze(d.candidates);
  if (d.resolved) Object.freeze(d.resolved);
  return Object.freeze(d);
};

function sharedResolve(coalescer, artist, { country, fetchImpl, fp, probe }) {
  const run = () => resolveArtistDetailed(artist, { country, fetchImpl }).then(freezeDetail);
  if (!coalescer || probe) return { promise: run(), owner: true, joined: null };
  return coalescer.shareResolve(itunesResolveKey({ artist, country, fp }), run);
}

async function fetchAlbums(resolvedId, { country, fetchImpl }) {
  const rows = await itunes(`/lookup?${q({ id: resolvedId, entity: "album", limit: 10, country })}`, { fetchImpl, endpoint: "resource" });
  const albums = rows.filter((r) => r.wrapperType === "collection")
    .sort((a, b) => String(b.releaseDate).localeCompare(String(a.releaseDate)))
    .slice(0, 6)
    .map((a) => Object.freeze({
      title: a.collectionName, year: a.releaseDate ? Number(String(a.releaseDate).slice(0, 4)) : null,
      url: a.collectionViewUrl ?? null, artwork: artwork600(a.artworkUrl100),
      genre: a.primaryGenreName ?? null, collectionId: a.collectionId ?? null,
      releaseDate: a.releaseDate ?? null, trackCount: a.trackCount ?? null,
    }));
  return Object.freeze({
    albums: Object.freeze(albums),
    artwork: albums.find((a) => a.artwork)?.artwork ?? null,
  });
}

function sharedAlbums(coalescer, resolvedId, { country, fetchImpl, fp, probe }) {
  const run = () => fetchAlbums(resolvedId, { country, fetchImpl });
  if (!coalescer || probe) return { promise: run(), owner: true, joined: null };
  return coalescer.shareAlbum(itunesAlbumKey({ artistId: resolvedId, country, fp }), run);
}

// One network observation votes once: a leg that owned no sub-call
// it attempted (pure joiner) records vote-"none" — its typed
// legOutcome kind/status/cache behavior is unchanged.
const downgradeJoinerVote = (outcome, ownedSubcall) =>
  ownedSubcall ? outcome
    : Object.freeze({ ...outcome, breakerVote: "none", resetStreak: false });

const JUNK = /karaoke|tribute|cover version|instrumental version|ringtone|slowed|sped up|nightcore|8d audio|reverb version|made famous by|originally performed by/;
const COLL_JUNK = /karaoke|tribute to|piano tribute|string quartet tribute/;
const dedupeKey = (t) => normName(String(t).replace(/\((feat|featuring|with)[^)]*\)/gi, "").replace(/\s*-\s*(remaster.*|live.*|remix.*)$/i, ""));

// Credited-artist match for a track billing. Lead/co-billing counts
// ("A & B", "B & A", "A and B", "A, B", "A feat. B"); featured credit
// never does ("B feat. A" is B's track). The full-billing exact check
// runs FIRST so duo/group names containing "&", "," or "and"
// ("Simon & Garfunkel", "Earth, Wind & Fire") match their own billing
// instead of being split into components that never equal the name;
// the "and"-bounded checks then let such a name count as one component
// of a larger co-billing ("X & Simon & Garfunkel").
export function creditedArtistMatches(credited, artist) {
  const want = normName(artist);
  if (!want) return false;
  const lead = String(credited || "").replace(/[\s(]\b(?:feat|featuring|ft)\b.*$/i, "");
  const leadNorm = normName(lead);
  if (leadNorm === want) return true;
  if (leadNorm.startsWith(`${want} and `) || leadNorm.endsWith(` and ${want}`) ||
      leadNorm.includes(` and ${want} and `)) return true;
  return lead.split(/\s*(?:&|,|\band\b)\s*/i).some((p) => normName(p) === want);
}

// Album-diversity key: folded collection NAME (parenthetical/bracket
// editions and "- Deluxe/Explicit/Clean/Remaster" suffixes fold into
// the base album, so deluxe/explicit/clean collectionIds share one
// cap), else collectionId, else null = uncapped (tracks with no album
// identity must not share one bucket and cap at 2 total).
const albumKey = (t) => {
  const name = normName(String(t.collectionName || "")
    .replace(/\([^)]*\)/g, "").replace(/\[[^\]]*\]/g, "")
    .replace(/\s*-\s*(deluxe|explicit|clean|remaster.*)$/i, ""));
  if (name) return `name:${name}`;
  return t.collectionId != null ? `id:${t.collectionId}` : null;
};

export function filterTracks(candidates, artist, limit = 5, { resolvedArtistId = null } = {}) {
  const generic = isGenericArtistName(artist);
  const base = candidates.filter((t) =>
    t.kind === "song" && t.previewUrl?.startsWith("https://") && t.isStreamable !== false &&
    // No row without its outbound purchase/store link (fail closed).
    t.trackViewUrl?.startsWith("https://") &&
    creditedArtistMatches(t.artistName, artist) &&
    // Generic tier: collab-component name matching is zero evidence;
    // only rows scoped to the resolved artistId may pass (§7.2).
    (!generic || (resolvedArtistId != null && String(t.artistId) === String(resolvedArtistId))) &&
    !JUNK.test(normName(t.trackName)) && !COLL_JUNK.test(normName(t.collectionName)));
  // Album cap 2 first pass, then backfill deferred tracks in original
  // order to the limit — a single-album artist ships 5, not 2.
  const pick = (minMs, maxMs, allowMissingDur) => {
    const seen = new Set(), perAlbum = new Map(), firstPass = [], deferred = [];
    for (const t of base) {
      const d = t.trackTimeMillis;
      if (d == null ? !allowMissingDur : d < minMs || d > maxMs) continue;
      const k = dedupeKey(t.trackName);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const album = albumKey(t);
      if (album === null) { firstPass.push(t); continue; }
      const n = (perAlbum.get(album) ?? 0) + 1;
      perAlbum.set(album, n);
      if (n <= 2) firstPass.push(t); else deferred.push(t);
    }
    return [...firstPass, ...deferred].slice(0, limit);
  };
  let tracks = pick(90_000, 420_000, false);
  let relaxed = false;
  if (tracks.length < 2) { const r = pick(60_000, 600_000, true); if (r.length > tracks.length) { tracks = r; relaxed = true; } }
  return { tracks, relaxed };
}

// Dual shape: App.tsx AudioItem fields + API aliases (additive).
const toTrack = (t) => ({
  id: String(t.trackId), title: t.trackName, artist: t.artistName,
  album: t.collectionName ?? null, artwork: artwork600(t.artworkUrl100),
  durationSec: t.trackTimeMillis ? Math.round(t.trackTimeMillis / 1000) : null,
  source: "iTunes", kind: "preview", audioUrl: t.previewUrl, previewUrl: t.previewUrl,
  altAudioUrl: null, altSource: null, embedUrl: null, pageUrl: t.trackViewUrl ?? null,
  sourceTrackId: String(t.trackId), trackName: t.trackName, artistName: t.artistName,
  collectionName: t.collectionName ?? null, durationMs: t.trackTimeMillis ?? null,
  previewExpiresAt: null, artworkUrl: artwork600(t.artworkUrl100), storeUrl: t.trackViewUrl ?? null,
});

export const searchLinks = (artist, appleUrl = null) => ({
  appleMusic: appleUrl,
  youtubeSearch: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${artist} official audio`)}`,
  spotifySearch: `https://open.spotify.com/search/${encodeURIComponent(artist)}`,
  bandcamp: null,
});

// Detailed variant: body is exactly getSampler's public shape,
// including additive `status` (ok|partial|empty|down,
// zz-sampler-cache-headers-1730 §4) — the route's cache control
// flow; warnings stay disclosure only. legOutcomes is the internal
// per-provider typed outcome map (zz-audio-breaker-1735 §4).
// Failure-empty (incl. malformed upstream 200, thrown as
// transient/parse by itunes()) is "down", never genuine "empty";
// flag-off/generic fail-closed is "empty" (config/deterministic,
// fp-bucketed), mirroring lib/photos.js status vocabulary.
export async function getSamplerDetailed(artist, { country = "US", limit = 5, fetchImpl, flags, breaker = audioBreaker, coalescer } = {}) {
  const providers = normalizeFlags(flags);
  const capability = {
    providers,
    flagsFingerprint: flagsFingerprint(providers),
    sourcesChecked: [],
    sourcesUnavailable: [],
  };
  if (!providers.itunes) {
    // Flag-off reset (packet §4.2.1): first flag-off leg resets a
    // stale open breaker so off->on starts closed. Decision
    // discarded, no record (no kill-switch outcomes volume).
    acquireAudioLeg(breaker, "itunes", providers);
    // Enum-only counters (zz-observability-1755 §3.2/§3.4): a
    // kill-switched leg counts as disabled, never as empty. The
    // artist string is never a label.
    recordAudioDecision("itunes", "disabled", "provider_disabled");
    recordSamplerOutcome("disabled", 0);
    return { legOutcomes: legOutcomeMap("itunes", disabledOutcome("provider_disabled"), providers),
      body: {
      artist: { name: artist, itunesArtistId: null },
      tracks: [],
      coverage: "none",
      status: "empty",
      sourcesUsed: [],
      links: searchLinks(artist),
      warnings: [],
      ...capability,
    } };
  }
  // Generic-shaped names: identity is uncorroborated in this tree
  // (single catalog, no cross-source title corroboration), so the
  // sampler fails closed before any fetch — a same-name stranger's
  // tracks are worse than none. Same classifier/rationale as the
  // getArtistInfo gate below (genre/albums/artwork withheld too).
  if (isGenericArtistName(artist)) {
    recordAudioDecision("generic_all_source", "reject", "uncorroborated");
    recordSamplerOutcome("empty_gate", 0);
    return { legOutcomes: legOutcomeMap("itunes", rejectedOutcome("generic_uncorroborated"), providers),
      body: {
      artist: { name: artist, itunesArtistId: null },
      tracks: [],
      coverage: "none",
      status: "empty",
      sourcesUsed: [],
      links: searchLinks(artist),
      warnings: ["artist_generic_uncorroborated"],
      ...capability,
    } };
  }
  // Base rate for the generic gate (§3.2): both arms counted.
  // Generic arm above: no acquire, no record (pre-fetch rejection
  // is not health evidence; must not consume a half-open probe).
  recordAudioDecision("generic_all_source", "accept", "not_generic");
  const gate = acquireAudioLeg(breaker, "itunes", providers);
  if (!gate.allowed) {
    // breaker_open fast-fail: zero network, recorded exactly once
    // (vote "none" — cannot extend cooldown; probe token keeps a
    // concurrent probe's slot intact). Outside the safety try so
    // its single record cannot double-fire (amendment A3).
    recordAudioLeg(breaker, "itunes", gate.outcome, providers, gate.probeId);
    recordAudioDecision("itunes", "error", "breaker_open");
    recordSamplerOutcome("empty_outage", 0);
    return { legOutcomes: legOutcomeMap("itunes", gate.outcome, providers),
      body: {
        artist: { name: artist, itunesArtistId: null },
        tracks: [], coverage: "none", status: "down",
        sourcesUsed: [], links: searchLinks(artist),
        warnings: ["itunes_unavailable"],
        ...capability,
        sourcesChecked: [],            // provider not consulted — truthful
        sourcesUnavailable: ["iTunes"], // parity with fetch-failure arm (A5)
      } };
  }
  capability.sourcesChecked = ["iTunes"];
  const warnings = [];
  const legStarted = Date.now();
  let resolved = null, candidates = [], resolveReason = null, exactCount = null, legOutcome = null;
  let recorded = false;
  let ownedSubcall = false;
  try {
  try {
    const shared = sharedResolve(effectiveCoalescer(coalescer, fetchImpl), artist,
      { country, fetchImpl, fp: capability.flagsFingerprint, probe: gate.probe });
    ownedSubcall = shared.owner;
    const detail = await shared.promise;
    resolved = detail.resolved;
    resolveReason = detail.reason;
    exactCount = detail.candidates.length;
    if (resolved) {
      ownedSubcall = true;
      candidates = (await itunes(`/lookup?${q({ id: resolved.id, entity: "song", limit: 25, country })}`, { fetchImpl, endpoint: "resource" }))
        .filter((r) => r.wrapperType === "track");
    } else {
      // No unresolved song-search fallback: tracks must come from a
      // uniquely resolved artistId, never from a name search that
      // could belong to a same-name stranger. Honest empty + reason.
      warnings.push(detail.reason);
    }
  } catch (err) {
    warnings.push("itunes_unavailable"); capability.sourcesUnavailable = ["iTunes"];
    legOutcome = classifyAudioError("itunes", err);
  }
  const { tracks, relaxed } = filterTracks(candidates, resolved?.name ?? artist, limit, { resolvedArtistId: resolved?.id ?? null });
  if (relaxed) warnings.push("relaxed_filters");
  // Exactly one iTunes-leg decision + one sampler outcome (§3.4).
  if (exactCount !== null)
    incrementCounter("encore_audio_gate_exact_candidates_bucket", {
      leg: "itunes", bucket: exactCandidatesBucket(exactCount), surface: "hosting",
    });
  incrementCounter("encore_audio_leg_latency_bucket", {
    leg: "itunes", bucket: audioLatencyBucket(Date.now() - legStarted),
    surface: "hosting",
  });
  if (warnings.includes("itunes_unavailable")) {
    recordAudioDecision("itunes", "error", "upstream_error");
    recordSamplerOutcome("empty_outage", 0);
  } else if (resolveReason === "artist_ambiguous") {
    recordAudioDecision("itunes", "reject", "ambiguous_exact");
    recordSamplerOutcome("empty_no_source", 0);
  } else if (!resolved) {
    recordAudioDecision("itunes", "empty", "no_exact");
    recordSamplerOutcome("empty_no_source", 0);
  } else if (tracks.length) {
    recordAudioDecision("itunes", "accept", "exact_match");
    recordSamplerOutcome("tracks", 1);
  } else {
    recordAudioDecision("itunes", "empty",
      candidates.length ? "no_tracks_after_filter" : "upstream_empty");
    recordSamplerOutcome("empty_no_source", 0);
  }
  if (!legOutcome)
    legOutcome = resolveReason === "artist_ambiguous"
      ? rejectedOutcome("ambiguous_exact")
      : !resolved ? emptyOutcome("no_exact")
      : tracks.length ? okOutcome(tracks.length)
      : emptyOutcome(candidates.length ? "no_tracks_after_filter" : "upstream_empty");
  // Record exactly once, every allowed path (packet §4.2.4).
  // recorded=true BEFORE the call (A3): a throw after this point
  // must never re-record via the safety catch below.
  legOutcome = downgradeJoinerVote(legOutcome, ownedSubcall);
  recorded = true;
  recordAudioLeg(breaker, "itunes", legOutcome, providers, gate.probeId);
  // Failure-first: a failed leg is "down" even if tracks exist
  // (future multi-provider partial), so it can never inherit the
  // positive day TTL via outcomeCache.
  const status = legOutcome && (legOutcome.kind === "transient" || legOutcome.kind === "permanent")
    ? "down"
    : tracks.length >= limit ? "ok" : tracks.length ? "partial" : "empty";
  return { legOutcomes: legOutcomeMap("itunes", legOutcome, providers), body: {
    artist: { name: resolved?.name ?? artist, itunesArtistId: resolved?.id ?? null },
    tracks: tracks.map(toTrack),
    coverage: tracks.length >= limit ? "full" : tracks.length ? "partial" : "none",
    status,
    sourcesUsed: tracks.length ? ["iTunes"] : [],
    links: searchLinks(artist, resolved?.appleUrl ?? null),
    warnings,
    ...capability,
  } };
  } catch (err) {
    // Probe-slot safety net (A3): an unexpected throw on a probe
    // leg records the finalized legOutcome if one exists (known
    // vote), else vote-"none" (our bug, no provider evidence), so
    // half-open is not stranded until the 60s lease. Non-probe
    // legs record nothing here; error always propagates.
    if (!recorded && gate.probe)
      recordAudioLeg(breaker, "itunes",
        legOutcome ?? transientOutcome("blocked", { breakerVote: "none" }),
        providers, gate.probeId);
    throw err;
  }
}

export async function getSampler(artist, opts = {}) {
  return (await getSamplerDetailed(artist, opts)).body;
}

// Internal variant distinguishing "lookup failed" (error) from "no
// exact match" (miss) for the photo TTL ladder; getArtistInfo's public
// shape is unchanged (bare info|null). outcome: hit | miss | error |
// skipped (flag off / generic gate: provider not consulted, not a
// failure) — photos.js reads outcome, so its values do not change.
// Additive status (zz-sampler-cache-headers-1730 §4) is the
// artist-info route's cache control flow: ok | degraded (info with
// albums lookup failed — never the day TTL) | empty (miss/skipped) |
// down (resolve failed/timed out/non-OK/malformed).
export async function getArtistInfoDetailed(artist, { country = "US", fetchImpl, flags, breaker = audioBreaker, coalescer } = {}) {
  const providers = normalizeFlags(flags); // compute ONCE (A1: never pass raw flags to acquire/record)
  if (!providers.itunes) {
    acquireAudioLeg(breaker, "itunes", providers); // flag-off reset, decision discarded
    return { info: null, outcome: "skipped", status: "empty", legOutcome: disabledOutcome("provider_disabled") }; // before any fetch
  }
  // Generic-shaped names: identity is uncorroborated in this tree
  // (single catalog, no cross-source corroboration), so the whole
  // info leg fails closed before any fetch — genre, albums, artwork
  // and appleUrl would all describe a possibly-stranger same-name
  // act, and genre/artwork feed card pills/covers via getArtistMeta.
  // Null info is the existing no-match shape; the shim hides the
  // card/pill. Supersedes the photo-gate patch's artwork-only
  // withholding (zz-photo-generic-hosting-2155.md residual).
  if (isGenericArtistName(artist))
    return { info: null, outcome: "skipped", status: "empty", legOutcome: rejectedOutcome("generic_uncorroborated") };
  // Generic arm above: no acquire, no record. Order: flag-off ->
  // generic -> acquire -> fetch -> record once.
  const gate = acquireAudioLeg(breaker, "itunes", providers);
  if (!gate.allowed) {
    recordAudioLeg(breaker, "itunes", gate.outcome, providers, gate.probeId);
    return { info: null, outcome: "error", status: "down", legOutcome: gate.outcome };
  }
  let recorded = false, ownedSubcall = false;
  const finish = (r) => {
    if (!recorded) {
      r = { ...r, legOutcome: downgradeJoinerVote(r.legOutcome, ownedSubcall) };
      recorded = true; // before the record call (A3)
      recordAudioLeg(breaker, "itunes", r.legOutcome, providers, gate.probeId);
    }
    return r;
  };
  try {
  let resolved;
  try {
    const shared = sharedResolve(effectiveCoalescer(coalescer, fetchImpl), artist,
      { country, fetchImpl, fp: flagsFingerprint(providers), probe: gate.probe });
    if (shared.owner) ownedSubcall = true;
    resolved = (await shared.promise).resolved;
  }
  catch (err) { return finish({ info: null, outcome: "error", status: "down", legOutcome: classifyAudioError("itunes", err) }); }
  if (!resolved) return finish({ info: null, outcome: "miss", status: "empty", legOutcome: emptyOutcome("no_exact") }); // no exact match
  let albums = [], albumsFailed = false, partialFailure = null, artwork = null;
  try {
    const shared = sharedAlbums(effectiveCoalescer(coalescer, fetchImpl), resolved.id,
      { country, fetchImpl, fp: flagsFingerprint(providers), probe: gate.probe });
    if (shared.owner) ownedSubcall = true;
    ({ albums, artwork } = await shared.promise);
  } catch (err) { albumsFailed = true; partialFailure = classifyAudioError("itunes", err); /* header still useful without albums */ }
  // Partial leg: usable info with a failed album sub-call is ok
  // for voting, but status "degraded" caps its cache tier at the
  // empty hour (1730 §3), never the positive day.
  return finish({ outcome: albumsFailed && !artwork ? "error" : "hit",
    status: albumsFailed ? "degraded" : "ok",
    legOutcome: okOutcome(0, { usable: 1, partialFailure }), info: {
    name: resolved.name, genre: resolved.genre, primaryGenre: resolved.genre,
    artwork, artworkUrl: artwork, appleUrl: resolved.appleUrl, appleMusicUrl: resolved.appleUrl,
    deezerUrl: null, itunesArtistId: resolved.id, albums,
    links: searchLinks(resolved.name, resolved.appleUrl),
  } });
  } catch (err) {
    // Probe safety net (A3): vote-"none" only — L2 has no finalized
    // legOutcome before finish(), and a partialFailure alone is not
    // the leg vote. Error always propagates.
    if (!recorded && gate.probe)
      recordAudioLeg(breaker, "itunes",
        transientOutcome("blocked", { breakerVote: "none" }),
        providers, gate.probeId);
    throw err;
  }
}

export async function getArtistInfo(artist, opts = {}) {
  return (await getArtistInfoDetailed(artist, opts)).info;
}
