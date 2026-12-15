// Radius disclosure contract (zz-radius-copy-1735 + zz-geo-privacy-
// closure-1735 step 2, hosting slice). One pure module owns both the
// shim-side aggregation of per-source radius envelopes and the exact
// count-line / distance-badge strings App renders, so the claim can
// never drift from the measurement that licenses it.
//
// Measured envelope (lib/zz-source-adapters.js getSourceEvents):
//   applied:     radiusApplied true, radiusMiles / festivalRadiusMiles
//                the tiers the membership filter actually used,
//                centerBasis "centroid"
//   not applied: radiusApplied false, both mileages null,
//                centerBasis "none" (metro membership stands)
// Anything else (legacy/stale cached envelope, missing fields, a
// mileage without a basis) is unproven and counts as not applied —
// absence of proof of a radius is not a radius. No default mileage
// exists anywhere in this module.
//
// Centroid forwarding landed (zz-suburb-center-forward-0155): the
// product path forwards the public place centroid, so applied is
// the normal aggregate; this module's contract is unchanged.

const isMileage = (v) =>
  typeof v === "number" && Number.isFinite(v) && v > 0;

// Classify one envelope: "applied" only on a complete measured
// claim, "not-applied" only on the complete measured denial, else
// "stale" (legacy/malformed — treated as not applied downstream).
function classifyEnvelope(env) {
  if (!env || typeof env !== "object" || Array.isArray(env)) return "stale";
  if (env.radiusApplied === true &&
      isMileage(env.radiusMiles) &&
      isMileage(env.festivalRadiusMiles) &&
      env.centerBasis === "centroid")
    return "applied";
  if (env.radiusApplied === false &&
      env.radiusMiles === null &&
      env.festivalRadiusMiles === null &&
      env.centerBasis === "none")
    return "not-applied";
  return "stale";
}

// aggregateRadius(envelopes) -> {
//   radiusApplied, radiusPartial, radiusMiles, festivalRadiusMiles,
//   centerBasis, radiusScope, widened }
//
// Callers pass the envelopes whose rows actually contribute to the
// displayed list (or every fulfilled envelope when the list is
// empty); down/timeout lanes never reach here. Rules:
//   - applied iff >=1 envelope and every one is a measured applied
//     claim with agreeing mileages;
//   - partial iff applied and not-applied/stale envelopes mix, or
//     applied envelopes disagree on mileage (smaller tier wins, but
//     copy still renders the partial state with no mileage);
//   - stale alone (legacy deploy) is unanimously unproven: metro,
//     not partial — there is no disagreement to disclose;
//   - mileages are null unless every envelope applied (partial by
//     mileage disagreement keeps the smaller measured tiers);
//   - widened is a measured false: the hosted adapter never widens.
export function aggregateRadius(envelopes) {
  const list = Array.isArray(envelopes) ? envelopes : [];
  const kinds = list.map(classifyEnvelope);
  const applied = list.filter((_, i) => kinds[i] === "applied");
  const unapplied = kinds.length - applied.length;
  const base = {
    radiusApplied: false,
    radiusPartial: false,
    radiusMiles: null,
    festivalRadiusMiles: null,
    centerBasis: "none",
    radiusScope: "metro",
    widened: false,
  };
  if (applied.length === 0) return base;
  if (unapplied > 0)
    return { ...base, radiusPartial: true, centerBasis: "centroid" };
  const radiusMiles = Math.min(...applied.map((e) => e.radiusMiles));
  const festivalRadiusMiles =
    Math.min(...applied.map((e) => e.festivalRadiusMiles));
  const disagree = applied.some((e) =>
    e.radiusMiles !== radiusMiles ||
    e.festivalRadiusMiles !== festivalRadiusMiles);
  return {
    radiusApplied: true,
    radiusPartial: disagree,
    radiusMiles,
    festivalRadiusMiles,
    centerBasis: "centroid",
    radiusScope: disagree ? "metro" : "radius",
    widened: false,
  };
}

