// Venue-calendar coverage (phase 1, 2026-12-21).
//
// Why: door-cover / donation / free DIY shows at rooms like Yucca
// Tap Room, The Blooze Bar, Time Out Lounge, and Pho Cao never reach
// ticketing/listing aggregators, so the six listing lanes carry
// almost none of them. The fix is reading venues' own published
// calendars directly, plus a submit-a-show path for rooms with no
// structured calendar (functions/api/saved.js ?updates=submit-show).
//
// Rules, non-negotiable:
// - Curated allowlist only. A venue enters the registry by hand with
//   canonical name, aliases, city/state, coordinates, metro, and
//   either a structured feed or an honest feed:null (no-feed) status.
// - Structured feeds only: Squarespace event-list HTML (the public
//   /events page; robots.txt disallows ?format=json and ?format=ical
//   on Squarespace, so those are never fetched), iCal, RSS, and
//   schema.org Event JSON-LD where a venue publishes them.
// - robots.txt is checked before a feed fetch and cached; a
//   disallowed path is never fetched. No Facebook / Instagram /
//   HappeningNext scraping, ever.
// - Aggressive caching: feed responses carry a long edge cache TTL
//   and the lane rides the existing city cache, so a venue calendar
//   is read at most a few times a day, not per visitor.
// - Attribution: every event links out to the venue's own event
//   page and carries source "Venue calendars".
// - Per-venue kill switch: ENCORE_VENUE_CAL_<SLUG>=off disables one
//   venue; ENCORE_VENUE_CALENDARS=off disables the whole lane.
// - Nothing invented: unknown price stays null, times come from the
//   calendar, artist is the calendar title (cleaned only).

export const normVenue = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Canonical venue registry. Coordinates are public venue locations
// (OpenStreetMap). metroCities: searches for any of these city|ST
// keys include the venue (metro membership, never city equality);
// a caller center additionally applies the 50mi club radius in the
// adapter membership pass via these coordinates.
const PHOENIX_METRO = [
  "phoenix|AZ", "tempe|AZ", "mesa|AZ", "scottsdale|AZ",
  "glendale|AZ", "avondale|AZ", "chandler|AZ", "gilbert|AZ",
  "peoria|AZ", "surprise|AZ",
];

export const VENUE_REGISTRY = Object.freeze([
  {
    slug: "yucca-tap-room",
    name: "Yucca Tap Room",
    aliases: ["Yucca Tap Room", "Yucca", "The Yucca Tap Room"],
    city: "Tempe", state: "AZ",
    lat: 33.393, lng: -111.941,
    metroCities: PHOENIX_METRO,
    feed: { type: "squarespace-events", url: "https://yuccatap.com/events" },
    site: "https://yuccatap.com",
  },
  {
    slug: "the-blooze-bar",
    name: "The Blooze Bar",
    aliases: ["The Blooze Bar", "The Blooze", "Blooze Bar", "Blooze"],
    city: "Phoenix", state: "AZ",
    lat: 33.595, lng: -112.014,
    metroCities: PHOENIX_METRO,
    // No structured calendar published; shows live on social flyers.
    // Covered by the submit-a-show path until a feed exists.
    feed: null,
    site: "https://thebloozebar.com",
  },
  {
    slug: "time-out-lounge",
    name: "Time Out Lounge",
    aliases: ["Time Out Lounge", "Timeout Lounge"],
    city: "Tempe", state: "AZ",
    lat: 33.395, lng: -111.939,
    metroCities: PHOENIX_METRO,
    feed: null, // no venue website/calendar; submit-a-show covers it
    site: null,
  },
  {
    slug: "pho-cao",
    name: "Pho Cao",
    aliases: [
      "Pho Cao", "Phở Cao", "Pho Cao Music Restaurant and Bar",
      "Pho Cao Restaurant", "Phở Cao Music Restaurant",
    ],
    city: "Scottsdale", state: "AZ",
    lat: 33.466, lng: -111.921,
    metroCities: PHOENIX_METRO,
    feed: null, // venue site is menu-only; submit-a-show covers it
    site: null,
  },
  {
    // Alias-only record (no feed; TicketWeb/Songkick carry it). Exists
    // so "Vanburen" / "The Van Buren" / "Van Buren" canonicalize to one
    // venue at ingestion and in subscription matching.
    slug: "the-van-buren",
    name: "The Van Buren",
    aliases: ["The Van Buren", "Van Buren", "Vanburen"],
    city: "Phoenix", state: "AZ",
    lat: 33.451, lng: -112.079,
    metroCities: PHOENIX_METRO,
    feed: null,
    site: null,
  },
]);

const ALIAS_INDEX = new Map();
for (const v of VENUE_REGISTRY)
  for (const a of [v.name, ...v.aliases]) ALIAS_INDEX.set(normVenue(a), v);

