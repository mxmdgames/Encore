// City-link pure module (zz-city-links-1850.md §2.3): slug minting,
// URL parse, canonical path/URL building, resolver query, and exact
// candidate matching. Pure: no DOM, no fetch, no storage. Dark until
// the App integration slice imports it; nothing imports it yet.
//
// Privacy invariants (§7): generated URLs carry only `city` (and a
// preserved well-formed future `event` token). Never a ZIP, address,
// coordinates, or source. Parsing never throws and never echoes the
// raw incoming value back in its result.

const STATES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA",
  "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD",
  "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ",
  "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC",
  "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
  "DC", "PR", "AS", "GU", "MP", "VI",
]);

const MAX_SLUG = 80;
const MAX_TOKEN = 32;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*-[a-z]{2}$/;
// Future event token (zz-event-id §2): optional cosmetic slug, then
// "--ev" + 16 base62 chars, or a bare "ev" + 16 base62 chars.
const EVENT_RE = /^([a-z0-9]+(-[a-z0-9]+)*--)?ev[0-9A-Za-z]{16}$/;
const MAX_EVENT_COSMETIC = 48;

// First-token aliases (§2.2 rule 3), applied before joining so a
// geocoder returning "Saint Louis" / "Ft. Worth" mints the same slug
// the recipient's resolution will match.
const FIRST_TOKEN_ALIASES = { saint: "st", ft: "fort", mt: "mount" };

// Resolver query aliases (§4.2): names whose punctuation the slug
// destroyed. Query strings only — no coordinates, no display names.
// Each entry needs a fixture proving the plain query fails exact-match.
const QUERY_ALIASES = { "coeur-dalene-id": "Coeur d'Alene, ID" };

function isValidSlug(slug) {
  if (typeof slug !== "string" || slug.length > MAX_SLUG) return false;
  if (!SLUG_RE.test(slug)) return false;
  const tokens = slug.split("-");
  if (tokens.some((t) => t.length > MAX_TOKEN)) return false;
  if (!STATES.has(tokens[tokens.length - 1].toUpperCase())) return false;
  // City part must not be all-digit (ZIP-shaped is not a city, §2.1).
  if (tokens.slice(0, -1).every((t) => /^[0-9]+$/.test(t))) return false;
  return true;
}

function validEventToken(value) {
  if (typeof value !== "string" || !EVENT_RE.test(value)) return null;
  const sep = value.indexOf("--");
  if (sep !== -1 && sep > MAX_EVENT_COSMETIC) return null;
  return value;
}

// slugifyPlace({city, state}) -> string | null  (§2.2)
export function slugifyPlace(place) {
  if (!place || typeof place !== "object") return null;
  const { city, state } = place;
  if (typeof city !== "string" || typeof state !== "string") return null;
  const st = state.trim().toUpperCase();
  if (!STATES.has(st)) return null;

  const folded = city
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // combining marks: San José -> San Jose
    .toLowerCase()
    .replace(/['\u2019.]/g, "") // apostrophes/periods dropped: d'Alene, St.
    .replace(/&/g, " and ");
  const tokens = folded.split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.length === 0) return null;
  if (tokens.every((t) => /^[0-9]+$/.test(t))) return null;
  if (FIRST_TOKEN_ALIASES[tokens[0]]) tokens[0] = FIRST_TOKEN_ALIASES[tokens[0]];
  if (tokens.some((t) => t.length > MAX_TOKEN)) return null;

  const slug = `${tokens.join("-")}-${st.toLowerCase()}`;
  return slug.length <= MAX_SLUG ? slug : null;
}

// parseCityLink(search) -> {kind, slug, event}  (§3)
// First `city` occurrence wins, even empty/invalid over a later valid
// one (URLSearchParams.get returns the first). Every other parameter
// is ignored for routing; a well-formed future `event` token is
// preserved verbatim, anything else becomes null (stripped later).
export function parseCityLink(search) {
  let params;
  try {
    params = new URLSearchParams(typeof search === "string" ? search : "");
  } catch {
    return { kind: "absent", slug: null, event: null };
  }
  const event = validEventToken(params.get("event"));
  const raw = params.get("city");
  if (raw === null || raw.trim() === "") {
    return { kind: "absent", slug: null, event };
  }
  const slug = raw.trim().toLowerCase();
  if (!isValidSlug(slug)) return { kind: "invalid", slug: null, event };
  return { kind: "slug", slug, event };
}

// canonicalCityPath(slug, event = null) -> "/?city=…[&event=…]"
// Parameter order is always city then event (§2.1). A malformed event
// token is omitted, never forwarded. Callers pass a validated slug;
// encoding keeps even an unvalidated value from injecting parameters.
export function canonicalCityPath(slug, event = null) {
  const path = `/?city=${encodeURIComponent(String(slug ?? ""))}`;
  const token = validEventToken(event);
  return token ? `${path}&event=${encodeURIComponent(token)}` : path;
}

// buildCityUrl(origin, slug) -> string | null
// Absolute form for the future share payload. Invalid origin or slug
// -> null, never a relative URL passed off as shareable.
export function buildCityUrl(origin, slug) {
  if (!isValidSlug(slug) || typeof origin !== "string") return null;
  let url;
  try {
    url = new URL(origin.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const trimmed = origin.trim();
  if (trimmed !== url.origin && trimmed !== `${url.origin}/`) return null;
  return url.origin + canonicalCityPath(slug);
}

// queryForSlug(slug) -> string  (§4.2 resolver query)
// "austin-tx" -> "austin, TX"; "st-louis-mo" -> "st louis, MO".
// Invalid slug -> "" (no query is ever built from unvalidated input).
export function queryForSlug(slug) {
  if (!isValidSlug(slug)) return "";
  if (QUERY_ALIASES[slug]) return QUERY_ALIASES[slug];
  const tokens = slug.split("-");
  const state = tokens.pop().toUpperCase();
  return `${tokens.join(" ")}, ${state}`;
}

// matchCityCandidate(candidates, slug) -> place | null  (§4.2)
// First candidate whose slugifyPlace equals the slug, else null.
// Never "first candidate wins" without the equality check.
export function matchCityCandidate(candidates, slug) {
  if (!Array.isArray(candidates) || !isValidSlug(slug)) return null;
  for (const candidate of candidates) {
    if (slugifyPlace(candidate) === slug) return candidate;
  }
  return null;
}
