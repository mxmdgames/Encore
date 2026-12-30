// Encore per-source event adapters — hosting port (zz- unique file).
//
// Faithful JS port of the live artifact lanes in
// ts-spaces/concert-samplers/server/src/actions.ts (fetchSongkick,
// fetchTicketmaster, fetchEventbrite, fetchStubHub, fetchJamBase,
// fetchJamBaseFestivals, fetchSuburbJamBase, fetchDice + helpers),
// adapted to one-source-per-invocation Pages Functions / Vercel:
//   - No DB cache: upstream GETs carry cf.cacheTtl (Cloudflare edge cache,
//     ignored on Vercel/Node) and the route sets s-maxage. Songkick metro
//     search and Dice city list are isolate-memory cached only.
//   - Honest degradation (swarm100/r-sourcefail.md §3): every lane returns
//     status ok|empty|down|timeout. A 200 challenge/parse-empty page is
//     `down`, never `empty`; `empty` means a valid payload with 0 usable
//     events (or a genuine no-metro/no-city/state-required/
//     slug-state-mismatch scope limit, named in `reason`). Partial
//     page/lane failure or truncation/cap is ok|empty + degraded:true
//     + notes[], never silent — degraded is derived from the material
//     fact, not surviving-event count. Any note except informational
//     state_resolved_by_geocode and wrong_state_rows:<ST>:<n> (raw
//     slug-coverage diagnostic; usable drops degrade via the lane
//     flag) degrades (envelope invariant below).
//   - Nothing invented: unknown price stays null (Dice price only when
//     USD amount > 0), image null when placeholder/seating-chart, venue
//     city/state are the listing's own (suburb shows keep suburb labels).
// Web-standard only; fetchImpl injectable for tests. Zero personal info:
// query is city/state/dates only; optional lat/lng are caller-rounded
// city-level coords used for radius/distance, never stored or logged.

import { effectiveArtistQuery, rankArtistMatches } from "./artist-search.js";
import { aggregateDiceBounds, unknownLaneBounds } from "./search-bounds.js";
import { geocode } from "./geo.js";
import { fetchSameHost } from "./safe-fetch.js";
import { decideMembership, haversineMiles, membershipKey } from "./membership.js";
import { recordLaneOutcome } from "./observability.js";
import { redisCmd, storeFromEnv } from "./shared-store.js";
import {
  canonicalVenueName, fetchVenueCalendar, venuesForPlace, VENUE_HOSTS,
} from "./venue-calendars.js";
import { approvedShowsForPlace } from "./venue-verify.js";
import { METROS } from "./venue-registry-data.js";
import {
  captureVenueUrl, discoveredVenuesForPlace, fetchDiscoveredCalendar,
} from "./venue-discovery.js";

// Ticketmaster Discovery key (env name documented in README /
// .env.example; absent -> lane unconfigured, keyless-safe).
export const ticketmasterApiKey = (env) =>
  typeof env?.TICKETMASTER_API_KEY === "string"
    ? env.TICKETMASTER_API_KEY.trim() : "";

export const SOURCES = {
  songkick: "Songkick",
  ticketmaster: "Ticketmaster",
  eventbrite: "Eventbrite",
  stubhub: "StubHub",
  jambase: "JamBase",
  dice: "Dice",
  ticketweb: "TicketWeb",
  venue: "Venue calendars",
};

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export class SourceError extends Error {
  constructor(kind, reason) {
    super(`${kind}:${reason}`);
    this.kind = kind; // "down" | "timeout"
    this.reason = reason;
  }
}
const down = (reason) => new SourceError("down", reason);

// ---------------------------------------------------------------- helpers

export const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export const stripThe = (s) => norm(s).replace(/^the /, "");
export const slugify = (s) => norm(s).replace(/ /g, "-");

const STATE_TZ = {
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
};
const STATE_ABBR = {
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
};
export function stateAbbr(s) {
  if (!s) return null;
  const t = String(s).trim();
  if (/^[A-Za-z]{2}$/.test(t)) {
    const up = t.toUpperCase();
    return STATE_TZ[up] || Object.values(STATE_ABBR).includes(up) ? up : null;
  }
  return STATE_ABBR[t.toLowerCase()] ?? null;
}
const STATE_SLUG = Object.fromEntries(
  Object.entries(STATE_ABBR).map(([n, a]) => [a, n.replace(/ /g, "-")]),
);
const STATE_FULL = Object.fromEntries(
  Object.entries(STATE_ABBR).map(([n, a]) => [a, n.replace(/\b\w/g, (c) => c.toUpperCase())]),
);

function todayStr(state, nowMs = Date.now()) {
  const tz = STATE_TZ[stateAbbr(state) ?? ""] ?? "Etc/GMT+12";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(nowMs));
}
function wallFromEpoch(ts, state) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: STATE_TZ[stateAbbr(state) ?? ""] ?? "UTC",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ts));
  const get = (t) => parts.find((x) => x.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}
const FESTIVAL_RE =
  /\b(festival|fest|block party|festa|jam\b.*\bfest|palooza|aroo|chella|thunder|decadence|edc\b|electric daisy|ultra music|tomorrowland|coachella|lollapalooza|bonnaroo|outside lands|austin city limits|rolling loud|primavera|glastonbury|creamfields|defqon|hard summer|lost lands|electric forest|shambhala|bass canyon|nocturnal wonderland|escape halloween|countdown|beyond wonderland|dreamstate|dreamville|made in america|governors ball|firefly|hangout|voodoo|essence fest|afropunk|pitchfork|riot fest|when we were young|sick new world|aftershock|louder than life|welcome to rockville|sonic temple|inkcarceration|blue ridge|bourbon and beyond|railbird|two step inn|stagecoach|country thunder|watershed|faster horses|tortuga|windy city smokeout|sea hear now|oceans calling|kilby block|bottlerock|high water|shaky knees|in bloom|sol blume|head in the clouds|88rising|day n vegas|complexcon|one musicfest|broccoli city|dreamville fest|roots picnic|summerfest|milwaukee.*fest|jazz fest|new orleans jazz|french quarter fest|essence|bayou country|voodoo fest|austin.*fest|sxsw|south by southwest|cmj|nxne|pop montreal|osheaga|wayhome|veld|dreams fest|electric island|chasing summer|escapade|ile soniq|fvded|contact fest|alberta.*fest)\b/i;

// Scored festival detection, verbatim thresholds from the live code:
// source-type (JamBase @type Festival) +4, threshold 5, finder records
// scoring >=3 keep the badge; hard vetoes for parking/hotel/afterparty/etc.
export function festivalFields({ name, url, date, endDate, lineupSize, venue, sourceType }) {
  const signals = [];
  const none = { isFestival: false, festivalBasis: "none", festivalSignals: signals, editionYear: null, vlogEligible: false };
  if (
    /\b(parking|hotel packages?|shuttle|afterparty|after party|aftershow|after show|film festival|festival of lights)\b/i.test(name) ||
    (/\b(food|beer|wine|comedy) festival\b/i.test(name) && lineupSize < 4)
  ) { signals.push("veto"); return none; }
  if (/\bcruise\b/i.test(name)) { signals.push("veto-cruise"); return none; }
  const spanDays = endDate && endDate > date
    ? Math.round((Date.parse(endDate) - Date.parse(date)) / 86400000) + 1 : 1;
  if (spanDays > 14) { signals.push("residency"); return none; }
  let score = 0;
  if (sourceType || (url ?? "").includes("jambase.com/festival/")) { score += 4; signals.push("jambase-type"); }
  else if ((url ?? "").includes("/festivals/")) { score += 2; signals.push("songkick-festivals-url"); }
  if (lineupSize >= 15) { score += 4; signals.push(`lineup:${lineupSize}`); }
  else if (lineupSize >= 8) { score += 3; signals.push(`lineup:${lineupSize}`); }
  else if (lineupSize >= 4) { score += 1; signals.push(`lineup:${lineupSize}`); }
  if (spanDays >= 2 && spanDays <= 5) { score += 2; signals.push(`multi-day:${spanDays}`); }
  else if (spanDays >= 6 && spanDays <= 14 && lineupSize >= 8) { score += 1; signals.push(`multi-day:${spanDays}`); }
  const nameSignal = /\b(festival|fest)\b/i.test(name) || FESTIVAL_RE.test(name);
  if (nameSignal) { score += 2; signals.push("name"); }
  else if (/\b(block party|palooza)\b/i.test(name)) { score += 1; signals.push("name-weak"); }
  if (lineupSize >= 4 && /\b(park|fairgrounds|ranch|beach|grounds|raceway|speedway)\b/i.test(venue ?? "")) {
    score += 1; signals.push("outdoor-venue");
  }
  if (spanDays >= 2 && lineupSize <= 2 && !nameSignal && !sourceType) { score -= 4; signals.push("single-artist-stand"); }
  if (/\b(tribute|salute to)\b/i.test(name) && lineupSize <= 3) { score -= 3; signals.push("tribute-small"); }
  if (/\b(benefit|gala)\b/i.test(name) && lineupSize >= 4 && lineupSize <= 7 && spanDays === 1) { score -= 2; signals.push("benefit"); }
  if (sourceType && spanDays === 1 && lineupSize < 12 && !nameSignal &&
      /\b(arena|stadium|forum|coliseum|ballroom)\b/i.test(venue ?? "")) {
    signals.push("arena-single-night"); return none;
  }
  const isFestival = score >= 5 || (Boolean(sourceType) && score >= 3);
  if (!isFestival) return none;
  return {
    isFestival: true,
    festivalBasis: signals.includes("jambase-type") ? "source-type" : "detected",
    festivalSignals: signals,
    editionYear: Number(date.slice(0, 4)) || null,
    vlogEligible: spanDays >= 2 || lineupSize >= 10 || nameSignal,
  };
}

const cleanArtist = (raw) => String(raw).trim().replace(/\s*\([A-Z]{2,3}\)\s*$/, "");
// Placeholder test is pathname-segment-anchored (never host/query/
// fragment), mirroring saved safeImageSrc (src/encore-saved-local.js;
// zz-saved-validation2.md §2): a segment, extension stripped, must be
// exactly a head below, a head + size/number suffix only
// (placeholder-300x300, default_480, blank-1x1), or lead with
// "seating" (seating-chart, seatingmap — TM seating art is never a
// real photo). Slug shapes like blank-canvas / default-punk /
// defaults / x-default pass, so live and Saved agree on the same URL
// instead of live blanking a real photo that "heals" on save.
const PLACEHOLDER_HEADS = [
  "default", "placeholder", "blank", "silhouette", "seating", "mapsapi",
  "noimage", "no-image", "no_image", "nophoto", "no-photo", "no_photo",
  "white-placeholder", "white_placeholder", "jambase-default",
  "artist-default", "default-artist",
];
const PLACEHOLDER_SEGMENT_RE = new RegExp(
  `^(?:${[...PLACEHOLDER_HEADS].sort((a, b) => b.length - a.length).join("|")})` +
    `(?:[-_]\\d+(?:x\\d+)?)+$`,
  "i",
);
const PLACEHOLDER_HEAD_SET = new Set(PLACEHOLDER_HEADS);
function isPlaceholderPath(pathname) {
  // Empty-artist shape and the d41 empty-string MD5 are never slugs.
  if (/\/artist\/\//i.test(pathname)) return true;
  if (/d41d8cd98f00b204e9800998ecf8427e/i.test(pathname)) return true;
  // Server-only: Songkick white-avatar variant (.../artists/<id>/
  // huge_avatar_white). Saved rejects every avatar shape outright;
  // here the plain form must pass Layer 1 to the byte gate (real
  // photos share it), but the white-marked form is not suspect-shape
  // for that gate, so dropping this rule would serve it unverified.
  // Anchored to the profile-images path + final segment; a query or
  // fragment mention of "white" no longer rejects (byte gate decides).
  if (/^\/images\/media\/profile_images\/artists\/\d+\/[a-z]+_avatar(?:[-_][^/]*)?white(?:[-_.\d][^/]*)?$/i
    .test(pathname)) return true;
  for (const segment of pathname.split("/")) {
    if (!segment) continue;
    const stem = segment.replace(/\.[a-z0-9]+$/i, "").toLowerCase();
    if (PLACEHOLDER_HEAD_SET.has(stem)) return true;
    if (stem.startsWith("seating")) return true;
    if (PLACEHOLDER_SEGMENT_RE.test(stem)) return true;
  }
  return false;
}
// Exact-host URL allowlists (source-security F2,
// zz-source-security-prelaunch-1633.md §2). Per source: the right host
// under the wrong source rejects. No wildcards — a new host needs the
// same live evidence as the entries below. Invalid event URL => record
// dropped; invalid image => image:null, event kept.
export const EVENT_HOSTS = {
  songkick: ["www.songkick.com", "songkick.com"],
  ticketmaster: ["www.ticketmaster.com", "ticketmaster.com"],
  eventbrite: ["www.eventbrite.com", "eventbrite.com"],
  stubhub: ["www.stubhub.com", "stubhub.com"],
  jambase: ["www.jambase.com", "jambase.com"],
  dice: ["dice.fm"],
  ticketweb: ["www.ticketweb.com", "ticketweb.com"],
  // Curated venue-calendar hosts, derived from the registry
  // (lib/venue-calendars.js VENUE_HOSTS) so new venues heart cleanly.
  venue: [...VENUE_HOSTS],
};
export const IMAGE_HOSTS = {
  songkick: ["images.sk-static.com", "assets.sk-static.com"],
  ticketmaster: ["s1.ticketm.net"], // Discovery API event art (not seating chart)
  eventbrite: ["img.evbuc.com"],
  stubhub: [], // no image field read
  jambase: ["www.jambase.com", "jambase.com", "images.jambase.com"],
  dice: ["dice-media.imgix.net"],
  ticketweb: ["www.ticketweb.com"],
  venue: ["images.squarespace-cdn.com"],
};
// JamBase offers only: integrated ticket hosts. An off-list offer
// (AXS/SeatGeek/shortener/venue site) falls back to the JamBase listing
// URL instead of dropping the record or trusting the upstream host.
export const OFFER_HOSTS = [...EVENT_HOSTS.songkick, ...EVENT_HOSTS.ticketmaster,
  ...EVENT_HOSTS.eventbrite, ...EVENT_HOSTS.stubhub, ...EVENT_HOSTS.jambase,
  ...EVENT_HOSTS.dice, ...EVENT_HOSTS.ticketweb,
  "www.vividseats.com", "vividseats.com"];
// Display name of the source that owns an offer/event URL host, so a
// swapped-in offer URL carries ticketSource = its real owner (the
// contract baseEvent/merge/saved-validation all assume). JamBase
// rows whose offer URL landed on Eventbrite/TicketWeb kept
// ticketSource "JamBase", and the client's per-source saved-shows
// allowlist refused every such heart (2026-12-15).
export const offerHostSource = (url) => {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  if (host === "vividseats.com" || host === "www.vividseats.com") return "Vivid Seats";
  for (const [key, hosts] of Object.entries(EVENT_HOSTS)) {
    if (hosts.includes(host)) return SOURCES[key];
  }
  return null;
};

// Parse + exact-host-validate an upstream URL. Returns the re-serialized
// href (never the raw string) or null. Rejects before parsing anything
// with whitespace/control/DEL/backslash/quote/angle/backtick — str()
// entity-decodes upstream fields, so &quot; arrives as a live quote and
// must die here; &amp; arrives as & and stays a query separator.
const BAD_URL_CHARS_RE = /[\s\u0000-\u001f\u007f\\"'<>`]/;
export function parseHttpsUrl(raw, hosts, { stripQuery = false } = {}) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return null;
  if (!Array.isArray(hosts) || hosts.length === 0) return null;
  if (BAD_URL_CHARS_RE.test(raw)) return null;
  let url;
  try { url = new URL(raw); } catch { return null; } // no base: kills //host, javascript:, data:
  if (url.protocol !== "https:") return null;
  if (url.username || url.password || url.port) return null; // explicit :443 normalizes away
  if (!hosts.includes(url.hostname)) return null; // exact; parser lowercases + punycodes
  url.hash = "";
  if (stripQuery) url.search = "";
  return url.href;
}
// Unknown/absent source fails closed (hasOwn guard: "constructor" must
// not resolve through the prototype).
const hostsFor = (table, source) =>
  typeof source === "string" && Object.hasOwn(table, source) ? table[source] : [];
export const eventUrl = (raw, source) =>
  parseHttpsUrl(raw, hostsFor(EVENT_HOSTS, source), { stripQuery: true });
export const isPlaceholderImage = (url) => {
  if (typeof url !== "string") return false;
  let pathname;
  try { pathname = new URL(url).pathname; } catch {
    // Bare absolute path (no origin): test the path portion only.
    if (!url.startsWith("/") || url.startsWith("//")) return false;
    pathname = url.split(/[?#]/)[0];
  }
  return isPlaceholderPath(pathname);
};
export const usableImage = (raw, source) => {
  const href = parseHttpsUrl(raw, hostsFor(IMAGE_HOSTS, source));
  return href && !isPlaceholderImage(href) ? href : null;
};
// Re-validation for values that already passed a per-source gate at
// ingestion (gate/backfill/verify-final-url): exact-host union of every
// lane's image CDN + anchored placeholder predicate, so a poisoned
// copy still cannot fill or survive, without re-litigating which
// lane minted it.
const ALL_IMAGE_HOSTS = [...new Set(Object.values(IMAGE_HOSTS).flat())];
const revalidateImage = (raw) => {
  const href = parseHttpsUrl(raw, ALL_IMAGE_HOSTS);
  return href && !isPlaceholderImage(href) ? href : null;
};

// Songkick white-placeholder gate (zz-songkick-white-fix-1805.md).
// Layer 1 (usableImage) is URL-shape only: the live white placeholder
// (.../artists/<id>/huge_avatar, 135B all-white 300x300 PNG, no "white"
// marker) shares its shape with real artist photos, so shape cannot
// decide — bytes must. Suspect-shape URLs are byte-verified before they
// may enter a served event record; everything else passes Layer 1 with
// zero verification fetches.
const SK_AVATAR_RE =
  /^\/images\/media\/profile_images\/artists\/\d+\/[a-z]+_avatar(\.[a-z0-9]+)?$/i;
export function isSongkickAvatarSuspect(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" &&
      u.hostname === "images.sk-static.com" &&
      SK_AVATAR_RE.test(u.pathname); // query ignored for shape
  } catch { return false; }
}

const VERIFY_TIMEOUT_MS = 2500;
const VERIFY_MAX_BYTES = 65536;
const VERIFY_MIN_BYTES = 3000; // kills the 135B white PNG; no dimension floor substitutes (300x300)
const VERIFY_CONCURRENCY = 6;
// Per-response cap, display (lane) order first: beyond it suspect => null,
// never served unverified to save time. 40 keeps a Songkick invocation
// (metro search + 2 pages) inside the 50-subrequest free-tier budget.
const VERIFY_CAP_PER_RESPONSE = 40;

const hasImageMagic = (b) =>
  b.length >= 12 && (
    (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || // JPEG
    (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || // PNG
    (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) || // GIF
    (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
     b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) // WebP
  );

// Byte verification for one suspect URL. Never throws; false covers both
// proven-placeholder (404/410, sub-floor, bad magic, redirect-to-default)
// and unverifiable (403/429/5xx/timeout/network) — either way the event
// is kept with image:null for this response and nothing is cached, so a
// transient failure re-verifies next request instead of sticking.
export async function verifyImageBytes(url, fetchImpl = fetch) {
  let res, finalUrl;
  try {
    // Manual same-host HTTPS redirects only (F1): an off-host/downgrade
    // hop throws reason:"redirect" and the target is never fetched.
    ({ res, finalUrl } = await fetchSameHost(fetchImpl, url, {
      method: "GET",
      headers: { "user-agent": UA, range: `bytes=0-${VERIFY_MAX_BYTES - 1}` },
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout
        ? AbortSignal.timeout(VERIFY_TIMEOUT_MS) : undefined,
    }));
  } catch { return false; }
  if (!res || (res.status !== 200 && res.status !== 206)) return false;
  // Final-URL re-check: a redirect landing on a placeholder-pattern URL
  // (e.g. default-artist art) rejects even if its bytes look real.
  if (!revalidateImage(finalUrl)) return false;
  if (res.url && !revalidateImage(res.url)) return false;
  const header = (name) => {
    try { return res.headers?.get?.(name) ?? null; } catch { return null; }
  };
  // Magic wins over content-type (empty/octet-stream + valid magic
  // accepts: Songkick serves real JPEGs sloppily), but an HTML body is
  // never an image.
  if (/text\/html/i.test(header("content-type") ?? "")) return false;
  let bytes;
  try {
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
        if (total >= VERIFY_MAX_BYTES) { await reader.cancel().catch(() => {}); break; }
      }
      bytes = new Uint8Array(Math.min(total, VERIFY_MAX_BYTES));
      let off = 0;
      for (const c of chunks) {
        const take = Math.min(c.byteLength, bytes.length - off);
        if (take <= 0) break;
        bytes.set(c.subarray(0, take), off);
        off += take;
      }
    } else if (typeof res.arrayBuffer === "function") {
      bytes = new Uint8Array((await res.arrayBuffer()).slice(0, VERIFY_MAX_BYTES));
    } else return false;
  } catch { return false; }
  if (!hasImageMagic(bytes)) return false;
  const rangeTotal = Number((header("content-range") ?? "").match(/\/(\d+)\s*$/)?.[1]);
  const effectiveBytes = Number.isFinite(rangeTotal) && rangeTotal > 0
    ? rangeTotal : bytes.length;
  return effectiveBytes >= VERIFY_MIN_BYTES;
}

// Layer 2 acceptance predicate for event images.
export async function acceptEventImage(url, fetchImpl = fetch) {
  const u = revalidateImage(url);
  if (!u) return null;
  if (!isSongkickAvatarSuspect(u)) return u; // non-suspect: no fetch
  return (await verifyImageBytes(u, fetchImpl)) ? u : null;
}

// Batch gate over one source response, run before dedupe so image
// preference only ever compares post-verification images. Identical
// suspect URLs verify once; concurrency and per-response cap bounded;
// one bad image never fails the lane.
export async function gateEventImages(events, fetchImpl = fetch) {
  const suspectUrls = [];
  const seen = new Set();
  for (const e of events) {
    e.image = revalidateImage(e.image);
    if (e.image && isSongkickAvatarSuspect(e.image) && !seen.has(e.image)) {
      seen.add(e.image);
      suspectUrls.push(e.image);
    }
  }
  if (!suspectUrls.length) return events;
  const verdict = new Map(); // url -> accepted url | null; response-scoped only, never cached
  const queue = suspectUrls.slice(0, VERIFY_CAP_PER_RESPONSE);
  for (const url of suspectUrls.slice(VERIFY_CAP_PER_RESPONSE)) verdict.set(url, null);
  let next = 0;
  await Promise.all(Array.from(
    { length: Math.min(VERIFY_CONCURRENCY, queue.length) },
    async () => {
      while (next < queue.length) {
        const url = queue[next++];
        verdict.set(url, await acceptEventImage(url, fetchImpl));
      }
    }));
  for (const e of events)
    if (e.image && verdict.has(e.image)) e.image = verdict.get(e.image);
  return events;
}

// Maps slice 2 (zz-maps-fix-1805 §5): venue/city/state are nullable and
// the searched place NEVER backfills them. City is stored as listed
// (no LA-neighborhood flattening, §5.3) so maps/display name the true
// locality. `normalized` pin: trailing "(XX)" suffix strip counts;
// title-casing alone stays "asserted" (presentation only).
function normalizeCityTagged(city) {
  const raw = String(city).trim();
  let c = raw.replace(/\s*\([A-Z]{2}\)\s*$/, "").trim();
  const suffixStripped = c !== raw;
  if (c === c.toUpperCase() && /[A-Z]/.test(c))
    c = c.toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
  return { city: c || null, normalized: suffixStripped };
}
// rawCity is a str() result (null when missing). Missing/empty locality
// stays null — never the searched city (§5.2, all 7 lanes).
export function cityWithSource(rawCity) {
  if (rawCity == null) return { city: null, citySource: null };
  const { city, normalized } = normalizeCityTagged(rawCity);
  return { city, citySource: !city ? null : normalized ? "normalized" : "asserted" };
}
// Missing/invalid region stays null — never the searched state (§5.2).
// stateAbbr accepts a full name or a real 2-letter code; junk ("ZZ",
// "Arizona" is fine -> AZ) nulls rather than passing through (§6).
export function stateWithSource(rawRegion) {
  const asserted = stateAbbr(rawRegion);
  return asserted != null
    ? { state: asserted, stateSource: "asserted" }
    : { state: null, stateSource: null };
}
// Strict any-zero, post-rounding, pair-atomic (zz-zero-rounding-1900):
// zero test after rounding — tiny raw values round to the 0 sentinel.
// Either rounded axis 0/absent/non-finite => whole pair absent, never
// a 0 axis and never a half-pair.
function roundedGeoPair(lat, lng, scale) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      Math.abs(lat) > 90 || Math.abs(lng) > 180) return { lat: null, lng: null };
  const rLat = Math.round(lat * scale) / scale;
  const rLng = Math.round(lng * scale) / scale;
  return rLat === 0 || rLng === 0 ? { lat: null, lng: null } : { lat: rLat, lng: rLng };
}
function geoOf(e) {
  const geo = e?.location?.geo ?? {};
  const pair = roundedGeoPair(Number(geo.latitude), Number(geo.longitude), 1000);
  // geoSource non-null iff complete pair (pair is atomic above).
  return { ...pair, geoSource: pair.lat !== null ? "venue" : null };
}
// A coordinate pair is one value: copy both halves from the discarded
// copy, or neither. Never lat from one copy with lng from another.
// Shared coord validity (§3.5): both-or-neither, finite, in range,
// neither axis 0 (rejects 0,0 and any-zero sentinel pairs).
export const validCoordPair = (lat, lng) =>
  Number.isFinite(lat) && lat !== 0 && Math.abs(lat) <= 90 &&
  Number.isFinite(lng) && lng !== 0 && Math.abs(lng) <= 180;
