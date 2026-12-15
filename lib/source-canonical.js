// Layer 1 of zz-rate-limit-spec-1715.md: canonicalize before keying,
// so cache-key minting dies at the key. The canonical key is built
// only from validated, normalized fields — never the raw query
// string — and is what the per-key attempt record / singleflight in
// lib/rate-limit.js is keyed by. Unknown params never reach the key
// (requireParams already drops them) and never reach an upstream.
//
// CDN honesty (spec §2.2): the edge still keys on the raw URL unless
// the platform is configured with an explicit cache key / canonical
// rewrite (a deploy-time rule, see the impl report). Until then this
// is the §2.2.3 fallback: minted edge entries collapse at origin to
// one fan-out per attempt window, because the attempt gate below is
// keyed canonically even when the CDN entry was not.
//
// Deviations from the spec text, both deliberate and stricter:
//  - lat/lng >2dp is refused 400 (geo-privacy decision, route-level),
//    not silently re-rounded; canonicalization here only normalizes
//    spellings of an already-2dp value ("33.4" == "33.40", "-0.00"
//    == "0.00").
//  - q IS part of the key (normalized): the adapters filter by q
//    server-side before the 200-event cap, so excluding q would serve
//    one query's filtered payload to another. Spec §2.1 permits
//    keying on q with a budget; the cost budget charges every cold
//    q variant as a fan-out. Spelling jitter of the same q collapses.

import { SOURCES, slugify, stateAbbr } from "./zz-source-adapters.js";

// v2 (search-bounds slice 2, §2.3): envelope bodies now carry
// laneBounds paired with their events; bumping orphans attempt
// records minted under the old shape. CDN entries keyed on raw URL
// expire by TTL — the shim reads a bounds-less envelope as unknown,
// never as complete, so the interim is honest.
export const KEY_VERSION = 2;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_HORIZON_DAYS = 180;

// Real calendar date check: 2026-99-99 and 2026-02-30 are invalid,
// not merely misformatted. Returns epoch ms (UTC) or null.
export function parseCalendarDate(s) {
  if (!DATE_RE.test(s ?? "")) return null;
  const [y, m, d] = s.split("-").map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const dt = new Date(ms);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d ? ms : null;
}

// "Phoenix, AZ" / "Phoenix, Arizona" -> {city:"Phoenix", state:"AZ"}.
// Only strips when the suffix actually resolves to a state; a comma
// suffix that is not a state stays part of the city name.
export function splitCityState(rawCity) {
  const city = String(rawCity ?? "").trim().replace(/\s+/g, " ");
  const m = city.match(/^(.*?),\s*([A-Za-z]{2}|[A-Za-z][A-Za-z .]*)$/);
  if (m) {
    const abbr = stateAbbr(m[2].trim());
    if (abbr && m[1].trim()) return { city: m[1].trim(), state: abbr };
  }
  return { city, state: null };
}

const canonCoord = (v) => {
  if (v == null) return null;
  const n = Number(v);
  // toFixed(2) on an already-2dp value is exact spelling
  // normalization; -0 collapses to "0.00".
  return (Object.is(n, -0) ? 0 : n).toFixed(2);
};

// Canonicalize a validated-shape source query. Input is the
// requireParams output (strings, length-capped). Returns either
// {error:{message, issues}} (400, no fan-out, no key minted) or
// {key, query, force} where query is what the adapter receives:
// cleaned city (suffix stripped), allowlisted state or undefined,
// dates as given (already canonical YYYY-MM-DD), normalized q,
// canonical 2dp coord strings. `force` is consumed here and never
// part of the key or the adapter query.
export function canonicalizeSourceQuery(name, q) {
  const fail = (message, issues) => ({ error: { message, issues } });

  // Exact allowlist: "constructor"/"__proto__" must not resolve
  // through the prototype chain (spec §2.1 / 1622 F8).
  if (!Object.hasOwn(SOURCES, name))
    return { unknownSource: true };

  if (q.force != null && q.force !== "1")
    return fail("force must be 1 when present", [{ path: "force", message: "1" }]);

  const split = splitCityState(q.city);
  const citySlug = slugify(split.city);
  if (!citySlug)
    return fail("city must contain letters or digits",
      [{ path: "city", message: "empty slug" }]);

  // Explicit state wins over the city suffix; either must allowlist.
  // An unresolvable explicit state is a 400, never a silent geocode
  // fan-out (state=ZZ used to trigger resolveCenter upstream).
  let state = split.state;
  if (q.state != null) {
    state = stateAbbr(q.state);
    if (!state)
      return fail("state must be a US state abbreviation",
        [{ path: "state", message: "allowlisted abbreviation" }]);
  }

  let startMs = null, endMs = null;
  for (const k of ["start", "end"]) {
    if (q[k] == null) continue;
    const ms = parseCalendarDate(q[k]);
    if (ms == null)
      return fail(`${k} must be a real YYYY-MM-DD date`,
        [{ path: k, message: "YYYY-MM-DD" }]);
    if (k === "start") startMs = ms; else endMs = ms;
  }
  if (startMs != null && endMs != null) {
    if (endMs < startMs)
      return fail("end must not precede start",
        [{ path: "end", message: ">= start" }]);
    if ((endMs - startMs) / 86_400_000 > MAX_HORIZON_DAYS)
      return fail(`date range must span at most ${MAX_HORIZON_DAYS} days`,
        [{ path: "end", message: `<= start + ${MAX_HORIZON_DAYS}d` }]);
  }

  if ((q.lat == null) !== (q.lng == null))
    return fail("lat and lng must be supplied together",
      [{ path: "lat", message: "pair required" }]);
  const lat = canonCoord(q.lat), lng = canonCoord(q.lng);

  // q normalized for key and adapter alike (adapter norm-matches, so
  // case/space variants were already semantically identical).
  const query = q.q ? q.q.trim().replace(/\s+/g, " ").toLowerCase() : null;

  const key = [
    `source:${name}:v${KEY_VERSION}`,
    citySlug,
    state ?? "",
    q.start ?? "",
    q.end ?? "",
    lat != null ? `${lat},${lng}` : "",
    query ?? "",
  ].join("|");

  return {
    key,
    force: q.force === "1",
    query: {
      city: split.city,
      ...(state ? { state } : {}),
      ...(q.start ? { start: q.start } : {}),
      ...(q.end ? { end: q.end } : {}),
      ...(query ? { q: query } : {}),
      ...(lat != null ? { lat, lng } : {}),
    },
  };
}