/** Canonical registry record for a venue name variant, or null. */
export function canonicalVenue(name) {
  return ALIAS_INDEX.get(normVenue(name)) ?? null;
}

/** Canonical display name for a venue variant; unknown names pass through. */
export function canonicalVenueName(name) {
  return canonicalVenue(name)?.name ?? (typeof name === "string" ? name : null);
}

/** True when two venue strings name the same canonical venue. */
export function sameVenue(a, b) {
  const ca = canonicalVenue(a), cb = canonicalVenue(b);
  if (ca && cb) return ca.slug === cb.slug;
  return normVenue(a) !== "" && normVenue(a) === normVenue(b);
}

export const venueKillSwitchOff = (venue, env) =>
  String(env?.ENCORE_VENUE_CALENDARS ?? "").trim().toLowerCase() === "off" ||
  String(env?.[`ENCORE_VENUE_CAL_${venue.slug.replaceAll("-", "_").toUpperCase()}`] ?? "")
    .trim().toLowerCase() === "off";

/** Registry venues with a feed that serve this place (metro membership). */
export function venuesForPlace(place, env = {}) {
  const key = `${normVenue(place?.city)}|${String(place?.state ?? "").toUpperCase()}`;
  return VENUE_REGISTRY.filter((v) =>
    v.feed && !venueKillSwitchOff(v, env) &&
    v.metroCities.some((m) => {
      const [city, st] = m.split("|");
      return `${normVenue(city)}|${st}` === key;
    }));
}

/** Admin coverage watchlist: every registry venue + feed status. */
export function venueWatchlist(env = {}) {
  return VENUE_REGISTRY.map((v) => ({
    slug: v.slug, name: v.name, city: v.city, state: v.state,
    feed: v.feed ? v.feed.type : null,
    status: venueKillSwitchOff(v, env) ? "kill-switch-off"
      : v.feed ? "live-feed" : "no-feed-submit-only",
  }));
}

// ---------------------------------------------------------------- parsers

const decodeEntities = (s) => String(s ?? "")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&nbsp;/g, " ").replace(/&mdash;/g, "—").replace(/&ndash;/g, "–")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/\s+/g, " ").trim();

const time12To24 = (raw) => {
  const m = /(\d{1,2}):(\d{2})\s*([AP])\.?M\.?/i.exec(String(raw ?? ""));
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (/p/i.test(m[3])) h += 12;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
};

/**
 * Squarespace public event-list HTML -> [{title, date, time, path, image}]
 * Reads only the upcoming list articles: title link, event-date
 * datetime, localized start time, thumbnail. Past articles are kept
 * here and filtered by the adapter's past-event rule.
 */
export function parseSquarespaceEventList(html) {
  const out = [];
  const articles = String(html ?? "").match(
    /<article class="eventlist-event[^"]*">[\s\S]*?<\/article>/g) ?? [];
  for (const a of articles) {
    const title = decodeEntities(
      /eventlist-title-link">([^<]+)</.exec(a)?.[1] ?? "");
    const path = /eventlist-title-link"[^>]*href="([^"]+)"|href="([^"]+)"[^>]*eventlist-title-link/
      .exec(a);
    const href = /<a href="(\/events\/[^"?]+)"/.exec(a)?.[1] ?? null;
    const date = /class="event-date" datetime="(\d{4}-\d{2}-\d{2})"/.exec(a)?.[1] ?? null;
    const timeRaw = /event-time-localized-start"[^>]*>([^<]+)</.exec(a)?.[1] ?? "";
    const image = /<img[^>]+(?:data-src|src)="(https:\/\/images\.squarespace-cdn\.com\/[^"]+)"/.exec(a)?.[1] ?? null;
    if (!title || !date || !href) continue;
    out.push({
      title, date, time: time12To24(timeRaw), path: href,
      image: image ? decodeEntities(image) : null,
    });
    void path;
  }
  return out;
}