export const hasGeoPair = (e) => e != null && validCoordPair(e.lat, e.lng);
export const hasCentroidPair = (e) =>
  e != null && validCoordPair(e.centroidLat, e.centroidLng);
export function backfillGeoPair(retained, discarded) {
  if (!retained || !discarded || retained === discarded) return retained;
  if (!hasGeoPair(retained) && hasGeoPair(discarded) &&
      discarded.geoSource !== "city-centroid") {
    retained.lat = discarded.lat;
    retained.lng = discarded.lng;
    retained.geoSource = discarded.geoSource === "venue" ? "venue" : null;
  }
  // Centroid pair likewise atomic, in its own fields (§3.3): a legacy
  // city-centroid-tagged lat/lng donates as centroid, never as venue.
  if (!hasCentroidPair(retained)) {
    if (hasCentroidPair(discarded)) {
      retained.centroidLat = discarded.centroidLat;
      retained.centroidLng = discarded.centroidLng;
    } else if (discarded.geoSource === "city-centroid" && hasGeoPair(discarded)) {
      retained.centroidLat = discarded.lat;
      retained.centroidLng = discarded.lng;
    }
  }
  return retained;
}
// Null-image fill only (zz-dice-eviction-order-1900.md): a discarded
// duplicate may donate its image to an imageless retained copy; it may
// never overwrite a non-null image, and no other field moves. The donor
// value re-passes revalidateImage so a poisoned copy cannot fill. Callers
// must only pass eligible candidates (post eligibility gates), so
// filtered copies neither claim nor donate.
export function backfillImage(retained, discarded) {
  if (!retained || !discarded || retained === discarded) return retained;
  if (!retained.image) {
    const img = revalidateImage(discarded.image);
    if (img) retained.image = img;
  }
  return retained;
}
// Per-show age policy (2026-12-29): only the Ticketmaster lane carries age
// data — explicit statements in its free-text info/pleaseNote fields, plus
// the structured ageRestrictions.legalAgeEnforced flag. Parse explicit
// statements ONLY; anything absent or ambiguous stays null. Never guess an
// age policy (a false "All ages" is worse than none). Field name matches
// lib/calendar.js's existing event.ageRestriction contract.
export function parseAgeRestriction(...texts) {
  const blob = texts.filter((t) => typeof t === "string").join("\n");
  if (!blob.trim()) return null;
  const numeric = [
    ...blob.matchAll(/\b(\d{1,2})\s*\+/g),
    ...blob.matchAll(/\bages?\s+(\d{1,2})\s+(?:and|&)\s+(?:over|older|up)\b/gi),
    ...blob.matchAll(/\b(\d{1,2})\s+(?:and|&)\s+(?:over|older|up)\b/gi),
    ...blob.matchAll(/\b(\d{1,2})\s+or\s+older\b/gi),
  ];
  for (const m of numeric) {
    const n = Number(m[1]);
    if (!(n >= 13 && n <= 21)) continue;
    // "21+ to drink" describes the bar, not admission — skip those.
    const after = blob.slice(m.index + m[0].length, m.index + m[0].length + 16);
    if (/^\s*(?:only\s+)?to\s+drink/i.test(after)) continue;
    return `${n}+`;
  }
  if (/\ball ages\b/i.test(blob)) return "All ages";
  return null;
}
// Age policy for one Ticketmaster event object: explicit text first, then
// the structured flag. legalAgeEnforced === false proves nothing (it only
// means no legal-age check), so it stays null — never "All ages".
export function ticketmasterAgeRestriction(e) {
  const fromText = parseAgeRestriction(e?.info, e?.pleaseNote);
  if (fromText) return fromText;
  return e?.ageRestrictions?.legalAgeEnforced === true ? "21+" : null;
}
// Null-age fill only, mirroring backfillImage: a discarded duplicate may
// donate its source-stated age policy to a retained copy that has none; it
// never overwrites a stated one.
export function backfillAgeRestriction(retained, discarded) {
  if (!retained || !discarded || retained === discarded) return retained;
  if (!retained.ageRestriction &&
      typeof discarded.ageRestriction === "string" && discarded.ageRestriction) {
    retained.ageRestriction = discarded.ageRestriction;
    retained.ageRestrictionSource = discarded.ageRestrictionSource ?? null;
  }
  return retained;
}
// Per-show door note (2026-12-29, dynamic venue info layer 1): an explicit
// door-policy statement in a listing's own text (bag rules, prohibited
// items, outside food/drink, re-entry). Sentence-level and verbatim: the
// note IS the listing's sentence, never a paraphrase, and only a sentence
// that both names a door topic AND carries policy force (no / not /
// prohibited / allowed / searched / must ...) qualifies. Anything weaker
// stays null — a missing note is honest, an invented one is not.
const DOOR_TOPIC_RE =
  /\b(bags?|backpacks?|purses?|camelbak|hydro ?flasks?|water bottles?|outside (?:food|drinks?|beverages?)|prohibited|clear bags?|re[-\s]?entry|metal detectors?|weapons?)\b/i;
const DOOR_FORCE_RE =
  /\b(no|not|never|prohibited|allowed|permitted|searched|search|must|required|strictly|will be|subject to)\b/i;
export function parseDoorNote(...texts) {
  const blob = texts.filter((t) => typeof t === "string").join("\n");
  if (!blob.trim()) return null;
  const plain = blob
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const raw of plain.split(/(?<=[.!?])\s+/)) {
    const s = raw.trim();
    if (s.length < 15 || s.length > 240) continue;
    if (s.includes("?")) continue;
    if (!DOOR_TOPIC_RE.test(s) || !DOOR_FORCE_RE.test(s)) continue;
    return s;
  }
  return null;
}
// Null-door-note fill only, mirroring backfillAgeRestriction: a discarded
// duplicate may donate its source-stated door note to a retained copy
// that has none; it never overwrites a stated one.
export function backfillDoorNote(retained, discarded) {
  if (!retained || !discarded || retained === discarded) return retained;
  if (!retained.doorNote &&
      typeof discarded.doorNote === "string" && discarded.doorNote) {
    retained.doorNote = discarded.doorNote;
    retained.doorNoteSource = discarded.doorNoteSource ?? null;
  }
  return retained;
}
const isJunkPerformer = (name) =>
  name.length > 45 || /\b(tour|featuring|presents)\b/i.test(name) ||
  / w\/ /i.test(name) || /\bwith\b.+\b(featuring|feat\.)\b/i.test(name);

function performersFrom(e, eventName, venue, isFestival) {
  const raw = Array.isArray(e.performer) ? e.performer : e.performer ? [e.performer] : [];
  const seen = new Set(), names = [];
  for (const item of raw) {
    const rawName = typeof item === "string" ? item : str(item?.name);
    if (!rawName) continue;
    const name = cleanArtist(rawName);
    if (!name || norm(name) === norm(eventName)) continue;
    if (isFestival && /\b(festival|fest)\b/i.test(name) &&
        (norm(eventName).includes(norm(name)) || norm(name).startsWith(norm(eventName).split(" ")[0] ?? ""))) continue;
    if (venue && norm(name) === norm(venue)) continue;
    if (isJunkPerformer(name)) continue;
    const key = stripThe(name);
    if (seen.has(key)) continue;
    seen.add(key); names.push(name);
  }
  return names;
}
const LINEUP_CAP = 120;
function lineupFor(headliner, performers, source) {
  let artists = [...performers];
  const headlinerIsTitle = headliner &&
    artists.some((a) => norm(headliner).includes(norm(a)) && headliner.length > a.length + 10);
  if (headliner && !headlinerIsTitle)
    artists = [headliner, ...artists.filter((a) => stripThe(a) !== stripThe(headliner))];
  if (artists.length === 0 && headliner) artists = [headliner];
  const lineupCount = artists.length;
  const truncated = artists.length > LINEUP_CAP;
  if (truncated) artists = artists.slice(0, LINEUP_CAP);
  return {
    artists, lineupCount,
    lineupStatus: truncated ? "partial"
      : artists.length >= 2 && performers.length >= 1 ? "listed" : "headliner-only",
    lineupSources: performers.length > 0 ? [source] : [],
  };
}
// unionLineup core + unionInto wrapper (zz-unionlineup-helper-1800.md).
// Textually identical in lib/zz-source-adapters.js and src/encore-merge.js;
// parity vectors in lib/union-lineup-parity.test.mjs bind the two copies.
// Closed opts: includeLoserArtist (core), festivalMerge (wrapper) only --
// no query/center/date/radius input; LINEUP_CAP is never a parameter.
// Pure: inputs and their arrays are never mutated; caller stores the
// returned record back into its dedupe map / host slot.
export function unionLineup(winner, loser, opts = {}) {
  const w = winner ?? {}, l = loser ?? {};
  const wArtists = Array.isArray(w.artists) ? w.artists : [];
  const lArtists = Array.isArray(l.artists) ? l.artists : [];
  const titleKeys = new Set();
  if (w.isFestival && stripThe(w.name)) titleKeys.add(stripThe(w.name));
  if (l.isFestival && stripThe(l.name)) titleKeys.add(stripThe(l.name));
  const wArtistKey = stripThe(w.artist), lArtistKey = stripThe(l.artist);
  const wVenueKey = stripThe(w.venue);
  const seen = new Set(), kept = [];
  const consider = (raw, originArtistKey, synthesized) => {
    if (typeof raw !== "string") return;
    const name = raw.trim();
    const key = stripThe(name);
    if (!name || !key || norm(name) === "the") return; // empty/"The"-only
    if (titleKeys.has(key)) return; // festival title, scoped to name only
    // Junk, with headliner exemption for bill entries only (never synthesized).
    if (isJunkPerformer(name) && (synthesized || key !== originArtistKey)) return;
    if (wVenueKey && key === wVenueKey && key !== wArtistKey) return; // venue
    if (synthesized && (key === stripThe(w.name) || key === wArtistKey ||
        key === wVenueKey)) return;
    if (seen.has(key)) return; // dropped candidates never claim their key
    seen.add(key); kept.push(name);
  };
  for (const n of wArtists) consider(n, wArtistKey, false);
  for (const n of lArtists) consider(n, lArtistKey, false);
  if (opts?.includeLoserArtist) {
    const titleAsArtist = l.isFestival && lArtistKey &&
      lArtistKey === stripThe(l.name);
    if (!titleAsArtist) consider(l.artist, lArtistKey, true);
  }
  const titleRemoved = (arr) => arr.reduce((n, x) =>
    n + (typeof x === "string" && titleKeys.has(stripThe(x)) ? 1 : 0), 0);
  const effectiveCount = (copy, arr) => Math.max(0,
    Math.max(Number.isFinite(copy.lineupCount) ? copy.lineupCount : arr.length,
      arr.length) - titleRemoved(arr));
  const preCap = kept.length;
  const artists = kept.slice(0, LINEUP_CAP);
  const lineupCount = Math.max(preCap,
    effectiveCount(w, wArtists), effectiveCount(l, lArtists));
  const lineupSources = [];
  for (const s of [...(Array.isArray(w.lineupSources) ? w.lineupSources : []),
                   ...(Array.isArray(l.lineupSources) ? l.lineupSources : [])])
    if (typeof s === "string" && s !== "" && !lineupSources.includes(s))
      lineupSources.push(s);
  return {
    artists, lineupCount,
    lineupStatus: w.lineupStatus === "partial" || l.lineupStatus === "partial" ||
        preCap > LINEUP_CAP || lineupCount > artists.length ? "partial"
      : artists.length >= 2 ? "listed" : "headliner-only",
    lineupSources,
  };
}
export function unionInto(winner, loser, opts = {}) {
  const w = winner ?? {}, l = loser ?? {};
  let festivalPatch;
  if (opts?.festivalMerge === "vlog-only") {
    festivalPatch = { vlogEligible: Boolean(w.vlogEligible || l.vlogEligible) };
  } else { // monotonic: never downgrades classification
    const festivalSignals = [];
    for (const s of [...(Array.isArray(w.festivalSignals) ? w.festivalSignals : []),
                     ...(Array.isArray(l.festivalSignals) ? l.festivalSignals : [])])
      if (typeof s === "string" && s !== "" && !festivalSignals.includes(s))
        festivalSignals.push(s);
    festivalPatch = {
      isFestival: Boolean(w.isFestival || l.isFestival),
      festivalBasis: w.festivalBasis === "source-type" ||
          l.festivalBasis === "source-type" ? "source-type"
        : w.festivalBasis === "detected" || l.festivalBasis === "detected" ||
          w.isFestival || l.isFestival ? "detected" : "none",
      festivalSignals,
      vlogEligible: Boolean(w.vlogEligible || l.vlogEligible),
      editionYear: w.editionYear ?? l.editionYear,
    };
  }
  return { ...w, ...unionLineup(w, l, opts), ...festivalPatch };
}
function titleCaseArtist(s) {
  if (s === s.toUpperCase() && /[A-Z]/.test(s) && s.length > 3)
    return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
      .replace(/\bDj\b/g, "DJ").replace(/\bMc\b/g, "MC");
  return s;
}
function artistFromEventName(name) {
  const parts = name.split(/\s+-\s+/);
  const first = parts[0] ?? name;
  if (parts.length > 1 && first.length >= 2) {
    const rest = parts.slice(1).join(" - ").toLowerCase();
    if (/(tour|live|presents|experience|show|concert|night|festival|fest|residency|world|usa|america|20\d\d)/.test(rest))
      return titleCaseArtist(first);
  }
  return titleCaseArtist(name);
}

const NON_CONCERT_RE =
  /\b(parking|rodeo|convention|expo|collect-a-con|comic con|fan fest|trade show|job fair|career fair|real estate|seminar|workshop|gala dinner|auction|wrestling|boxing|mma|ufc|baseball|football|basketball|hockey|soccer|nascar|monster truck|circus|ice show|disney on ice|harlem globetrotters|wild card|divisional|conference championship|super bowl|world series|stanley cup|nba finals|season pass|spring training|preseason|regular season|pbr teams|professional bull riders|bull riding|softball|golf show|golf tournament|tennis|pickleball|cornhole|record exchange|white elephant|swap meet|flea market|craft fair|farmers market|bowling)\b/i;
// Party/junk classes shared by Dice and Eventbrite (zz-eventbrite-state-1725
// section 2): Eventbrite's Music category leaks dance/pool/bingo parties and
// comedy; compounds only, so "Bloc Party" / "Dance Gavin Dance" survive.
const DICE_JUNK_RE =
  /\b(karaoke|trivia|bingo|bar crawl|toy drive|networking|speed dating|line dancing|burlesque|season pass|framework pass|dance class|dance part(?:y|ies)|pool part(?:y|ies)|workshop|open mic|comedy)\b|\bpass\b.*\b(season|month|framework|december|january)\b/i;
const SPORTS_TEAM_RE =
  /\b(lakers|clippers|dodgers|angels|rams|chargers|kings|ducks|galaxy|lafc|sparks|yankees|mets|knicks|nets|rangers|islanders|devils|giants|jets|red sox|celtics|bruins|patriots|cubs|white sox|bulls|blackhawks|bears|astros|rockets|texans|mavericks|cowboys|stars|warriors|49ers|sharks|seahawks|mariners|kraken|broncos|nuggets|avalanche|rockies|cardinals|diamondbacks|coyotes|suns|mercury|raiders|golden knights|aces|padres|phillies|eagles|flyers|76ers|steelers|penguins|pirates|ravens|orioles|capitals|wizards|nationals|commanders|falcons|hawks|braves|dolphins|heat|marlins|panthers|buccaneers|lightning|rays|titans|predators|grizzlies|saints|pelicans|thunder|jazz|timberwolves|vikings|twins|wild|bucks|packers|brewers|red wings|tigers|lions|pistons|guardians|browns|cavaliers|blue jackets|reds|bengals|colts|pacers|chiefs|royals|blues|senators|maple leafs|canadiens|canucks|flames|oilers|hurricanes)\b/i;
const SPORTS_FIXTURE_RE =
  /^(tbd|to be determined)\s+(at|vs\.?|versus)\b|\b(nfc|afc|nba|nhl|mlb|mls|wnba|ncaa)\b/i;
function isSportsFixture(name, venue) {
  if (SPORTS_FIXTURE_RE.test(name)) return true;
  const m = name.match(/^(.+?)\s+(?:at|vs\.?|versus)\s+(.+)$/i);
  if (m && (SPORTS_TEAM_RE.test(m[1] ?? "") || SPORTS_TEAM_RE.test(m[2] ?? ""))) return true;
  return SPORTS_TEAM_RE.test(name) &&
    /\b(stadium|arena|coliseum|ballpark|fieldhouse)\b/i.test(venue ?? "");
}

// Balanced-{...} JSON extraction after a marker (Eventbrite/StubHub/Dice
// embedded state). Returns null on any shape mismatch — callers classify.
export function extractJsonAfter(text, marker) {
  const i = text.indexOf(marker);
  if (i < 0) return null;
  const start = text.indexOf("{", i);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let k = start; k < text.length; k++) {
    const c = text[k];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try { return JSON.parse(text.slice(start, k + 1)); } catch { return null; }
    }
  }
  return null;
}
// Strict block spelling is the contract (zz-ldjson-parser-1810.md):
// loose-HTML/structural shapes return [] until a probe observes them
// upstream. Drift pins: lib/ldjson-events.vectors.json.
const ldJsonBlockBodies = (html) =>
  [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1] ?? "");
export function ldJsonAll(html) {
  const out = [];
  for (const body of ldJsonBlockBodies(html)) {
    try {
      // Upstream sometimes embeds a raw control character inside a
      // string (TicketWeb Phoenix, 2026-12-18: performer name with a
      // literal tab), which makes JSON.parse reject the whole block
      // and zeroes the lane. Retry once with control chars blanked:
      // outside strings they are only whitespace, inside strings a
      // space is the honest reading. Genuinely malformed blocks
      // still throw on the retry and are skipped below.
      let parsed;
      try { parsed = JSON.parse(body); }
      catch { parsed = JSON.parse(body.replace(/[\u0000-\u001F]/g, " ")); }
      for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
        if (!item || typeof item !== "object") continue;
        if (Array.isArray(item["@graph"])) out.push(...item["@graph"].filter((g) => g && typeof g === "object"));
        else out.push(item);
      }
    } catch { /* skip malformed block */ }
  }
  return out;
}
export function ldJsonEvents(html) {
  return ldJsonAll(html).filter((e) => {
    const t = e["@type"];
    return typeof t === "string" && (t.includes("Event") || t === "Festival");
  });
}
// Shape-valid empty for classification only (1626 GE-jambase-finder-01,
// 1810 §6.4): >=1 strict block, every block parseable, and no @type
// anywhere in the parsed trees. Word-in-chrome, malformed-only,
// MusicEvent-only, ItemList/array-@type drift, and typed chrome
// (WebPage) are all NOT empty proof. This never adds events; it only
// stops a silent-empty success from masquerading as genuine empty.
export function ldJsonEmptyShapeValid(html) {
  const bodies = ldJsonBlockBodies(html);
  if (bodies.length === 0) return false;
  for (const body of bodies) {
    let parsed;
    try { parsed = JSON.parse(body); } catch { return false; }
    const stack = [parsed];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) stack.push(...node);
      else if (node && typeof node === "object") {
        if ("@type" in node) return false;
        stack.push(...Object.values(node));
      }
    }
  }
  return true;
}
const decodeEntities = (s) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
export const str = (v) =>
  typeof v === "string" && v.trim() ? decodeEntities(v.trim()) : null;
