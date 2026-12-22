// Saved Shows — shared per-browser store. One writer, synchronous seed,
// immediate write-through.
// No server mirror, no sync, nothing saved-shaped leaves the browser:
// the artifact's saved_events table has no owner column, so on the public
// web saves must never leave the device. Copy must say
// "Saved on this browser".
//
// Canonical storage (one key, one JSON document):
//   encore:saved -> {version:1, updatedAt, importedAt,
//                    items:[{savedAt, event}]}  (full event payload)
// Legacy storage (pre-fix bare array, newest-first):
//   encore-saved-shows-v1 -> [event, ...]
// Every read merges canonical + legacy (validate -> migrate IDs ->
// dedupe), writes canonical, and deletes the legacy key ONLY after a
// successful write whose read-back matches byte-for-byte. A failed write
// keeps the merged list in memory, leaves both keys untouched, flips
// savedIsSessionOnly() so the UI can show the can't-store line, and the
// merge retries on the next boot/toggle. This also heals
// downgrade-then-upgrade (old build writes the legacy key, this build
// re-merges it). A canonical doc with version > 1 is read-only in
// memory: stored bytes are never overwritten and the legacy key is
// merged in memory only, never deleted.
//
// Cap 500: prune oldest past-dated first; refuse visibly, never silently
// drop a future show. Blocked/corrupt/full storage fails open to an
// in-memory list for the session — hearts always toggle, but
// savedIsSessionOnly() tells the UI persistence is off (never silent).
//
// Identity, not raw ID, drives hearts/toggle/dedupe (identityKey /
// eventsMatch): pre-fix IDs lacked city/state, and the same show can
// arrive under different source prefixes. See migrateEventId.

import { isUnambiguousPlaceholderPlace } from "./encore-placeholder-venue.js";
import { VENUE_HOSTS } from "../lib/venue-calendars.js";

export const SAVED_KEY = "encore:saved";
export const LEGACY_SAVED_KEY = "encore-saved-shows-v1";
export const SAVED_CAP = 500;
/** Parse-failure quarantine: raw values we could not fully read are
 *  copied here (append-only, deduped) BEFORE any write may overwrite
 *  or delete their source key, so a heart tap can never wholesale-
 *  destroy recoverable rows (zz-loading-states-1730.md §3a). */
export const SAVED_QUARANTINE_KEY = "encore:saved:quarantine";
const CAP = SAVED_CAP;
const PROBE_KEY = "encore:saved:probe";

let memory = null; // in-memory doc (blocked/full storage, future version)
let storageBroken = false;
let futureVersion = false;
// Raw legacy value whose items are already merged into the current doc;
// the legacy key may be deleted only while it still holds exactly this
// value (a different value means an old build wrote newer saves that
// this doc does not contain — deleting it would lose them).
let pendingLegacyRaw = null;
// Legacy raw we already tried (and failed) to clean up this session, so
// a removeItem that keeps throwing does not re-merge/re-write per read.
let legacyCleanupFailedRaw = null;
// Last storage read, keyed by the exact raw values: repeat reads with
// unchanged storage skip the validate/migrate/dedupe pipeline (500-item
// lists stay cheap on every render/toggle). Any write or storage event
// invalidates or refreshes it; the cached doc is only mutated by
// toggle/import/clear immediately before writeDoc.
let readCache = null;
// Quarantine bookkeeping: raws already copied this session, and a hard
// block on overwriting storage when a needed quarantine copy failed.
let quarantinedRaws = new Set();
let quarantineFailed = false;

const emptyDoc = () => ({
  version: 1,
  updatedAt: new Date().toISOString(),
  importedAt: null,
  items: [],
});

// ---------------------------------------------------------------------------
// Normalization + identity
// ---------------------------------------------------------------------------

/** Client port of server norm(): lowercase, NFKD, strip combining marks,
 *  [^a-z0-9]+ -> space, trim. */
export const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export const slugify = (s) => norm(s).replace(/ /g, "-");

const stateOf = (e) => String(e?.state ?? "").trim().toUpperCase();
const timeOf = (e) => (typeof e?.time === "string" ? e.time : "");

/** Prefix-free identity: cross-source flips (sk: -> tm:) still match,
 *  state kills the Portland OR/ME cross-delete, norm kills drift. */
export const identityKey = (e) =>
  [norm(e?.artist), e?.date ?? "", norm(e?.venue), timeOf(e), norm(e?.city), stateOf(e)].join("|");

const nonTimeKey = (e) =>
  [norm(e?.artist), e?.date ?? "", norm(e?.venue), norm(e?.city), stateOf(e)].join("|");

/** Festival identity: venue strings drift across sources. */
export const festivalKey = (e) =>
  [norm(e?.name), e?.date ?? "", norm(e?.city), stateOf(e)].join("|");

/**
 * The one matching rule for hearts, toggle, and dedupe:
 * exact identityKey, OR all non-time fields equal with time empty on
 * exactly one side (unconfirmed-time StubHub save vs later confirmed
 * card; two timed sets the same night stay distinct), OR festival key
 * when either side isFestival. Never fuzzy beyond this.
 */
