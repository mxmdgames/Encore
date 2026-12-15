// Encore artist-search bounds — hosting slice 2
// (encore/swarm100/zz-artist-search-bounds-1755.md §7.2: §2 contract,
// §5.2 Dice disclosure, §6.2 qualifiers c–d, §6.3 non-empty disclosure).
//
// Hosting adaptation of the artifact contract: there is no 600-row DB
// pool or events:vN cache here. Each per-source lane caps its payload
// at 200 rows (160 + up to 40 festivals, lib/zz-source-adapters.js) and
// the shim merges/dedupes, then reserve-selects 120. So:
//   - poolTruncated (not poolTruncatedAt600): true iff any answering
//     lane hit its 200 cap; the 600 name would be a false claim here.
//   - poolEligibleCount/poolDroppedCount sum the per-lane pre-cap /
//     dropped counts (pre-dedupe: cross-source duplicates count per
//     lane, so these bound the lanes, not the deduped pool).
//   - poolSize/searchedCount are the deduped rows the shim actually
//     searched (date-filtered, pre-rank, pre-select).
//   - Bounds ride inside each source envelope body, so the CDN copy
//     and the rate-limit attempt record's stale serve carry bounds
//     paired with exactly the events they describe (§2.3). The shim
//     aggregates per response; a legacy envelope without laneBounds
//     (old CDN entry / rollback) contributes unknown, never false.
//   - null means unknown, never false (§2.1). Defaulting a bound to
//     false/0 manufactures completeness and is a spec violation.
//
// One module for adapter (Dice aggregation), shim (contract
// aggregation), and client (copy), so the three cannot drift.
// poolTruncated has exactly one resolver, lanePoolTruncated below:
// laneBounds.poolTruncated is authoritative, capped_200 /
// reason:"capped" are legacy aliases of the same capped fact (old
// CDN/rollback envelopes), and the shim's coverage.poolTruncated is
// the tri-state searchBounds.poolTruncated verbatim, never re-derived
// or collapsed to boolean (unknown must not read as proven-clean).
// Banner truncation copy likewise reads the per-lane resolved value
// stamped on sourceStates, never the capped_200 note.

import {
  artistQueryIgnoredReason,
  effectiveArtistQuery,
} from "./artist-search.js";

