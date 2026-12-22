// Artist photo (safe subset of the fallback chain, gated by
// lib/generic-gate.js per zz-generic-gate-strengthen-1755.md §7.2): guarded Wikipedia
// thumbnail (real photo) -> iTunes album artwork. Deezer metadata is
// NOT used and DuckDuckGo image scraping is not implemented. Hotlink
// provider CDN only, never proxy bytes. No match => image:null (client
// keeps its fallback tile; a wrong person's photo is worse than none).
//
// Generic-shaped names (CeCe, DONK, Masquerade — isGenericArtistName)
// fail closed to image:null with zero upstream fetches. The artifact
// design (zz-photo-generic-gate-2110.md) lets generic names take
// artwork only from a multi-catalog corroborated audio result; this
// tree has a single catalog (iTunes, sourcesUsed max 1) and no
// corroboration gate, so no leg here can prove identity for these
// names — Wikipedia exact-title and iTunes exact-match included.
// When a second catalog + corroboration gate lands, generic artwork
// should come from that gated result only (altSource track artwork
// first, then other gated tracks, info.artwork last), never from
// Wikipedia/image search even when corroborated.
import { getArtistInfoDetailed, normName } from "./itunes.js";
import { isGenericArtistName } from "./generic-gate.js";
import { normalizeFlags, flagsFingerprint } from "./provider-flags.js";
import { fetchSameHost } from "./safe-fetch.js";
import { audioBreaker, acquireAudioLeg } from "./audio-breaker-live.js";

// Word-boundary music-role terms only, checked against the short
// Wikidata description + extract first sentence (below), never the
// full extract: substring/full-text matching passed non-musicians
// ("band" in "husband", "dj" in "adjust", a film "producer", a
// visual "artist", any page mentioning a "group"). Broad terms
// (artist/group/producer alone) are deliberately absent; a miss
// falls through to iTunes artwork, a wrong face does not.
const MUSIC = /\b(singers?|musicians?|bands?|rappers?|songwriters?|djs?|vocalists?|duos?|record producers?|music producers?|composers?|guitarists?|drummers?|pianists?|violinists?|cellists?|saxophonists?|trumpeters?|bassists?|keyboardists?|multi-instrumentalists?|electronic music|hip hop|rock band|pop duo)\b/i;

// Entity-name normalization WITHOUT normName's feat-tail cut: a
// collab billing "A feat. B" is not artist A, so A's Wikipedia face
// must not resolve for it (same guard as lib/itunes.js
// normEntityName). "&" still folds to "and" on both sides.
const normEntityName = (s) =>
  String(s ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/^the /, "");

// Emergency wrong-person override (spec section 4.4): normalized name
// -> null (suppress) or corrected https URL, checked before any
// provider call. Incident tool only: entries carry a date + removal
// condition; empty in steady state. Not a photo catalogue.
export const PHOTO_OVERRIDES = new Map([
  // e.g. ["normalized name", null], // 2026-.. wrong person; remove after upstream cf entry expires + refill verifies clean
]);