// Calendar-validated, anchored-grammar datetime parse
// (zz-enddate-sanitizer-1800.md). Real Gregorian date or null: explicit
// days-in-month + leap rule, no Date.parse / Date.UTC round-trip. After
// the date only end-of-string or [T ]HH:MM[:SS[.frac]][zone] is accepted
// (zone: Z, \u00b1HH:MM, \u00b1HHMM, \u00b1HH); trailing garbage rejects
// instead of truncating into a plausible wrong date. An out-of-range
// time (or the pre-existing single-digit hour) degrades to time:null
// with the valid date kept; seconds are validated, not stored.
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export function parseDateTime(v) {
  const s = str(v);
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const dim = month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1];
  if (!dim || day < 1 || day > dim) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const timeOk = m[4] !== undefined && m[4].length === 2 &&
    Number(m[4]) <= 23 && Number(m[5]) <= 59 &&
    (m[6] === undefined || Number(m[6]) <= 59);
  return { date, time: timeOk ? `${m[4]}:${m[5]}` : null };
}
// One sanitized end per record, computed once right after parsing and
// feeding the past-drop guard, festivalFields, and the stored field:
// endDate is null or strictly greater than date. Lexicographic > is
// sound only on parseDateTime output (fixed-width, calendar-validated);
// never feed this a raw upstream string.
export const sanitizedEndDate = (startDate, endDt) =>
  endDt && endDt.date > startDate ? endDt.date : null;

// ---------------------------------------------------------------- fetching

// 403/429 breaker (45 min), extended to all six sources
// (zz-rate-limit-spec-1715 §4 row 7; was StubHub/Ticketmaster/Dice
// only). Membership criterion (zz-breaker-hosts-1810 §6, decided in
// zz-breaker-hosts-fix.md): every event-lane host fetchText can
// re-hit per request gets a breaker, by egress shape — not by
// observed wall history. JamBase fans out widest (browse+finder+
// suburbs), Songkick is the primary metro source (search + pages),
// Eventbrite is single-GET but costs nothing to cover and must not
// be re-hit per request while refusing. Trip stays status-only:
// 403/429 trip, parse/challenge/5xx/timeout never do (a markup
// change looks like a 200-wall here; suppressing probes would hide
// the fix). Isolate-lifetime only on serverless — a cold isolate
// re-probes once. An upstream Retry-After longer than 45m extends
// the breaker (capped 2h); a shorter one never shortens it.
const circuitBreaker = new Map();
const BREAKER_HOSTS = new Set([
  "www.songkick.com", "www.ticketmaster.com", "www.eventbrite.com",
  "www.stubhub.com", "www.jambase.com", "dice.fm", "www.ticketweb.com",
]);
// Exact-host hardening: apex/www spellings of a member family share
// the canonical lane host's breaker, so a future lane/lineup URL in
// the other spelling cannot silently miss suppression. Exact map
// lookup only — no suffix matching, so lookalikes
// (www.jambase.com.evil.example, notjambase.com, api.jambase.com)
// are non-members and gain no breaker.
const BREAKER_FAMILY = {
  "songkick.com": "www.songkick.com", "www.songkick.com": "www.songkick.com",
  "ticketmaster.com": "www.ticketmaster.com", "www.ticketmaster.com": "www.ticketmaster.com",
  "eventbrite.com": "www.eventbrite.com", "www.eventbrite.com": "www.eventbrite.com",
  "stubhub.com": "www.stubhub.com", "www.stubhub.com": "www.stubhub.com",
  "jambase.com": "www.jambase.com", "www.jambase.com": "www.jambase.com",
  "dice.fm": "dice.fm", "www.dice.fm": "dice.fm",
  "ticketweb.com": "www.ticketweb.com", "www.ticketweb.com": "www.ticketweb.com",
};
const breakerKeyForHost = (hostname) => {
  const key = BREAKER_FAMILY[String(hostname ?? "").toLowerCase()] ?? null;
  return key && BREAKER_HOSTS.has(key) ? key : null;
};
export const _breakerKeyForTest = breakerKeyForHost;
function breakerUntil(res, nowMs) {
  let until = nowMs + 45 * 60_000;
  try {
    const raw = res.headers?.get?.("retry-after")?.trim();
    if (raw) {
      const secs = /^\d+$/.test(raw) ? Number(raw)
        : Math.max(0, (Date.parse(raw) - nowMs) / 1000);
      if (Number.isFinite(secs))
        until = Math.max(until, nowMs + Math.min(secs, 7200) * 1000);
    }
  } catch { /* unparseable Retry-After: keep the 45m floor */ }
  return until;
}
export const _resetStateForTest = () => { circuitBreaker.clear(); diceCitiesCache = null; };

async function fetchText(url, { fetchImpl = fetch, timeoutMs = 5000, maxBytes = 2_000_000, cacheTtl = 900 } = {}) {
  const breakerKey = breakerKeyForHost(new URL(url).hostname);
  if (breakerKey && Date.now() < (circuitBreaker.get(breakerKey) ?? 0))
    throw down("circuit_open");
  let res, finalUrl;
  try {
    // Manual same-host HTTPS redirects only (F1, lib/safe-fetch.js):
    // <=3 hops, exact initial hostname, else down("redirect") and the
    // target is never fetched. The signal is created once here so the
    // whole chain shares the timeout budget. Host cannot change
    // mid-chain, so the breaker check above / set below (on the final
    // response, incl. after a same-host redirect) needs no per-hop twin.
    ({ res, finalUrl } = await fetchSameHost(fetchImpl, url, {
      headers: {
        "user-agent": UA,
        "accept-language": "en-US,en;q=0.9",
        accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      },
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout
        ? AbortSignal.timeout(timeoutMs) : undefined,
      // Upstream error statuses bounded to 60s: a 60s route negative
      // entry must not refill from a cached upstream error page and
      // re-mint itself indefinitely. Ignored off-Cloudflare;
      // cacheTtlByStatus support to verify on the spike deploy.
      cf: { cacheTtl, cacheEverything: true,
        cacheTtlByStatus: { "200-299": cacheTtl, "403": 60, "429": 60, "500-599": 60 } },
    }));
  } catch (err) {
    if (err?.reason === "redirect") throw down("redirect");
    if (err?.name === "TimeoutError" || err?.name === "AbortError")
      throw new SourceError("timeout", "upstream_timeout");
    throw down("connect");
  }
  if (breakerKey && (res.status === 403 || res.status === 429))
    circuitBreaker.set(breakerKey, breakerUntil(res, Date.now()));
  let text = "", truncated = false;
  try {
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          // Keep the partial chunk up to the cap: dropping it can
          // zero a page whose first chunk alone crosses maxBytes.
          const keep = value.byteLength - (total - maxBytes);
          if (keep > 0) text += decoder.decode(value.subarray(0, keep));
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } else {
      text = await res.text();
      if (text.length > maxBytes) { truncated = true; text = text.slice(0, maxBytes); }
    }
  } catch (err) {
    // Mid-body failure (reader.read()/res.text() reset, or the shared
    // timeout budget firing during the read): wrap into the closed
    // reason vocabulary like the fetch catch above. Unwrapped, it
    // reached pageOrNull with no .reason and lanes minted the
    // synthetic http_0 from status 0 (zz-lane-reasons-audit G5).
    if (err?.name === "TimeoutError" || err?.name === "AbortError")
      throw new SourceError("timeout", "upstream_timeout");
    throw down("connect");
  }
  return { status: res.status, text, truncated, finalUrl }; // finalUrl internal only
}
// Page fetch that never throws: lanes aggregate page outcomes themselves.
const pageOrNull = async (url, opts) => {
  try { return await fetchText(url, opts); }
  catch (err) { return { status: 0, text: "", truncated: false, error: err }; }
};
const httpReason = (status) =>
  status === 403 ? "http_403" : status === 429 ? "http_429"
  : status >= 500 ? "http_5xx" : `http_${status}`;

const baseEvent = (over) => ({
  artists: [], lineupStatus: "headliner-only", lineupSources: [], lineupCount: 1,
  venue: null, city: null, state: null,
  lat: null, lng: null, centroidLat: null, centroidLng: null, image: null, isFestival: false, festivalBasis: "none",
  festivalSignals: [], editionYear: null, vlogEligible: false,
  distanceMiles: null, price: null, priceSource: null, priceUrl: null,
  soldOut: null, soldOutSource: null, priceFrom: true, endDate: null, time: null,
  citySource: null, stateSource: null, geoSource: null,
  ageRestriction: null, ageRestrictionSource: null,
  doorNote: null, doorNoteSource: null,
  ...over,
  // Ticket URL owner at ingest = listing source; merge re-points this
  // when it swaps in a loser's URL (zz-stubhub-state-1725 fix).
  ticketSource: over.ticketSource ?? over.source ?? null,
});

// Official-venue-URL seed capture (2026-12-22, venue auto-discovery):
// adapters retain the venue site upstream already carries (Songkick
// location.sameAs, JamBase non-ticketing offer hosts) as an optional
// venueUrl field. Fail-open by contract: captureVenueUrl never
// throws, and the field is absent entirely when no seed validates,
// so existing payloads/clients are unchanged.
const seedField = (values) => {
  try {
    const venueUrl = captureVenueUrl(values);
    return venueUrl ? { venueUrl } : {};
  } catch { return {}; }
};

// ---------------------------------------------------------------- Songkick

// Region-named metros label-prefix search can never resolve. Key city|STATE
// (state mandatory: Minneapolis KS must never get Twin Cities). Slugs
// verified live in the artifact (2026-12-14).
const SONGKICK_ALIASES = {
  "minneapolis|MN": "35130-us-twin-cities", "st paul|MN": "35130-us-twin-cities",
  "saint paul|MN": "35130-us-twin-cities", "twin cities|MN": "35130-us-twin-cities",
  "san francisco|CA": "26330-us-sf-bay-area", "oakland|CA": "26330-us-sf-bay-area",
  "san jose|CA": "26330-us-sf-bay-area", "sf bay area|CA": "26330-us-sf-bay-area",
  "boston|MA": "18842-us-boston-cambridge", "cambridge|MA": "18842-us-boston-cambridge",
  "dallas|TX": "35129-us-dallas-fort-worth", "fort worth|TX": "35129-us-dallas-fort-worth",
  "dallas fort worth|TX": "35129-us-dallas-fort-worth",
  "miami beach|FL": "9776-us-miami", "bellevue|WA": "2846-us-seattle",
};

async function songkickAnchors(search, fetchImpl) {
  const q = search.state ? `${search.city}, ${search.state}` : search.city;
  // Metro identity is stable: edge-cache the search a day.
  const { status, text } = await fetchText(
    `https://www.songkick.com/search?query=${encodeURIComponent(q)}&type=locations`,
    { fetchImpl, timeoutMs: 4000, cacheTtl: 86400 });
  if (status !== 200) throw down(httpReason(status));
  const anchors = [];
  for (const m of text.matchAll(/<a[^>]+href="[^"]*\/metro-areas\/(\d+-[a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const label = (m[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (m[1] && label) anchors.push({ metro: m[1], label });
  }
  if (anchors.length === 0 && /client challenge|captcha|are you a robot/i.test(text))
    throw down("challenge");
  return anchors;
}
// Label-prefix match with a word boundary (Phoenix must not claim
// Phoenixville) + token-match state (", CA,") — substring matches CA
// inside CAMBRIDGE. No state-less fallback when state is known: null
// beats the wrong metro.
const songkickLabelMatch = (anchors, target) => {
  const cityNorm = norm(target.city);
  return anchors.find((a) => {
    const labelNorm = norm(a.label);
    return (labelNorm === cityNorm || labelNorm.startsWith(`${cityNorm} `)) &&
      (!target.state || a.label.toUpperCase().includes(`, ${target.state},`));
  });
};

// Reverse suburb-as-search (zz-suburb-search §3.1): search the searched
// place first, never rewritten. Own/alias metro beats parent; otherwise
// a US anchor is accepted as parent iff its geocoded label city is
// <=60mi from the searched center (no state equality: Gary->Chicago,
// Jersey City->New York). The allowlist parent is a hint only: it
// resolves coord-less searches and geocode-unavailable anchors, but a
// measured >60mi hint is rejected, never resurrected by the hint.
async function songkickMetro(place, fetchImpl, center) {
  const alias = place.state
    ? SONGKICK_ALIASES[`${norm(place.city)}|${place.state}`] : undefined;
  if (alias) return alias;
  const metroPlace = metroForSuburb(place);
  // Region-named parent alias (zz-songkick-alias-state-1725 §5.1):
  // Berkeley -> San Francisco prefix-fails its "SF Bay Area, CA, US"
  // label and that label city does not geocode, so the alias is the
  // fallback after own/dynamic resolution, not a pre-search rewrite.
  const metroAlias = metroPlace
    ? SONGKICK_ALIASES[`${norm(metroPlace.city)}|${metroPlace.state}`] : undefined;
  const anchors = await songkickAnchors(place, fetchImpl);
  const own = songkickLabelMatch(anchors, place);
  if (own) return own.metro; // own metro beats parent (Tacoma, Fort Lauderdale)
  const hint = metroPlace ? songkickLabelMatch(anchors, metroPlace) : undefined;
  if (center && place.state) {
    let best = null, hintMeasured = false;
    const seen = new Set();
    for (const a of anchors) {
      if (seen.size >= 4) break; // bound label-city geocodes per search
      if (!/^\d+-us-/.test(a.metro)) continue; // US anchors only
      const labelCity = a.label.split(",")[0]?.trim();
      const labelState = a.label.toUpperCase().match(/, ([A-Z]{2}),/)?.[1];
      if (!labelCity || !labelState) continue;
      const key = `${norm(labelCity)}|${labelState}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const { place: p } = await geocode(`${labelCity}, ${labelState}`, { fetchImpl });
      // Geocode must land in the label state; a same-name city elsewhere
      // is unavailable evidence, not a distance.
      if (!p || !hasGeoPair(p) || stateAbbr(p.state) !== labelState) continue;
      if (hint && a.metro === hint.metro) hintMeasured = true;
      const mi = haversineMiles(center.lat, center.lng, p.lat, p.lng);
      if (mi <= 60 && (!best || mi < best.mi)) best = { metro: a.metro, mi };
    }
    if (best) return best.metro;
    if (hint && !hintMeasured) return hint.metro; // geocode unavailable: curated hint
    if (anchors.length > 0 && !metroAlias) return null; // measured far / no hint
  } else {
    if (hint) return hint.metro; // coord-less allowlisted suburb (Tempe)
    if (anchors.length > 0 && !metroAlias) return null;
  }
  if (metroAlias) return metroAlias;
  // Searched-city search returned no anchors at all: one parent-search
  // hint attempt (search miss, not a measured rejection).
  if (metroPlace) {
    const parentAnchors = await songkickAnchors(metroPlace, fetchImpl);
    return songkickLabelMatch(parentAnchors, metroPlace)?.metro ?? null;
  }
  return null;
}

const toUsDate = (iso) => { const [y, m, d] = iso.split("-"); return `${m}/${d}/${y}`; };

async function fetchSongkick(ctx) {
  const { place, start, end, fetchImpl } = ctx;
  const metro = await songkickMetro(place, fetchImpl, ctx.center);
  if (!metro) return { events: [], reason: "no_metro" }; // genuine scope limit
  const today = todayStr(place.state, ctx.now);
  // Pages 1-4, matching the artifact lane depth (hosted shipped 1-2,
  // which halved the near-term Songkick slice vs the artifact list).
  // Date-window filters go upstream so far-date searches reach past
  // the browse horizon; default browse is near-term.
  const pages = await Promise.all([1, 2, 3, 4].map((page) => {
    const params = new URLSearchParams();
    if (start) params.set("filters[minDate]", toUsDate(start));
    if (end) params.set("filters[maxDate]", toUsDate(end));
    if (page > 1) params.set("page", String(page));
    const qs = params.toString();
    return pageOrNull(`https://www.songkick.com/metro-areas/${metro}${qs ? `?${qs}` : ""}`,
      { fetchImpl, timeoutMs: 5000 });
  }));
  const events = [], notes = [];
  let pagesOk = 0, rawCount = 0, anyTruncated = false;
  for (const { status, text, truncated, error } of pages) {
    if (status !== 200) { notes.push(error?.reason ?? httpReason(status)); continue; }
    pagesOk++; anyTruncated ||= truncated;
    const raw = ldJsonEvents(text);
    rawCount += raw.length;
    for (const e of raw) {
      const name = str(e.name), startDt = parseDateTime(e.startDate);
      const endDt = parseDateTime(e.endDate), url = eventUrl(str(e.url), "songkick");
      if (!name || !startDt || !url) continue;
      const endDate = sanitizedEndDate(startDt.date, endDt);
      if ((endDate ?? startDt.date) < today) continue; // ongoing past-start rows
      const loc = e.location ?? {}, addr = loc.address ?? {};
      const venue = str(loc.name);
      const { state, stateSource } = stateWithSource(str(addr.addressRegion));
      const { city, citySource } = cityWithSource(str(addr.addressLocality));
      const artist = cleanArtist(name.split(" @ ")[0] ?? name);
      const imageUrl = str(e.image) ?? str(e.image?.url);
      const performers = performersFrom(e, artist, venue, true);
      const fest = festivalFields({ name, url, date: startDt.date, endDate, lineupSize: performers.length, venue });
      // Layer 1: Songkick JSON-LD description is usually boilerplate
      // ("Artist at Venue at <time>"); explicit statements still parse.
      const ageRestriction = parseAgeRestriction(e.description);
      const doorNote = parseDoorNote(e.description);
      events.push(baseEvent({
        id: `sk:${norm(artist)}|${startDt.date}|${norm(venue)}|${startDt.time ?? ""}|${norm(city)}|${state ?? ""}`,
        name: artist, artist, venue, city, state, citySource, stateSource,
        date: startDt.date, time: startDt.time,
        endDate,
        url, source: "Songkick",
        ageRestriction,
        ageRestrictionSource: ageRestriction ? "Songkick" : null,
        doorNote,
        doorNoteSource: doorNote ? "Songkick" : null,
        ...lineupFor(fest.isFestival ? "" : artist, performers, "Songkick"),
        ...geoOf(e), image: usableImage(imageUrl, "songkick"), ...fest,
        ...seedField([loc.sameAs, loc.url]),
      }));
    }
  }
  if (pagesOk === 0) throw down(notes[0] ?? "unavailable");
  // 200 + zero JSON-LD on a known metro = challenge/markup change, not empty.
  if (rawCount === 0) throw down(anyTruncated ? "oversized" : "parse");
  if (anyTruncated) notes.push("oversized_partial"); // F13: even 0 survivors
  return { events, notes, degraded: notes.length > 0 };
}

// ------------------------------------------------------------ Ticketmaster

// Discover segment aliases (zz-tm-alias-evidence-1645.md; packet
// template zz-tm-alias-template-2350.md). Entries below are the first
// shipped: each proven by zz-reverse-g2g3-livecheck-0203.md (43-parent
// live sweep, 38/43 derived slugs PASS) / -0147.md, plus the D1
// verify-first probe zz-reverse-d1-stpaul-probe-0209.md — upstream
// provenance (TM-indexed discover URL, canonical verbatim on the exact
// segment) plus in-city rows there, live. Plain-slug 404s they fix:
// new-york, washington, st-louis, st-paul (all pre-existing
// direct-search defects; G2 would extend each to that metro's suburb
// searches). Boise|ID deliberately stays unaliased (0205 D2/B1: no
// evidence-led segment, 404-degraded, never guessed). An entry may be
// added only with its packet + tests in the same change, keyed
// `norm(city)|STATE` (state mandatory, each spelling variant its own
// key), value one verbatim upstream segment. Never construct or probe
// a guessed variant; never fall back from a failed alias to the city
// slug.
export const TICKETMASTER_ALIASES = Object.freeze({
  "new york|NY": "new-york-city",   // grade A, 0147: 200, 20/20 New York|NY
  "washington|DC": "washington-dc", // grade A, 0203: 200, DC 17/Tysons VA 2/Vienna VA 1
  "st louis|MO": "saint-louis",     // grade A, 0203: 200, St. Louis|MO 19/Maryland Heights|MO 1
  "st paul|MN": "minneapolis",      // D1 ACCEPT, 0209: p.2 St Paul|MN rows live
});

export function ticketmasterSegment(place, aliases = TICKETMASTER_ALIASES) {
  const state = stateAbbr(place?.state);
  if (!state) return slugify(place?.city); // state-less never hits the map
  return aliases[`${norm(place.city)}|${state}`] ?? slugify(place.city);
}

// Map hygiene (1645 §6.8), pure so tests can exercise synthetic bad
// maps without shipping entries: returns one error string per defect,
// [] when clean. Provenance itself is not checkable here — that is the
// evidence packet's job; this only pins form.
export function ticketmasterAliasHygieneErrors(aliases) {
  const errors = [];
  for (const [key, value] of Object.entries(aliases ?? {})) {
    const m = /^([^|]+)\|([A-Z]{2})$/.exec(key);
    if (!m) { errors.push(`${key}: key must be norm(city)|STATE`); continue; }
    if (m[1] !== norm(m[1]) || !m[1])
      errors.push(`${key}: city part is not norm-stable`);
    if (!stateAbbr(m[2])) errors.push(`${key}: unknown state`);
    if (typeof value !== "string" || !/^[a-z0-9-]+$/.test(value))
      errors.push(`${key}: segment must match ^[a-z0-9-]+$`);
    else if (value === slugify(m[1]))
      errors.push(`${key}: segment equals the city slug (no-op entry)`);
  }
  return errors;
}

// ------------------------------------------------- artist schedule (global)
// Global artist schedule search (2026-12-15): Songkick artist search
// (type=artists) -> exact-name match -> /artists/<id>-<slug>/calendar
// JSON-LD MusicEvents (same shape as metro pages). Verified live:
// search 200 with li.artist result blocks (name + upcoming count),
// calendar 200 with full upcoming list; Bandsintown 403 bot-wall.
// Since 2026-12-21 the JamBase artist lane below unions with
// Songkick (festival-attachment + local/support dates Songkick
// misses); prices stay null on both lanes. Exact-match discipline: only a
// normalized-exact (or stripThe-exact) name auto-resolves; multiple
// exact names or zero exact names return candidates for the user to
// pick — a similar/tribute act never poses as the searched artist.
// Calendar rows include past dates and same-show duplicates (a
// 03:30 placeholder-time twin beside the real listing): past rows
// drop, twins collapse on date|venue|city preferring a real time.
// Prices: Songkick offers carry no price -> price stays null.
// Non-US rows keep city + country (state null); nothing invented.
export function parseSongkickArtistSearch(html) {
  const out = [], seen = new Set();
  for (const m of String(html ?? "").matchAll(/<li class="artist">([\s\S]*?)<\/li>/g)) {
    const block = m[1] ?? "";
    const link = block.match(/href="\/artists\/(\d+)-([a-z0-9-]+)"/);
    const name = str((block.match(/<strong>([\s\S]*?)<\/strong>/)?.[1] ?? "")
      .replace(/<[^>]+>/g, " "));
    if (!link || !name || seen.has(link[1])) continue;
    seen.add(link[1]);
    const upcoming = block.match(/(\d+)\s+upcoming event/);
    out.push({
      id: link[1], slug: link[2], name,
      upcomingCount: upcoming ? Number(upcoming[1]) : null,
    });
  }
  return out;
}
export function resolveArtistCandidates(query, candidates) {
  const q = norm(query), qThe = stripThe(query);
  const exact = candidates.filter(
    (c) => norm(c.name) === q || stripThe(c.name) === qThe);
  if (exact.length === 1) return { status: "ok", artist: exact[0], candidates: [] };
  if (exact.length > 1) return { status: "ambiguous", artist: null, candidates: exact };
  return { status: "no_exact_match", artist: null, candidates: candidates.slice(0, 8) };
}
export function scheduleEventsFromCalendar(html, artist, nowMs = Date.now()) {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const byKey = new Map();
  for (const e of ldJsonEvents(html)) {
    const name = str(e.name), startDt = parseDateTime(e.startDate);
    const endDt = parseDateTime(e.endDate), url = eventUrl(str(e.url), "songkick");
    if (!name || !startDt || !url) continue;
    const endDate = sanitizedEndDate(startDt.date, endDt);
    if ((endDate ?? startDt.date) < today) continue;
    const loc = e.location ?? {}, addr = loc.address ?? {};
    const venue = str(loc.name);
    const { state, stateSource } = stateWithSource(str(addr.addressRegion));
    const { city, citySource } = cityWithSource(str(addr.addressLocality));
    const country = str(addr.addressCountry);
    const performers = performersFrom(e, artist.name, venue, true);
    let fest = festivalFields({ name, url, date: startDt.date, endDate, lineupSize: performers.length, venue });
    // Schedule rows carry a 1-artist performer list, so the scored
    // detector under-fires; a Songkick /festivals/ URL is definitive.
    if (!fest.isFestival && url.includes("/festivals/"))
      fest = { isFestival: true, festivalBasis: "source-type",
        festivalSignals: [...fest.festivalSignals, "songkick-festivals-url"],
        editionYear: Number(startDt.date.slice(0, 4)) || null, vlogEligible: true };
    const event = baseEvent({
      id: `sksched:${artist.id}|${startDt.date}|${norm(venue)}|${norm(city)}|${state ?? country ?? ""}`,
      // Festival display name from the Songkick festival slug
      // (/festivals/387188-estereo-picnic/...) — the JSON-LD name is
      // "<artist> @ <venue>", which would hide the festival itself.
      name: fest.isFestival
        ? (url.match(/\/festivals\/\d+-([a-z0-9-]+)\//)?.[1]
            ?.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
            ?? name.split(" @ ")[0])
        : artist.name,
      artist: artist.name, venue, city, state, citySource, stateSource,
      country: country && country.toUpperCase() !== "US" ? country : null,
      date: startDt.date, time: startDt.time, endDate,
      url, source: "Songkick",
      ...lineupFor(artist.name, performers, "Songkick"),
      ...geoOf(e), image: usableImage(str(e.image) ?? str(e.image?.url), "songkick"),
      ...fest,
    });
    const key = `${event.date}|${norm(venue)}|${norm(city)}|${state ?? country ?? ""}`;
    const prev = byKey.get(key);
    // Twin collapse: prefer a real start time over the 03:30
    // placeholder twin; otherwise keep the first listing.
    if (!prev || (prev.time === "03:30" && event.time && event.time !== "03:30"))
      byKey.set(key, event);
  }
  return [...byKey.values()].sort((a, b) =>
    a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));
}
// JamBase artist lane (2026-12-21): /band/<slug> JSON-LD MusicGroup +
// MusicEvent/Festival blocks, unioned with Songkick. Songkick-only
// leaked festival-attachment (mindchatter EDSea) and local/support
// dates. Exact-match gate: the page's MusicGroup name must be
// normalized-exact (or stripThe-exact) vs the query AND the artist
// must appear in each event's performer[] — a tribute/similar act
// never poses as the searched artist. Full list: standalone event
// blocks + MusicGroup.event nested list + HTML datecard rows whose
// show slug starts with the artist slug (structured data can cap
// below the rendered list on big tours). Prices stay null (JamBase
// band-page offers are affiliate links, not prices). Kill switch:
// ENCORE_JAMBASE_ARTIST=off. KV cache when env carries the shared
// store: resolved slug 30d, events 12h; cache faults are silent and
// fall back to live fetch. One lane failing degrades to the other.
const exactArtistName = (a, b) =>
  norm(a) !== "" && (norm(a) === norm(b) || stripThe(a) === stripThe(b));
const MONTHS = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05",
  jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

export function parseJamBaseArtistPage(html, query, nowMs = Date.now()) {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const items = ldJsonAll(String(html ?? ""));
  const group = items.find((i) => i["@type"] === "MusicGroup" &&
    exactArtistName(str(i.name), query));
  if (!group) return { status: "no_exact_match", artist: null, events: [] };
  const artistName = str(group.name);
  const slug = str(group.url)?.match(/\/band\/([a-z0-9-]+)/)?.[1] ?? slugify(query);
  const raw = [];
  for (const i of items) {
    const t = i["@type"];
    if (typeof t === "string" && (t.includes("Event") || t === "Festival"))
      raw.push(i);
  }
  if (Array.isArray(group.event))
    for (const i of group.event)
      if (i && typeof i === "object") raw.push(i);
  const byKey = new Map(), seenUrls = new Set();
  const put = (event) => {
    const key = `${event.date}|${norm(event.venue)}|${norm(event.city)}|${event.state ?? event.country ?? ""}`;
    const prev = byKey.get(key);
    if (!prev || (prev.lat == null && event.lat != null) ||
        (!prev.time && event.time))
      byKey.set(key, event);
  };
  for (const e of raw) {
    const name = str(e.name), startDt = parseDateTime(e.startDate);
    const endDt = parseDateTime(e.endDate);
    const listingUrl = eventUrl(str(e.url), "jambase");
    if (!name || !startDt || !listingUrl) continue;
    const endDate = sanitizedEndDate(startDt.date, endDt);
    if ((endDate ?? startDt.date) < today) continue;
    const performers = (Array.isArray(e.performer) ? e.performer : [])
      .map((p) => str(typeof p === "string" ? p : p?.name)).filter(Boolean);
    // Exact gate: artist must be a listed performer. Festival rows
    // carry the full lineup, so attachment is explicit, not inferred.
    if (!performers.some((p) => exactArtistName(p, query))) continue;
    const loc = e.location ?? {}, addr = loc.address ?? {};
    const venue = str(loc.name);
    const region = str(addr.addressRegion);
    const { state, stateSource } = stateAbbr(region)
      ? stateWithSource(region) : { state: null, stateSource: null };
    const { city, citySource } = cityWithSource(str(addr.addressLocality));
    const country = str(addr.addressCountry);
    const offerUrl = Array.isArray(e.offers) ? str(e.offers[0]?.url) : null;
    // Seed capture: every offer host + location sameAs, not just
    // offers[0]; ticketing/aggregator/social hosts reject inside
    // captureVenueUrl, leaving the venue's own domain.
    const seedValues = [
      loc.sameAs, loc.url,
      ...(Array.isArray(e.offers) ? e.offers.map((o) => str(o?.url)) : []),
    ];
    const url = parseHttpsUrl(offerUrl, OFFER_HOSTS, { stripQuery: true }) ?? listingUrl;
    const fest = festivalFields({
      name, url: listingUrl, date: startDt.date, endDate,
      lineupSize: performers.length, venue,
      sourceType: e["@type"] === "Festival",
    });
    seenUrls.add(listingUrl);
    put(baseEvent({
      id: `jbsched:${slug}|${startDt.date}|${norm(venue)}|${norm(city)}|${state ?? country ?? ""}`,
      name: fest.isFestival ? name : artistName,
      artist: artistName, venue, city, state, citySource, stateSource,
      country: country && country.toUpperCase() !== "US" ? country : null,
      date: startDt.date, time: startDt.time, endDate,
      url, source: "JamBase",
      ticketSource: offerHostSource(url) ?? "JamBase",
      ...lineupFor(fest.isFestival ? "" : artistName, performers, "JamBase"),
      ...geoOf(e),
      image: usableImage(str(typeof e.image === "string" ? e.image.replace("-1480x832", "-480x270") : null), "jambase"),
      ...fest,
      ...seedField(seedValues),
    }));
  }
  // HTML datecard fallback for rows past a structured-data cap.
  // Own-show slugs only (<artist-slug>-...): identity stays exact.
  const cardRe = /<small class="month">\s*([A-Za-z]{3})[a-z]*\s*<\/small>\s*<p class="day">\s*(\d{1,2})\s*<\/p>\s*<small class="year"[^>]*>\s*(\d{4})\s*<\/small>[\s\S]{0,600}?href="(https:\/\/www\.jambase\.com\/(?:show|festival)\/([a-z0-9-]+))"[^>]*>\s*<h4[^>]*>\s*([^<]+?)\s*<\/h4>[\s\S]{0,400}?venue-address-simple[^>]*>[\s\S]{0,200}?<\/i>(?:<[^>]+>|\s)*([^<]+?)\s*<\/li>/g;
  for (const m of String(html ?? "").matchAll(cardRe)) {
    const [, mon, day, year, url, showSlug, venueRaw, cityState] = m;
    if (!showSlug.startsWith(`${slug}-`) || seenUrls.has(url)) continue;
    const date = `${year}-${MONTHS[mon.toLowerCase()]}-${day.padStart(2, "0")}`;
    if (!parseDateTime(date) || date < today) continue;
    const venue = str(venueRaw.replace(/<[^>]+>/g, " "));
    const cs = str(cityState)?.match(/^(.+?),\s*([A-Za-z]{2})$/);
    const { state, stateSource } = stateWithSource(cs?.[2]);
    const { city, citySource } = cityWithSource(cs?.[1]);
    put(baseEvent({
      id: `jbsched:${slug}|${date}|${norm(venue)}|${norm(city)}|${state ?? ""}`,
      name: artistName, artist: artistName, venue, city, state,
      citySource, stateSource, date, time: null, endDate: null,
      url, source: "JamBase", ticketSource: "JamBase",
      ...lineupFor(artistName, [artistName], "JamBase"),
    }));
  }
  const events = [...byKey.values()].sort((a, b) =>
    a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));
  return { status: events.length ? "ok" : "empty",
    artist: { name: artistName, slug }, events };
}

// Union Songkick + JamBase schedule rows. Same show = same date +
// venue + city/state, or same date + same rounded coords + city
// (venue-name variants), or overlapping festival ranges with the
// same festival name + city. Songkick row wins (existing behavior),
// JamBase fills missing time/coords/image/endDate and lineup union.
export function unionScheduleEvents(primary, secondary) {
  const out = [...primary];
  const keyOf = (e) =>
    `${e.date}|${norm(e.venue)}|${norm(e.city)}|${e.state ?? e.country ?? ""}`;
  // Coords dedupe ignores city/venue labels (Toronto vs North
  // York, London vs Wembley, translated venue names for the same
  // stadium): same artist, same date, coords within ~1km is the
  // same show. Same-day double-headers at one venue already
  // collapse within each lane on date|venue|city.
  const geoDup = (o, e) =>
    o.date === e.date && o.lat != null && e.lat != null &&
    Math.abs(o.lat - e.lat) <= 0.01 &&
    Math.abs(o.lng - e.lng) <= 0.01;
  const findDup = (e) => out.find((o) =>
    keyOf(o) === keyOf(e) || geoDup(o, e) ||
    (o.isFestival && e.isFestival && norm(o.name) === norm(e.name) &&
      norm(o.city) === norm(e.city) &&
      o.date <= (e.endDate ?? e.date) && e.date <= (o.endDate ?? o.date)));
  for (const e of secondary) {
    const dup = findDup(e);
    if (!dup) { out.push(e); continue; }
    dup.time = dup.time && dup.time !== "03:30" ? dup.time : (e.time ?? dup.time);
    dup.endDate = dup.endDate ?? e.endDate;
    if (dup.lat == null && e.lat != null) {
      dup.lat = e.lat; dup.lng = e.lng; dup.geoSource = e.geoSource;
    }
    dup.image = dup.image ?? e.image;
    const artists = [...(dup.artists ?? [])];
    for (const a of e.artists ?? [])
      if (!artists.some((x) => stripThe(x) === stripThe(a))) artists.push(a);
    dup.artists = artists;
    dup.lineupCount = Math.max(dup.lineupCount ?? 1, artists.length);
    dup.lineupSources = [...new Set([...(dup.lineupSources ?? []), "JamBase"])];
    if (dup.lineupStatus === "headliner-only" && artists.length > 1)
      dup.lineupStatus = "listed";
  }
  return out.sort((a, b) =>
    a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));
}

