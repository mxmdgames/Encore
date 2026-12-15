// Encore artist search — shared matcher (searchable-alias hybrid, part A;
// encore/swarm100/zz-searchable-alias-1800.md).
//
// ONE matcher for every search surface in the hosting tree: the client
// filter (src/App.tsx), the API shim filter (src/encore-api-shim.js), and
// the per-source server filter (lib/zz-source-adapters.js). Before this
// module each surface copy-pasted its own norm+substring filter, so an
// alias added to fewer than all three would have produced cards the
// server returns and the client re-filters out (or vice versa).
//
// Curated stylization aliases are QUERY-SIDE and SEARCH-ONLY:
//   - Expansion fires on whole-query equality after normalization, never
//     substring/token replacement: "churches" expands, "church" and
//     "churches live" do not.
//   - A match is the literal query OR any expansion substring-matching
//     artist / name / artists[] / searchableAliases[] (the last is read
//     if present; populating it from source-printed variants is part B,
//     not implemented here).
//   - Aliases never enter norm/stripThe, dedupe keys, exact-artist
//     identity, cache keys, photo/price/sampler resolution, or display.
//     This module returns booleans only and never mutates the event:
//     searching "churches" finds the CHVRCHES card, whose artist,
//     artists[], and every upstream query stay "CHVRCHES". Variants must
//     never be stuffed into artists[] — that field is the bill.
//   - No vowel-insertion/fuzzy generation. New rows are data + one test
//     each, with a probe note (same rule as city aliases).
//
// Venue matching is first-class on every surface (search-bounds slice 1,
// encore/swarm100/zz-artist-search-bounds-1755.md §3): server/shim/client
// all match venue pre-cap, ranked below artist/name/lineup matches
// (artistMatchTier), placeholder venues excluded. It applies to the
// LITERAL query only — an alias expansion must never match a venue
// (searching "churches" must not surface a venue named "Chvrches Hall"
// via the expansion, nor hide behind venue text).
//
// Minimum query is 2 NORMALIZED characters on every surface (§4):
// sub-threshold input is unsearched (browse), never a 1-char substring
// slice and never an empty result. This supersedes the old ART-5
// one-char-filters rule; effectiveArtistQuery is the one predicate.
//
// O3 (zz-alias-decision.md): ø/æ/ß fold and "&"/"and" equivalence are
// MATCHER-SCOPED only. The fold lives in the private foldSearchText
// wrapper below, used solely by expandArtistQuery / effectiveArtistQuery
// / artistMatchTier in this module. normalizeSearchText itself is NOT
// folded: src/App.tsx normSearch() reuses it for Lineup Mix track-variant
// dedupe keys, and the global norm() copies (lib/zz-source-adapters.js,
// src/encore-merge.js, src/encore-saved-local.js) that mint event
// dedupe/identity/cache keys must stay byte-identical — folding any of
// those would silently rekey dedupe/cache. The one intentional
// canonicalization is the search lane itself: effectiveArtistQuery folds,
// so "søren" and "soren" share one effective query / query key / q lane
// (old unfolded lanes orphan by TTL; no event-cache version bump).
// "&"/"and" is comparison-only in artistMatchTier (standalone "and"
// token dropped from both sides); it is not folded into
// normalizeSearchText or effectiveArtistQuery, so no key anywhere
// changes for "X and Y" acts.

// Canonical search normalization, byte-equivalent to the norm() copies
// this replaces: lowercase, NFKD, strip combining marks (U+0300–U+036F),
// non-alphanumeric runs to one space, trim. Diacritics fold both ways:
// "beyonce" finds "Beyoncé" and "beyoncé" finds ASCII "Beyonce".
export const normalizeSearchText = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Matcher-scoped fold (O3): ø/æ/ß do not NFKD-decompose, so without this
// "Søren"->"s ren", "Æther"->"ther", "Straße"->"stra e" and the ASCII
// spellings miss. Pre-map (uppercase variants included; ẞ lowercases to
// ß but is mapped explicitly so order never matters), then the canonical
// pipeline. PRIVATE on purpose: no consumer outside this module's
// matcher path may key anything on the folded form.
const SEARCH_FOLD = { "ø": "o", "Ø": "o", "æ": "ae", "Æ": "ae", "ß": "ss", "ẞ": "ss" };
const foldSearchText = (s) =>
  normalizeSearchText(
    String(s ?? "").replace(/[øØæÆßẞ]/g, (ch) => SEARCH_FOLD[ch]),
  );

// "&"/"and" equivalence (ranking-spec §7.4, O3): "&" already normalizes
// to a space, so compare additionally with the standalone token "and"
// dropped from BOTH sides ("earth wind and fire" ≡ "earth wind fire").
// Token equality only — "Anderson" is untouched. A dropped form that
// empties out (query/field is just "and") is never added, so it cannot
// substring-match everything; the literal form still matches normally.
const andDroppedVariants = (folded) => {
  const dropped = folded.split(" ").filter((t) => t !== "and").join(" ");
  return dropped && dropped !== folded ? [folded, dropped] : [folded];
};

// Keys and values are already normalizeSearchText()-ed. Probe notes:
//   churches -> chvrches: ranking-spec §7 / AT-21 minimum; w-search §3
//     (stylization is identity — recall only via this explicit map).
//   ce ce winans -> cece winans: w-search §3 (split-record spelling;
//     bare "cece" gets NO row — it must not be promoted to CeCe Winans
//     as identity, substring browsing aside).
export const SEARCH_ALIASES = Object.freeze({
  churches: Object.freeze(["chvrches"]),
  "ce ce winans": Object.freeze(["cece winans"]),
});