// Internal outcome plumbing (failure != empty): hit | miss (answered,
// guard rejected / no thumbnail / 404 nonexistent page) | error (throw,
// timeout, 429/5xx/other non-OK, malformed body) | skipped (generic).
export async function wikipediaPhotoDetailed(artist, { fetchImpl = fetch } = {}) {
  // Generic-shaped names fail closed: exact title + a music
  // description cannot prove which same-name act this is.
  if (isGenericArtistName(artist)) return { image: null, outcome: "skipped" };
  try {
    // Manual same-host HTTPS redirects only (source-security residual):
    // a Wikipedia page-move redirect stays on en.wikipedia.org and is
    // followed; an off-host/downgrade hop throws reason:"redirect",
    // the target is never fetched, and the catch below is an error.
    const { res } = await fetchSameHost(fetchImpl,
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(artist.replace(/ /g, "_"))}`,
      { headers: { accept: "application/json" },
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined,
        // Upstream TTL is the purge floor (nothing in-repo can purge
        // it): 7d -> 1d, error statuses 60s. Ignored off-Cloudflare;
        // cacheTtlByStatus support to verify on the spike deploy.
        cf: { cacheTtl: 86400, cacheEverything: true,
          cacheTtlByStatus: { "200-299": 86400, "403": 60, "429": 60, "500-599": 60 } } });
    if (res.status === 404) return { image: null, outcome: "miss" };
    if (!res.ok) return { image: null, outcome: "error" };
    const body = await res.json();
    if (!body || typeof body !== "object") return { image: null, outcome: "error" };
    const title = normEntityName(String(body?.title ?? "").replace(/\s*\([^)]*\)\s*$/, ""));
    const thumb = body?.thumbnail?.source ?? body?.originalimage?.source ?? null;
    if (body?.type !== "standard" || title !== normEntityName(artist) || !thumb?.startsWith("https://"))
      return { image: null, outcome: "miss" };
    // Role evidence: the short Wikidata description when present
    // (it names the person's own occupation); extract first
    // sentence only as fallback, since it can credit a spouse/
    // collaborator's music role to a non-musician.
    const firstSentence = String(body.extract ?? "").split(/(?<=[.!?])\s+/)[0] ?? "";
    if (!MUSIC.test(String(body.description ?? "").trim() || firstSentence))
      return { image: null, outcome: "miss" };
    return { image: thumb, outcome: "hit" };
  } catch { return { image: null, outcome: "error" }; }
}

export async function wikipediaPhoto(artist, opts = {}) {
  return (await wikipediaPhotoDetailed(artist, opts)).image;
}

// Additive status for the route TTL ladder: ok (clean hit) | degraded
// (iTunes artwork hit while Wikipedia errored — a recovered Wikipedia
// would supersede it, so it must not be cemented) | empty (every
// consulted provider answered, no image; incl. generic fail-closed and
// iTunes flag-off, which are config, not failures) | down (no image
// and >=1 provider errored).
export async function getPhoto(artist, { fetchImpl, flags, breaker = audioBreaker, coalescer } = {}) {
  const providers = normalizeFlags(flags);
  const capability = { providers, flagsFingerprint: flagsFingerprint(providers) };
  // Flag-off reset reachability (packet §4.3.4a): photos returns
  // before L2 when iTunes is off, so photos-only traffic after a
  // flag flip off must reset a stale open breaker itself or
  // re-enable inherits it. Photos never records; decision discarded.
  if (!providers.itunes) acquireAudioLeg(breaker, "itunes", providers);
  if (PHOTO_OVERRIDES.has(normName(artist))) {
    const image = PHOTO_OVERRIDES.get(normName(artist));
    return { artist, image, source: image ? "override" : null,
      status: image ? "ok" : "empty", ...capability };
  }
  // Wrong-photo guard: generic names get no Wikipedia face and no
  // iTunes artwork (single-catalog identity is unprovable); the
  // override map above is the only generic positive.
  if (isGenericArtistName(artist))
    return { artist, image: null, source: null, status: "empty", ...capability };
  const wiki = await wikipediaPhotoDetailed(artist, { fetchImpl });
  if (wiki.image)
    return { artist, image: wiki.image, source: "wikipedia", status: "ok", ...capability };
  // iTunes-artwork leg skipped entirely when iTunes is off (the prod
  // default); getArtistInfoDetailed re-checks the flag before any fetch.
  if (!providers.itunes)
    return { artist, image: null, source: null,
      status: wiki.outcome === "error" ? "down" : "empty", ...capability };
  const { info, outcome, legOutcome } = await getArtistInfoDetailed(
    artist, { fetchImpl, flags: providers, breaker, coalescer })
    .catch(() => ({ info: null, outcome: "error", legOutcome: null }));
  if (info?.artwork)
    return { artist, image: info.artwork, source: "itunes-artwork",
      status: wiki.outcome === "error" ? "degraded" : "ok", ...capability };
  // Status ladder reads legOutcome (packet §4.3.4b): a partial leg
  // (ok + partialFailure, no artwork) is degraded, not down — the
  // legacy outcome:"error" two-verdict drift. breaker_open info
  // leg => itunesFailed => down (shared state, §3.4.5).
  const itunesFailed = legOutcome
    ? legOutcome.kind === "transient" || legOutcome.kind === "permanent"
    : outcome === "error";
  const partial = legOutcome?.kind === "ok" && !!legOutcome.partialFailure;
  const failed = wiki.outcome === "error" || itunesFailed;
  return { artist, image: null, source: null,
    status: failed ? "down" : partial ? "degraded" : "empty", ...capability };
}
