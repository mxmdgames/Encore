// Nominatim geocoding. Keyless.
// Policy: identifying UA; neither geocode path is cached anywhere —
// no CDN/browser cache (both routes private, no-store) and no upstream
// cf edge cache, so typed text and a user's 2dp cell exist only in the
// request and the Nominatim call, never in a shared cache key. (No
// hashed server cache: hosting has no KV/DB or HMAC secret provisioned
// for one; no-store is the stronger-privacy arm of 1619 §3.3a, at the
// cost of one Nominatim call per explicit search.) Coords rounded to
// 2dp before they ever leave the client and re-rounded here; never
// logged or stored. Degrade to null/[] — never fabricate a place.
import { fetchSameHost } from "./safe-fetch.js";

const UA = "EncoreConcertDiscovery/0.1 (hosting port; contact via site owner)";
const STATE_ABBR = { Alabama:"AL",Alaska:"AK",Arizona:"AZ",Arkansas:"AR",California:"CA",Colorado:"CO",Connecticut:"CT",Delaware:"DE","District of Columbia":"DC",Florida:"FL",Georgia:"GA",Hawaii:"HI",Idaho:"ID",Illinois:"IL",Indiana:"IN",Iowa:"IA",Kansas:"KS",Kentucky:"KY",Louisiana:"LA",Maine:"ME",Maryland:"MD",Massachusetts:"MA",Michigan:"MI",Minnesota:"MN",Mississippi:"MS",Missouri:"MO",Montana:"MT",Nebraska:"NE",Nevada:"NV","New Hampshire":"NH","New Jersey":"NJ","New Mexico":"NM","New York":"NY","North Carolina":"NC","North Dakota":"ND",Ohio:"OH",Oklahoma:"OK",Oregon:"OR",Pennsylvania:"PA","Rhode Island":"RI","South Carolina":"SC","South Dakota":"SD",Tennessee:"TN",Texas:"TX",Utah:"UT",Vermont:"VT",Virginia:"VA",Washington:"WA","West Virginia":"WV",Wisconsin:"WI",Wyoming:"WY","Puerto Rico":"PR" };

// Required scale (1619 §2.1): every caller names its precision —
// hosting passes 100 (2dp public centroid, never the user's cell,
// which this function never receives). Absent/invalid scale is no
// place, never a silent default precision.
export function placeFrom(row, scale) {
  if (scale !== 100 && scale !== 1000) return null;
  const a = row?.address ?? {};
  const city = a.city || a.town || a.village || a.municipality || a.county || null;
  const lat = Number(row?.lat), lng = Number(row?.lon);
  if (!city || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  // Zero test after rounding: tiny raw values round to the 0 sentinel;
  // a place with a rounded 0 axis is no place (pair-atomic any-zero).
  const rLat = Math.round(lat * scale) / scale, rLng = Math.round(lng * scale) / scale;
  if (rLat === 0 || rLng === 0) return null;
  const state = STATE_ABBR[a.state] ?? (a["ISO3166-2-lvl4"]?.split("-")[1] ?? null);
  return { city, state, label: state ? `${city}, ${state}` : city, lat: rLat, lng: rLng };
}

// True only for a coordinate already at <=2 decimal places. Strings
// must be plain decimal notation (no exponent/hex): "33.450" and
// "3.345e1" are refused, not laundered — precise or non-canonical
// input is rejected at the route (400) before it can traverse logs or
// a cache key. Numbers (JSON body) are checked by value. Booleans,
// null, arrays and objects are never coordinates.
export function is2dpCoord(raw) {
  if (typeof raw === "number")
    return Number.isFinite(raw) && Math.abs(raw * 100 - Math.round(raw * 100)) < 1e-9;
  if (typeof raw !== "string") return false;
  const m = /^-?\d+(?:\.(\d+))?$/.exec(raw.trim());
  return m !== null && (m[1] === undefined || m[1].length <= 2);
}

async function nominatim(path, { fetchImpl = fetch } = {}) {
  // Manual same-host HTTPS redirects only (source-security F1): an
  // off-host/downgrade redirect throws reason:"redirect", which
  // geocode/reverseGeocode already catch and degrade to no place.
  // One signal, created once, budgets the whole chain.
  const { res } = await fetchSameHost(fetchImpl,
    `https://nominatim.openstreetmap.org${path}`, {
      headers: { accept: "application/json", "user-agent": UA },
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(3500) : undefined,
      // No cf key at all: the upstream URL (typed text / user cell) is
      // never edge-cached.
    });
  if (!res.ok) throw new Error(`nominatim ${res.status}`);
  return res.json();
}

// Status discriminator (zz-city-links-1850 §4.3): "ok" = candidates
// non-empty; "not_found" = upstream answered (array) with no usable
// rows, i.e. genuinely unknown; "unavailable" = fetch threw / non-OK /
// unparseable or non-array body, i.e. we do not know. Unknown and
// unavailable must never collapse: a transient outage must not be
// reported as "city does not exist". Never fabricate a place.
export async function geocode(query, { fetchImpl } = {}) {
  try {
    const rows = await nominatim(
      `/search?${new URLSearchParams({ q: query, format: "jsonv2", addressdetails: 1, limit: 5, countrycodes: "us" })}`,
      { fetchImpl });
    if (!Array.isArray(rows)) return { status: "unavailable", place: null, candidates: [] };
    const seen = new Set(), candidates = [];
    for (const r of rows) {
      const p = placeFrom(r, 100);
      if (p && !seen.has(p.label)) { seen.add(p.label); candidates.push(p); }
    }
    return {
      status: candidates.length > 0 ? "ok" : "not_found",
      place: candidates[0] ?? null,
      candidates,
    };
  } catch { return { status: "unavailable", place: null, candidates: [] }; }
}

export async function reverseGeocode(lat, lng, { fetchImpl } = {}) {
  const r2 = (n) => Math.round(Number(n) * 100) / 100;
  try {
    const row = await nominatim(
      `/reverse?${new URLSearchParams({ lat: r2(lat), lon: r2(lng), format: "jsonv2", addressdetails: 1, zoom: 10 })}`,
      { fetchImpl });
    // Same discriminator vocabulary as forward geocode: "ok" /
    // "not_found" (upstream answered, no usable city) / "unavailable"
    // (throw, non-OK, malformed body). Failure != empty, even though
    // both routes stay private/no-store (geo-privacy supersedes the
    // public TTL ladder for this route: typed text / user cell must
    // never sit in a shared cache key, so the failure TTL is 0, which
    // is strictly stronger than the ladder's 60s).
    if (!row || typeof row !== "object" || Array.isArray(row))
      return { status: "unavailable", place: null, message: "Location lookup failed — search a city instead." };
    const place = placeFrom(row, 100);
    return {
      status: place ? "ok" : "not_found",
      place,
      message: place ? null : "Location lookup failed — search a city instead.",
    };
  } catch { return { status: "unavailable", place: null, message: "Location lookup failed — search a city instead." }; }
}
