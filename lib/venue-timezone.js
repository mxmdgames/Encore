// Encore venue timezone resolver — hosting tree (lib/venue-timezone.js).
//
// Implements swarm100/zz-venue-tz-resolver-1930.md (datetime-spec §2.3):
// one pure, synchronous, never-throwing resolver. Rungs, first hit wins:
//   1 source        source-stated IANA zone, validated + canonicalized
//   2 venue_coords  venue lat/lng via an INJECTED lookup (inert until a
//                   bundled offline dataset is approved; no network here)
//   3a city_map     (city, state) correction table — minority-zone cities
//   3b state_map    STATE_TZ[state] (the pre-resolver behavior, demoted)
//   4 search_metro  searched place's zone, flagged tz_inferred
//   5 unknown       venueTimezone null — never viewer/server zone, never
//                   "UTC", never a guessed default, never longitude math
//
// STATE_TZ / CITY_TZ_OVERRIDES / stateAbbr / canonicalZone live here and
// nowhere else (spec §9); consumers take zones from resolveVenueTimezone
// output only. Tables are exported frozen for tests and the cross-tree
// table-diff check — not for consumers to read zones from directly.
// No I/O, no clock, no environment reads: host zone can never leak in.

/** State/territory code -> majority IANA zone. Complete: 50 states + DC +
 *  PR/GU/VI/AS/MP/UM (57 codes). Values are table spellings; resolver
 *  output is Intl-canonicalized (e.g. IN -> "America/Indianapolis"). */
export const STATE_TZ = Object.freeze({
  AZ: "America/Phoenix", CA: "America/Los_Angeles", WA: "America/Los_Angeles",
  OR: "America/Los_Angeles", NV: "America/Los_Angeles", CO: "America/Denver",
  UT: "America/Denver", NM: "America/Denver", MT: "America/Denver",
  WY: "America/Denver", TX: "America/Chicago", IL: "America/Chicago",
  MN: "America/Chicago", WI: "America/Chicago", MO: "America/Chicago",
  TN: "America/Chicago", LA: "America/Chicago", OK: "America/Chicago",
  KS: "America/Chicago", NE: "America/Chicago", IA: "America/Chicago",
  AR: "America/Chicago", MS: "America/Chicago", AL: "America/Chicago",
  NY: "America/New_York", FL: "America/New_York", GA: "America/New_York",
  NC: "America/New_York", SC: "America/New_York", VA: "America/New_York",
  PA: "America/New_York", OH: "America/New_York", MI: "America/Detroit",
  MA: "America/New_York", NJ: "America/New_York", CT: "America/New_York",
  MD: "America/New_York", KY: "America/Kentucky/Louisville",
  IN: "America/Indiana/Indianapolis", AK: "America/Anchorage",
  HI: "Pacific/Honolulu", DE: "America/New_York", DC: "America/New_York",
  ID: "America/Boise", ME: "America/New_York", NH: "America/New_York",
  ND: "America/Chicago", RI: "America/New_York", SD: "America/Chicago",
  VT: "America/New_York", WV: "America/New_York", PR: "America/Puerto_Rico",
  GU: "Pacific/Guam", VI: "America/St_Thomas", AS: "Pacific/Pago_Pago",
  MP: "Pacific/Saipan", UM: "Pacific/Wake",
});

/** Full state/territory name (lowercase) -> code. */
export const STATE_ABBR = Object.freeze({
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
  colorado: "CO", connecticut: "CT", delaware: "DE", "district of columbia": "DC",
  florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL",
  indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA",
  maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI",
  minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT",
  nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
  "new mexico": "NM", "new york": "NY", "north carolina": "NC",
  "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC",
  "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV",
  wisconsin: "WI", wyoming: "WY", "puerto rico": "PR", guam: "GU",
  "u.s. virgin islands": "VI", "us virgin islands": "VI",
  "american samoa": "AS", "northern mariana islands": "MP",
  "u.s. minor outlying islands": "UM",
  "united states minor outlying islands": "UM",
});

/**
 * City correction table (rung 3a): ONLY places where the state-majority
 * zone is wrong for that city — a correction table, not a gazetteer.
 * Key: "<normalized city>|<ST>". Every entry must be verified against
 * the tz database / a known venue fixture before landing, and must carry
 * a test; an entry whose zone equals STATE_TZ[state] is dead and the
 * test suite rejects it. Seed list: spec §2 rung 3a (minority-zone list
 * from zz-timezone-state-1710.md §2), regions expanded to their
 * venue-bearing cities individually — no county/region matching.
 */
