// Header count honesty (zz-header-count-honesty-1730.md, hosting slice).
// Pure copy builders; App.tsx wires existing fields in, never re-derives
// predicates inline. Exact strings from the report; the only adaptations
// are partial-only sources (never "didn't respond" for a source that
// partly responded) and omitting a zero hidden-count sentence.

const names = (v) =>
  Array.isArray(v)
    ? [...new Set(v.filter((n) => typeof n === "string" && n.trim() !== "")
        .map((n) => n.trim()))]
    : [];
const isCount = (v) => Number.isInteger(v) && v >= 0;

// viaSourcesFromEvents(events, orderHint) -> lane labels with a winner
// row in the POST-client-filter rendered pool, in shim lane order
// (orderHint) with any rendered lane the hint missed appended. The
// shim's used list is pre-client-filter, so crediting it verbatim as
// "listings shown via" names lanes whose every row was filtered out
// (zz-header-count-verify-0100 defect 1). JamBase Festivals folds into
// JamBase when both render, as before.
export function viaSourcesFromEvents(events, orderHint) {
  const rendered = names(Array.isArray(events)
    ? events.map((e) => (e && typeof e === "object" ? e.source : null))
    : []);
  const folded = rendered.includes("JamBase")
    ? rendered.filter((n) => n !== "JamBase Festivals") : rendered;
  const hint = names(orderHint);
  return [...hint.filter((n) => folded.includes(n)),
    ...folded.filter((n) => !hint.includes(n))];
}

// headerCount({ n, raw, city, clientNarrowing, queryApplied, artistQuery,
//   dateScoped, atCap, reserveSegment, sourcesUsed, sourcesFailed,
//   sourcesNotCovered, sourcesDegraded, sourcesEmpty, sourcesSearched }) ->
//   { segment, sourcesLine, floorClause, filtered, plain, throughEligible }
// - clientNarrowing: festivalsOnly || maxPrice !== null (the filters that
//   actually cut rawEvents client-side; date preset is a server query).
// - atCap: PROVEN selection cut (pool > returned, or proven truncation),
//   never raw === cap alone — exactly-cap-many shows is not "more exist".
// - reserveSegment: proven "{returned} of {poolSize} shows …" frame; it
//   outranks the First-{n} frame but not a client-filter cut it cannot see.
// - sourcesSearched: labels of lanes that answered (ok/empty/partial);
//   null/undefined = unknown (stale cache) -> no searched claim.
// - dateScoped: a date preset/window scoped the server query.
// Defensive disjointness (0100 defect 3): producer guarantees one state
// per lane, but stale/skewed input must never render a contradiction.
// Precedence: shown rows beat empty/unknown (a lane with listings
// shown was checked and is not empty); failed beats via/searched (the
// partly-responded clause covers used∩failed); empty loses to
// failed/unknown/partial (absence is unproven for those lanes);
// used∩partial is a real state and keeps both via and partly wording.
// Searched is repaired to cover via∪empty and drop failed/unknown.
export function headerCount({
  n = 0, raw = 0, city = "", clientNarrowing = false,
  queryApplied = false, artistQuery = "", dateScoped = false,
  atCap = false,
  reserveSegment = null, sourcesUsed, sourcesFailed, sourcesUnknown,
  sourcesNotCovered,
  sourcesDegraded, sourcesEmpty, sourcesSearched,
} = {}) {
  const used = names(sourcesUsed);
  // sourcesFailed is down/timeout only (didn't respond / couldn't
  // reach); unknown lanes are couldn't-check, never either claim.
  const failed = names(sourcesFailed);
  const unknown = names(sourcesUnknown)
    .filter((x) => !failed.includes(x) && !used.includes(x));
  const partial = names(sourcesDegraded)
    .filter((x) => !failed.includes(x) && !unknown.includes(x));
  const empty = names(sourcesEmpty).filter((x) =>
    !used.includes(x) && !failed.includes(x) &&
    !unknown.includes(x) && !partial.includes(x));
  // Not-covered lanes never enter the floor/sources lines (the shim
  // footnote owns them); they only revoke the through horizon below,
  // since an uncovered lane could hold later listings.
  const notCovered = names(sourcesNotCovered);
  const viaPre = used.filter((x) => !failed.includes(x));
  const searched = Array.isArray(sourcesSearched)
    ? [...new Set([...names(sourcesSearched)
        .filter((x) => !failed.includes(x) && !unknown.includes(x)),
      ...viaPre, ...empty])]
    : null;
  const q = typeof artistQuery === "string" ? artistQuery.trim() : "";
  const filtered = clientNarrowing === true ||
    (queryApplied === true && isCount(n) && isCount(raw) && n < raw);

  let segment;
  // plain: the unframed count; caller may replace it wholesale with
  // the radius-disclosure line (encore-radius-copy.js), whose anchor
  // is the place label. Framed segments keep segment + clause.
  let plain = false;
  if (filtered) {
    segment = `${n} of ${raw} shows near ${city} match your filters` +
      (queryApplied && q ? ` for "${q}"` : "") +
      (atCap ? " — more listings exist beyond these" : "");
  } else if (typeof reserveSegment === "string" && reserveSegment !== "") {
    segment = reserveSegment;
  } else if (atCap) {
    segment = `First ${n} shows near ${city} — more listings exist beyond these`;
  } else {
    plain = true;
    segment = `${n} show${n === 1 ? "" : "s"} near ${city}`;
  }

  // A source in both used+failed is never "via X · X didn't respond":
  // it leaves the via list and the partly-responded clause covers it.
  const overlapFailed = used.filter((x) => failed.includes(x));
  const via = viaPre;
  let sourcesLine = "";
  if (searched !== null) {
    sourcesLine = ` · Searched ${searched.length} source${searched.length === 1 ? "" : "s"}` +
      (via.length ? `; listings shown via ${via.join(", ")}` : "") +
      (empty.length ? `; no listings from ${empty.join(", ")}` : "");
  } else if (via.length) {
    sourcesLine = ` · via ${via.join(", ")}`;
  }

  // Degraded floor-not-total clause. Partly-responded names (partial
  // lanes + used∩failed) never get "couldn't reach" wording.
  const partly = [...new Set([...partial, ...overlapFailed])];
  const unreachable = failed.filter((x) => !used.includes(x));
  const clauses = [];
  if (unreachable.length)
    clauses.push(`Couldn't reach ${unreachable.join(", ")}`);
  if (unknown.length)
    clauses.push(`We couldn't check ${unknown.join(", ")}`);
  if (partly.length)
    clauses.push(`${partly.join(", ")} only partly responded`);
  const floorClause = clauses.length
    ? ` · ${clauses.join("; ")} — this list may be incomplete, and ${n} is a floor, not a total`
    : "";

  // "through {max shown date}" claims a horizon (0100 defect 2): only
  // licensed when the shown pool is provably the whole pool — plain
  // (unfiltered, no reserve frame, no proven cap cut), no artist-query
  // or date-window scope, and no degraded or not-covered lane that
  // could hold later listings. Anything else and the unshown pool can
  // exceed the date.
  const throughEligible = plain && queryApplied !== true &&
    dateScoped !== true && floorClause === "" &&
    notCovered.length === 0;

  return { segment, sourcesLine, floorClause, filtered, plain, throughEligible };
}