const JB_SLUG_TTL_SEC = 30 * 24 * 3600;
const JB_EVENTS_TTL_SEC = 12 * 3600;
async function jbCacheGet(store, key, fetchImpl) {
  if (!store) return null;
  try {
    const raw = await redisCmd(store, ["GET", key], fetchImpl);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
async function jbCacheSet(store, key, value, ttlSec, fetchImpl) {
  if (!store) return;
  try {
    await redisCmd(store,
      ["SET", key, JSON.stringify(value), "EX", String(ttlSec)], fetchImpl);
  } catch { /* cache fault: live result already in hand */ }
}

// -> { status: ok|empty|no_exact_match|off, artist, events }
// Throws SourceError on upstream failure (caller degrades).
export async function fetchJamBaseArtist(query,
  { fetchImpl = fetch, now = Date.now(), env = {} } = {}) {
  if (env?.ENCORE_JAMBASE_ARTIST === "off")
    return { status: "off", artist: null, events: [] };
  const store = storeFromEnv(env);
  const nameKey = slugify(query);
  if (!nameKey) return { status: "no_exact_match", artist: null, events: [] };
  const slugHit = await jbCacheGet(store, `encore:jbslug:v1:${nameKey}`, fetchImpl);
  if (slugHit?.none)
    return { status: "no_exact_match", artist: null, events: [] };
  // Cache-hit exact gate: a cached slug/events entry only answers
  // for the exact artist name it was resolved under.
  const slug = /^[a-z0-9-]+$/.test(slugHit?.slug ?? "") &&
      exactArtistName(slugHit?.name, query) ? slugHit.slug : nameKey;
  const eventsHit = await jbCacheGet(store, `encore:jbartist:v1:${slug}`, fetchImpl);
  if (eventsHit && Array.isArray(eventsHit.events) &&
      exactArtistName(eventsHit.artist?.name, query)) {
    const today = new Date(now).toISOString().slice(0, 10);
    const events = eventsHit.events.filter((e) => (e.endDate ?? e.date) >= today);
    return { status: events.length ? "ok" : "empty",
      artist: eventsHit.artist ?? null, events };
  }
  const { status, text, truncated } = await fetchText(
    `https://www.jambase.com/band/${slug}`,
    { fetchImpl, timeoutMs: 6000, cacheTtl: JB_EVENTS_TTL_SEC });
  if (status === 404) {
    // Short negative cache: a slug can appear (or be corrected)
    // without waiting a day to be discoverable again.
    await jbCacheSet(store, `encore:jbslug:v1:${nameKey}`,
      { none: true }, 3600, fetchImpl);
    return { status: "no_exact_match", artist: null, events: [] };
  }
  if (status !== 200) throw down(httpReason(status));
  if (/client challenge|captcha|are you a robot/i.test(text) &&
      !text.includes("MusicGroup")) throw down("challenge");
  const parsed = parseJamBaseArtistPage(text, query, now);
  if (parsed.status === "no_exact_match") {
    // Page existed but identity did not corroborate: never cement
    // that as a negative — markup/identity drift must re-probe.
    return parsed;
  }
  await jbCacheSet(store, `encore:jbslug:v1:${nameKey}`,
    { slug: parsed.artist.slug, name: parsed.artist.name },
    JB_SLUG_TTL_SEC, fetchImpl);
  if (!truncated)
    await jbCacheSet(store, `encore:jbartist:v1:${parsed.artist.slug}`,
      { artist: parsed.artist, events: parsed.events },
      JB_EVENTS_TTL_SEC, fetchImpl);
  return { ...parsed, ...(truncated ? { truncated: true } : {}) };
}

// Never throws for upstream failure. Envelope:
// { status: ok|empty|ambiguous|no_exact_match|down|timeout, artist,
//   candidates, events, count, degraded, reason?, notes, sources,
//   fetchedAt }
// empty = artist resolved, calendars valid, zero upcoming (honest
// no-tour), distinct from down/timeout (both lanes failed).
// sources names the lanes that answered (ok/empty) — the email
// checker seeds per-source so a newly added lane's existing dates
// never blast subscribers as "new".
export async function getArtistSchedule(query, { artistId = null, artistSlug = null, fetchImpl = fetch, now = Date.now(), env = {} } = {}) {
  const envelope = (status, extra = {}) => ({
    status, artist: extra.artist ?? null,
    candidates: extra.candidates ?? [], events: extra.events ?? [],
    count: (extra.events ?? []).length,
    degraded: status === "down" || status === "timeout" || Boolean(extra.degraded),
    ...(extra.reason ? { reason: extra.reason } : {}),
    notes: extra.notes ?? [], sources: extra.sources ?? [],
    incompleteSources: extra.incompleteSources ?? [],
    fetchedAt: new Date(now).toISOString(),
  });
  const name = String(query ?? "").trim();
  // JamBase lane runs beside Songkick; its failure never zeroes a
  // Songkick answer and vice versa.
  const jamBasePromise = fetchJamBaseArtist(name, { fetchImpl, now, env })
    .then((r) => ({ ok: true, ...r }))
    .catch((err) => ({ ok: false, err }));
  let artist = null, skEvents = null, skErr = null, skTruncated = false;
  try {
    if (artistId && artistSlug) {
      if (!/^\d+$/.test(artistId) || !/^[a-z0-9-]+$/.test(artistSlug))
        return envelope("no_exact_match", { reason: "invalid_artist_ref" });
      artist = { id: artistId, slug: artistSlug, name, upcomingCount: null };
    } else {
      const { status, text } = await fetchText(
        `https://www.songkick.com/search?query=${encodeURIComponent(query)}&type=artists`,
        { fetchImpl, timeoutMs: 5000, cacheTtl: 3600 });
      if (status !== 200) throw down(httpReason(status));
      const candidates = parseSongkickArtistSearch(text);
      if (candidates.length === 0 &&
          /client challenge|captcha|are you a robot/i.test(text))
        throw down("challenge");
      const resolved = resolveArtistCandidates(query, candidates);
      if (resolved.status === "ambiguous")
        // Same-name acts: a JamBase slug page cannot disambiguate
        // which act the user meant, so never auto-pick from it.
        return envelope("ambiguous", { candidates: resolved.candidates });
      if (resolved.status === "ok") artist = resolved.artist;
      // no_exact_match on Songkick: JamBase may still know the act
      // (locals Songkick never indexed) — fall through to union.
    }
    if (artist) {
      const { status, text, truncated } = await fetchText(
        `https://www.songkick.com/artists/${artist.id}-${artist.slug}/calendar`,
        { fetchImpl, timeoutMs: 6000, cacheTtl: 900 });
      if (status !== 200) throw down(httpReason(status));
      if (/client challenge|captcha|are you a robot/i.test(text) &&
          ldJsonEvents(text).length === 0) throw down("challenge");
      skEvents = scheduleEventsFromCalendar(text, artist, now);
      skTruncated = truncated;
    }
  } catch (err) {
    skErr = err;
  }
  const jb = await jamBasePromise;
  let jbEvents = jb.ok && (jb.status === "ok" || jb.status === "empty")
    ? jb.events : null;
  // Identity cross-check (QA 2026-12-21): when Songkick resolved a
  // specific act (search or user-picked id+slug), JamBase only
  // unions if its slug is that act's slug — a same-name JamBase act
  // must never merge into the picked artist. When Songkick is down
  // and resolved nobody, JamBase-by-name is uncorroborated and does
  // not answer alone. Songkick answering no-exact is different:
  // JamBase's exact page is then the only candidate (locals).
  const slugMatches = (a, b) =>
    a && b && (a === b || a.replace(/^the-/, "") === b.replace(/^the-/, ""));
  let jbIdentityMismatch = false;
  if (jbEvents && artist && !slugMatches(jb.artist?.slug, artist.slug)) {
    jbEvents = null; jbIdentityMismatch = true;
  } else if (jbEvents && !artist && skErr) {
    jbEvents = null; jbIdentityMismatch = true;
  }
  // Complete-answer sources only: a truncated lane's tail dates
  // must seed on its first COMPLETE answer, not blast as new.
  const sources = [
    ...(skEvents && !skTruncated ? ["Songkick"] : []),
    ...(jbEvents && !jb.truncated ? ["JamBase"] : []),
  ];
  const incompleteSources = [
    ...(skEvents && skTruncated ? ["Songkick"] : []),
    ...(jbEvents && jb.truncated ? ["JamBase"] : []),
  ];
  if (!skEvents && !jbEvents) {
    if (artist || jb.status === "no_exact_match" || jb.status === "off") {
      // Songkick resolved (or honestly has no exact act) but its
      // calendar failed and JamBase has nothing: that is down, not
      // empty — unless Songkick itself said no exact match and
      // JamBase agrees.
      if (!artist && !skErr)
        return envelope("no_exact_match", { sources });
    }
    const err = skErr ?? jb.err;
    const kind = err instanceof SourceError ? err.kind : "down";
    return envelope(kind, { reason: err?.reason ?? "internal", sources,
      incompleteSources });
  }
  const notes = [];
  if (skTruncated) notes.push("oversized_partial");
  if (jb.truncated) notes.push("jambase_oversized_partial");
  if (!skEvents && skErr) notes.push("songkick_down");
  if (!jbEvents && jb.ok === false) notes.push("jambase_down");
  if (jbIdentityMismatch) notes.push("jambase_identity_mismatch");
  const events = unionScheduleEvents(skEvents ?? [], jbEvents ?? []);
  await gateEventImages(events, fetchImpl);
  const resolvedArtist = artist ?? (jb.artist
    ? { id: null, slug: jb.artist.slug, name: jb.artist.name, upcomingCount: null }
    : null);
  if (resolvedArtist && jb.artist?.slug && jbEvents && !jbIdentityMismatch)
    resolvedArtist.jambaseSlug = jb.artist.slug;
  return envelope(events.length > 0 ? "ok" : "empty", {
    artist: resolvedArtist, events, sources, incompleteSources, notes,
    degraded: notes.length > 0,
  });
}

// Discovery API lane (2026-12-15): the Discover scrape is 403
// IP-blocked on Vercel, so Ticketmaster returns via the official API
// (free tier 5000/day). Key from env TICKETMASTER_API_KEY (Vercel
// dashboard / Cloudflare secret; never in code). Keyless = honest
// empty + reason "unconfigured" (non-scope reason -> client state
// "empty", no banner); the shim keeps ticketmaster out of
// EVENT_SOURCES until the key is verified live, so no false
// "checked" claim either. Query is dynamic: searched city/state, or
// latlong+radius 100mi when a caller center exists (membership tiers
// downstream apply 50mi club / 100mi festival).
async function fetchTicketmaster(ctx) {
  const { place, fetchImpl } = ctx;
  const apiKey = ticketmasterApiKey(ctx.env);
  if (!apiKey) return { events: [], reason: "unconfigured" };
  const today = todayStr(place.state, ctx.now);
  const params = new URLSearchParams({
    apikey: apiKey, classificationName: "music", size: "100",
    sort: "date,asc",
    // Trip dates go upstream so far-future windows aren't buried
    // under near-term pages.
    startDateTime: `${ctx.start && ctx.start > today ? ctx.start : today}T00:00:00Z`,
  });
  if (ctx.end) params.set("endDateTime", `${ctx.end}T23:59:59Z`);
  if (ctx.center) {
    params.set("latlong", `${ctx.center.lat},${ctx.center.lng}`);
    params.set("radius", "100");
    params.set("unit", "miles");
  } else {
    params.set("city", place.city);
    if (place.state) params.set("stateCode", place.state);
  }
  const events = [], notes = [];
  let pagesOk = 0;
  for (let page = 0; page < 2; page++) {
    params.set("page", String(page));
    const { status, text, error } = await pageOrNull(
      `https://app.ticketmaster.com/discovery/v2/events.json?${params}`,
      { fetchImpl, timeoutMs: 6000 });
    if (status !== 200) {
      // 401 bad key / 429 quota: honest down on page 0, degraded
      // partial if page 1 fails after page 0 landed. No retries.
      const reason = status === 401 ? "http_401" : error?.reason ?? httpReason(status);
      if (pagesOk === 0) throw down(reason);
      notes.push(reason);
      break;
    }
    let data;
    try { data = JSON.parse(text); } catch { throw down("parse"); }
    pagesOk++;
    const raw = Array.isArray(data?._embedded?.events) ? data._embedded.events : [];
    for (const e of raw) {
      const name = str(e.name), url = eventUrl(str(e.url), "ticketmaster");
      const date = str(e.dates?.start?.localDate);
      if (!name || !url || !date || date < today) continue;
      if (/hotel packages?/i.test(name) || NON_CONCERT_RE.test(name)) continue;
      const venueRec = e._embedded?.venues?.[0] ?? {};
      const venue = str(venueRec.name);
      if (isSportsFixture(name, venue)) continue;
      const { state, stateSource } = stateWithSource(str(venueRec.state?.stateCode));
      const { city, citySource } = cityWithSource(str(venueRec.city?.name));
      const loc = venueRec.location ?? {};
      const pair = roundedGeoPair(Number(loc.latitude), Number(loc.longitude), 1000);
      const performers = (Array.isArray(e._embedded?.attractions) ? e._embedded.attractions : [])
        .map((a) => cleanArtist(str(a.name) ?? "")).filter(Boolean);
      const artist = performers[0] ?? artistFromEventName(name);
      if (!artist) continue;
      const fest = festivalFields({
        name, url, date, endDate: null,
        lineupSize: Math.max(performers.length, 1), venue,
      });
      const range = (Array.isArray(e.priceRanges) ? e.priceRanges : [])
        .find((r) => Number.isFinite(r?.min) && r.min > 0 &&
          (!r.currency || r.currency === "USD"));
      const price = range ? Math.round(range.min) : null;
      const img = (Array.isArray(e.images) ? e.images : [])
        .filter((i) => i?.ratio === "16_9" && str(i.url))
        .sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0];
      const statusCode = str(e.dates?.status?.code);
      const timeRaw = str(e.dates?.start?.localTime);
      const ageRestriction = ticketmasterAgeRestriction(e);
      events.push(baseEvent({
        id: `tm:${norm(artist)}|${date}|${norm(venue)}|${timeRaw?.slice(0, 5) ?? ""}|${norm(city)}|${state ?? ""}`,
        name: titleCaseArtist(name),
        artist: fest.isFestival ? name : artist,
        venue, city, state, citySource, stateSource,
        date, time: timeRaw ? timeRaw.slice(0, 5) : null,
        url, source: "Ticketmaster",
        ...lineupFor(fest.isFestival ? "" : artist, performers, "Ticketmaster"),
        ...pair, geoSource: pair.lat !== null ? "venue" : null,
        image: usableImage(str(img?.url), "ticketmaster"),
        price, priceSource: price !== null ? "Ticketmaster" : null,
        priceUrl: price !== null ? url : null,
        soldOut: statusCode ? /offsale|cancelled/i.test(statusCode) : null,
        soldOutSource: statusCode ? "Ticketmaster" : null,
        ageRestriction,
        ageRestrictionSource: ageRestriction ? "Ticketmaster" : null,
        ...fest,
      }));
    }
    if (raw.length < 100) break;
  }
  return { events, notes, degraded: notes.length > 0 };
}

// -------------------------------------------------------------- Eventbrite

async function fetchEventbrite(ctx) {
  const { place, fetchImpl } = ctx;
  if (!place.state) return { events: [], reason: "state_required" };
  // Trip dates go upstream (verified live 2026-12-15: start_date/
  // end_date narrow the discovery page to that window, months out).
  const dateQs = new URLSearchParams();
  if (ctx.start) dateQs.set("start_date", ctx.start);
  if (ctx.end) dateQs.set("end_date", ctx.end);
  const { status, text, truncated } = await fetchText(
    `https://www.eventbrite.com/d/${place.state.toLowerCase()}--${slugify(place.city)}/music--events/${dateQs.size ? `?${dateQs}` : ""}`,
    { fetchImpl, timeoutMs: 5000 });
  if (status !== 200) throw down(httpReason(status));
  const data = extractJsonAfter(text, "window.__SERVER_DATA__");
  const results = data?.event_data?.category_search?.events?.results ??
    data?.search_data?.events?.results ?? null;
  if (!Array.isArray(results)) throw down(truncated ? "oversized" : "parse");
  const today = todayStr(place.state, ctx.now);
  const events = [];
  for (const rec of results) {
    const name = str(rec.name), url = eventUrl(str(rec.url), "eventbrite");
    const startDt = parseDateTime(rec.start_date), date = startDt?.date;
    // Guard stays start-only: Eventbrite drops ongoing past-start rows
    // (admission policy preserved; parity is a separate decision).
    if (!name || !date || !url || date < today) continue;
    if (rec.is_online_event === true) continue;
    const venueRec = rec.primary_venue ?? rec.venue ?? {};
    const venueAddr = venueRec.address ?? {};
    const venue = str(venueRec.name);
    if (NON_CONCERT_RE.test(name) || DICE_JUNK_RE.test(name) ||
        isSportsFixture(name, str(venueRec.name))) continue;
    const rawCity = str(venueAddr.city);
    const { state, stateSource } = stateWithSource(str(venueAddr.region));
    const { city, citySource } = cityWithSource(rawCity);
    // River fix (2026-12-22): no city/state-equality pre-filter.
    // Eventbrite's metro page already includes cross-river rooms
    // (Covington KY in a Cincinnati search, Jeffersonville IN in a
    // Louisville search); the 50mi membership pass decides, using
    // venue coords / centroid backfill / the seeded keep-set.
    const endDate = sanitizedEndDate(date, parseDateTime(rec.end_date));
    // Layer 1 (2026-12-29): Eventbrite search rows carry the listing's
    // own summary + full description; explicit age statements and door
    // notes are mined from that text only (never the event name, which
    // carries organizer brands like "30 & Up Presents").
    const ageRestriction = parseAgeRestriction(rec.summary, rec.full_description);
    const doorNote = parseDoorNote(rec.summary, rec.full_description);
    const lat = Number(venueRec.latitude ?? venueAddr.latitude);
    const lng = Number(venueRec.longitude ?? venueAddr.longitude);
    // start_time only (no startDt.time fallback); range-checked like
    // parseDateTime so 99:99 degrades to null instead of storing raw.
    const startTimeRaw = str(rec.start_time);
    const tm = startTimeRaw?.match(/^(\d{2}):(\d{2})(?::\d{2})?$/);
    const startTime = tm && Number(tm[1]) <= 23 && Number(tm[2]) <= 59
      ? `${tm[1]}:${tm[2]}` : null;
    events.push(baseEvent({
      id: `eb:${norm(name)}|${date}|${norm(venue)}|${startTime ?? ""}|${norm(city)}|${state ?? ""}`,
      name, artist: name, venue, city, state, citySource, stateSource,
      date, time: startTime, endDate,
      url, source: "Eventbrite", artists: [name],
      ageRestriction,
      ageRestrictionSource: ageRestriction ? "Eventbrite" : null,
      doorNote,
      doorNoteSource: doorNote ? "Eventbrite" : null,
      ...(() => { const pair = roundedGeoPair(lat, lng, 1000);
        return { ...pair, geoSource: pair.lat !== null ? "venue" : null }; })(),
      image: usableImage(str(rec.image?.url) ?? str(rec.logo?.url) ?? str(rec.image_url), "eventbrite"),
      ...festivalFields({ name, url, date, endDate, lineupSize: 1, venue }),
    }));
  }
  return { events, notes: truncated ? ["oversized_partial"] : [], degraded: truncated }; // F3: 0 survivors still partial
}

// ---------------------------------------------------------------- StubHub
// Link-only lane: no prices ever (price stays null), sports/parking filtered.

async function fetchStubHub(ctx) {
  const { place, fetchImpl } = ctx;
  // Reverse suburb-as-search (zz-suburb-search §4): parent keyword,
  // never the suburb keyword (surname/foreign-city traps); place/query
  // identity untouched. Cross-state parents allowed below.
  const target = metroForSuburb(place) ?? place;
  const q = `concerts ${target.city}${target.state ? ` ${target.state}` : ""}`;
  const { status, text, truncated } = await fetchText(
    `https://www.stubhub.com/search?q=${encodeURIComponent(q)}`,
    { fetchImpl, timeoutMs: 4000 });
  if (status !== 200) throw down(httpReason(status));
  const data = extractJsonAfter(text, 'id="index-data"');
  const items = data?.eventGrids?.["0"]?.items ?? null;
  if (!Array.isArray(items) || items.length === 0)
    throw down(truncated ? "oversized" : "parse"); // empty grid = blocked/changed
  const today = todayStr(place.state, ctx.now);
  const events = [];
  for (const rec of items) {
    if (rec.isParkingEvent === true) continue;
    const name = str(rec.name), url = eventUrl(str(rec.url), "stubhub");
    const venueCity = str(rec.venueCity), venueState = str(rec.venueStateProvince);
    if (!name || !url || NON_CONCERT_RE.test(name)) continue;
    if (isSportsFixture(name, str(rec.venueName))) continue;
    // River fix (2026-12-22): no state-equality pre-filter (NKY /
    // Indiana-shore rows died here). Membership decides by radius:
    // StubHub rows are coord-less, so centroid backfill geocodes
    // the venue city and measures it; the keep-set (seeded with
    // metro suburbs) covers geocode-unavailable rows.
    if (rec.isTbd === true || rec.isDateConfirmed === false) continue;
    const ts = rec.eventMetadata?.common?.eventStartDateTime;
    if (typeof ts !== "number") continue;
    const wall = wallFromEpoch(ts, venueState ?? place.state);
    if (wall.date < today) continue;
    const venue = str(rec.venueName);
    const { state, stateSource } = stateWithSource(venueState);
    const { city, citySource } = cityWithSource(venueCity);
    events.push(baseEvent({
      id: `sh:${norm(name)}|${wall.date}|${norm(venue)}|${wall.time}|${norm(city)}|${state ?? ""}`,
      name, artist: name, venue, city, state, citySource, stateSource,
      // geoSource stays baseEvent null: StubHub never emits coords.
      date: wall.date, time: rec.isTimeConfirmed === false ? null : wall.time,
      url, source: "StubHub", artists: [name],
      ...festivalFields({ name, url, date: wall.date, endDate: null, lineupSize: 1, venue }),
    }));
  }
  return { events };
}

// ----------------------------------------------------------------- JamBase
// Browse (2 pages) + festival finder (source-typed, radius-scoped, the only
// lane that sees suburb-filed festivals months out) + allowlisted suburb
// browse pages. Sub-lane failures degrade with notes; the lane is `down`
// only when browse AND finder both fail.

const FESTIVAL_RADIUS_CAPPED = new Set([
  "los angeles|ca", "new york|ny", "chicago|il", "san francisco|ca",
  "oakland|ca", "san jose|ca", "boston|ma", "washington|dc",
  "seattle|wa", "miami|fl", "philadelphia|pa",
]);
const festivalRadiusFor = (place) =>
  FESTIVAL_RADIUS_CAPPED.has(`${norm(place.city)}|${(place.state ?? "").toLowerCase()}`) ? 50 : 100;

// Membership policy builder (hosting L1 extraction): geography stays
// caller-side, the seam (lib/membership.js) only decides. State
// guard implemented in the seam but inert here; keep set is
// {searched, parent} (null query state => empty set, never a
// null-state key).
const buildMembershipPolicy = (place) => {
  // Keep-set (2026-12-22 river fix): searched city + parent metro +
  // metro suburb tuples derived from SUBURB_ALLOWLIST and the
  // registry METROS table. Coord-less rows only reach the keep-set
  // when centroid backfill/geocoding could not measure them, so
  // seeding cross-river suburbs (Newport/Covington KY for
  // Cincinnati, Jeffersonville/New Albany IN for Louisville) keeps
  // real metro rows without name-matching far junk: measured rows
  // still decide by the 50mi radius alone. metroForSuburb and
  // suburbTuplesFor are hoisted function declarations;
  // SUBURB_ALLOWLIST is initialized before any call (module init
  // never calls this). Keys mint through membershipKey, so
  // saint/DC spelling variants match both sides.
  const metro = place.state ? metroForSuburb(place) : null;
  const keep = new Set();
  if (place.state) {
    keep.add(membershipKey(place.city, place.state));
    if (metro) keep.add(membershipKey(metro.city, metro.state));
    for (const [city, state] of suburbTuplesFor(place))
      keep.add(membershipKey(city, state));
    if (metro)
      for (const [city, state] of suburbTuplesFor(metro))
        keep.add(membershipKey(city, state));
    // Deliberately not the full METROS list: it carries far-edge
    // cities (Casa Grande in phoenix, San Jose in sfbay) that must
    // earn membership by measured radius, not by keep-set name.
  }
  return {
    clubRadiusMiles: 50,
    festivalRadiusMiles: festivalRadiusFor(place),
    coordlessKeepSet: keep,
    allowedStates: null,
    noCenter: "metro",
  };
};
export const _buildMembershipPolicyForTest = buildMembershipPolicy;

function jamBaseBrowseEvents(raw, place, today) {
  const events = [];
  for (const e of raw) {
    const startDt = parseDateTime(e.startDate), endDt = parseDateTime(e.endDate);
    if (!startDt) continue;
    const endDate = sanitizedEndDate(startDt.date, endDt);
    if ((endDate ?? startDt.date) < today) continue;
    const browseName = str(e.name) ?? "";
    const venue0 = str(e.location?.name) ?? "";
    const performers = performersFrom(e, browseName, venue0, true);
    const listingUrl = eventUrl(str(e.url), "jambase");
    const fest = festivalFields({
      name: browseName, url: listingUrl ?? undefined, date: startDt.date,
      endDate, lineupSize: performers.length, venue: venue0,
      sourceType: e["@type"] === "Festival",
    });
    const artist = fest.isFestival ? browseName : (performers[0] ?? cleanArtist(browseName));
    if (!artist) continue;
    if (NON_CONCERT_RE.test(browseName) || isSportsFixture(browseName, venue0)) continue;
    const loc = e.location ?? {}, addr = loc.address ?? {};
    const venue = str(loc.name);
    const { state, stateSource } = stateWithSource(str(addr.addressRegion));
    const { city, citySource } = cityWithSource(str(addr.addressLocality));
    const offerUrl = Array.isArray(e.offers) ? str(e.offers[0]?.url) : null;
    // Seed capture: every offer host + location sameAs, not just
    // offers[0]; ticketing/aggregator/social hosts reject inside
    // captureVenueUrl, leaving the venue's own domain.
    const seedValues = [
      loc.sameAs, loc.url,
      ...(Array.isArray(e.offers) ? e.offers.map((o) => str(o?.url)) : []),
    ];
    const url = parseHttpsUrl(offerUrl, OFFER_HOSTS, { stripQuery: true }) ?? listingUrl;
    if (!url) continue;
    // Layer 1: JamBase JSON-LD description is usually boilerplate
    // ("Artist at Venue on <date>"); explicit statements still parse.
    const ageRestriction = parseAgeRestriction(e.description);
    const doorNote = parseDoorNote(e.description);
    // ticketSource names the URL's owner, not the listing lane: an
    // integrated-offer URL on Eventbrite/TicketWeb/etc. is that
    // source's ticket link (saved-validation + sold-out verify key
    // on it). Falls back to JamBase for the listing URL itself.
    const ticketSource = offerHostSource(url) ?? "JamBase";
    const name = str(e.name) ?? artist;
    events.push(baseEvent({
      id: `jb:${norm(artist)}|${startDt.date}|${norm(venue)}|${startDt.time ?? ""}|${norm(city)}|${state ?? ""}`,
      name: name.includes(" @ ") || (name.length > artist.length + 20 && norm(name).includes(norm(artist))) ? artist : name,
      artist, venue, city, state, citySource, stateSource,
      date: startDt.date, time: startDt.time,
      endDate,
      url, source: "JamBase", ticketSource,
      ageRestriction,
      ageRestrictionSource: ageRestriction ? "JamBase" : null,
      doorNote,
      doorNoteSource: doorNote ? "JamBase" : null,
      ...lineupFor(fest.isFestival ? "" : artist, performers, "JamBase"),
      ...geoOf(e),
      image: usableImage(str(typeof e.image === "string" ? e.image.replace("-1480x832", "-480x270") : null), "jambase"),
      ...fest,
      ...seedField(seedValues),
    }));
  }
  return events;
}

async function jamBaseBrowse(place, pageCount, ctx) {
  const stateSlug = STATE_SLUG[place.state];
  if (!stateSlug) return { events: [], reason: "state_required" };
  const today = todayStr(place.state, ctx.now);
  const pages = await Promise.all(
    Array.from({ length: pageCount }, (_, i) => i + 1).map((page) =>
      pageOrNull(
        `https://www.jambase.com/concerts/us/${stateSlug}/concerts-in-${slugify(place.city)}${page > 1 ? `/page/${page}` : ""}`,
        { fetchImpl: ctx.fetchImpl, timeoutMs: 5000 })));
  const events = [], notes = [];
  let pagesOk = 0, rawCount = 0, finderCoords = null;
  for (const { status, text, error } of pages) {
    if (status !== 200) { notes.push(error?.reason ?? httpReason(status)); continue; }
    pagesOk++;
    if (!finderCoords) {
      // Finder coords ride the browse page; harvesting them here saves a
      // geocode subrequest (live code fetched the page again for this).
      // Cap at harvest (zz-jbcoords-privacy-1735 §3.1): tightened regex
      // (33.44.55 cannot match) + roundedGeoPair 3dp / finite / range /
      // zero-after-rounding validation, pair-atomic. Invalid harvest
      // stays null — finder lane degrades honestly, never a NaN or
      // out-of-range URL. finderCoords is thus storage-equivalent 3dp;
      // hosting has no jbcoords store, so nothing fuller persists.
      const m = text.match(/type-filter=festival[^"']*?lat=(-?\d{1,3}(?:\.\d+)?)(?:&|&#038;)lng=(-?\d{1,3}(?:\.\d+)?)/);
      if (m) {
        const pair = roundedGeoPair(Number(m[1]), Number(m[2]), 1000);
        if (pair.lat !== null) finderCoords = pair;
      }
    }
    const raw = ldJsonEvents(text);
    rawCount += raw.length;
    events.push(...jamBaseBrowseEvents(raw, place, today));
  }
  if (pagesOk === 0) throw down(notes[0] ?? "unavailable");
  if (rawCount === 0) throw down("parse");
  return { events, notes, degraded: notes.length > 0, finderCoords };
}

// Canonical ≤3dp finder-URL coordinate (zz-jbcoords-privacy-1735 §3.3):
// toFixed(3) kills float-repr surprises and canonicalises the URL,
// which is also the 1h edge-cache key (cacheTtl below) — one key per
// city, not per published-precision variant.
const fmtCoord = (n) => (Math.round(n * 1000) / 1000).toFixed(3);

async function jamBaseFestivals(place, coords, ctx) {
  // Sink enforcement: re-validate + cap regardless of provenance
  // (harvested finderCoords already 3dp; caller/resolved center 2dp
  // today) so no future center source reintroduces full precision —
  // and invalid coords degrade as no_coordinates, never lat=NaN.
  const pair = roundedGeoPair(Number(coords?.lat), Number(coords?.lng), 1000);
  if (pair.lat === null) throw down("no_coordinates");
  // location label AND lat/lng both required: either alone IP-geolocates
  // to the server. Full state name (abbreviation labels mis-resolve).
  const locationLabel = place.state
    ? `${place.city}, ${STATE_FULL[place.state] ?? place.state}` : place.city;
  const url = "https://www.jambase.com/concerts/finder?type-filter=festival" +
    `&location=${encodeURIComponent(locationLabel)}&lat=${fmtCoord(pair.lat)}&lng=${fmtCoord(pair.lng)}` +
    `&radius=${festivalRadiusFor(place)}`;
  const { status, text, truncated } = await fetchText(url,
    { fetchImpl: ctx.fetchImpl, timeoutMs: 6000, cacheTtl: 3600 });
  if (status !== 200) throw down(httpReason(status));
  const raw = ldJsonEvents(text);
  // Finder silent-empty fix (1810 §4/§6.4): success requires a
  // Festival-typed row (all-filtered is then honest filtered-empty) or
  // a shape-valid empty page. The old /festival/i chrome-word escape
  // hatch also passed challenge/drift pages. Truncation voids empty
  // proof: inventory may sit past the 2MB cutoff.
  if (!raw.some((e) => e["@type"] === "Festival") &&
      (truncated || !ldJsonEmptyShapeValid(text)))
    throw down(truncated ? "oversized" : "parse");
  const today = todayStr(place.state, ctx.now);
  const events = [];
  for (const e of raw) {
    if (e["@type"] !== "Festival") continue; // JSON-LD is the inventory
    const name = str(e.name), startDt = parseDateTime(e.startDate);
    const endDt = parseDateTime(e.endDate), url2 = eventUrl(str(e.url), "jambase");
    if (!name || !startDt || !url2) continue;
    const endDate = sanitizedEndDate(startDt.date, endDt);
    if ((endDate ?? startDt.date) < today) continue;
    const loc = e.location ?? {}, addr = loc.address ?? {};
    const venue = str(loc.name);
    const { state, stateSource } = stateWithSource(str(addr.addressRegion));
    const { city, citySource } = cityWithSource(str(addr.addressLocality));
    const performers = performersFrom(e, name, venue, true);
    const fest = festivalFields({
      name, url: url2, date: startDt.date, endDate,
      lineupSize: performers.length, venue, sourceType: true,
    });
    if (!fest.isFestival) continue; // hard vetoes only
    const slug = url2.split("/festival/")[1]?.split(/[?#]/)[0] ?? slugify(name);
    events.push(baseEvent({
      id: `jb-fest:${slug}|${startDt.date}|${norm(city)}|${state ?? ""}`,
      // artist = festival name, never performer[0] (day-grouped order).
      name, artist: name, venue, city, state, citySource, stateSource,
      date: startDt.date, time: startDt.time,
      endDate,
      url: url2, source: "JamBase",
      ...lineupFor("", performers, "JamBase"),
      ...geoOf(e),
      image: usableImage(str(typeof e.image === "string" ? e.image.replace("-1480x832", "-480x270") : null), "jambase"),
      ...fest, // price null: finder offers ignored, never fabricated
      ...seedField([loc.sameAs, loc.url]),
    }));
    if (events.length >= 40) break;
  }
  return { events };
}

// Venue-suburb fan-out: city-slug browse never returns suburb shows for a
// metro search (Red Rocks/Morrison from Denver, Glendale from Phoenix).
// Allowlist synced with the artifact (zz-allowlist-drift-1700.md): Austin
// carries New Braunfels and Denver carries Commerce City, each 6th, so the
// fan-out cap is 8 page-1 fetches (artifact parity), not 5. Reverse
// resolution is first-match: a New Braunfels search now resolves to Austin
// (austin|TX precedes san antonio|TX), flipping the pre-sync San Antonio
// parent until dual-parent fetching lands; Commerce City resolves to
// Denver (was no parent). Both flips are pinned in the tests.
const SUBURB_ALLOWLIST = {
  "phoenix|AZ": [["Tempe", "AZ"], ["Mesa", "AZ"], ["Scottsdale", "AZ"], ["Glendale", "AZ"], ["Avondale", "AZ"]],
  "chicago|IL": [["Evanston", "IL"], ["Rosemont", "IL"], ["Tinley Park", "IL"], ["Highland Park", "IL"], ["Berwyn", "IL"]],
  "austin|TX": [["Round Rock", "TX"], ["Cedar Park", "TX"], ["San Marcos", "TX"], ["Georgetown", "TX"], ["Buda", "TX"], ["New Braunfels", "TX"]],
  "denver|CO": [["Morrison", "CO"], ["Englewood", "CO"], ["Greenwood Village", "CO"], ["Aurora", "CO"], ["Boulder", "CO"], ["Commerce City", "CO"]],
  "nashville|TN": [["Franklin", "TN"], ["Brentwood", "TN"], ["Murfreesboro", "TN"], ["Madison", "TN"], ["Clarksville", "TN"]],
  "los angeles|CA": [["Inglewood", "CA"], ["Pasadena", "CA"], ["Long Beach", "CA"], ["Anaheim", "CA"], ["Pomona", "CA"]],
  "new york|NY": [["Brooklyn", "NY"], ["Queens", "NY"], ["Bronx", "NY"], ["Jersey City", "NJ"], ["Newark", "NJ"]],
  "dallas|TX": [["Fort Worth", "TX"], ["Irving", "TX"], ["Arlington", "TX"], ["Grand Prairie", "TX"], ["Plano", "TX"]],
  "fort worth|TX": [["Dallas", "TX"], ["Arlington", "TX"], ["Irving", "TX"]],
  "san francisco|CA": [["Oakland", "CA"], ["San Jose", "CA"], ["Berkeley", "CA"], ["Mountain View", "CA"]],
  "oakland|CA": [["San Francisco", "CA"], ["Berkeley", "CA"], ["San Jose", "CA"]],
  "seattle|WA": [["Bellevue", "WA"], ["Redmond", "WA"], ["Tacoma", "WA"]],
  "portland|OR": [["Happy Valley", "OR"], ["Beaverton", "OR"], ["Gresham", "OR"]],
  "miami|FL": [["Miami Beach", "FL"], ["Fort Lauderdale", "FL"], ["Hialeah", "FL"]],
  "boston|MA": [["Cambridge", "MA"], ["Somerville", "MA"], ["Medford", "MA"]],
  "minneapolis|MN": [["St Paul", "MN"], ["Bloomington", "MN"]],
  "st paul|MN": [["Minneapolis", "MN"], ["Bloomington", "MN"]],
  "atlanta|GA": [["Marietta", "GA"], ["Alpharetta", "GA"], ["Decatur", "GA"]],
  "houston|TX": [["Sugar Land", "TX"], ["Katy", "TX"], ["The Woodlands", "TX"]],
  "detroit|MI": [["Royal Oak", "MI"], ["Ferndale", "MI"], ["Pontiac", "MI"]],
  "las vegas|NV": [["Henderson", "NV"], ["Paradise", "NV"]],
  "san diego|CA": [["Chula Vista", "CA"], ["Oceanside", "CA"]],
  "salt lake city|UT": [["West Valley City", "UT"], ["Sandy", "UT"]],
  "kansas city|MO": [["Independence", "MO"], ["Overland Park", "KS"]],
  "st louis|MO": [["Maryland Heights", "MO"], ["Sauget", "IL"]],
  "charlotte|NC": [["Concord", "NC"], ["Huntersville", "NC"]],
  "raleigh|NC": [["Durham", "NC"], ["Cary", "NC"]],
  "columbus|OH": [["Dublin", "OH"], ["Westerville", "OH"]],
  "cleveland|OH": [["Lakewood", "OH"], ["Akron", "OH"]],
  "pittsburgh|PA": [["Millvale", "PA"], ["Homestead", "PA"]],
  "sacramento|CA": [["West Sacramento", "CA"], ["Roseville", "CA"]],
  "washington|DC": [["Arlington", "VA"], ["Silver Spring", "MD"], ["Alexandria", "VA"]],
  "philadelphia|PA": [["Camden", "NJ"], ["Upper Darby", "PA"]],
  "san antonio|TX": [["New Braunfels", "TX"]],
  "orlando|FL": [["Kissimmee", "FL"], ["Sanford", "FL"]],
  "tampa|FL": [["St Petersburg", "FL"], ["Clearwater", "FL"]],
  "new orleans|LA": [["Metairie", "LA"], ["Kenner", "LA"]],
  "memphis|TN": [["Southaven", "MS"], ["Germantown", "TN"]],
  "milwaukee|WI": [["Wauwatosa", "WI"], ["Waukesha", "WI"]],
  "indianapolis|IN": [["Carmel", "IN"], ["Fishers", "IN"]],
  "cincinnati|OH": [["Covington", "KY"], ["Newport", "KY"]],
  "boise|ID": [["Meridian", "ID"], ["Nampa", "ID"]],
  "tucson|AZ": [["Oro Valley", "AZ"], ["Marana", "AZ"]],
};
// Metro derivation (2026-12-22): suburb fan-out and parent
// resolution derive from the registry METROS table
// (lib/venue-registry-data.js) instead of only the hand
// SUBURB_ALLOWLIST, which had no Louisville/Colorado Springs/
// Albuquerque entry and silently gave those metros no fan-out.
// Curated allowlist entries keep working and keep their order
// (Morrison/Red Rocks for Denver is allowlist-only); derived
// metro cities fill remaining slots inside the existing 8-tuple
// cap. No metro in the table (Colorado Springs, Albuquerque)
// derives nothing: honest absence, never a guessed suburb list.
const titleCity = (s) => String(s ?? "")
  .replace(/\b\w/g, (ch) => ch.toUpperCase());
const parseMetroEntry = (entry) => {
  const [city = "", state = ""] = String(entry).split("|");
  return [titleCity(city), state.toUpperCase()];
};
const metroEntryMatches = (entry, place) => {
  const [city, state] = parseMetroEntry(entry);
  return norm(city) === norm(place.city) && state === place.state;
};
// The metro list this place belongs to: prefer the list it heads
// (Louisville KY heads its own metro; Louisville CO is a Denver
// suburb), else the first list containing it.
function homeMetroList(place) {
  if (!place?.state) return null;
  let containing = null;
  for (const list of Object.values(METROS)) {
    if (!Array.isArray(list) || !list.length) continue;
    if (metroEntryMatches(list[0], place)) return list;
    if (!containing && list.some((e) => metroEntryMatches(e, place)))
      containing = list;
  }
  return containing;
}
const isMetroHead = (place) => {
  const list = homeMetroList(place);
  return Boolean(list && metroEntryMatches(list[0], place));
};
/** All [city, state] tuples of the place's home metro, head first. */
function metroCitiesFor(place) {
  const list = homeMetroList(place);
  return list ? list.map(parseMetroEntry) : [];
}
/**
 * Suburb fan-out tuples for a metro search. A curated allowlist
 * entry wins exactly as today (order and count preserved: filling
 * to the 8-cap with derived cities would add upstream fetches and
 * suburb_http_404 degraded notes to metros that already work).
 * Derivation fills only where no curated entry exists — the
 * Louisville class, which previously got no fan-out at all.
 * The membership keep-set seeds from the full METROS list
 * separately (buildMembershipPolicy), so coord-less cross-river
 * rows keep even in curated metros.
 */
function suburbTuplesFor(place) {
  if (!place?.state) return [];
  const curated =
    SUBURB_ALLOWLIST[`${norm(place.city)}|${place.state}`] ?? [];
  if (curated.length) return [...curated];
  return metroCitiesFor(place).filter(([c, st]) =>
    !(norm(c) === norm(place.city) && st === place.state));
}
export const _suburbTuplesForTest = suburbTuplesFor;
export const _metroForSuburbForTest = (place) => metroForSuburb(place);
function metroForSuburb(place) {
  if (!place.state) return null;
  for (const [key, suburbs] of Object.entries(SUBURB_ALLOWLIST)) {
    if (suburbs.some(([c, st]) => norm(c) === norm(place.city) && st === place.state)) {
      const [cityPart = "", statePart = ""] = key.split("|");
      return { city: titleCity(cityPart), state: statePart };
    }
  }
  // Derived parent: head of the home metro (Jeffersonville IN ->
  // Louisville KY, Vancouver WA -> Portland OR). A metro head has
  // no parent.
  const list = homeMetroList(place);
  if (list && !metroEntryMatches(list[0], place)) {
    const [city, state] = parseMetroEntry(list[0]);
    return { city, state };
  }
  return null;
}
async function jamBaseSuburbs(place, ctx) {
  if (!place.state) return { events: [], notes: [] };
  // Forward fan-out for a metro head (curated or derived tuples:
  // Louisville now fans out to its Indiana shore) or a place with
  // a curated allowlist entry (Fort Worth, Oakland, St Paul keep
  // today's behavior). A suburb search stays reverse: parent
  // first, then siblings.
  const curated =
    SUBURB_ALLOWLIST[`${norm(place.city)}|${place.state}`];
  let suburbs = (curated?.length || isMetroHead(place))
    ? suburbTuplesFor(place) : null;
  let reverse = false;
  if (!suburbs?.length) {
    const metro = metroForSuburb(place); // suburb-as-search: metro + siblings
    if (!metro) return { events: [], notes: [] };
    reverse = true;
    suburbs = [[metro.city, metro.state],
      ...suburbTuplesFor(metro)
        .filter(([c, st]) =>
          !(norm(c) === norm(place.city) && st === place.state))];
  }
  const attempted = suburbs.slice(0, 8);
  // Derived tuples (no curated entry for this metro) are
  // speculative: JamBase may simply have no browse page for that
  // suburb (Jeffersonville/New Albany/Clarksville IN measured
  // 2026-12-22: zero JSON-LD -> parse throw). A derived parse/404
  // is honest empty, never a degraded note; curated tuples keep
  // strict failed semantics, and timeout/5xx still degrade.
  const derivedTuples = curated?.length ? new Set()
    : new Set(attempted.map(([c, st]) => `${norm(c)}|${st}`));
  // Reverse superset depth: the parent tuple (index 0, reverse only)
  // browses pp.1-2 exactly as a parent search does; siblings and the
  // forward fan-out stay p.1. One extra page, inside the 8-tuple cap.
  const settled = await Promise.allSettled(attempted.map(([city, state], i) =>
    jamBaseBrowse({ city, state }, i === 0 && reverse ? 2 : 1, ctx)));
  const events = [], notes = [];
  // suburbLanes (zz-coverage-persource-spec §4.1): per attempted
  // allowlist tuple verbatim ("City|ST"), so suburb failure is
  // attributable, not just countable via anonymous suburb_* notes
  // (notes stay as-is for existing copy). Fulfilled zero is genuinely
  // completed-and-filtered (jamBaseBrowse throws on zero raw rows);
  // a rejected zero-raw parse throw is "failed", never "empty". No
  // city-level "partial" status: a reverse parent with p.1 ok + p.2
  // failed reads "ok" here and carries suburb_<reason> in notes
  // (degraded), propagated below. Early returns above carry no
  // suburbLanes key at all: absent = not attempted.
  const suburbLanes = {};
  settled.forEach((r, i) => {
    const [city, state] = attempted[i];
    const key = `${city}|${state}`;
    if (r.status === "fulfilled") {
      events.push(...r.value.events);
      // Partial page failure inside a fulfilled browse (reverse parent
      // p.2) must not vanish: same suburb_<reason> grammar as a
      // rejected tuple. Forward p.1 tuples never carry notes here.
      for (const n of r.value.notes ?? []) notes.push(`suburb_${n}`);
      suburbLanes[key] = r.value.events.length > 0 ? "ok" : "empty";
    } else if (derivedTuples.has(`${norm(city)}|${state}`) &&
        (r.reason?.reason === "parse" ||
         r.reason?.reason === "http_404")) {
      suburbLanes[key] = "empty";
    } else {
      notes.push(`suburb_${r.reason?.reason ?? "failed"}`);
      // jamBaseBrowse wraps a page timeout as down("upstream_timeout")
      // (pageOrNull loses the SourceError kind); both signals are the
      // same timeout fact, so both read "timeout" here. Lane status
      // semantics are unchanged.
      suburbLanes[key] =
        r.reason?.kind === "timeout" || r.reason?.reason === "upstream_timeout"
          ? "timeout" : "failed";
    }
  });
  return { events, notes, suburbLanes };
}

async function fetchJamBase(ctx) {
  const { place } = ctx;
  if (!place.state) return { events: [], reason: "state_required" };
  const notes = [];
  let browse = null, browseErr = null, fest = null, festErr = null;
  const runFinder = async (coords) => {
    if (!coords) { festErr = down("no_coordinates"); return; }
    try { fest = await jamBaseFestivals(place, coords, ctx); }
    catch (err) { festErr = err; }
  };
  if (ctx.center) {
    const [b] = await Promise.allSettled([
      jamBaseBrowse(place, 2, ctx), runFinder(ctx.center)]);
    if (b.status === "fulfilled") browse = b.value; else browseErr = b.reason;
  } else {
    try { browse = await jamBaseBrowse(place, 2, ctx); }
    catch (err) { browseErr = err; }
    await runFinder(browse?.finderCoords ?? null);
  }
  const suburbs = await jamBaseSuburbs(place, ctx);
  notes.push(...(browse?.notes ?? []), ...suburbs.notes);
  if (browseErr) notes.push(`browse_${browseErr.reason ?? "failed"}`);
  if (festErr) notes.push(`festival_lane_${festErr.reason ?? "failed"}`);
  const events = [...(browse?.events ?? []), ...(fest?.events ?? []), ...suburbs.events];
  if (!browse && !fest && events.length === 0) {
    const err = browseErr ?? festErr ?? down("unavailable");
    // Fan-out evidence survives a dead lane (persource §4.2): the
    // thrown error carries suburbLanes to the envelope builder.
    // Status semantics do not change (still down/timeout, no merge).
    // Sub-lane notes ride along too (zz-breaker-hosts-fix.md): when
    // the breaker is open every sub-lane fails, so dropping notes
    // here would make browse_/festival_lane_/suburb_circuit_open
    // grammar unobservable exactly when it matters.
    if (err && typeof err === "object") {
      if (suburbs.suburbLanes) err.suburbLanes = suburbs.suburbLanes;
      err.notes = notes;
    }
    throw err;
  }
  return {
    events, notes, degraded: notes.length > 0,
    ...(suburbs.suburbLanes ? { suburbLanes: suburbs.suburbLanes } : {}),
  };
}

// -------------------------------------------------------------------- Dice
// SSR browse (gig + DJ only), nearest Dice city by coords within 50mi
// (Phoenix -> Tempe; events keep true venue city). No city in range is a
// genuine empty; a dead boot page is down, not empty.

let diceCitiesCache = null; // {at, cities} isolate-lifetime, 7d TTL
const DICE_ID_RE = /^[0-9a-f]{24}$/; // city ids and event ids (F3)
const dicePageProps = (html) =>
  extractJsonAfter(html, 'id="__NEXT_DATA__"')?.props?.pageProps ?? null;
function diceCitiesFrom(pp) {
  try {
    const raw = pp?.initialState;
    const state = typeof raw === "string" ? JSON.parse(raw) : raw;
    const cities = [];
    for (const c of state?.browse?.cities ?? []) {
      const lat = Number(c.location?.lat), lng = Number(c.location?.lng);
      if (c.country_code !== "US" || typeof c.id !== "string" ||
          !DICE_ID_RE.test(c.id) || typeof c.perm_name !== "string" ||
          !Number.isFinite(lat) || lat === 0 || !Number.isFinite(lng) || lng === 0) continue;
      cities.push({ id: c.id, name: str(c.name) ?? c.perm_name, permName: c.perm_name, lat, lng });
    }
    return cities;
  } catch { return []; }
}

// One Dice record -> candidate event, or null if filtered. Pure: no
// dedupe state, so a filtered copy can neither claim an id nor donate
// geo/image to the copy that wins it (filter-first, D4).
function diceCandidate(rec, city, place, today) {
  const id = str(rec.id), name = str(rec.name);
  // F3: format-validate before dedupe/interpolation. Invalid ids
  // (traversal, uppercase, wrong length, numeric) drop the record —
  // never encodeURIComponent-salvaged into a dead polluting link.
  if (!id || !DICE_ID_RE.test(id) || !name) return null;
  if (rec.status !== "on-sale" && rec.status !== "sold-out") return null;
  if (rec.acquisition_type && rec.acquisition_type !== "purchase") return null;
  if (/^(postponed|cancelled|canceled)\b/i.test(name)) return null;
  if (DICE_JUNK_RE.test(name) || NON_CONCERT_RE.test(name)) return null;
  const startDt = parseDateTime(rec.dates?.event_start_date);
  if (!startDt || startDt.date < today) return null;
  const endDt = parseDateTime(rec.dates?.event_end_date);
  const v = (Array.isArray(rec.venues) ? rec.venues[0] : null) ?? {};
  const venueName = str(v.name);
  const space = str(v.space_name);
  // Unknown venue is null; space never suffixes a sentinel (§4.1).
  const venue = venueName && space ? `${venueName} (${space})` : venueName;
  // v.city.name only; browse/search city never substitutes (§5.2).
  const { city: cityName, citySource } = cityWithSource(str(v.city?.name));
  const addr = str(v.address) ?? "";
  const addrState = (addr.match(/\b([A-Z]{2})\b\s*\d{5}/) ?? addr.match(/,\s*([A-Z]{2})\b/))?.[1] ?? null;
  const { state: diceState, stateSource } = stateWithSource(addrState);
  const priceRec = rec.price ?? {};
  const cents = typeof priceRec.amount === "number" && typeof priceRec.amount_from === "number"
    ? Math.min(priceRec.amount, priceRec.amount_from)
    : typeof priceRec.amount === "number" ? priceRec.amount
    : typeof priceRec.amount_from === "number" ? priceRec.amount_from : null;
  // $0 on Dice is unverified — unknown, not free.
  const price = priceRec.currency === "USD" && cents !== null && cents > 0
    ? Math.round(cents) / 100 : null;
  const url = eventUrl(`https://dice.fm/event/${id}`, "dice");
  if (!url) return null; // unreachable post-F3; belt-and-braces
  let artist = name
    .replace(/^(rescheduled|postponed|cancelled|canceled)\s*[-–—:]\s*/i, "")
    .replace(venueName ? new RegExp(`\\s+(@|at)\\s+${venueName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i") : /$^/, "")
    .trim();
  artist = cleanArtist(artistFromEventName(artist)) || name;
  const endDate = rec.dates?.is_multi_days_event === true
    ? sanitizedEndDate(startDt.date, endDt) : null;
  const vLat = Number(v.city?.location?.lat), vLng = Number(v.city?.location?.lng);
  return baseEvent({
    id: `dice:${id}`, name, artist, venue, city: cityName,
    state: diceState, citySource, stateSource,
    date: startDt.date, time: startDt.time, endDate, url, source: "Dice",
    artists: [artist],
    // Dice has no venue coords: v.city.location is the city
    // centroid (§3.3). It lives in centroidLat/Lng only — lat/lng
    // stay null, so maps/distance can never claim it. Membership
    // may use it for radius inclusion, never a distance claim.
    ...(validCoordPair(vLat, vLng)
      ? { centroidLat: vLat, centroidLng: vLng }
      : { centroidLat: null, centroidLng: null }),
    image: usableImage(str(rec.images?.square), "dice"),
    ...festivalFields({ name, url, date: startDt.date, endDate, lineupSize: 1, venue }),
    price, priceSource: price !== null ? "Dice" : null,
    priceUrl: price !== null ? url : null,
    soldOut: rec.status === "sold-out",
    soldOutSource: rec.status === "sold-out" ? "Dice" : null,
    priceFrom: typeof priceRec.amount_from === "number",
  });
}
// First kept candidate in declared order wins every field; a later kept
// duplicate may donate only a complete coordinate pair (atomically,
// never a splice) and a null-image fill. Incumbent mutated in place.
function mergeDiceCandidate(byId, candidate) {
  const prev = byId.get(candidate.id);
  if (prev) { backfillGeoPair(prev, candidate); backfillImage(prev, candidate); backfillAgeRestriction(prev, candidate); backfillDoorNote(prev, candidate); }
  else byId.set(candidate.id, candidate);
}

async function fetchDice(ctx) {
  const { place, fetchImpl } = ctx;
  const center = ctx.center ?? (await resolveCenter(place, fetchImpl));
  if (!center) throw down("no_coordinates");
  let cities = diceCitiesCache && Date.now() - diceCitiesCache.at < 7 * 86400_000
    ? diceCitiesCache.cities : null;
  if (!cities?.length) {
    const boot = await pageOrNull(
      "https://dice.fm/browse/austin-5e3c24db136e51081e406ed3/music/gig",
      { fetchImpl, timeoutMs: 5000, cacheTtl: 86400 });
    if (boot.status !== 200) throw boot.error ?? down(httpReason(boot.status));
    cities = diceCitiesFrom(dicePageProps(boot.text));
    if (!cities.length) throw down("parse");
    diceCitiesCache = { at: Date.now(), cities };
  }
  const ranked = cities
    .map((c) => ({ c, mi: haversineMiles(center.lat, center.lng, c.lat, c.lng) }))
    .sort((a, b) => a.mi - b.mi);
  const nearest = ranked[0];
  // No Dice city in range: the lane is inapplicable, not truncated
  // (search-bounds §5.2 D4: false / null / 0).
  if (!nearest || nearest.mi > 50)
    return { events: [], reason: "no_dice_city", diceBounds: aggregateDiceBounds([]) };
  const targets = [nearest.c];
  if (ranked[1] && ranked[1].mi <= 15) targets.push(ranked[1].c);
  const today = todayStr(place.state, ctx.now);
  // Collect-then-process: fetches run in parallel, but classification,
  // cache refresh, candidate building and merging happen in one
  // synchronous pass in declared order (nearest gig/dj, second gig/dj),
  // so winner/notes/cache/all-fail reason never depend on download
  // completion order. No await in the processing loop. Page bodies
  // (2-4, each <=2MB truncated) are held until all settle: bounded.
  const jobs = targets.flatMap((city) => ["gig", "dj"].map((cat) => ({
    city,
    url: `https://dice.fm/browse/${encodeURIComponent(city.permName.toLowerCase())}-${city.id}/music/${cat}`,
  })));
  const outcomes = await Promise.all(jobs.map(async (job) => ({
    ...job, ...(await pageOrNull(job.url, { fetchImpl, timeoutMs: 5000 })),
  })));
  const byId = new Map(), notes = [];
  let pagesOk = 0;
  // Dice disclosure (search-bounds §5.2): read pp.nextCursor presence
  // per chain — non-empty string = more exists (unfollowed: no
  // verified pagination transport, §5.1 gate), null = chain complete,
  // absent/non-string = unknown, never completeness. The cursor value
  // itself is opaque: never logged, never returned to the client.
  // Horizon = max candidate date the lane produced after ingest
  // filters, before dedupe/radius/date-window/q filtering.
  const chains = [];
  for (const { city, status, text, error } of outcomes) {
    if (status !== 200) {
      notes.push(error?.reason ?? httpReason(status));
      chains.push({ cursor: "failed", horizon: null, pagesFetched: 0 });
      continue;
    }
    const pp = dicePageProps(text);
    if (pp?.city?.id !== city.id) {
      notes.push("wrong_city_redirect");
      chains.push({ cursor: "failed", horizon: null, pagesFetched: 0 });
      continue;
    }
    pagesOk++;
    const fresh = diceCitiesFrom(pp);
    if (fresh.length) diceCitiesCache = { at: Date.now(), cities: fresh };
    let horizon = null;
    for (const rec of Array.isArray(pp.events) ? pp.events : []) {
      const candidate = diceCandidate(rec, city, place, today);
      if (candidate) {
        if (!horizon || candidate.date > horizon) horizon = candidate.date;
        mergeDiceCandidate(byId, candidate);
      }
    }
    chains.push({
      cursor: typeof pp.nextCursor === "string" && pp.nextCursor !== ""
        ? "more"
        : pp.nextCursor === null ? "complete" : "unknown",
      horizon,
      pagesFetched: 1,
    });
  }
  // All chains failed: current semantics, no bounds claimed (D8).
  if (pagesOk === 0) throw down(notes[0] ?? "unavailable");
  const events = [...byId.values()].sort((a, b) => a.date.localeCompare(b.date));
  return {
    events, notes, degraded: notes.length > 0,
    diceBounds: aggregateDiceBounds(chains),
  };
}


// ---------------------------------------------------------------- TicketWeb
// Dynamic city search (2026-12-15, replaces the IP-blocked Ticketmaster
// lane; SeatGeek/Bandsintown are key-gated). GET /search?q=<City> returns
// a JSON-LD array of schema.org Events. Query is the searched city only
// (adding state shrinks results); rows are state-filtered from the
// listing's own "City, ST" address. No price in offers — stays null.
async function fetchTicketWeb(ctx) {
  const { place, fetchImpl } = ctx;
  const today = todayStr(place.state, ctx.now);
  // Trip dates: the undated search only reaches ~3 days out, but
  // ?date=YYYY-MM-DD returns that exact day months ahead (verified
  // live 2026-12-15). Fetch per day, capped at 7 days; wider ranges
  // still get their first week here and full coverage from deeper
  // lanes, with the truncation named in notes.
  const notes = [];
  let urls = [`https://www.ticketweb.com/search?q=${encodeURIComponent(place.city)}`];
  if (ctx.start && ctx.start >= today) {
    const days = [];
    const last = ctx.end && ctx.end >= ctx.start ? ctx.end : ctx.start;
    for (let d = ctx.start; d <= last && days.length < 7;) {
      days.push(d);
      const next = new Date(`${d}T12:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      d = next.toISOString().slice(0, 10);
    }
    if (days[days.length - 1] < last) notes.push("date_window_partial");
    urls = days.map((d) =>
      `https://www.ticketweb.com/search?q=${encodeURIComponent(place.city)}&date=${d}`);
  }
  const pages = await Promise.all(urls.map((u) =>
    pageOrNull(u, { fetchImpl, timeoutMs: 5000 })));
  const raw = [];
  let pagesOk = 0, anyTruncated = false;
  for (const { status, text, truncated, error } of pages) {
    if (status !== 200) { notes.push(error?.reason ?? httpReason(status)); continue; }
    pagesOk++;
    anyTruncated ||= truncated;
    raw.push(...ldJsonEvents(text));
  }
  if (pagesOk === 0) throw down(notes[0] ?? "unavailable");
  // Undated empty = challenge/changed page. Dated empty is a genuine
  // no-shows-that-day answer.
  if (raw.length === 0 && !ctx.start)
    throw down(anyTruncated ? "oversized" : "parse");
  const events = [];
  for (const e of raw) {
    const name = str(e.name), url = eventUrl(str(e.url), "ticketweb");
    if (!name || !url || NON_CONCERT_RE.test(name)) continue;
    const venue = str(e.location?.name);
    if (isSportsFixture(name, venue)) continue;
    // Address is "City, ST" (sometimes a fuller string): take last
    // comma segment as region, first as locality.
    const addr = str(typeof e.location?.address === "string" ? e.location.address : null);
    const parts = addr ? addr.split(",").map((x) => x.trim()).filter(Boolean) : [];
    const { state, stateSource } = stateWithSource(parts.length > 1 ? parts[parts.length - 1] : null);
    const { city, citySource } = cityWithSource(parts.length > 1 ? parts[0] : null);
    // River fix (2026-12-22): no state-equality pre-filter. Far
    // junk rows (a Cincinnati query also returns SF/Chicago) are
    // rejected by measured 50mi membership via centroid backfill,
    // not by name/state matching; cross-river Newport KY rows keep.
    if (!city && !state) continue;
    const startDt = parseDateTime(e.startDate);
    if (!startDt || startDt.date < today) continue;
    const endDate = sanitizedEndDate(startDt.date, parseDateTime(e.endDate));
    const performers = performersFrom(e, name, venue, false);
    const fest = festivalFields({
      name, url, date: startDt.date, endDate,
      lineupSize: Math.max(performers.length, 1), venue,
    });
    // Headliner identity: performer[0] is often the opener (event
    // "BRYAN ANDREWS" credited "Lou Ridley"). Prefer a performer
    // matching the title; else a short title is the billed act.
    const titleArtist = artistFromEventName(name);
    const titleMatch = performers.find((x) =>
      norm(x) === norm(name) || (titleArtist && norm(x) === norm(titleArtist)));
    const artist = fest.isFestival ? name
      : titleMatch ?? (titleArtist && name.trim().split(/\s+/).length <= 4
          ? titleArtist : performers[0] ?? titleArtist);
    if (!artist) continue;
    const avail = str(Array.isArray(e.offers) ? e.offers[0]?.availability : e.offers?.availability);
    // Layer 1: TicketWeb JSON-LD carries no description today (verified
    // live 2026-12-29); parse it if upstream ever adds one.
    const ageRestriction = parseAgeRestriction(e.description);
    const doorNote = parseDoorNote(e.description);
    events.push(baseEvent({
      id: `tw:${norm(artist)}|${startDt.date}|${norm(venue)}|${startDt.time ?? ""}|${norm(city)}|${state ?? ""}`,
      name, artist, venue, city, state, citySource, stateSource,
      date: startDt.date, time: startDt.time, endDate,
      url, source: "TicketWeb",
      ageRestriction,
      ageRestrictionSource: ageRestriction ? "TicketWeb" : null,
      doorNote,
      doorNoteSource: doorNote ? "TicketWeb" : null,
      ...lineupFor(fest.isFestival ? "" : artist, performers, "TicketWeb"),
      image: usableImage(str(typeof e.image === "string" ? e.image.replace("ticketweb.com//", "ticketweb.com/") : null), "ticketweb"),
      soldOut: avail ? /soldout/i.test(avail) : null,
      soldOutSource: avail ? "TicketWeb" : null,
      ...fest,
    }));
  }
  // Per-day pages can repeat a multi-day listing; collapse by id.
  const seen = new Set();
  const deduped = events.filter((e) => !seen.has(e.id) && seen.add(e.id));
  return { events: deduped, notes, degraded: notes.length > 0 };
}


// ------------------------------------------------------- Venue calendars
// Curated DIY venue calendars (lib/venue-calendars.js): structured
// feeds only, robots-respecting, per-venue kill switches. This lane
// is what surfaces door-cover local bills the listing lanes miss.
// Metro membership is registry-driven (venue metroCities); a caller
// center still applies the 50mi club radius in the membership pass
// via registry coordinates. No registry venue for this metro is an
// honest empty (not-covered scope), never down.
async function fetchVenueCalendars(ctx) {
  const curated = venuesForPlace(ctx.place, ctx.env ?? {});
  // Auto-discovered venues (lib/venue-discovery.js): on-mode +
  // canary cities only; audit/off merge nothing and never touch
  // the store, so the lane is byte-identical until the explicit
  // on flip. Any discovery error = curated behavior exactly.
  const discovered = await discoveredVenuesForPlace({
    store: storeFromEnv(ctx.env ?? {}), env: ctx.env ?? {},
    place: ctx.place, fetchImpl: ctx.fetchImpl,
  }).catch(() => []);
  const curatedKeys = new Set(curated.flatMap((v) => [
    v.slug, `${norm(v.name)}|${norm(v.city)}|${v.state}`,
  ]));
  const venues = [...curated, ...discovered.filter((v) =>
    !curatedKeys.has(v.slug) &&
    !curatedKeys.has(`${norm(v.name)}|${norm(v.city)}|${v.state}`))];
  // Human-approved venue submissions publish through this lane
  // with a verified-venue badge (lib/venue-verify.js). Pending or
  // rejected submissions never reach here.
  const approved = await approvedShowsForPlace(
    storeFromEnv(ctx.env ?? {}), ctx.place, ctx.env ?? {}, ctx.fetchImpl)
    .catch(() => []);
  const approvedEvents = approved.map((s) => baseEvent({
    id: `vs:${s.id}`,
    name: s.artist, artist: s.artist, venue: s.venue,
    city: s.city, state: s.state,
    citySource: "asserted", stateSource: "asserted",
    date: s.date, time: s.time ?? null,
    url: s.link ?? s.officialSite ?? "https://encoreroo.com/submit",
    source: "Venue calendars", ticketSource: "Venue calendars",
    verifiedVenue: true,
    verificationTier: s.verification?.tier ?? null,
  }));
  if (!venues.length)
    return approvedEvents.length
      ? { events: approvedEvents, notes: ["approved_submissions"] }
      : { events: [], reason: "no_venue_calendar" };
  const events = [], notes = [];
  let okVenues = 0;
  // Bounded concurrency: only this metro's venues, 6 at a time,
  // each feed edge-cached; one venue failing degrades, never sinks.
  const queue = [...venues];
  const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
  while (queue.length) {
    const venue = queue.shift();
    let rows;
    try {
      // Discovered feeds fetch through the hardened manual-
      // redirect path; curated rows keep the existing fetch.
      ({ rows } = venue.discovered
        ? await fetchDiscoveredCalendar(venue, { fetchImpl: ctx.fetchImpl })
        : await fetchVenueCalendar(venue, { fetchImpl: ctx.fetchImpl }));
      okVenues++;
    } catch (err) {
      notes.push(`venue_${venue.slug}_${err?.reason ?? "down"}`);
      continue;
    }
    for (const row of rows) {
      const url = eventUrl(row.url, "venue") ??
        parseHttpsUrl(row.url, [new URL(venue.site ?? row.url).hostname,
          new URL(venue.feed.url).hostname]);
      if (!url) continue;
      const title = str(row.title) ?? "";
      if (!title || NON_CONCERT_RE.test(title)) continue;
      // Local bills list acts slash/comma separated; headliner first.
      const acts = title.split(/\s+(?:\/|\+)\s+|\s*,\s+(?=[A-Z0-9])/)
        .map((a) => cleanArtist(a.replace(/^LOUNGE\s+/i, "")))
        .filter((a) => a && a.length <= 60);
      const artist = acts[0] ?? cleanArtist(title);
      if (!artist) continue;
      events.push(baseEvent({
        id: `vc:${venue.slug}|${row.date}|${norm(artist)}|${row.time ?? ""}`,
        name: title, artist, venue: venue.name,
        city: venue.city, state: venue.state,
        citySource: "asserted", stateSource: "asserted",
        date: row.date, time: row.time ?? null,
        url, source: "Venue calendars", ticketSource: "Venue calendars",
        ...lineupFor(artist, acts.slice(1), "Venue calendars"),
        lat: venue.lat, lng: venue.lng, geoSource: "venue",
        image: usableImage(row.image, "venue") ??
          parseHttpsUrl(row.image, [new URL(venue.site ?? row.url).hostname]),
        // Attribution: listing via the venue's own calendar.
        venueCalendar: venue.slug,
        ...(venue.discovered ? { discoveredVenue: true } : {}),
      }));
    }
  }
  });
  await Promise.all(workers);
  if (!okVenues && !approvedEvents.length)
    throw down(notes[0] ?? "unavailable");
  return { events: [...approvedEvents, ...events], notes,
    degraded: notes.length > 0 };
}

// ------------------------------------------------------------- entry point

const LANES = {
  songkick: fetchSongkick, ticketmaster: fetchTicketmaster,
  eventbrite: fetchEventbrite, stubhub: fetchStubHub,
  jambase: fetchJamBase, dice: fetchDice, ticketweb: fetchTicketWeb,
  venue: fetchVenueCalendars,
};

// City-level center for Dice/finder/radius. Caller coords win; otherwise
// one Nominatim lookup (uncached — geo-privacy step 3). Null = unknown.
async function resolveCenter(place, fetchImpl) {
  try {
    const { place: p } = await geocode(
      place.state ? `${place.city}, ${place.state}` : place.city, { fetchImpl });
    return p && hasGeoPair(p) // any-zero pair is no center, not a sentinel point
      ? { lat: p.lat, lng: p.lng, resolvedState: p.state, resolvedCity: p.city }
      : null;
  } catch { return null; }
}

// getSourceEvents(name, {city, state, start, end, q, lat, lng}, {fetchImpl, now})
// Never throws for upstream failure. Envelope:
// { source, status: ok|empty|down|timeout, events, count, degraded,
//   reason?, notes, laneBounds, suburbLanes? (JamBase only, present iff
//   the suburb fan-out was attempted), radiusApplied, radiusMiles,
//   festivalRadiusMiles, centerBasis, fetchedAt, query }
// Date filter = overlap semantics; q = norm substring on artist/name/bill
// (shim re-filters client-side; per-source q keeps payloads small).
// Radius (club 50mi / festival 50-100mi) applies only when caller supplies
// lat/lng — otherwise metro membership stands and radiusApplied:false says
// so. Coord-less events under an applied radius keep only exact city+state.
export async function getSourceEvents(name, query = {}, { fetchImpl = fetch, now = Date.now(), env = null } = {}) {
  const slug = String(name || "").toLowerCase();
  const label = SOURCES[slug];
  if (!label) throw new TypeError(`unknown source: ${name}`);
  const started = Date.now();
  const place = {
    city: String(query.city || "").trim(),
    state: stateAbbr(query.state) ?? null,
  };
  // Zero test after rounding: a center rounding to a 0 axis is no center.
  const callerPair = query.lat != null && query.lng != null && query.lat !== "" && query.lng !== ""
    ? roundedGeoPair(Number(query.lat), Number(query.lng), 100)
    : { lat: null, lng: null };
  // Out-of-range caller center becomes null (no radius) rather than
  // reaching the membership seam, which throws on programmer error.
  const center = callerPair.lat !== null &&
    Math.abs(callerPair.lat) <= 90 && Math.abs(callerPair.lng) <= 180
    ? callerPair : null;
  const notes = [];
  // Stateless search: resolve state/coords once so state-scoped lanes
  // (JamBase/Eventbrite) and Dice can run instead of silently emptying.
  let resolvedCenter = center;
  if (!place.state && place.city) {
    const c = await resolveCenter(place, fetchImpl);
    if (c) {
      if (c.resolvedState) { place.state = c.resolvedState; notes.push("state_resolved_by_geocode"); }
      resolvedCenter = resolvedCenter ?? { lat: c.lat, lng: c.lng };
    }
  }
  const ctx = {
    place, start: query.start || null, end: query.end || null,
    center: resolvedCenter, fetchImpl, now, env,
  };
  // Membership policy hoisted so the envelope discloses the exact
  // tiers the filter below applies (one source, no duplicated
  // literals). Built after state resolution so the capped-metro
  // festival tier is the measured one.
  const membershipPolicy = buildMembershipPolicy(place);
  const envelope = (status, events, extra = {}) => {
    const mergedNotes = [...notes, ...(extra.notes ?? [])];
    // Invariant: a material note always degrades, whatever the lane
    // flag said (F3/F4 class). Informational notes never degrade on
    // their own: state_resolved_by_geocode, and TM wrong_state_rows
    // (raw sightings diagnostic — usable wrong/unknown drops already
    // set lane degraded), and coordless_dropped:N (observability
    // count; materiality — >5 and >2% of eligible — decided at the
    // mint site, passed via extra.degraded, 2026-12-15).
    // Exact grammar only, so lookalike future notes stay material.
    const materialNote = mergedNotes.some((n) =>
      n !== "state_resolved_by_geocode" &&
      !/^wrong_state_rows:[A-Z]{2}:[1-9]\d*$/.test(n) &&
      !/^coordless_dropped:[1-9]\d*$/.test(n));
    return {
      source: label, status, events, count: events.length,
      degraded: status === "down" || status === "timeout" ||
        Boolean(extra.degraded) || materialNote,
      ...(extra.reason ? { reason: extra.reason } : {}),
      notes: mergedNotes,
      // suburbLanes rides the envelope top-level like laneBounds
      // (persource §4.3), paired with its events through CDN/stale
      // serves. Absent stays absent; never synthesize {}.
      ...(extra.suburbLanes ? { suburbLanes: extra.suburbLanes } : {}),
      // Search bounds (slice 2, §2.3 hosting form): bounds ride in
      // the envelope body so CDN/attempt-record stale serves pair
      // them with exactly these events. Absent extra = all-unknown
      // (down/timeout claims no bounds, D8); null never reads false.
      laneBounds: extra.laneBounds ?? unknownLaneBounds(),
      // Radius disclosure (zz-radius-copy-1735): measured tiers only
      // when a caller center actually ran the filter; otherwise
      // null/none so no mileage claim can render. Internal
      // resolveCenter lane-centering never flips this (center, not
      // resolvedCenter). Query echo still excludes lat/lng.
      radiusApplied: Boolean(center),
      radiusMiles: center ? membershipPolicy.clubRadiusMiles : null,
      festivalRadiusMiles: center
        ? membershipPolicy.festivalRadiusMiles : null,
      centerBasis: center ? "centroid" : "none",
      latencyMs: Date.now() - started,
      fetchedAt: new Date(now).toISOString(),
      query: { city: place.city, state: place.state, start: ctx.start, end: ctx.end, q: effectiveArtistQuery(query.q) || null },
    };
  };
  let lane;
  try {
    lane = await LANES[slug](ctx);
  } catch (err) {
    const kind = err instanceof SourceError ? err.kind : "down";
    const failed = envelope(kind, [], {
      reason: err?.reason ?? "internal",
      // Lane-attached sub-lane notes (JamBase) survive a down lane;
      // strings only, never upstream text.
      ...(Array.isArray(err?.notes)
        ? { notes: err.notes.filter((n) => typeof n === "string") } : {}),
      ...(err?.suburbLanes ? { suburbLanes: err.suburbLanes } : {}),
    });
    // Enum-only lane counters (zz-observability-1755 §3.3): exactly
    // once per lane attempt; envelope query/latency never labelled.
    recordLaneOutcome(slug, failed, { preDedupeCount: 0 });
    return failed;
  }
  // Canonical venue names (alias registry): "Vanburen" and
  // "The Van Buren" are one venue for dedupe and subscriptions.
  for (const e of lane.events)
    if (e.venue) e.venue = canonicalVenueName(e.venue);
  const preDedupeCount = lane.events.length; // §3.3: yield pre-dedupe/cap
  // Songkick white gate: byte-verify suspect avatar URLs (any lane)
  // before dedupe, so a nulled white avatar can never win image
  // preference over a real photo. Rejected/unverifiable => image:null,
  // event kept; no verdict is cached beyond this response.
  await gateEventImages(lane.events, fetchImpl);
  // Dedupe within source: by id (pages/suburbs overlap), then by
  // artist|date|venue|90min-bucket|state (widened key; city deliberately
  // excluded here — suburb pages return the same show under different
  // city labels and those copies must collapse for geo/image backfill,
  // geo-backfill tests 2/3 + composition; city discrimination lives in
  // client dedupeEvents' exact key + compatible(). Cross-state same
  // venue name is another show. Sub-lanes mint different ids for the
  // same show), then source-type festival absorbs its browse duplicate
  // (finder Decadence vs browse Decadence; aftershows stay separate).
  // Post-gate image inheritance via backfillImage (above): a retained
  // record with no image takes the discarded copy's (already verified)
  // image; never the reverse.
  const byId = new Map();
  for (const e of lane.events) {
    const prev = byId.get(e.id);
    if (prev) {
      // Union the discarded copy's bill into the retained copy (1800
      // point 1); geo/image backfill then applies to the new record.
      const merged = unionInto(prev, e);
      backfillGeoPair(merged, e); backfillImage(merged, e); backfillAgeRestriction(merged, e); backfillDoorNote(merged, e);
      byId.set(e.id, merged);
    } else byId.set(e.id, e);
  }
  const byShow = new Map();
  for (const e of byId.values()) {
    const mins = e.time ? Number(e.time.slice(0, 2)) * 60 + Number(e.time.slice(3, 5)) : null;
    const key = `${stripThe(e.artist)}|${e.date}|${norm(e.venue)}|${mins === null ? "notime" : Math.floor(mins / 90)}|${String(e.state ?? "").trim().toUpperCase()}`;
    const prev = byShow.get(key);
    if (!prev) {
      byShow.set(key, e);
    } else {
      // Retention decided first, exactly as before (source-type eviction
      // or image eviction); then one union of loser bill into winner
      // (1800 points 2-4) and store-back.
      const evict =
        (e.festivalBasis === "source-type" && prev.festivalBasis !== "source-type") ||
        (e.image && !prev.image && e.festivalBasis === prev.festivalBasis);
      const winner = evict ? e : prev, loser = evict ? prev : e;
      const merged = unionInto(winner, loser);
      backfillGeoPair(merged, loser); backfillImage(merged, loser); backfillAgeRestriction(merged, loser); backfillDoorNote(merged, loser);
      byShow.set(key, merged);
    }
  }
  let deduped = [...byShow.values()];
  // Festival absorption (1800 point 5): explicit loop; the match
  // predicate reads a pre-loop snapshot of host match-fields so an
  // accumulated bill cannot widen absorption, while the union target is
  // the host's current accumulated record in its slot. First matching
  // host only; synthesized loser artist included; vlog-only patch.
  // (Dice lane-internal by-id above stays exempt: no union call there.)
  const hostIdx = deduped.flatMap((e, i) =>
    e.festivalBasis === "source-type" ? [i] : []);
  if (hostIdx.length) {
    const after = (x) => /afterparty|after party|aftershow|after show/i.test(x.name);
    const snap = new Map(hostIdx.map((i) => {
      const h = deduped[i];
      return [i, { name: h.name, artist: h.artist, venue: h.venue,
        date: h.date, endDate: h.endDate, artists: [...(h.artists ?? [])] }];
    }));
    const absorbed = new Set();
    deduped.forEach((e, i) => {
      if (e.festivalBasis === "source-type") return;
      const hi = hostIdx.find((j) => {
        const h = snap.get(j);
        return after(h) === after(e) &&
          e.date <= (h.endDate ?? h.date) && h.date <= (e.endDate ?? e.date) &&
          (norm(h.name).includes(norm(e.artist)) || norm(e.name).includes(norm(h.artist)) ||
           (norm(e.venue) === norm(h.venue) &&
            h.artists.some((a) => stripThe(a) === stripThe(e.artist))));
      });
      if (hi === undefined) return;
      const merged = unionInto(deduped[hi], e,
        { includeLoserArtist: true, festivalMerge: "vlog-only" });
      backfillGeoPair(merged, e); backfillImage(merged, e); backfillAgeRestriction(merged, e); backfillDoorNote(merged, e);
      deduped[hi] = merged;
      absorbed.add(i);
    });
    deduped = deduped.filter((_, i) => !absorbed.has(i));
  }
  // Artifact past-event rule: multi-day lives through endDate;
  // same-day drops 2h after start; a >=22:00 show survives until
  // 06:00 next morning. Sort by effective date (ongoing multi-day
  // event sorts as today), then time, null time first within a day.
  const wall = wallFromEpoch(now, place.state);
  const nowMin = Number(wall.time.slice(0, 2)) * 60 + Number(wall.time.slice(3, 5));
  const isPast = (e) => {
    if ((e.endDate ?? e.date) < wall.date) {
      if (!e.endDate && e.time && e.time >= "22:00") {
        const yest = new Date(Date.parse(`${wall.date}T12:00:00Z`) - 86400000)
          .toISOString().slice(0, 10);
        if (e.date === yest && nowMin < 360) return false;
      }
      return true;
    }
    if (e.date === wall.date && !e.endDate && e.time) {
      const startMin = Number(e.time.slice(0, 2)) * 60 + Number(e.time.slice(3, 5));
      if (Number.isFinite(startMin) && startMin + 120 < nowMin) return true;
    }
    return false;
  };
  const effSortDate = (e) =>
    e.endDate && e.date < wall.date && wall.date <= e.endDate ? wall.date : e.date;
  let events = deduped.filter((e) => !isPast(e)).sort((a, b) => {
    const da = effSortDate(a), db = effSortDate(b);
    return da === db ? (a.time ?? "").localeCompare(b.time ?? "") : da.localeCompare(db);
  });
  if (ctx.start) events = events.filter((e) => (e.endDate ?? e.date) >= ctx.start);
  if (ctx.end) events = events.filter((e) => e.date <= ctx.end);
  // Shared artist-search matcher (lib/artist-search.js): query-side
  // stylization aliases (churches -> CHVRCHES), search-only. Venue is
  // first-class and ranked below artist matches; filter+rank runs
  // before membership + the 200 cap so venue-only matches beyond the
  // browse cap survive (search-bounds slice 1, §3). Sub-threshold q
  // (<2 normalized chars) is unsearched browse (§4).
  if (effectiveArtistQuery(query.q))
    events = rankArtistMatches(events, query.q);
  // Membership decision pass (lib/membership.js): every event is
  // decided unconditionally, including no-center (metro membership
  // stands). Kept rows get distanceMiles (null when unmeasurable);
  // excluded rows are not mutated. Coord mapping preserves the
  // hasGeoPair gate: a 0-axis/non-finite/partial record is coord-less
  // (city fallback), never Null-Island haversine.
  // Coordless drops under an applied radius are counted into a
  // coordless_dropped:N note (zz-maps-coverage-cost.md rec. 1,
  // mirroring unknown_state_dropped:N): count only — no city, venue,
  // artist, or caller coords — so the coverage cost is observable
  // before caller coords are wired into the UI path. The count is
  // rows reaching membership (post-dedupe/date/q), not raw upstream
  // sightings. Material note: usable rows were dropped, so the lane
  // degrades (envelope invariant + shim fail-honest default agree).
  // Out-of-radius measured drops are not counted: known-far is
  // intended radius filtering, not unverifiable-location loss.
  // Artifact centroid backfill: coord-less rows inherit the centroid
  // of coorded rows from the same city|state in this payload, else a
  // geocoded city centroid (max 8 distinct cities), so suburb rows
  // from coord-less lanes (StubHub/TicketWeb) are radius-measured
  // instead of dropped for lacking coords. Centroid inclusion never
  // claims a venue distance (membership pass below).
  if (center) {
    const centroids = new Map();
    for (const e of events) {
      if (hasGeoPair(e) && e.geoSource !== "city-centroid" && e.city && e.state) {
        const k = membershipKey(e.city, e.state);
        if (!centroids.has(k)) centroids.set(k, { lat: e.lat, lng: e.lng });
      } else if (hasCentroidPair(e) && e.city && e.state) {
        const k = membershipKey(e.city, e.state);
        if (!centroids.has(k)) centroids.set(k, { lat: e.centroidLat, lng: e.centroidLng });
      }
    }
    const need = new Map();
    for (const e of events) {
      if (!hasGeoPair(e) && !hasCentroidPair(e) && e.city && e.state) {
        const k = membershipKey(e.city, e.state);
        if (centroids.has(k)) { e.centroidLat = centroids.get(k).lat; e.centroidLng = centroids.get(k).lng; }
        else if (!need.has(k)) need.set(k, e);
      }
    }
    const toGeocode = [...need.entries()].slice(0, 8);
    await Promise.all(toGeocode.map(async ([k, e]) => {
      try {
        const hit = await geocode(`${e.city}, ${e.state}`, { fetchImpl });
        const place0 = hit?.place ?? (Array.isArray(hit) ? hit[0] : hit);
        if (place0 && Number.isFinite(place0.lat) && Number.isFinite(place0.lng))
          centroids.set(k, { lat: place0.lat, lng: place0.lng });
      } catch { /* degrade: row stays coord-less, keep-set decides */ }
    }));
    for (const e of events) {
      if (!hasGeoPair(e) && !hasCentroidPair(e) && e.city && e.state) {
        const c = centroids.get(membershipKey(e.city, e.state));
        if (c) { e.centroidLat = c.lat; e.centroidLng = c.lng; }
      }
    }
  }
  let coordlessDropped = 0;
  events = events.filter((e) => {
    const venueGeo = hasGeoPair(e) && e.geoSource !== "city-centroid";
    const centroidGeo = !venueGeo && hasCentroidPair(e);
    const decision = decideMembership({
      center,
      event: {
        lat: venueGeo ? e.lat : centroidGeo ? e.centroidLat : null,
        lng: venueGeo ? e.lng : centroidGeo ? e.centroidLng : null,
        city: e.city ?? "", state: e.state ?? null,
        isFestival: e.isFestival === true,
      },
      policy: membershipPolicy,
    });
    // Dice coordless: the lane only reads the nearest Dice city
    // (<=50mi, page city id verified), so a record with no venue
    // city centroid is already area-scoped by construction.
    // Dropping it for lacking coords loses real local shows;
    // keep it with distanceMiles null (no distance claim).
    if (slug === "dice" && !venueGeo && !centroidGeo) {
      e.distanceMiles = null;
      return true;
    }
    // Distance claim only from venue coords; centroid inclusion is
    // radius membership, not "≈N mi to the venue" (§3.3).
    if (decision.include)
      e.distanceMiles = venueGeo ? decision.distanceMiles : null;
    else if (decision.reason === "coordless-drop") coordlessDropped++;
    return decision.include;
  });
  // Cap like the aggregate: first 320 + up to 80 further festivals
  // (400 total, raised from 200 on 2026-12-15 — JamBase Phoenix
  // legitimately exceeds 200 and the cap banner fired on healthy
  // data), so a dense browse slice can never push far-out festivals
  // off the payload. capped_200 note string kept for consumer compat.
  // Pool bounds (search-bounds §2.2 hosting form) are computed at this
  // slice site, before slicing: eligible = deduped/date/q/membership
  // rows; exactly 400 eligible is not truncated. poolThroughDate is
  // the effDate of the cap-boundary row (320th, browse order is
  // chronological) when capped, else the last retained row's effDate;
  // in q mode pool order is match-tier rank, not chronological, so a
  // capped lane claims no through-date rather than a meaningless one.
  const poolEligibleCount = events.length;
  // Producer-side single source: `capped` alone drives every
  // projection below (reason, capped_200 note, laneBounds.poolTruncated,
  // degraded). Consumers resolve them through lanePoolTruncated
  // (lib/search-bounds.js); do not add a second truncation signal here
  // without teaching that resolver.
  const capped = events.length > 400;
  const effDate = (e) => {
    if (!e) return null;
    const today = todayStr(place.state, now);
    return e.endDate && e.date < today && today < e.endDate ? today : e.date;
  };
  const poolThroughDate = capped
    ? (effectiveArtistQuery(query.q) ? null : effDate(events[319]))
    : events.length
      ? effDate(events.reduce((m, e) => (e.date > m.date ? e : m), events[0]))
      : null;
  if (capped)
    events = [...events.slice(0, 320),
      ...events.slice(320).filter((e) => e.isFestival).slice(0, 80)];
  const result = envelope(events.length ? "ok" : "empty", events, {
    reason: lane.reason ?? (capped ? "capped" : undefined),
    notes: [...(lane.notes ?? []),
      ...(coordlessDropped ? [`coordless_dropped:${coordlessDropped}`] : []),
      ...(capped ? ["capped_200"] : [])],
    // Coordless drops degrade only when material (>5 and >2% of
    // eligible): one coordless row must not banner the lane
    // ("incomplete listings", 2026-12-15). Note kept regardless.
    degraded: Boolean(lane.degraded) || capped ||
      (coordlessDropped > 5 && coordlessDropped > poolEligibleCount * 0.02),
    ...(lane.suburbLanes ? { suburbLanes: lane.suburbLanes } : {}),
    laneBounds: {
      poolEligibleCount,
      poolDroppedCount: poolEligibleCount - events.length,
      poolTruncated: capped,
      poolThroughDate,
      // Dice fields only from the Dice lane; other lanes claim none.
      diceTruncated: lane.diceBounds?.diceTruncated ?? null,
      diceHorizon: lane.diceBounds?.diceHorizon ?? null,
      dicePagesFetched: lane.diceBounds?.dicePagesFetched ?? null,
    },
  });
  recordLaneOutcome(slug, result, { preDedupeCount });
  return result;
}

// ------------------------------------------------------------------ Lineup
// GET /api/lineup backfill (zz-api-lineup-spec-1715.md): fetch one
// event's own listing page and extract its structured bill. This is the
// one endpoint that fetches a caller-supplied URL, so the SSRF
// allowlist below is the security boundary: exact hosts only, https
// only, no credentials/port, source<->host binding, query/fragment
// stripped, manual redirects re-validated in-family (max 3 hops).
// Failure honesty mirrors /api/source/*: down/timeout is never `empty`
// (only a fetched, parsed page genuinely listing <2 performers is),
// and the route maps down/timeout to 502 no-store so an outage is
// never CDN-cached as a headliner-only bill. No upstream cf cache:
// the CDN response cache is the single layer. Nothing synthesized:
// artists are page performers only, billing order preserved.

const LINEUP_HOSTS = {
  "songkick.com": "Songkick", "www.songkick.com": "Songkick",
  "jambase.com": "JamBase", "www.jambase.com": "JamBase",
  "ticketmaster.com": "Ticketmaster", "www.ticketmaster.com": "Ticketmaster",
  "dice.fm": "Dice", "www.dice.fm": "Dice",
};
// Breaker keys normalized to the lane hosts (BREAKER_HOSTS) so lineup
// and lane share one breaker per family in both directions, whichever
// family host (apex/www) was requested. All four lineup families now
// have lane breakers (zz-breaker-hosts-fix.md): a walled Songkick/
// JamBase must not be re-hit by lineup detail fetches while its lane
// breaker is open, nor vice versa.
const LINEUP_BREAKER_KEY = {
  Songkick: "www.songkick.com", JamBase: "www.jambase.com",
  Ticketmaster: "www.ticketmaster.com", Dice: "dice.fm",
};
const LINEUP_DEADLINE_MS = 8000;
const LINEUP_HOP_TIMEOUT_MS = 6000; // artifact parity for the single fetch
const LINEUP_MAX_BYTES = 2_500_000; // artifact parity; lanes use 2 MB
const LINEUP_MAX_REDIRECTS = 3;
const CHALLENGE_RE = /client challenge|captcha|are you a robot/i;

// Pure validator on the parsed URL object, never string matching on
// raw input. Returns { url: canonical URL, family } or null (caller
// maps to `unsupported`; no allowlist detail leaks in the response).
// The fetcher only ever receives the parser-normalized href, which
// kills backslash/tab/newline parser differentials: whatever the
// parser made of the input is exactly what is fetched, and its
// hostname already passed the exact-match check.
function validateLineupUrl(rawUrl, source) {
  let url;
  try { url = new URL(rawUrl); } catch { return null; }
  if (url.protocol !== "https:") return null;
  const family = LINEUP_HOSTS[url.hostname.toLowerCase()];
  if (!family || family !== source) return null; // exact host + binding
  if (url.username || url.password || url.port) return null;
  url.search = ""; // events are identified by path; query is bait
  url.hash = "";
  return { url, family };
}

const cancelBody = (res) => {
  try { res?.body?.cancel?.()?.catch?.(() => {}); } catch { /* best-effort */ }
};
// Closed coarse reason set (spec §4.2) — never upstream text or URLs.
const lineupHttpReason = (status) =>
  status === 403 ? "http_403" : status === 429 ? "http_429"
  : status >= 500 ? "http_5xx" : "http_other";

// Manual-redirect page fetch. Deliberately NOT fetchText: that is
// same-host-only (this lane re-validates in-family, www<->apex) and
// sets cf.cacheEverything (a cached challenge
// page upstream would keep returning down behind a no-store response).
// Here: fixed headers only (nothing client-supplied to forward), no
// `cf` key at all, every hop re-validated in-family, 8 s overall
// deadline with per-hop min(6 s, remaining), no retries.
// Returns { text, truncated } for a final 200; throws SourceError.
async function fetchLineupPage(start, family, { fetchImpl, nowFn, deadlineAt }) {
  const breakerKey = LINEUP_BREAKER_KEY[family];
  if (breakerKey && nowFn() < (circuitBreaker.get(breakerKey) ?? 0))
    throw down("circuit_open");
  let current = start;
  const visited = new Set([current.href]);
  for (let hops = 0; ; hops++) {
    const remaining = deadlineAt - nowFn();
    if (remaining <= 0) throw new SourceError("timeout", "upstream_timeout");
    let res;
    try {
      res = await fetchImpl(current.href, {
        headers: {
          "user-agent": UA,
          "accept-language": "en-US,en;q=0.9",
          accept: "text/html,application/xhtml+xml",
        },
        redirect: "manual",
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout
          ? AbortSignal.timeout(Math.min(LINEUP_HOP_TIMEOUT_MS, remaining)) : undefined,
      });
    } catch (err) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError")
        throw new SourceError("timeout", "upstream_timeout");
      throw down("http_other"); // connect failure, closed reason set
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers?.get?.("location");
      cancelBody(res);
      if (!location || hops >= LINEUP_MAX_REDIRECTS) throw down("redirect_blocked");
      let next;
      try { next = new URL(location, current); } catch { throw down("redirect_blocked"); }
      // Re-validate rules 1-3 and stay in the same host family
      // (www<->apex fine; cross-family blocked even though allowlisted).
      const checked = validateLineupUrl(next.href, family);
      if (!checked || visited.has(checked.url.href)) throw down("redirect_blocked");
      visited.add(checked.url.href);
      current = checked.url;
      continue;
    }
    if (res.status !== 200) {
      if (breakerKey && (res.status === 403 || res.status === 429))
        circuitBreaker.set(breakerKey, breakerUntil(res, nowFn()));
      cancelBody(res);
      throw down(lineupHttpReason(res.status));
    }
    const contentType = res.headers?.get?.("content-type") ?? "";
    if (!/^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(contentType)) {
      cancelBody(res);
      throw down("parse"); // body not sniffed further
    }
    // Stream with cancel at the cap (same reader semantics as fetchText).
    let text = "", truncated = false;
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > LINEUP_MAX_BYTES) { truncated = true; await reader.cancel().catch(() => {}); break; }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } else {
      text = await res.text();
      if (text.length > LINEUP_MAX_BYTES) { truncated = true; text = text.slice(0, LINEUP_MAX_BYTES); }
    }
    return { text, truncated };
  }
}