export const CITY_TZ_OVERRIDES = Object.freeze({
  "pensacola|FL": "America/Chicago", // FL Panhandle (Central), state says New_York
  "knoxville|TN": "America/New_York", // East TN, state says Chicago
  "el paso|TX": "America/Denver", // state says Chicago
  "coeur d'alene|ID": "America/Los_Angeles", // ID panhandle, state says Boise
  "gary|IN": "America/Chicago", // NW corner, state says Indianapolis
  "hammond|IN": "America/Chicago", // NW corner
  "evansville|IN": "America/Chicago", // SW corner
  "paducah|KY": "America/Chicago", // West KY, state says Louisville
  "rapid city|SD": "America/Denver", // western SD, state says Chicago
  "scottsbluff|NE": "America/Denver", // NE panhandle, state says Chicago
  "ontario|OR": "America/Boise", // Malheur County, state says Los_Angeles
  "ironwood|MI": "America/Chicago", // western UP, state says Detroit
  "west wendover|NV": "America/Denver", // state says Los_Angeles
  "dutch harbor|AK": "America/Adak", // Aleutians, state says Anchorage
  "unalaska|AK": "America/Adak", // Aleutians
  "window rock|AZ": "America/Denver", // Navajo Nation observes DST, state says Phoenix
});

/** Merge rank per tzSource (spec §7): higher wins. */
export const TZ_SOURCE_RANK = Object.freeze({
  source: 5, venue_coords: 4, city_map: 3, state_map: 2, search_metro: 1, unknown: 0,
});

// ------------------------------------------------------------- validation

const _zoneCache = new Map();
const ZONE_CACHE_CAP = 1024;
// IANA names are Area/Location (optionally Area/Region/Location). The
// shape check is load-bearing, not cosmetic: Node/ICU ACCEPTS bare
// abbreviations ("MST" -> America/Phoenix, "EST" -> America/Panama) and
// POSIX spellings ("EST5EDT"), which spec §4.3 forbids — abbreviations
// are ambiguous and carry no DST rules. It also rejects bare offsets
// ("+05:00", which Intl accepts) and "UTC"/"GMT" (§4.2).
const IANA_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)+$/;

/**
 * Validate + canonicalize a stated zone (spec §4). Returns the canonical
 * IANA name as Intl reports it, or null. Rejects fixed-offset zones
 * (UTC, Etc/*) and abbreviations even where Intl would accept them.
 * Non-strings and empty-after-trim are absent, never coerced.
 */
export function canonicalZone(raw) {
  if (typeof raw !== "string") return null;
  const z = raw.trim();
  if (!z || !IANA_SHAPE.test(z)) return null;
  if (_zoneCache.has(z)) return _zoneCache.get(z);
  let out = null;
  try {
    const canon = new Intl.DateTimeFormat("en-US", { timeZone: z })
      .resolvedOptions().timeZone;
    // §4.2: a fixed offset is not a venue zone.
    if (canon && canon !== "UTC" && !canon.startsWith("Etc/")) out = canon;
  } catch {
    out = null;
  }
  if (_zoneCache.size >= ZONE_CACHE_CAP) _zoneCache.clear();
  _zoneCache.set(z, out);
  return out;
}

// ------------------------------------------------------------ normalization

/**
 * State code from a code (any case) or full name; null on miss.
 * Non-strings are absent, not coerced (spec §3).
 */
export function stateAbbr(s) {
  if (typeof s !== "string") return null;
  const t = s.trim();
  if (!t) return null;
  if (/^[A-Za-z]{2}$/.test(t)) {
    const up = t.toUpperCase();
    return up in STATE_TZ ? up : null;
  }
  return STATE_ABBR[t.toLowerCase().replace(/\s+/g, " ")] ?? null;
}

/** City key normalization (spec §2 rung 3a): trim, case-fold, collapse
 *  internal whitespace, strip trailing punctuation. Diacritics are NOT
 *  folded in v1. Returns "" for absent/non-string. */
function normCity(city) {
  if (typeof city !== "string") return "";
  return city.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.,;:]+$/, "").trim();
}