export function eventsMatch(a, b) {
  if (!a || !b) return false;
  if (identityKey(a) === identityKey(b)) return true;
  if (
    nonTimeKey(a) === nonTimeKey(b) &&
    (timeOf(a) === "") !== (timeOf(b) === "")
  ) {
    return true;
  }
  if ((a.isFestival || b.isFestival) && festivalKey(a) === festivalKey(b)) {
    return true;
  }
  return false;
}

/**
 * Precomputed heart matcher for a saved list: createSavedMatcher(events)
 * returns (event) => boolean with eventsMatch semantics plus exact-id.
 * Use this in render loops instead of scanning per card.
 */
export function createSavedMatcher(savedEvents) {
  const ids = new Set();
  const identities = new Set();
  const nonTimeTimes = new Map(); // nonTimeKey -> Set of times ("" included)
  const festKeysAll = new Set();
  const festKeysFestival = new Set();
  for (const e of savedEvents ?? []) {
    if (!e) continue;
    if (typeof e.id === "string") ids.add(e.id);
    identities.add(identityKey(e));
    const nk = nonTimeKey(e);
    if (!nonTimeTimes.has(nk)) nonTimeTimes.set(nk, new Set());
    nonTimeTimes.get(nk).add(timeOf(e));
    festKeysAll.add(festivalKey(e));
    if (e.isFestival) festKeysFestival.add(festivalKey(e));
  }
  return (e) => {
    if (!e) return false;
    if (typeof e.id === "string" && ids.has(e.id)) return true;
    if (identities.has(identityKey(e))) return true;
    const times = nonTimeTimes.get(nonTimeKey(e));
    if (times) {
      // Match iff time is empty on exactly one side.
      if (timeOf(e) === "" ? [...times].some((t) => t !== "") : times.has("")) {
        return true;
      }
    }
    const fk = festivalKey(e);
    if (festKeysFestival.has(fk)) return true;
    if (e.isFestival && festKeysAll.has(fk)) return true;
    return false;
  };
}

// ---------------------------------------------------------------------------
// ID migration: old format detected by segment count
// after the "prefix:". New minting carries city/state (eb/sh also time):
//   sk/tm/jb/eb/sh: {p}:{norm(artist|name)}|{date}|{norm(venue)}|{time}|
//                   {norm(city)}|{state}                      (6 segments)
//   jb-fest:        jb-fest:{slug}|{date}|{norm(city)}|{state} (4)
//   dice:{native}, new-format, unknown prefixes: byte-identical.
// Invariant going forward: an event's ID is recomputable from its stored
// payload. Exception: old StubHub rows with time:null embedded an
// unconfirmed wall time that was never stored — they keep their old ID
// and identity matching lights the heart.
// ---------------------------------------------------------------------------

export function migrateEventId(event) {
  const e = { ...event };
  const id = typeof e.id === "string" ? e.id : "";
  const colon = id.indexOf(":");
  if (colon <= 0) return e;
  const prefix = id.slice(0, colon);
  const segments = id.slice(colon + 1).split("|").length;
  const tail = [e.date ?? "", norm(e.venue), timeOf(e), norm(e.city), stateOf(e)];
  if ((prefix === "sk" || prefix === "tm" || prefix === "jb") && segments === 4) {
    e.id = `${prefix}:${[norm(e.artist), ...tail].join("|")}`;
  } else if ((prefix === "eb" || prefix === "sh") && segments === 3) {
    if (prefix === "sh" && !timeOf(e)) return e; // unrecomputable, see above
    e.id = `${prefix}:${[norm(e.name), ...tail].join("|")}`;
  } else if (prefix === "jb-fest" && segments === 1) {
    let slug = "";
    if (typeof e.url === "string") {
      const after = e.url.split("/festival/")[1];
      if (after) slug = after.split(/[?#/]/)[0];
    }
    if (!slug) slug = slugify(e.name);
    e.id = `jb-fest:${[slug, e.date ?? "", norm(e.city), stateOf(e)].join("|")}`;
  }
  return e;
}

// ---------------------------------------------------------------------------
// URL allowlist + event validation.
// Exact-host matching per source, https only, no userinfo/port/IP/
// localhost, no whitespace/control/backslash in the raw string, cap
// 1000 chars, and the normalized u.href is what gets stored/rendered —
// so javascript:/data:/protocol-relative/userinfo-spoof hrefs have no
// path to a sink even from a tampered stored payload.
// ---------------------------------------------------------------------------

// Mirrors server EVENT_HOSTS (zz-source-adapters.js) plus vividseats,
// which only ever owns a URL as a JamBase integrated-offer target.
// TicketWeb was missing here while it was a live source lane, so every
// TicketWeb heart was refused as "invalid" (2026-12-15). The drift-pin
// test in encore-saved-local.test.mjs keeps this table in lockstep
// with the server's — a new source lane must land in both.
const SOURCE_HOSTS = {
  songkick: ["songkick.com", "www.songkick.com"],
  ticketmaster: ["ticketmaster.com", "www.ticketmaster.com"],
  eventbrite: ["eventbrite.com", "www.eventbrite.com"],
  stubhub: ["stubhub.com", "www.stubhub.com"],
  jambase: ["jambase.com", "www.jambase.com"],
  dice: ["dice.fm", "www.dice.fm"],
  ticketweb: ["ticketweb.com", "www.ticketweb.com"],
  vividseats: ["vividseats.com", "www.vividseats.com"],
  // Venue calendars lane (source "Venue calendars" -> venuecalendars):
  // registry-derived hosts, mirrors server EVENT_HOSTS.venue exactly.
  venuecalendars: [...VENUE_HOSTS],
};
const ALL_EVENT_HOSTS = Object.values(SOURCE_HOSTS).flat();
const PRICE_HOSTS = ["vividseats.com", "www.vividseats.com"];
// Price-link hosts keyed by the tuple's own seller, so a Dice-priced
// hybrid keeps its Dice link instead of being amputated (S1/T6).
const PRICE_SOURCE_HOSTS = {
  vividseats: PRICE_HOSTS,
  dice: SOURCE_HOSTS.dice,
};

function parseHttpsUrl(raw, maxLen = 1000) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > maxLen) return null;
  // Parser-differential bait: browsers strip tabs/newlines and treat
  // backslashes as slashes in some contexts; reject before parsing.
  if (/[\s\\\u0000-\u001f\u007f]/.test(raw)) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost")) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) return null; // IP literal
  return u;
}

