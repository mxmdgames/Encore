// Encore membership seam (hosting L1 extraction, zz-inv-l1-impl-1850).
//
// Pure decision: does one event belong to a query's metro/radius?
// Zero imports, no globals/clock/RNG/env/module state, no tables and
// no policy defaults — every policy value is the caller's, so the two
// trees cannot silently re-diverge on a default. Query city/state are
// policy-builder inputs, never seam inputs. Exactly three exports.

// Private duplicate of the adapter's exported norm (zero-import seam):
// lowercase, NFKD, strip combining marks, non-alphanumeric -> space,
// trim. Pinned against the adapter norm by membership.test.mjs.
const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Key-only city canonicalization (G4b amendment, livecheck 0203):
// StubHub asserts "Saint Paul"/"Saint Louis"/"Washington DC" where the
// keep set holds "st paul"/"st louis"/"washington", so coord-less
// parent rows dropped. Applied inside membershipKey ONLY — both sides
// (builder insert + decide lookup) — never to stored/displayed labels,
// adapter norm, slugs, or allowlist keys. Two merges, both token-exact:
// (1) whole token "saint" -> "st" (St. already norms to "st");
// (2) trailing token equal to the row's own state abbr is stripped
// ("Washington DC"|DC, "Kansas City MO"|MO), incl. "D.C." -> d,c when
// state is DC. Own-state only: "Kansas City MO"|KS and "Washington
// DC"|VA do not strip, and the verbatim state suffix still separates
// Saint Paul MN from Saint Paul OR. Never strips to empty.
const membershipCity = (city, state) => {
  const tokens = norm(city).split(" ").filter(Boolean)
    .map((t) => (t === "saint" ? "st" : t));
  const st = typeof state === "string" ? state.toLowerCase() : "";
  if (/^[a-z]{2}$/.test(st) && tokens.length > 1 &&
      tokens[tokens.length - 1] === st)
    tokens.pop();
  else if (st === "dc" && tokens.length > 2 &&
      tokens[tokens.length - 2] === "d" && tokens[tokens.length - 1] === "c")
    tokens.splice(-2);
  return tokens.join(" ");
};

// "membershipCity(city,state)|STATE" — state rendered verbatim, never
// case-folded, so a lowercase event state misses an uppercase keep-set
// key (as today). Null state renders as the empty suffix so lookup is
// total; builders must never insert a null-state key.
export const membershipKey = (city, state) =>
  `${membershipCity(city, state)}|${state ?? ""}`;

// Moved verbatim from zz-source-adapters.js (same operation order,
// R = 3958.8) so output is bit-identical.
export const haversineMiles = (lat1, lng1, lat2, lng2) => {
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(h));
};

const INPUT_FIELDS = new Set(["center", "event", "policy"]);
const CENTER_FIELDS = new Set(["lat", "lng"]);
const EVENT_FIELDS = new Set(["lat", "lng", "city", "state", "isFestival"]);
const POLICY_FIELDS = new Set([
  "clubRadiusMiles", "festivalRadiusMiles", "coordlessKeepSet",
  "allowedStates", "noCenter",
]);

const checkFields = (obj, allowed, level) => {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj))
    throw new TypeError(`decideMembership: ${level} must be an object`);
  for (const key of Object.keys(obj))
    if (!allowed.has(key))
      throw new TypeError(`decideMembership: unknown ${level} field: ${key}`);
};

const validCoord = (v, limit) =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= limit;

// Programmer errors throw TypeError; upstream event data never does
// (partial coords are coord-less, invalid coords exclude by reason).
function validate(input) {
  checkFields(input, INPUT_FIELDS, "input");
  const { center, event, policy } = input;
  if (center !== null) {
    checkFields(center, CENTER_FIELDS, "center");
    if (!validCoord(center.lat, 90) || !validCoord(center.lng, 180))
      throw new TypeError("decideMembership: center coords must be finite numbers in range");
  }
  checkFields(event, EVENT_FIELDS, "event");
  if (typeof event.city !== "string")
    throw new TypeError("decideMembership: event.city must be a string");
  if (typeof event.isFestival !== "boolean")
    throw new TypeError("decideMembership: event.isFestival must be a boolean");
  checkFields(policy, POLICY_FIELDS, "policy");
  for (const field of ["clubRadiusMiles", "festivalRadiusMiles"]) {
    const v = policy[field];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0)
      throw new TypeError(`decideMembership: policy.${field} must be a finite number > 0`);
  }
  if (!(policy.coordlessKeepSet instanceof Set))
    throw new TypeError("decideMembership: policy.coordlessKeepSet must be a Set");
  if (policy.allowedStates !== null && !(policy.allowedStates instanceof Set))
    throw new TypeError("decideMembership: policy.allowedStates must be a Set or null");
  if (policy.noCenter !== "metro" && policy.noCenter !== "exact-only")
    throw new TypeError("decideMembership: policy.noCenter is not a valid mode");
}

const decision = (include, reason, basis, center, radiusMilesApplied, raw) =>
  Object.freeze({
    include,
    reason,
    basis,
    radiusApplied: center !== null,
    radiusMilesApplied,
    distanceMilesRaw: raw,
    distanceMiles: raw === null ? null : Math.round(raw),
  });

export function decideMembership(input) {
  validate(input);
  const { center, event, policy } = input;
  const state = event.state ?? null;
  const tier = event.isFestival ? policy.festivalRadiusMiles : policy.clubRadiusMiles;
  // Partial coords (exactly one null) are coord-less, preserving the
  // old `e.lat != null && e.lng != null` test; both present but
  // non-number / non-finite / out of range is invalid-coords.
  const hasCoords = event.lat != null && event.lng != null;
  const coordsValid = hasCoords && validCoord(event.lat, 90) && validCoord(event.lng, 180);
  const raw = center !== null && coordsValid
    ? haversineMiles(center.lat, center.lng, event.lat, event.lng)
    : null;

  // 1. State guard (inert in production this slice: allowedStates
  //    null). Before every other rule; null event state never trips
  //    it; distance still computed when measurable.
  if (policy.allowedStates !== null && state !== null &&
      !policy.allowedStates.has(state))
    return decision(false, "wrong-state", "state-guard", center,
      raw === null ? null : tier, raw);

  // 2. No center: no radius, no distance claim, coords irrelevant.
  if (center === null) {
    // Validated enum: not exact-only means metro semantics.
    if (policy.noCenter !== "exact-only")
      return decision(true, "no-center-metro", "metro-membership", center, null, null);
    const keep = policy.coordlessKeepSet.has(membershipKey(event.city, state));
    return decision(keep, keep ? "no-center-exact-keep" : "no-center-exact-drop",
      "exact-local", center, null, null);
  }

  // 3. Invalid coords under an applied radius.
  if (hasCoords && !coordsValid)
    return decision(false, "invalid-coords", "invalid", center, tier, null);

  // 4. Measured: unrounded comparison; city/state strings and the
  //    keep set play no part (no name rescue for a coorded row).
  if (coordsValid) {
    const include = raw <= tier;
    return decision(include, include ? "in-radius" : "out-of-radius",
      "measured", center, tier, raw);
  }

  // 5. Coord-less under radius: exact keep-set membership only; the
  //    festival tier does not widen the keep set.
  const keep = policy.coordlessKeepSet.has(membershipKey(event.city, state));
  return decision(keep, keep ? "coordless-keep" : "coordless-drop",
    "keep-set", center, null, null);
}