const noun = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// radiusCountLine({ count, clubCount, festivalCount, label,
//   festivalsOnly, radiusApplied, radiusPartial, radiusMiles,
//   festivalRadiusMiles, radiusScope, widened }) -> exact line.
//
// Three rendered states (plus exact-local, which hosting never
// emits but the contract defines): applied / partial / metro.
// Missing or legacy fields render metro. The merged count never
// sits under one radius when club and festival tiers differ —
// split counts carry their own tier each. Suffixes (through-date,
// via-sources) append after this string in App, unchanged.
export function radiusCountLine({
  count = 0,
  clubCount = null,
  festivalCount = null,
  label = "",
  festivalsOnly = false,
  radiusApplied = false,
  radiusPartial = false,
  radiusMiles = null,
  festivalRadiusMiles = null,
  radiusScope = null,
  widened = false,
} = {}) {
  const fest = festivalCount ?? (festivalsOnly ? count : 0);
  const club = clubCount ?? count - fest;
  if (radiusPartial === true)
    return festivalsOnly
      ? `${noun(count, "festival")} near ${label} · distance filter applied to some sources only`
      : `${noun(count, "show")} near ${label} · distance filter applied to some sources only`;
  const applied = radiusApplied === true &&
    isMileage(radiusMiles) && isMileage(festivalRadiusMiles);
  if (!applied) {
    if (radiusScope === "exact-local")
      return festivalsOnly
        ? `${noun(count, "festival")} in ${label}`
        : `${noun(count, "show")} in ${label}`;
    return festivalsOnly
      ? `${noun(count, "festival")} near ${label} · metro listings — some venues may be farther out`
      : `${noun(count, "show")} near ${label} · metro listings — some venues may be farther out`;
  }
  const r = radiusMiles;
  const fr = festivalRadiusMiles;
  // Festivals-only: the festival tier IS the radius; never the club
  // tier, never suppressed, never a widened clause (widening moves
  // the club tier only).
  if (festivalsOnly)
    return `${noun(count, "festival")} within ~${fr} mi of ${label}`;
  const widenedClause = widened === true
    ? ` · widened from ~50 mi — few shows closer in`
    : "";
  if (fr === r)
    return `${noun(count, "show")} within ~${r} mi of ${label}${widenedClause}`;
  if (fest === 0)
    return `${noun(count, "show")} within ~${r} mi of ${label}${widenedClause}`;
  if (club === 0)
    return fr > r
      ? `${noun(count, "festival")} up to ${fr} mi from ${label}`
      : `${noun(count, "festival")} within ~${fr} mi of ${label}`;
  const festClause = fr > r
    ? `${noun(fest, "festival")} up to ${fr} mi`
    : `${noun(fest, "festival")} within ~${fr} mi`;
  // Widened capped order (club, widened, festival) keeps the
  // from→to clause attached to the tier that moved.
  return widened === true && fr < r
    ? `${noun(club, "show")} within ~${r} mi of ${label}${widenedClause} · ${festClause}`
    : `${noun(club, "show")} within ~${r} mi of ${label} · ${festClause}${widenedClause}`;
}

// Count-free disclosure clause for surfaces that already carry a
// count frame (the reserve truncated-count segment): same three
// states, no count to misattribute to a tier.
export function radiusClause({
  label = "",
  festivalsOnly = false,
  festivalCount = 0,
  radiusApplied = false,
  radiusPartial = false,
  radiusMiles = null,
  festivalRadiusMiles = null,
  radiusScope = null,
} = {}) {
  if (radiusPartial === true)
    return "distance filter applied to some sources only";
  const applied = radiusApplied === true &&
    isMileage(radiusMiles) && isMileage(festivalRadiusMiles);
  if (!applied)
    return radiusScope === "exact-local"
      ? null
      : "metro listings — some venues may be farther out";
  if (festivalsOnly)
    return `within ~${festivalRadiusMiles} mi of ${label}`;
  if (festivalRadiusMiles === radiusMiles || festivalCount === 0)
    return `within ~${radiusMiles} mi of ${label}`;
  return festivalRadiusMiles > radiusMiles
    ? `shows within ~${radiusMiles} mi of ${label} · festivals up to ${festivalRadiusMiles} mi`
    : `shows within ~${radiusMiles} mi of ${label} · festivals within ~${festivalRadiusMiles} mi`;
}

// Distance badge: anchored to the searched place label, never bare,
// never "away" (that implies from the user). Null under the >=10mi
// threshold, without a measured distance, or without a known anchor
// (saved shows keep no anchor, so they render no badge rather than
// silently re-anchoring to the current place).
export function distanceBadge(distanceMiles, label) {
  if (!isMileage(distanceMiles) || distanceMiles < 10) return null;
  if (typeof label !== "string" || label.trim() === "") return null;
  return `≈${distanceMiles} mi from ${label}`;
}

// Sentence form of the clause, for appending after a count sentence
// that already ends in a period (provisional-count state).
export function radiusSentence(input = {}) {
  const clause = radiusClause(input);
  return clause
    ? ` ${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`
    : "";
}