const hostAllowed = (u, hosts) => hosts.includes(u.hostname.toLowerCase());

/** Normalized href iff `url` passes the allowlist for `source`
 *  (union of all source hosts when source is unknown/absent). */
export function safeHref(url, source) {
  const u = parseHttpsUrl(url);
  if (!u) return undefined;
  const key = String(source ?? "").toLowerCase().replace(/[^a-z]/g, "");
  const hosts = SOURCE_HOSTS[key] ?? ALL_EVENT_HOSTS;
  return hostAllowed(u, hosts) ? u.href : undefined;
}

/** priceUrl host must match the price tuple's seller (Vivid Seats
 *  enrichment or Dice listed price); unknown/absent seller keeps the
 *  historical Vivid-only contract. */
export function safePriceHref(url, priceSource) {
  const u = parseHttpsUrl(url);
  if (!u) return undefined;
  const key = String(priceSource ?? "").toLowerCase().replace(/[^a-z]/g, "");
  const hosts = PRICE_SOURCE_HOSTS[key] ?? (key ? [] : PRICE_HOSTS);
  return hostAllowed(u, hosts) ? u.href : undefined;
}

/** Image sink: https + no userinfo/port/IP/localhost, exact host in
 *  the union of the server IMAGE_HOSTS table (zz-source-adapters.js;
 *  drift-pinned in encore-saved-local.test.mjs) — the same contract
 *  server revalidateImage enforces for values that passed a
 *  per-source gate, which is exactly the saved-record situation.
 *  A pre-allowlist saved image on any other host nulls on first
 *  read (poster fallback covers, record kept): an arbitrary https
 *  image origin persisted in Saved is a tracking pixel on every
 *  Saved render, so no grandfathering. Cap 2048 mirrors the server
 *  parseHttpsUrl image cap (event/price URLs stay at 1000).
 *  Persisted events also re-run the placeholder layer on read
 *  (zz-songkick-white-fix-1805.md P8): a saved Songkick avatar URL is
 *  suspect-shape and cannot be byte-re-verified in this synchronous
 *  handler, so it serves as no image (poster/photo fallback covers)
 *  rather than risking the 135B white placeholder saved pre-fix. */
const IMAGE_HOSTS = [
  "images.sk-static.com", "assets.sk-static.com", "img.evbuc.com",
  "www.jambase.com", "jambase.com", "images.jambase.com",
  "dice-media.imgix.net",
  // Server IMAGE_HOSTS union members that were missing here, so saved
  // TicketWeb/Ticketmaster shows silently lost their artwork on save:
  "www.ticketweb.com", "s1.ticketm.net",
  "images.squarespace-cdn.com",
];
// Placeholder test is pathname-segment-anchored (never host/query/
// fragment): a segment, extension stripped, must be exactly a head
// below, a head + size/number suffix only (placeholder-300x300,
// default_480, blank-1x1), or lead with "seating" (seating-chart,
// seatingmap — TM seating art is never a real photo). Slug shapes
// like blank-canvas / default-punk / defaults / x-default pass.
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
  for (const segment of pathname.split("/")) {
    if (!segment) continue;
    const stem = segment.replace(/\.[a-z0-9]+$/i, "").toLowerCase();
    if (PLACEHOLDER_HEAD_SET.has(stem)) return true;
    if (stem.startsWith("seating")) return true;
    if (PLACEHOLDER_SEGMENT_RE.test(stem)) return true;
  }
  return false;
}
const SK_AVATAR_RE =
  /^\/images\/media\/profile_images\/artists\/\d+\/[a-z]+_avatar(\.[a-z0-9]+)?$/i;