// emptyStateCopy({...}) -> { headline, sub, clearLabel, showRetry,
//   disclosureInSub } | null
// Null = not this slice's state; caller keeps its existing copy (healthy
// artist search-bounds copy, unfiltered healthy, all-down panel).
// Disclosure survives events.length === 0: whenever a source failed or
// partly responded, the headline/sub name it — regardless of sourcesUsed.
export function emptyStateCopy({
  raw = 0, city = "", filtersActive = false, clientNarrowing = false,
  queryApplied = false, artistQuery = "", sourcesFailed, sourcesUnknown,
  sourcesDegraded,
} = {}) {
  const failed = names(sourcesFailed);
  const unknown = names(sourcesUnknown).filter((x) => !failed.includes(x));
  const partial = names(sourcesDegraded)
    .filter((x) => !failed.includes(x) && !unknown.includes(x));
  const degraded = failed.length > 0 || unknown.length > 0 || partial.length > 0;
  const q = typeof artistQuery === "string" ? artistQuery.trim() : "";
  const hidden = isCount(raw) && raw > 0
    ? `${raw} shows near ${city} are hidden by your filters.` : "";
  // Failed names keep the report's exact "didn't respond" sentence;
  // partial-only degradation gets partly-responded wording instead.
  const missingClause = [
    failed.length
      ? `${failed.join(", ")} didn't respond, so matching shows may be missing.` : "",
    unknown.length
      ? `We couldn't check ${unknown.join(", ")}, so matching shows may be missing.` : "",
    partial.length
      ? `${partial.join(", ")} only partly responded, so matching shows may be missing.` : "",
  ].filter(Boolean).join(" ");

  // Artist empty, degraded (raw 0: no server matches to be hidden).
  if (queryApplied && q && raw === 0 && !clientNarrowing) {
    if (!degraded) return null;
    const tail = [
      failed.length
        ? `${failed.join(", ")} didn't respond, so this may be incomplete.` : "",
      unknown.length
        ? `We couldn't check ${unknown.join(", ")}, so this may be incomplete.` : "",
      partial.length
        ? `${partial.join(", ")} only partly responded, so this may be incomplete.` : "",
    ].filter(Boolean).join(" ");
    return {
      // Tier-1 headline (bounds-1755 §6.1/§6.4): never the forbidden
      // absence form, even qualified by the listings we could reach.
      headline: `No matches for \u201C${q}\u201D near ${city} yet in the listings we could reach — ${tail}`,
      sub: "", clearLabel: "Clear search and filters", showRetry: true,
      disclosureInSub: true,
    };
  }

  // Filtered empty (incl. query + client narrowing emptying matches).
  if (filtersActive && (raw > 0 || degraded)) {
    if (degraded) {
      return {
        headline: "No shows match those filters in the listings we could reach.",
        sub: [missingClause, hidden].filter(Boolean).join(" "),
        clearLabel: "Clear filters", showRetry: true, disclosureInSub: true,
      };
    }
    return {
      headline: "No shows match those filters.",
      sub: hidden, clearLabel: "Clear filters", showRetry: false,
      disclosureInSub: false,
    };
  }
  return null;
}