// Rungs 3a/3b for one (city, state) pair. Returns {zone, tzSource} | null.
function cityOrStateZone(city, state) {
  const st = stateAbbr(state);
  if (!st) return null;
  const c = normCity(city);
  if (c) {
    const hit = CITY_TZ_OVERRIDES[`${c}|${st}`];
    if (hit) return { zone: canonicalZone(hit), tzSource: "city_map" };
  }
  return { zone: canonicalZone(STATE_TZ[st]), tzSource: "state_map" };
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Resolve a venue's timezone (spec §1–2). Pure, synchronous, never
 * throws, never guesses. `opts.coordsToTimezone` is the only way rung 2
 * fires; without an injected offline lookup it is inert.
 *
 * @param {{sourceTimezone?: string|null, lat?: number|null,
 *          lng?: number|null, city?: string|null, state?: string|null,
 *          searchPlace?: {city?: string|null, state?: string|null}|null}} input
 * @param {{coordsToTimezone?: (lat:number,lng:number)=>string|null}} [opts]
 * @returns {{venueTimezone: string|null,
 *            tzSource: "source"|"venue_coords"|"city_map"|"state_map"|"search_metro"|"unknown",
 *            warnings: string[]}}
 */
export function resolveVenueTimezone(input, opts) {
  const warnings = [];
  try {
    const inp = isObj(input) ? input : {};

    // Rung 1 — source-stated IANA zone.
    if (typeof inp.sourceTimezone === "string" && inp.sourceTimezone.trim()) {
      const zone = canonicalZone(inp.sourceTimezone);
      if (zone) return { venueTimezone: zone, tzSource: "source", warnings };
      warnings.push("tz_source_invalid"); // fall through, never repair by guessing
    }

    // Rung 2 — venue coordinates via injected lookup only.
    const { lat, lng } = inp;
    const lookup = isObj(opts) ? opts.coordsToTimezone : null;
    if (
      typeof lookup === "function" &&
      typeof lat === "number" && typeof lng === "number" &&
      Number.isFinite(lat) && Number.isFinite(lng) &&
      lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 &&
      !(lat === 0 && lng === 0)
    ) {
      let zone = null;
      try { zone = canonicalZone(lookup(lat, lng)); } catch { zone = null; }
      if (zone) return { venueTimezone: zone, tzSource: "venue_coords", warnings };
      // Invalid/null lookup result: fall through silently (spec §2 rung 2).
    }

    // Rungs 3a/3b — city correction table, then state map.
    const local = cityOrStateZone(inp.city, inp.state);
    if (local?.zone) return { venueTimezone: local.zone, tzSource: local.tzSource, warnings };

    // Rung 4 — search metro (same 3a/3b logic on the searched place;
    // no recursion into rung 4). Callers pass searchPlace only when the
    // listing genuinely came from that metro search.
    if (isObj(inp.searchPlace)) {
      const metro = cityOrStateZone(inp.searchPlace.city, inp.searchPlace.state);
      if (metro?.zone) {
        warnings.push("tz_inferred");
        return { venueTimezone: metro.zone, tzSource: "search_metro", warnings };
      }
    }

    // Rung 5 — unknown. Null is honest; a wrong zone is not.
    warnings.push("tz_unknown");
    return { venueTimezone: null, tzSource: "unknown", warnings };
  } catch {
    // Never throws (invariant 2): any surprise degrades to unknown.
    return { venueTimezone: null, tzSource: "unknown", warnings: [...new Set([...warnings, "tz_unknown"])] };
  }
}

/**
 * Merge resolver outputs from copies of the same event (spec §7).
 * Highest rung wins; re-resolving after merge is forbidden — this only
 * consumes resolver outputs. Within the top rung, differing zones keep
 * `opts.preferIndex`'s copy (the venue-identity merge winner) when it is
 * among the top-rung copies, else the first top-rung copy; two rung-1
 * copies disagreeing add tz_source_conflict. Warnings are the union,
 * minus tz_unknown/tz_inferred when the winning rung makes them false.
 */
export function mergeVenueTimezone(copies, opts) {
  const list = (Array.isArray(copies) ? copies : []).filter(isObj);
  if (!list.length) return { venueTimezone: null, tzSource: "unknown", warnings: ["tz_unknown"] };
  const rank = (c) => TZ_SOURCE_RANK[c.tzSource] ?? 0;
  const top = Math.max(...list.map(rank));
  const topCopies = list.filter((c) => rank(c) === top);
  const prefer = isObj(opts) ? list[opts.preferIndex] : null;
  const winner = prefer && rank(prefer) === top ? prefer : topCopies[0];

  const warnings = new Set();
  for (const c of list) for (const w of Array.isArray(c.warnings) ? c.warnings : []) warnings.add(w);
  if (winner.tzSource !== "unknown") warnings.delete("tz_unknown");
  if (winner.tzSource !== "search_metro") warnings.delete("tz_inferred");
  if (
    top === TZ_SOURCE_RANK.source &&
    new Set(topCopies.map((c) => c.venueTimezone)).size > 1
  ) warnings.add("tz_source_conflict");

  return {
    venueTimezone: winner.venueTimezone ?? null,
    tzSource: winner.tzSource ?? "unknown",
    warnings: [...warnings],
  };
}