/** iCal (RFC 5545) VEVENTs -> [{title, date, time, url}] (venue-local naive). */
export function parseICal(text) {
  const unfolded = String(text ?? "").replace(/\r?\n[ \t]/g, "");
  const out = [];
  for (const block of unfolded.split("BEGIN:VEVENT").slice(1)) {
    const get = (k) => new RegExp(`^${k}[^:\\r\\n]*:([^\\r\\n]+)`, "m").exec(block)?.[1]?.trim() ?? null;
    const title = get("SUMMARY")?.replace(/\\,/g, ",").replace(/\\n/g, " ") ?? null;
    const dt = get("DTSTART") ?? "";
    const m = /(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/.exec(dt);
    if (!title || !m) continue;
    out.push({
      title,
      date: `${m[1]}-${m[2]}-${m[3]}`,
      time: m[4] ? `${m[4]}:${m[5]}` : null,
      url: get("URL"),
    });
  }
  return out;
}

/** schema.org Event JSON-LD blocks -> [{title, date, time, url}]. */
export function parseJsonLdEvents(html) {
  const out = [];
  const blocks = String(html ?? "").match(
    /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const type = node["@type"];
    if (type === "Event" || type === "MusicEvent") {
      const start = String(node.startDate ?? "");
      const m = /(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/.exec(start);
      if (node.name && m) out.push({
        title: decodeEntities(node.name), date: m[1],
        time: m[2] ? `${m[2]}:${m[3]}` : null,
        url: typeof node.url === "string" ? node.url : null,
      });
    }
    Object.values(node).forEach(walk);
  };
  for (const b of blocks) {
    try { walk(JSON.parse(b.replace(/<script[^>]*>|<\/script>/gi, ""))); }
    catch { /* malformed block: skip, never guess */ }
  }
  return out;
}

// ---------------------------------------------------------------- fetching

// robots.txt verdicts cached per origin for the isolate's life;
// a venue calendar is read a few times a day at most (edge cache +
// city cache), and robots is read even less.
const robotsCache = new Map();
export const _resetRobotsCacheForTest = () => robotsCache.clear();

export function robotsAllows(robotsText, path) {
  // Minimal RFC 9309 reader for our agent: the "*" group plus any
  // group naming Encore. Longest matching rule wins; Allow beats
  // Disallow on ties. No group for us => allowed.
  let applies = false, best = null;
  for (const rawLine of String(robotsText ?? "").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const [, field, value] = m;
    if (/^user-agent$/i.test(field)) {
      applies = value.trim() === "*" || /encore/i.test(value);
      continue;
    }
    if (!applies || !/^(dis)?allow$/i.test(field)) continue;
    const rule = value.trim();
    if (!rule) continue;
    const pattern = rule.replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*").replace(/\\\$$/, "$");
    if (new RegExp(`^${pattern}`).test(path)) {
      const score = rule.length;
      if (!best || score > best.score ||
          (score === best.score && /^allow$/i.test(field)))
        best = { score, allow: /^allow$/i.test(field) };
    }
  }
  return best ? best.allow : true;
}

async function feedAllowedByRobots(feedUrl, fetchImpl) {
  const u = new URL(feedUrl);
  let text = robotsCache.get(u.origin);
  if (text === undefined) {
    try {
      const res = await fetchImpl(`${u.origin}/robots.txt`, {
        headers: { "user-agent": "Encore/1.0 (+https://encoreroo.com)" },
        signal: AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined,
      });
      text = res.status === 200 ? await res.text() : "";
    } catch { text = ""; } // unreachable robots = no restriction stated
    robotsCache.set(u.origin, text);
  }
  return robotsAllows(text, u.pathname + u.search);
}

/**
 * Fetch one venue's structured calendar.
 * -> { rows: [{title,date,time,url,image}], notes: [] }
 * Throws {reason} on HTTP/parse/robots failure; the adapter maps it
 * to the lane envelope vocabulary.
 */
export async function fetchVenueCalendar(venue, { fetchImpl = fetch } = {}) {
  if (!venue?.feed) return { rows: [], notes: ["no_feed"] };
  const { type, url } = venue.feed;
  if (!(await feedAllowedByRobots(url, fetchImpl)))
    throw Object.assign(new Error("robots"), { reason: "robots_disallowed" });
  const res = await fetchImpl(url, {
    headers: {
      "user-agent": "Encore/1.0 (+https://encoreroo.com)",
      accept: "text/html,application/xhtml+xml,text/calendar,*/*",
    },
    redirect: "follow",
    signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined,
    // Aggressive edge cache where the platform honors it.
    cf: { cacheTtl: 21600, cacheEverything: true },
  }).catch((err) => {
    throw Object.assign(new Error("connect"), {
      reason: err?.name === "TimeoutError" || err?.name === "AbortError"
        ? "upstream_timeout" : "connect",
    });
  });
  if (res.status !== 200)
    throw Object.assign(new Error("http"), { reason: `http_${res.status}` });
  const text = (await res.text()).slice(0, 2_500_000);
  let rows;
  if (type === "squarespace-events") {
    rows = parseSquarespaceEventList(text).map((r) => ({
      ...r, url: new URL(r.path, url).href,
    }));
  } else if (type === "ical") {
    rows = parseICal(text).map((r) => ({ ...r, url: r.url ?? venue.site ?? url, image: null }));
  } else if (type === "jsonld") {
    rows = parseJsonLdEvents(text).map((r) => ({ ...r, url: r.url ?? venue.site ?? url, image: null }));
  } else {
    throw Object.assign(new Error("feed type"), { reason: "unknown_feed_type" });
  }
  if (!rows.length)
    throw Object.assign(new Error("parse"), { reason: "parse" });
  return { rows, notes: [] };
}