export const SEARCH_RESULT_LIMIT = 120;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v) => typeof v === "string" && DATE_RE.test(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
const isTri = (v) => v === true || v === false || v === null;

// All-unknown bounds for a response whose lanes reported none
// (legacy/rollback): query interpretation and searchedCount are
// per-response facts the shim always knows; every pool/Dice bound is
// null. matchCount/venueOnlyMatchCount are null when unapplied (§2.1).
export function unknownSearchBounds({
  artistQuery = "",
  searchedCount = 0,
  matchCount = null,
  venueOnlyMatchCount = null,
} = {}) {
  const queryApplied = effectiveArtistQuery(artistQuery) !== "";
  return {
    queryApplied,
    queryIgnoredReason: artistQueryIgnoredReason(artistQuery),
    poolSize: searchedCount,
    poolEligibleCount: null,
    poolDroppedCount: null,
    poolTruncated: null,
    poolThroughDate: null,
    diceTruncated: null,
    diceHorizon: null,
    dicePagesFetched: null,
    searchedCount,
    matchCount: queryApplied ? matchCount : null,
    venueOnlyMatchCount: queryApplied ? venueOnlyMatchCount : null,
    searchTruncated: queryApplied && isCount(matchCount)
      ? matchCount > SEARCH_RESULT_LIMIT
      : false,
    resultLimit: SEARCH_RESULT_LIMIT,
  };
}

// Explicit all-unknown laneBounds for a lane that never ran
// (adapter down/timeout, route kill-switch / global-budget synthetic
// envelopes): every field null, never false/0. The 200 cap did not
// bite, so poolTruncated:true would invent a cap truncation (and
// qualifier c's mechanism); false/0 would claim the lane was searched
// and found complete/empty. Null is the spec vocabulary for "bounds
// unknown" (§2.1, D8) and vetoes aggregate completeness while a
// proven truncation on another lane still stands. Fresh object per
// call: envelope bodies are served/stale-served by reference.
export function unknownLaneBounds() {
  return {
    poolEligibleCount: null, poolDroppedCount: null,
    poolTruncated: null, poolThroughDate: null,
    diceTruncated: null, diceHorizon: null, dicePagesFetched: null,
  };
}

// Validate one lane's envelope laneBounds. Returns a normalized copy,
// or null when absent/malformed (legacy envelope = unknown bounds).
// Individual malformed fields degrade to null, never to false/0.
export function normalizeLaneBounds(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return {
    poolEligibleCount: isCount(raw.poolEligibleCount)
      ? raw.poolEligibleCount : null,
    poolDroppedCount: isCount(raw.poolDroppedCount)
      ? raw.poolDroppedCount : null,
    poolTruncated: isTri(raw.poolTruncated) ? raw.poolTruncated : null,
    poolThroughDate: isDate(raw.poolThroughDate) ? raw.poolThroughDate : null,
    diceTruncated: isTri(raw.diceTruncated) ? raw.diceTruncated : null,
    diceHorizon: isDate(raw.diceHorizon) ? raw.diceHorizon : null,
    dicePagesFetched: isCount(raw.dicePagesFetched)
      ? raw.dicePagesFetched : null,
  };
}

// THE poolTruncated resolver for one lane envelope (tri-state).
// `lane`: { laneBounds, notes?, reason? } — any subset may be absent
// (legacy envelopes carry only the note/reason). True if ANY signal
// proves the 200 cap bit: a future lane that truncates and sets only
// laneBounds, and a legacy lane that sets only capped_200, both
// disclose; on contradiction (bounds false + capped note) disclosure
// wins, never completeness. False only when laneBounds proves the
// cap did not bite and no alias contradicts it; else null (unknown).
export function lanePoolTruncated(lane) {
  const bounds = normalizeLaneBounds(lane?.laneBounds);
  const legacyAlias = lane?.reason === "capped" ||
    (Array.isArray(lane?.notes) && lane.notes.includes("capped_200"));
  if (bounds?.poolTruncated === true || legacyAlias) return true;
  return bounds?.poolTruncated === false ? false : null;
}

// Dice lane aggregation (§5.2). `chains` is one entry per attempted
// browse chain (target city x gig/dj):
//   cursor: "more" (non-empty nextCursor, unfollowed — no verified
//     pagination transport, §5.1 gate) | "complete" (nextCursor null)
//     | "unknown" (field absent / non-string non-null: a shape change
//     must not read as completeness) | "failed" (page failed or
//     wrong-city while another chain answered: that chain's listings
//     are missing, so the lane is truncated, not complete)
//   horizon: max candidate date that chain produced, or null
//   pagesFetched: pages passing the wrong-city guard (0 or 1 today;
//     cursor following is slice 3 behind the §5.1 spike)
// diceTruncated: true if any chain is more/failed; false only if
// every chain is complete; else null. No chains (no Dice city in
// range) is the inapplicable lane: false / null / 0 (§5.2, D4).
export function aggregateDiceBounds(chains) {
  const list = Array.isArray(chains) ? chains : [];
  if (list.length === 0)
    return { diceTruncated: false, diceHorizon: null, dicePagesFetched: 0 };
  const horizons = list.map((c) => c?.horizon).filter(isDate);
  return {
    diceTruncated: list.some((c) => c?.cursor === "more" || c?.cursor === "failed")
      ? true
      : list.every((c) => c?.cursor === "complete")
        ? false
        : null,
    diceHorizon: horizons.length ? horizons.sort().at(-1) : null,
    dicePagesFetched: list.reduce(
      (n, c) => n + (isCount(c?.pagesFetched) ? c.pagesFetched : 0), 0),
  };
}

// Aggregate the shim's per-response searchBounds from lane envelopes.
// `lanes`: [{ label, answered, contributed?, laneBounds, notes?,
// reason? }] in EVENT_SOURCES order; answered=false for
// failed/down/timeout lanes (their bounds are unknown and veto
// completeness claims, but a proven truncation on another lane still
// stands). contributed=true marks a fulfilled-2xx lane whose rows
// merged but which classification left unanswered (malformed): its
// proven truncation stands too, matching pre-unification coverage.
// A lane neither answered nor contributed proves nothing, whatever
// stray flags its body carries. Dice fields come from the Dice lane
// only; a failed/legacy Dice lane yields nulls (qualifier b names the
// failure; no bounds claimed, D8).
export function buildSearchBounds({
  artistQuery = "",
  searchedCount = 0,
  matchCount = null,
  venueOnlyMatchCount = null,
  lanes = [],
} = {}) {
  const base = unknownSearchBounds({
    artistQuery, searchedCount, matchCount, venueOnlyMatchCount,
  });
  const answering = lanes.filter((l) => l?.answered);
  // Lane-aligned bounds: indexing an answering-only array by lane
  // position misattributes a capped lane's through-date whenever an
  // unanswered lane (e.g. kill-switch down) precedes it.
  const laneBounds = lanes.map((l) => normalizeLaneBounds(l?.laneBounds));
  const bounds = lanes.flatMap((l, i) => (l?.answered ? [laneBounds[i]] : []));
  const allKnown = lanes.length > 0 && answering.length === lanes.length &&
    bounds.every(Boolean);

  // Pool: eligible/dropped sums are claimable only when every lane
  // answered with known counts; a capped lane proves truncation even
  // when another lane's bounds are unknown.
  const sumOrNull = (field) =>
    allKnown && bounds.every((b) => isCount(b[field]))
      ? bounds.reduce((n, b) => n + b[field], 0)
      : null;
  const resolved = lanes.map((l) => lanePoolTruncated(l));
  const proves = (i) => lanes[i]?.answered || lanes[i]?.contributed;
  const anyTruncated = resolved.some((v, i) => v === true && proves(i));
  // Proven-uncapped requires every lane answered with the cap proven
  // not to have bitten. An answered lane carrying explicit all-null
  // bounds (global-budget synthetic: partial, never ran) vetoes both
  // poolTruncated:false and the untruncated through-date — bounds
  // object presence alone is not knowledge.
  const provenUncapped = lanes.length > 0 &&
    answering.length === lanes.length &&
    resolved.every((v) => v === false);
  const truncatedThrough = laneBounds
    .filter((b, i) => resolved[i] === true && proves(i))
    .map((b) => b?.poolThroughDate)
    .filter(isDate)
    .sort();
  const allThrough = bounds.map((b) => b?.poolThroughDate).filter(isDate).sort();

  const diceLane = lanes.find((l) => l?.label === "Dice");
  const diceBounds = diceLane?.answered
    ? normalizeLaneBounds(diceLane.laneBounds)
    : null;

  return {
    ...base,
    poolEligibleCount: sumOrNull("poolEligibleCount"),
    poolDroppedCount: sumOrNull("poolDroppedCount"),
    poolTruncated: anyTruncated ? true : provenUncapped ? false : null,
    // Truncated: the earliest cap boundary among capped lanes is the
    // conservative "searched through" date (later listings from a
    // capped lane may be missing; other lanes may still cover them,
    // so copy says "some later listings", never "none"). Proven
    // untruncated: the latest lane through-date (just the last
    // listing's date). Otherwise unknown: no through claim.
    poolThroughDate: anyTruncated
      ? (truncatedThrough[0] ?? null)
      : provenUncapped
        ? (allThrough.at(-1) ?? null)
        : null,
    diceTruncated: diceBounds ? diceBounds.diceTruncated : null,
    diceHorizon: diceBounds ? diceBounds.diceHorizon : null,
    dicePagesFetched: diceBounds ? diceBounds.dicePagesFetched : null,
  };
}

// Client-side read of a getEvents searchBounds (absent on rollback /
// old deploy = all-unknown, tier-1 copy). Malformed fields -> null.
export function normalizeSearchBounds(raw, fallback = {}) {
  const base = unknownSearchBounds(fallback);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const matchCount = isCount(raw.matchCount) ? raw.matchCount : base.matchCount;
  return {
    queryApplied: typeof raw.queryApplied === "boolean"
      ? raw.queryApplied : base.queryApplied,
    queryIgnoredReason: raw.queryIgnoredReason === "too_short"
      ? "too_short" : null,
    poolSize: isCount(raw.poolSize) ? raw.poolSize : base.poolSize,
    poolEligibleCount: isCount(raw.poolEligibleCount)
      ? raw.poolEligibleCount : null,
    poolDroppedCount: isCount(raw.poolDroppedCount)
      ? raw.poolDroppedCount : null,
    poolTruncated: isTri(raw.poolTruncated) ? raw.poolTruncated : null,
    poolThroughDate: isDate(raw.poolThroughDate) ? raw.poolThroughDate : null,
    diceTruncated: isTri(raw.diceTruncated) ? raw.diceTruncated : null,
    diceHorizon: isDate(raw.diceHorizon) ? raw.diceHorizon : null,
    dicePagesFetched: isCount(raw.dicePagesFetched)
      ? raw.dicePagesFetched : null,
    searchedCount: isCount(raw.searchedCount)
      ? raw.searchedCount : base.searchedCount,
    matchCount,
    venueOnlyMatchCount: isCount(raw.venueOnlyMatchCount)
      ? raw.venueOnlyMatchCount : base.venueOnlyMatchCount,
    searchTruncated: typeof raw.searchTruncated === "boolean"
      ? raw.searchTruncated
      : isCount(matchCount) && matchCount > SEARCH_RESULT_LIMIT,
    resultLimit: isCount(raw.resultLimit) && raw.resultLimit > 0
      ? raw.resultLimit : SEARCH_RESULT_LIMIT,
  };
}

const fmt = (formatDate, iso) =>
  typeof formatDate === "function" ? formatDate(iso) : iso;

// §6.2 state 4 subcopy: at most two qualifier sentences, priority
// a (date window) > b (sources failed) > c (pool truncated) >
// d (Dice truncated) > e (generic tier-1, only when none of a–d
// apply — including any bound null/unknown). Headline stays
// "No matches for … yet." in the client; this never claims
// non-existence (§6.1/§6.4). Radius wording is included only when a
// real radius ran and its mileage was disclosed (hosting currently
// discloses none, so no mileage is invented).
export function emptySearchCopy(bounds, {
  query = "",
  city = "",
  windowLabel = null,
  radiusMiles = null,
  sourcesFailed = [],
  formatDate = null,
} = {}) {
  const b = normalizeSearchBounds(bounds, { artistQuery: query });
  const qualifiers = [];
  if (windowLabel) {
    qualifiers.push(
      `We searched ${windowLabel}` +
      (isCount(radiusMiles) && radiusMiles > 0
        ? ` within about ${radiusMiles} miles`
        : ` near ${city}`) +
      `. Shows further out aren't in this view.`);
  }
  const failed = (Array.isArray(sourcesFailed) ? sourcesFailed : [])
    .filter((n) => typeof n === "string" && n.trim() !== "");
  if (failed.length > 0) {
    qualifiers.push(
      `${failed.join(", ")} didn't respond, so this search is ` +
      `partial — ${query} may still be playing near ${city}.`);
  }
  if (b.poolTruncated === true) {
    // The count renders only when the payload actually carried it;
    // a missing/malformed searchedCount normalizes to 0, and
    // "searched 0 listings" would invent a fact. Count-free form
    // keeps the proven truncation disclosure.
    qualifiers.push(isCount(bounds?.searchedCount)
      ? `We searched ${b.searchedCount} listings` +
        (b.poolThroughDate
          ? ` through ${fmt(formatDate, b.poolThroughDate)}`
          : "") +
        `; some later listings aren't included yet.`
      : `Some later listings aren't included yet.`);
  }
  if (b.diceTruncated === true) {
    qualifiers.push(b.diceHorizon
      ? `Dice listings we fetched run through ${fmt(formatDate, b.diceHorizon)}.`
      : `Some Dice listings beyond the first page aren't included yet.`);
  }
  if (qualifiers.length === 0) {
    return `We searched the listings we can see near ${city} and ` +
      `didn't find ${query}. They may not have announced a show here, ` +
      `or it may be listed under a slightly different name.`;
  }
  return qualifiers.slice(0, 2).join(" ");
}

// §6.3 count line for a non-empty query result, or null when the
// ordinary count line suffices. Truncation is stated before client
// narrowing; the grid's visible count remains the client's.
export function searchCountLine(bounds, { query = "", city = "" } = {}) {
  const b = normalizeSearchBounds(bounds, { artistQuery: query });
  if (!b.queryApplied) return null;
  // Consistent payload only: the frame is impossible when the match
  // count does not exceed the limit, and a foreign resultLimit does
  // not describe this surface's selection cap.
  if (b.searchTruncated && isCount(b.matchCount) &&
      b.resultLimit === SEARCH_RESULT_LIMIT &&
      b.matchCount > b.resultLimit)
    return `Showing the first ${b.resultLimit} of ${b.matchCount} ` +
      `matches near ${city}.`;
  if (isCount(b.matchCount) && b.matchCount > 0 &&
      b.venueOnlyMatchCount === b.matchCount)
    return `Matches at venues named like “${query}”`;
  return null;
}

// §6.3 coverage note under the count line: found matches do not
// prove completeness. One muted note naming each proven bound, or
// null when neither pool nor Dice truncation is proven (unknown
// bounds add no claim in either direction).
export function searchCoverageNote(bounds, { formatDate = null } = {}) {
  const b = normalizeSearchBounds(bounds);
  if (!b.queryApplied) return null;
  const parts = [];
  if (b.poolTruncated === true) {
    parts.push(b.poolThroughDate
      ? `Search covers listings through ${fmt(formatDate, b.poolThroughDate)}; some later listings aren't included yet.`
      : `Some later listings aren't included in search yet.`);
  }
  if (b.diceTruncated === true) {
    parts.push(b.diceHorizon
      ? `Dice listings run through ${fmt(formatDate, b.diceHorizon)}.`
      : `Some Dice listings beyond the first page aren't included yet.`);
  }
  return parts.length ? parts.join(" ") : null;
}