export function safeImageSrc(url) {
  const u = parseHttpsUrl(url, 2048);
  if (!u) return undefined;
  if (!hostAllowed(u, IMAGE_HOSTS)) return undefined;
  if (isPlaceholderPath(u.pathname)) return undefined;
  if (u.hostname === "images.sk-static.com" && SK_AVATAR_RE.test(u.pathname))
    return undefined;
  return u.href;
}

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strArray = (v, maxItems, maxLen) =>
  Array.isArray(v)
    ? v.filter((x) => typeof x === "string").slice(0, maxItems).map((x) => x.slice(0, maxLen))
    : [];
const enumOrNull = (v, allowed) => (allowed.includes(v) ? v : null);
const isDateStr = (v) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

// State mirror of server stateAbbr (zz-source-adapters.js STATE_TZ /
// STATE_ABBR; drift-pinned in encore-saved-local.test.mjs): code set
// is STATE_TZ keys ∪ STATE_ABBR values (50 + DC + PR/GU/VI/AS/MP +
// UM); full names heal via the name map (lower-cased, whitespace-
// collapsed). Bogus codes ("NA"/"XX") and abbreviation guesses
// ("Ariz.") -> null, and stateSource consistency-nulls with it.
// A name-healed state keeps a valid incoming stateSource tag and
// never upgrades a missing one (provenance: null-on-doubt).
const STATE_NAME_TO_CODE = {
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
const STATE_CODES = new Set([...Object.values(STATE_NAME_TO_CODE), "UM"]);
const normalizeState = (v) => {
  const t = str(v, 32)?.trim().replace(/\s+/g, " ");
  if (!t) return null;
  if (/^[A-Za-z]{2}$/.test(t)) {
    const up = t.toUpperCase();
    return STATE_CODES.has(up) ? up : null;
  }
  return STATE_NAME_TO_CODE[t.toLowerCase()] ?? null;
};

/**
 * Validate + sanitize + migrate one event (read, write, and import all
 * run this same pipeline). Returns an allowlisted-field copy, or null
 * when identity fields or `url` are invalid (drop the item, siblings
 * survive). Invalid priceUrl/image are nulled, item kept. Unknown
 * fields are dropped — never a verbatim spread of whatever arrived.
 */
export function validateEvent(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = str(raw.id, 500);
  const name = str(raw.name, 300);
  const artist = str(raw.artist, 300);
  if (!id || !name || !artist || !isDateStr(raw.date)) return null;
  const source = str(raw.source, 40) ?? "";
  // Festival hybrids carry ticketSource for the swapped ticket URL;
  // validation keys on it, so they survive save/read (S2/T5).
  const ticketSource = str(raw.ticketSource, 40);
  // JamBase integrated offers: that lane swaps the listing URL for an
  // offer URL on another source's host (server OFFER_HOSTS = every
  // source host + Vivid Seats). Payloads minted before ticketSource
  // named the offer owner — including city-cache entries — carry
  // ticketSource "JamBase" over e.g. an Eventbrite URL, and those
  // hearts refused as invalid (2026-12-15). An explicit JamBase
  // ticketSource therefore validates against the same offer-host
  // union the server minted it with (exact hosts, https only). No
  // ticketSource at all keeps per-source exactness (T5: no silent
  // trust for unlabeled mismatched hosts).
  const url =
    ticketSource !== null &&
    ticketSource.toLowerCase().replace(/[^a-z]/g, "") === "jambase"
      ? safeHref(raw.url, null)
      : safeHref(raw.url, ticketSource ?? source);
  if (!url) return null;
  // Nullable locality (zz-maps-fix-1805 §5.6/§6): venue/city trimmed
  // non-empty or null; state normalised to a 2-letter code or
  // dropped to null — record kept. Legacy backfilled city is
  // indistinguishable from true locality and stays as stored.
  // Healing is Tier S only (zz-saved-healing-edge.md §5): this
  // pipeline writes the healed doc back, so it nulls only strings
  // that cannot plausibly be a real name (exact unambiguous
  // sentinels, delimiter-suffixed unambiguous heads like
  // "Venue TBA (Main Room)", no-alphanumeric strings). Ambiguous
  // bare words ("Unknown") and head+space names ("Unknown
  // Pleasures", "TBA Brooklyn") are stored verbatim — Tier M
  // (maps/display) suppresses them without destroying data or
  // breaking identityKey matching against the live card.
  // Artist/name/artists[] are never healed.
  const placeOrNull = (v, max) => {
    const t = str(v, max)?.trim().replace(/\s+/g, " ");
    return t && !isUnambiguousPlaceholderPlace(t) ? t : null;
  };
  const venue = placeOrNull(raw.venue, 300);
  const city = placeOrNull(raw.city, 120);
  const state = normalizeState(raw.state);
  // Coord pairs atomic + valid (§3.5): finite, in range, neither axis
  // 0; one bad axis nulls both. A legacy city-centroid-tagged lat/lng
  // migrates to centroidLat/Lng (§3.3) — never stored as venue coords.
  const validPair = (a, b) =>
    a !== null && a !== 0 && Math.abs(a) <= 90 &&
    b !== null && b !== 0 && Math.abs(b) <= 180;
  const rawLat = num(raw.lat), rawLng = num(raw.lng);
  const legacyCentroid = raw.geoSource === "city-centroid" && validPair(rawLat, rawLng);
  const lat = !legacyCentroid && validPair(rawLat, rawLng) ? rawLat : null;
  const lng = lat !== null ? rawLng : null;
  const rawCLat = num(raw.centroidLat), rawCLng = num(raw.centroidLng);
  const centroidLat = validPair(rawCLat, rawCLng) ? rawCLat
    : legacyCentroid ? rawLat : null;
  const centroidLng = centroidLat !== null
    ? (validPair(rawCLat, rawCLng) ? rawCLng : rawLng) : null;
  const hasPair = lat !== null;
  const price = num(raw.price);
  // Cost tuple validated as a unit (S1): a price survives only with its
  // own seller and a seller-matching link; otherwise the whole tuple is
  // nulled — never a price wearing no/another seller or a dead link.
  const priceSource = str(raw.priceSource, 60);
  const priceUrl = safePriceHref(raw.priceUrl, priceSource) ?? null;
  const tupleOk =
    price !== null && price > 0 && Boolean(priceSource) && Boolean(priceUrl);
  const soldOut = raw.soldOut === true;
  // Closed vocabularies, no injected defaults (zz-saved-validation2
  // §3): missing/invalid lineupStatus/festivalBasis -> null, item
  // kept; storage never mints a checked-lineup or festival claim.
  // festivalBasis consistency-nulls against isFestival (never flip
  // isFestival to match the tag, never upgrade null to "detected").
  const isFestival = raw.isFestival === true;
  const festivalBasisTag = enumOrNull(raw.festivalBasis,
    ["source-type", "detected", "none"]);
  const festivalBasis =
    festivalBasisTag === null ||
    (festivalBasisTag === "none") !== isFestival
      ? festivalBasisTag
      : null;
  const event = {
    id,
    name,
    artist,
    venue,
    city,
    state,
    // Provenance tags (zz-provenance-tags-1800.md S3): closed-enum
    // whitelist, invalid/missing -> null with the item kept; a tag
    // contradicting the surviving label/pair nulls, never upgrades.
    citySource: city
      ? enumOrNull(raw.citySource, ["asserted", "normalized", "defaulted"]) : null,
    stateSource: state
      ? enumOrNull(raw.stateSource, ["asserted", "defaulted"]) : null,
    geoSource: hasPair && raw.geoSource === "venue" ? "venue" : null,
    date: raw.date,
    time:
      typeof raw.time === "string" && /^\d{2}:\d{2}(:\d{2})?$/.test(raw.time)
        ? raw.time.slice(0, 5)
        : null,
    endDate: isDateStr(raw.endDate) ? raw.endDate : null,
    url,
    source,
    ticketSource: ticketSource ?? (source || null),
    artists: strArray(raw.artists, 36, 200),
    lineupStatus: enumOrNull(raw.lineupStatus,
      ["listed", "partial", "headliner-only"]),
    lineupSources: strArray(raw.lineupSources, 12, 60),
    lat,
    lng,
    centroidLat,
    centroidLng,
    image: safeImageSrc(raw.image) ?? null,
    isFestival,
    festivalBasis,
    festivalSignals: strArray(raw.festivalSignals, 12, 60),
    lineupCount: num(raw.lineupCount),
    editionYear: num(raw.editionYear),
    vlogEligible: raw.vlogEligible === true,
    // No distance claim without venue coords (centroid != venue).
    distanceMiles: hasPair ? num(raw.distanceMiles) : null,
    price: tupleOk ? price : null,
    priceSource: tupleOk ? priceSource : null,
    priceUrl: tupleOk ? priceUrl : null,
    soldOut,
    soldOutSource: soldOut ? str(raw.soldOutSource, 60) : null,
    priceFrom: tupleOk ? raw.priceFrom === true : true,
  };
  return migrateEventId(event);
}

/** Back-compat boolean form of validateEvent. */
export const isValidEvent = (e) => validateEvent(e) !== null;

// ---------------------------------------------------------------------------
// Dedupe: exact id, then identity, then festival —
// eventsMatch covers the last two. Keep newest savedAt, tie: first.
// ---------------------------------------------------------------------------

const savedAtMs = (it) => {
  const t = Date.parse(it?.savedAt ?? "");
  return Number.isFinite(t) ? t : 0;
};

function dedupeItems(items) {
  // Precompute keys once per item: pairwise eventsMatch would re-norm
  // every field per pair (O(n^2) norms at the 500 cap).
  const keyed = items.map((it) => ({
    it,
    id: it.event.id,
    identity: identityKey(it.event),
    nonTime: nonTimeKey(it.event),
    time: timeOf(it.event),
    fest: festivalKey(it.event),
    isFestival: !!it.event.isFestival,
  }));
  const matches = (a, b) =>
    a.id === b.id ||
    a.identity === b.identity ||
    (a.nonTime === b.nonTime && (a.time === "") !== (b.time === "")) ||
    ((a.isFestival || b.isFestival) && a.fest === b.fest);
  const kept = [];
  for (const k of keyed) {
    const idx = kept.findIndex((other) => matches(other, k));
    if (idx < 0) kept.push(k);
    else if (savedAtMs(k.it) > savedAtMs(kept[idx].it)) kept[idx] = k;
  }
  return kept.map((k) => k.it);
}

/** Pipeline for stored/imported rows: validate+migrate each, drop
 *  invalid individually, dedupe. Rows may be {savedAt,event} or bare
 *  events; `synthesizeSavedAt(index)` supplies savedAt when absent. */
function pipelineItems(rows, synthesizeSavedAt, stats) {
  const items = [];
  rows.forEach((row, i) => {
    const rawEvent = row && typeof row === "object" && "event" in row ? row.event : row;
    const event = validateEvent(rawEvent);
    if (!event) {
      if (stats) stats.dropped += 1; // recoverable-row loss: caller quarantines
      return;
    }
    const savedAt =
      row && typeof row.savedAt === "string" && Number.isFinite(Date.parse(row.savedAt))
        ? row.savedAt
        : synthesizeSavedAt(i);
    items.push({ savedAt, event });
  });
  return dedupeItems(items);
}

// ---------------------------------------------------------------------------
// Storage read/write with legacy merge
// ---------------------------------------------------------------------------

function storage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** Copy an unreadable raw value into the append-only quarantine.
 *  Returns true when the raw is safely preserved (or already was).
 *  A corrupt quarantine value is itself never overwritten — that
 *  returns false and the caller blocks destructive writes. */
function quarantineRaw(ls, key, raw, reason) {
  const tag = `${key}\n${raw}`;
  if (quarantinedRaws.has(tag)) return true;
  try {
    const existingRaw = ls.getItem(SAVED_QUARANTINE_KEY);
    let entries = [];
    if (existingRaw) {
      const parsed = JSON.parse(existingRaw);
      if (!Array.isArray(parsed)) return false;
      entries = parsed;
    }
    if (!entries.some((e) => e && e.key === key && e.raw === raw)) {
      entries.push({ key, raw, reason, at: new Date().toISOString() });
      const serialized = JSON.stringify(entries);
      ls.setItem(SAVED_QUARANTINE_KEY, serialized);
      if (ls.getItem(SAVED_QUARANTINE_KEY) !== serialized) return false;
    }
    quarantinedRaws.add(tag);
    return true;
  } catch {
    return false;
  }
}

function quarantineCount() {
  const ls = storage();
  if (!ls) return quarantinedRaws.size;
  try {
    const raw = ls.getItem(SAVED_QUARANTINE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 1;
  } catch {
    return 1; // present but unreadable still counts as held-aside data
  }
}

/** Quarantine or block: if the copy fails, no later write may
 *  overwrite/delete the source bytes this session. */
function quarantineOrBlock(ls, key, raw, reason) {
  if (!quarantineRaw(ls, key, raw, reason)) quarantineFailed = true;
}

function writeDoc(doc) {
  doc.updatedAt = new Date().toISOString();
  if (futureVersion || quarantineFailed) {
    // quarantineFailed: overwriting canonical / deleting legacy could
    // destroy rows we failed to preserve — session-only until reload.
    memory = doc;
    readCache = null;
    return false;
  }
  const ls = storage();
  if (!ls) {
    storageBroken = true;
    memory = doc;
    readCache = null;
    return false;
  }
  const serialized = JSON.stringify(doc);
  try {
    ls.setItem(SAVED_KEY, serialized);
    // Read-back must match before the legacy key may be deleted.
    if (ls.getItem(SAVED_KEY) !== serialized) {
      storageBroken = true;
      memory = doc;
      readCache = null;
      return false;
    }
  } catch {
    storageBroken = true; // full/blocked: fail open in-memory, retry next write
    memory = doc;
    readCache = null;
    return false;
  }
  storageBroken = false;
  memory = null; // storage is truth; re-read next time (cross-tab safe)
  if (pendingLegacyRaw !== null) {
    try {
      if (ls.getItem(LEGACY_SAVED_KEY) === pendingLegacyRaw) {
        ls.removeItem(LEGACY_SAVED_KEY);
      }
      pendingLegacyRaw = null;
    } catch {
      legacyCleanupFailedRaw = pendingLegacyRaw;
      pendingLegacyRaw = null;
    }
  }
  let rawLegacyAfter = null;
  try {
    rawLegacyAfter = ls.getItem(LEGACY_SAVED_KEY);
  } catch {
    /* cache simply will not hit next read */
  }
  readCache = { rawCanonical: serialized, rawLegacy: rawLegacyAfter, doc };
  return true;
}

function readDoc() {
  if (memory) return memory;
  const ls = storage();
  if (!ls) {
    storageBroken = true;
    return (memory = emptyDoc());
  }
  let rawCanonical = null;
  let rawLegacy = null;
  try {
    rawCanonical = ls.getItem(SAVED_KEY);
    rawLegacy = ls.getItem(LEGACY_SAVED_KEY);
  } catch {
    storageBroken = true;
    return (memory = emptyDoc());
  }
  if (
    readCache &&
    readCache.rawCanonical === rawCanonical &&
    readCache.rawLegacy === rawLegacy
  ) {
    return readCache.doc;
  }

  let doc = emptyDoc();
  let canonicalChanged = false;
  if (rawCanonical) {
    try {
      const parsed = JSON.parse(rawCanonical);
      if (parsed && typeof parsed.version === "number" && parsed.version > 1) {
        futureVersion = true; // read-only in memory; stored bytes untouched
      } else if (parsed && parsed.version === 1 && Array.isArray(parsed.items)) {
        const stats = { dropped: 0 };
        doc = {
          version: 1,
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : doc.updatedAt,
          importedAt: typeof parsed.importedAt === "string" ? parsed.importedAt : null,
          items: pipelineItems(parsed.items, () => new Date().toISOString(), stats),
        };
        if (stats.dropped > 0) {
          quarantineOrBlock(ls, SAVED_KEY, rawCanonical, "invalid-rows");
        }
        canonicalChanged = JSON.stringify(doc.items) !== JSON.stringify(parsed.items);
      } else {
        // Wrong-shape canonical: recoverable until proven otherwise.
        quarantineOrBlock(ls, SAVED_KEY, rawCanonical, "wrong-shape");
      }
    } catch {
      // Parse failure: quarantine the raw bytes before anything may
      // overwrite them; legacy merge below may still recover saves.
      quarantineOrBlock(ls, SAVED_KEY, rawCanonical, "parse-failure");
    }
  }

  let legacyMerged = false;
  if (rawLegacy && rawLegacy !== legacyCleanupFailedRaw) {
    try {
      const legacy = JSON.parse(rawLegacy);
      if (Array.isArray(legacy)) {
        // Legacy array is newest-first (index 0 = newest). Synthesize
        // savedAt just behind the newest canonical save so a transition
        // dupe keeps the canonical (post-fix) copy, while legacy-only
        // rows still order newest-first among themselves.
        const newestCanonical = doc.items.reduce((m, it) => Math.max(m, savedAtMs(it)), 0);
        const base = newestCanonical || Date.now();
        const stats = { dropped: 0 };
        const legacyItems = pipelineItems(
          legacy,
          (i) => new Date(base - (i + 1) * 1000).toISOString(),
          stats,
        );
        if (stats.dropped > 0) {
          // Legacy key is deleted after merge: preserve dropped rows first.
          quarantineOrBlock(ls, LEGACY_SAVED_KEY, rawLegacy, "invalid-rows");
        }
        doc.items = dedupeItems([...doc.items, ...legacyItems]);
        pendingLegacyRaw = rawLegacy;
        legacyMerged = true;
      } else {
        quarantineOrBlock(ls, LEGACY_SAVED_KEY, rawLegacy, "wrong-shape");
      }
    } catch {
      // Corrupt legacy: quarantine a copy; never delete the original.
      quarantineOrBlock(ls, LEGACY_SAVED_KEY, rawLegacy, "parse-failure");
    }
  }

  if (futureVersion) return (memory = doc); // merge lives in memory only
  if (legacyMerged || canonicalChanged) {
    // Persist migration/merge; on failure writeDoc keeps the merged doc
    // in memory and leaves both keys untouched for the next boot.
    writeDoc(doc);
  } else {
    readCache = { rawCanonical, rawLegacy, doc };
  }
  return doc;
}

/** Boot probe: can this browser actually persist? Sets the session-only
 *  flag the UI reads for the can't-store line. Returns true if writable. */
export function probeSavedStorage() {
  if (futureVersion) return false;
  const ls = storage();
  if (!ls) {
    storageBroken = true;
    return false;
  }
  try {
    ls.setItem(PROBE_KEY, "1");
    ls.removeItem(PROBE_KEY);
    if (!memory) storageBroken = false;
    return true;
  } catch {
    storageBroken = true;
    return false;
  }
}

/** True when saves are session-only (blocked/full/future-version). */
export const savedIsSessionOnly = () =>
  storageBroken || futureVersion || quarantineFailed;

/** Status for UI copy ("Saved on this browser" / can't-store line). */
export function savedStatus() {
  const doc = readDoc();
  return {
    count: doc.items.length,
    sessionOnly: savedIsSessionOnly(),
    storageBroken,
    futureVersion,
    // Held-aside unreadable saves: UI must not claim "Nothing saved
    // yet" silently while quarantined data exists.
    quarantined: quarantineCount(),
    quarantineFailed,
  };
}

// ---------------------------------------------------------------------------
// Public store API
// ---------------------------------------------------------------------------

/** {events} sorted by date asc (then time, then name). Synchronous. */
export function listSaved() {
  const doc = readDoc();
  const events = doc.items
    .map((it) => ({ ...it.event }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        timeOf(a).localeCompare(timeOf(b)) ||
        a.name.localeCompare(b.name),
    );
  return { events };
}

/** Heart state for one live event, by identity (not raw ID). */
export function isSaved(event) {
  if (!event) return false;
  return readDoc().items.some(
    (it) => it.event.id === event.id || eventsMatch(it.event, event),
  );
}

const isPast = (event, today) => (event.endDate ?? event.date) < today;

/** Make room for `needed` more items by pruning oldest past-dated.
 *  Returns false (pruning nothing) if that cannot make room — a future
 *  show is never dropped to satisfy the cap. */
function prunePastForRoom(doc, needed) {
  if (doc.items.length + needed <= CAP) return true;
  const today = new Date().toISOString().slice(0, 10);
  const mustPrune = doc.items.length + needed - CAP;
  const pastOldestFirst = doc.items
    .filter((it) => isPast(it.event, today))
    .sort((a, b) => a.event.date.localeCompare(b.event.date) || savedAtMs(a) - savedAtMs(b));
  if (pastOldestFirst.length < mustPrune) return false;
  const drop = new Set(pastOldestFirst.slice(0, mustPrune));
  doc.items = doc.items.filter((it) => !drop.has(it));
  return true;
}

/**
 * Toggle by identity: removes ALL rows matching the event (a pre-fix
 * dupe pair unsaves in one tap), otherwise validates and adds.
 * Returns {saved}; extra fields only on refusal (full/invalid) so the
 * UI can show the honest notice. Check savedIsSessionOnly() after the
 * call for the can't-store line.
 */
export function toggleSaved({ event } = {}) {
  const clean = validateEvent(event);
  if (!clean) return { saved: false, refused: "invalid" };
  const doc = readDoc();
  const before = doc.items.length;
  doc.items = doc.items.filter(
    (it) => it.event.id !== clean.id && !eventsMatch(it.event, clean),
  );
  if (doc.items.length !== before) {
    writeDoc(doc);
    return { saved: false };
  }
  if (!prunePastForRoom(doc, 1)) {
    return {
      saved: false,
      full: true,
      refused: `Saved Shows is full (${CAP}) — remove some to save more`,
    };
  }
  doc.items.push({ savedAt: new Date().toISOString(), event: clean });
  writeDoc(doc);
  return { saved: true };
}

/** Clear all saves. Returns {removed} so the UI can name the count in
 *  its confirm copy. Preferences are a different key — untouched. */
export function clearSaved() {
  const doc = readDoc();
  const removed = doc.items.length;
  doc.items = [];
  writeDoc(doc);
  return { removed };
}

/** Cross-tab sync: cb() whenever another tab writes either saved key
 *  (last-write-wins; closes the two-tab lost-update). */
export function subscribeSaved(cb) {
  if (typeof window === "undefined") return () => {};
  const on = (e) => {
    if (
      e.key === SAVED_KEY ||
      e.key === LEGACY_SAVED_KEY ||
      e.key === SAVED_QUARANTINE_KEY ||
      e.key === null
    ) {
      memory = null;
      futureVersion = false;
      storageBroken = false;
      quarantinedRaws = new Set();
      quarantineFailed = false;
      pendingLegacyRaw = null;
      legacyCleanupFailedRaw = null;
      readCache = null;
      cb();
    }
  };
  window.addEventListener("storage", on);
  return () => window.removeEventListener("storage", on);
}

/** Durability story: export the canonical encore:saved JSON. */
export const exportSaved = () => JSON.stringify(readDoc(), null, 2);

/**
 * Import an export (canonical v1 doc or legacy bare array). Incoming
 * rows run the same validate -> migrate -> dedupe pipeline against the
 * current list, so re-importing a pre-fix export over a post-fix save
 * reports added: 0 and poisoned rows are dropped/nulled, never stored.
 */
export function importSaved(json) {
  let parsed;
  try {
    parsed = typeof json === "string" ? JSON.parse(json) : json;
  } catch {
    throw new Error("Not an Encore saved-shows export (invalid JSON)");
  }
  let rows;
  if (Array.isArray(parsed)) rows = parsed;
  else if (parsed && parsed.version === 1 && Array.isArray(parsed.items)) rows = parsed.items;
  else throw new Error("Not an Encore saved-shows export (version 1)");

  const incoming = pipelineItems(rows, (i) => new Date(Date.now() - i * 1000).toISOString());
  const doc = readDoc();
  const fresh = incoming.filter(
    (it) =>
      !doc.items.some((k) => k.event.id === it.event.id || eventsMatch(k.event, it.event)),
  );
  let added = 0;
  let full = false;
  for (const it of fresh) {
    if (!prunePastForRoom(doc, 1)) {
      full = true;
      break;
    }
    doc.items.push(it);
    added++;
  }
  if (!doc.importedAt) doc.importedAt = new Date().toISOString();
  writeDoc(doc);
  return full ? { added, total: doc.items.length, full: true } : { added, total: doc.items.length };
}

// Test hook: reset module state between unit tests.
export const _resetSavedForTests = () => {
  memory = null;
  storageBroken = false;
  futureVersion = false;
  pendingLegacyRaw = null;
  legacyCleanupFailedRaw = null;
  readCache = null;
  quarantinedRaws = new Set();
  quarantineFailed = false;
};