// Dice extraction: initialState.event.lineup, type:"artist" only,
// name/venue self-matches dropped, stripThe dedupe, billing order
// preserved (is_headliner ignored — artifact parity). Free-text
// overflow (summary_lineup.total_free_texts > 0) means structured
// artists are known-incomplete -> partial with uncounted total.
// Returns null when no parseable lineup array exists (down/parse).
function diceLineupArtists(html, name, venue) {
  const pp = dicePageProps(html);
  let state = pp?.initialState;
  if (typeof state === "string") {
    try { state = JSON.parse(state); } catch { return null; }
  }
  const lineup = state?.event?.lineup;
  if (!Array.isArray(lineup)) return null;
  const seen = new Set(), artists = [];
  for (const item of lineup) {
    if (item?.type !== "artist") continue;
    const raw = str(item.name);
    if (!raw) continue;
    const artist = cleanArtist(raw);
    if (!artist || norm(artist) === norm(name)) continue;
    if (venue && norm(artist) === norm(venue)) continue;
    const key = stripThe(artist);
    if (seen.has(key)) continue;
    seen.add(key); artists.push(artist);
  }
  const freeTexts = Number(state?.event?.event?.summary_lineup?.total_free_texts);
  return { artists, overflow: Number.isFinite(freeTexts) && freeTexts > 0 };
}