// Whole-query expansion: [literal, ...expansions], deduped, literal
// first (literal match outranks alias match if ranking ever splits
// them). Empty/punctuation-only query -> [] (no filter). Search-only:
// callers must not feed these terms to identity, dedupe, cache, or
// upstream queries.
export function expandArtistQuery(query) {
  const literal = foldSearchText(query);
  if (!literal) return [];
  const expansions = Object.prototype.hasOwnProperty.call(SEARCH_ALIASES, literal)
    ? SEARCH_ALIASES[literal]
    : [];
  return [...new Set([literal, ...expansions])];
}

const asArray = (v) => (Array.isArray(v) ? v : []);

// The one query predicate (§4): normalized length >= 2 applies; anything
// shorter ("z", "é"->"e", "a!"->"a", "!!"->"") is unsearched. Returns the
// normalized literal when applied, "" when not — callers use this value
// for the request field, the query/cache key, and the local re-filter,
// so sub-threshold keystrokes never refetch or re-filter.
export function effectiveArtistQuery(query) {
  // Folded length counts: "æ"->"ae" and "ß"->"ss" apply, "ø"->"o" does
  // not. Folding here (not just in the tier) is load-bearing: client and
  // shim pass the effective query into rankArtistMatches, so an unfolded
  // "s ren" would never reach the matcher intact.
  const literal = foldSearchText(query);
  return literal.length >= 2 ? literal : "";
}

export const isArtistQueryApplied = (query) =>
  effectiveArtistQuery(query) !== "";

// "too_short" when the user typed something that cannot search yet;
// null for empty input and for applied queries.
export function artistQueryIgnoredReason(query) {
  if (isArtistQueryApplied(query)) return null;
  return String(query ?? "").trim() !== "" ? "too_short" : null;
}

// Placeholder venues never venue-match (§3): without this, "venue"/"tba"
// queries return every placeholder row as a false venue hit. Longer real
// names containing those words still match normally.
const PLACEHOLDER_VENUE_NORMS = new Set(["", "tba", "venue tba"]);

// Ranking tier for `event` under `query`, or null for no match (§3):
//   0 exact norm equality with artist or any artists[] entry
//   1 substring match on artist / name / artists[] / searchableAliases[]
//   2 venue-only match (literal term only, placeholders excluded)
// A row matching both artist and venue takes its artist tier. Returns
// null when the query is not applied — unsearched is not a match state;
// callers gate on effectiveArtistQuery first (rankArtistMatches does).
export function artistMatchTier(event, query) {
  if (!event || typeof event !== "object") return null;
  if (!isArtistQueryApplied(query)) return null;
  const terms = expandArtistQuery(query);
  // Every comparison runs on folded forms, each with its and-dropped
  // variant (O3). Exactness is judged on those forms too, so
  // "simon and garfunkel" is tier 0 on "Simon & Garfunkel" and
  // "soren" is tier 0 on "Søren".
  const termVariants = terms.flatMap(andDroppedVariants);
  const exactFields = [event.artist, ...asArray(event.artists)]
    .map(foldSearchText)
    .flatMap(andDroppedVariants);
  if (termVariants.some((term) => exactFields.includes(term))) return 0;
  const fields = [
    event.artist,
    event.name,
    ...asArray(event.artists),
    ...asArray(event.searchableAliases),
  ]
    .map(foldSearchText)
    .flatMap(andDroppedVariants);
  if (termVariants.some((term) => fields.some((field) => field.includes(term))))
    return 1;
  // Venue stays literal-only (alias expansions never venue-match); the
  // literal's folded / and-dropped forms are still the literal query.
  const venue = foldSearchText(event.venue);
  if (
    !PLACEHOLDER_VENUE_NORMS.has(venue) &&
    andDroppedVariants(terms[0]).some((term) =>
      andDroppedVariants(venue).some((v) => v.includes(term)),
    )
  )
    return 2;
  return null;
}

// Does `event` match the artist search `query`? Unapplied queries
// (empty or sub-threshold) match every (real) event — clearing search,
// or typing one character, restores/keeps the browse pool (§4).
// The legacy { includeVenue } option is accepted and ignored: venue is
// first-class everywhere now, and honoring an opt-out would recreate
// the server/client asymmetry this slice removes.
export function matchesArtistQuery(event, query, _options = {}) {
  if (!event || typeof event !== "object") return false;
  if (!isArtistQueryApplied(query)) return true;
  return artistMatchTier(event, query) !== null;
}

// Filter + rank pre-cap (§3): tier order, stable within a tier (pool /
// chronological order preserved). Unapplied query returns the list
// unchanged (browse). Every surface runs this BEFORE its result cap so
// venue-only matches beyond the browse cap are reachable and venue
// substrings cannot crowd acts out of the cap.
export function rankArtistMatches(events, query) {
  const list = Array.isArray(events) ? events : [];
  if (!isArtistQueryApplied(query)) return [...list];
  return list
    .map((event, i) => ({ event, i, tier: artistMatchTier(event, query) }))
    .filter((row) => row.tier !== null)
    .sort((a, b) => a.tier - b.tier || a.i - b.i)
    .map((row) => row.event);
}