// getEventLineup({url, source, name, venue, isFestival}, {fetchImpl, now})
// Never throws for upstream/unsupported outcomes; the route maps
// status to HTTP/cache. Body (one shape, every outcome):
// { artists (<=120, billing order), lineupStatus, lineupSources
//   (host-derived), lineupCount (pre-cap total or null), status
//   ok|empty|unsupported|down|timeout, degraded, reason, fetchedAt }.
// `now` is injectable (function or ms) so deadline tests use a fake
// clock instead of sleeping.
export async function getEventLineup(
  { url, source, name = "", venue = "", isFestival = false } = {},
  { fetchImpl = fetch, now = Date.now } = {},
) {
  const nowFn = typeof now === "function" ? now : () => now;
  const body = (status, over = {}) => ({
    artists: [], lineupStatus: "headliner-only", lineupSources: [],
    lineupCount: null, status,
    degraded: status === "down" || status === "timeout",
    reason: null,
    fetchedAt: status === "unsupported" ? null : new Date(nowFn()).toISOString(),
    ...over,
  });
  const checked = validateLineupUrl(url, source);
  if (!checked) return body("unsupported", { reason: "unsupported_source" });
  const { family } = checked;
  let page;
  try {
    page = await fetchLineupPage(checked.url, family, {
      fetchImpl, nowFn, deadlineAt: nowFn() + LINEUP_DEADLINE_MS,
    });
  } catch (err) {
    const kind = err instanceof SourceError ? err.kind : "down";
    return body(kind, { reason: err?.reason ?? "http_other" });
  }
  const { text, truncated } = page;
  let artists, overflow = false;
  if (family === "Dice") {
    const dice = diceLineupArtists(text, name, venue);
    if (!dice) return body("down", { reason: CHALLENGE_RE.test(text) ? "challenge" : "parse" });
    ({ artists, overflow } = dice);
  } else {
    const events = ldJsonEvents(text);
    if (events.length === 0)
      return body("down", { reason: CHALLENGE_RE.test(text) ? "challenge" : "parse" });
    // Longest-event-wins (artifact parity, named risk spec §8.3: a page
    // carrying related events could yield the wrong bill; the guard is
    // a follow-up decision, not a silent port change).
    artists = [];
    for (const e of events) {
      const performers = performersFrom(e, name || str(e.name) || "", venue, isFestival);
      if (performers.length > artists.length) artists = performers;
    }
  }
  if (artists.length < 2) {
    // Truncation/challenge downgrade, never upgrade: <2 from a cut or
    // challenged page is down, never the headliner-only claim.
    if (truncated) return body("down", { reason: "truncated" });
    if (CHALLENGE_RE.test(text)) return body("down", { reason: "challenge" });
    // Genuine empty. Dice single-name parity: [name]/["Dice"]; the
    // JSON-LD path returns []/[] for one performer. Keep both.
    if (family === "Dice" && artists.length === 1)
      return body("empty", { artists, lineupSources: ["Dice"] });
    return body("empty");
  }
  const total = artists.length;
  const partial = total > LINEUP_CAP || overflow || truncated;
  return body("ok", {
    artists: artists.slice(0, LINEUP_CAP),
    lineupStatus: partial ? "partial" : "listed",
    lineupSources: [family],
    // True pre-cap total when known; null only for Dice free-text
    // overflow with <=120 named (more acts exist, uncounted).
    lineupCount: overflow && total <= LINEUP_CAP ? null : total,
  });
}
