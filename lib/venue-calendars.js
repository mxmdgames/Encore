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
// - Curated registry rows enter by hand with canonical name,
//   aliases, city/state, coordinates, metro, and either a
//   structured feed or an honest feed:null (no-feed) status.
//   Runtime-discovered rows (lib/venue-discovery.js, 2026-12-22)
//   enter only through that module's seed/robots/identity/
//   >=3-future-events verification, serve only in on-mode canary
//   cities, and fetch through its hardened manual-redirect path;
//   this module's curated fetch path is unchanged for registry rows.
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

import { VENUE_DATA } from "./venue-registry-data.js";
export const VENUE_REGISTRY = Object.freeze(VENUE_DATA);

// Exact hosts venue-lane event URLs may carry: every registry venue's
// site/feed host (both www and bare variants), plus encoreroo.com for
// approved submitted shows with no external link. Derived from the
// registry so adding a venue row automatically allows its hearts —
// a Yucca-only hardcode refused saves for every other registry room.
export const VENUE_HOSTS = Object.freeze([...new Set([
  "encoreroo.com", "www.encoreroo.com",
  ...VENUE_REGISTRY.flatMap((v) => [v.site, v.feed?.url].flatMap((u) => {
    if (!u) return [];
    try {
      const h = new URL(u).hostname.toLowerCase();
      return [h, h.startsWith("www.") ? h.slice(4) : `www.${h}`];
    } catch { return []; }
  })),
])]);

// Generic room names that exist in many cities: never canonicalize
// globally (a "Saturn" show elsewhere is not Birmingham's Saturn).
// Qualified aliases ("Saturn Birmingham", "HQ Denver") still map.
const GENERIC_VENUE_KEYS = new Set([
  "hq", "saturn", "portal", "the met", "met", "elevation", "fete",
  "headliners", "star bar", "milestone", "the milestone", "rhizome",
  "boggs", "flicker", "passim", "pour house", "the cedar", "cedar",
  "whistle stop", "white rabbit",
].map(normVenue));
const ALIAS_INDEX = new Map();
const AMBIGUOUS = new Set();
for (const v of VENUE_REGISTRY)
  for (const a of [v.name, ...v.aliases]) {
    const k = normVenue(a);
    if (GENERIC_VENUE_KEYS.has(k)) continue;
    const prev = ALIAS_INDEX.get(k);
    if (prev && prev.slug !== v.slug) AMBIGUOUS.add(k);
    else ALIAS_INDEX.set(k, v);
  }
for (const k of AMBIGUOUS) ALIAS_INDEX.delete(k); // same-name rooms in different cities never canonicalize globally

/** Canonical registry record for a venue name variant, or null. */
export function canonicalVenue(name) {
  return ALIAS_INDEX.get(normVenue(name)) ?? null;
}

/** Canonical display name for a venue variant; unknown names pass through. */
export function canonicalVenueName(name) {
  return canonicalVenue(name)?.name ?? (typeof name === "string" ? name : null);
}

/**
 * Verified venue info ({ agePolicy?, adaAccess?, doorPolicy? }) for a venue
 * name, from the registry's optional `info` field — populated only from the
 * venue's own official website (see venue-registry-data.js). Returns null
 * when the venue is unknown or has no verified info; never guessed.
 */
export function venueInfoFor(name) {
  const info = canonicalVenue(name)?.info;
  if (!info) return null;
  const out = {};
  for (const k of ["agePolicy", "adaAccess", "doorPolicy"])
    if (typeof info[k] === "string" && info[k].trim()) out[k] = info[k].trim();
  return Object.keys(out).length ? out : null;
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
    const href = (path?.[1] ?? path?.[2] ?? /<a href="(\/[^"?]+)"/.exec(a)?.[1] ?? null);
    const date = /class="event-date" datetime="(\d{4}-\d{2}-\d{2})"/.exec(a)?.[1] ?? null;
    const timeRaw = /event-time-localized-start"[^>]*>([^<]+)</.exec(a)?.[1] ?? "";
    const image = /<img[^>]+(?:data-src|src)="(https:\/\/images\.squarespace-cdn\.com\/[^"]+)"/.exec(a)?.[1] ?? null;
    if (!title || !date || !href) continue;
    out.push({
      title, date, time: time12To24(timeRaw), path: href,
      image: image ? decodeEntities(image) : null,
    });
  }
  return out;
}

/** iCal VEVENTs -> [{title,date,time,url,location}]. Z times convert to venue tz when given. */
export function parseICal(text, tz = null) {
  const unfolded = String(text ?? "").replace(/\r?\n[ \t]/g, "");
  const out = [];
  for (const block of unfolded.split("BEGIN:VEVENT").slice(1)) {
    const get = (k) => new RegExp(`^${k}[^:\\r\\n]*:([^\\r\\n]+)`, "m").exec(block)?.[1]?.trim() ?? null;
    const title = get("SUMMARY")?.replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\n/g, " ") ?? null;
    const dtLine = /^DTSTART([^:\r\n]*):([^\r\n]+)/m.exec(block);
    const dt = dtLine?.[2]?.trim() ?? "";
    const m = /(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/.exec(dt);
    if (!title || !m) continue;
    if (/^STATUS:CANCELLED/m.test(block)) continue;
    let date = `${m[1]}-${m[2]}-${m[3]}`;
    let time = m[4] ? `${m[4]}:${m[5]}` : null;
    if (m[7] === "Z" && tz && time) {
      try {
        const d = new Date(Date.UTC(+m[1], +m[2]-1, +m[3], +m[4], +m[5]));
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23" }).formatToParts(d);
        const g = (t) => parts.find(x=>x.type===t)?.value;
        date = `${g("year")}-${g("month")}-${g("day")}`; time = `${g("hour")}:${g("minute")}`;
      } catch {}
    }
    const base = { title, date, time, url: get("URL"), location: get("LOCATION")?.replace(/\\,/g,",") ?? null };
    out.push(base);
    // Simple RRULE expansion (weekly/daily, COUNT/UNTIL, cap 60, horizon handled by adapter date filter)
    const rrule = get("RRULE");
    if (rrule) {
      const freq = /FREQ=(WEEKLY|DAILY)/.exec(rrule)?.[1];
      const interval = Number(/INTERVAL=(\d+)/.exec(rrule)?.[1] ?? 1);
      const count = Math.min(Number(/COUNT=(\d+)/.exec(rrule)?.[1] ?? 0), 60);
      const until = /UNTIL=(\d{4})(\d{2})(\d{2})/.exec(rrule);
      if (freq && (count || until)) {
        let d = new Date(`${date}T12:00:00Z`);
        for (let i=1;i<(count||60);i++) {
          d = new Date(d.getTime() + (freq==="WEEKLY"?7:1)*interval*86400000);
          const ds = d.toISOString().slice(0,10);
          if (until && ds > `${until[1]}-${until[2]}-${until[3]}`) break;
          out.push({ ...base, date: ds });
        }
      }
    }
  }
  return out;
}

/** RSS/Atom items with explicit event dates in title/description (never pubDate as showtime unless title carries date). */
export function parseRssEvents(text) {
  const out = [];
  const items = String(text ?? "").match(/<item>[\s\S]*?<\/item>|<entry>[\s\S]*?<\/entry>/g) ?? [];
  for (const it of items) {
    const pick = (tag) => decodeEntities(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`).exec(it)?.[1] ?? "");
    const title = pick("title");
    const link = pick("link") || /<link[^>]+href="([^"]+)"/.exec(it)?.[1] || null;
    const body = `${title} ${pick("description")} ${pick("summary")}`;
    const dm = /(20\d{2})-(\d{2})-(\d{2})/.exec(body) || /(\d{1,2})\/(\d{1,2})\/(20\d{2})/.exec(body);
    if (!title || !dm) continue;
    const date = dm[0].includes("-") ? dm[0] : `${dm[3]}-${dm[1].padStart(2,"0")}-${dm[2].padStart(2,"0")}`;
    out.push({ title, date, time: time12To24(body), url: link || null, location: null, image: null });
  }
  return out;
}

/** Mississippi/Polaris wlcr raw JSON. */
export function parseWlcrEvents(text) {
  try {
    const data = JSON.parse(text);
    const rows = Array.isArray(data) ? data : data.events ?? [];
    return rows.map(e => {
      const start = String(e.start?.local ?? e.start ?? e.start_date ?? e.date ?? "");
      const m = /(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(start);
      const nm = e.name?.text ?? e.name ?? e.title;
      if (!nm || !m) return null;
      return { title: decodeEntities(nm), date: m[1], time: m[2] ? `${m[2]}:${m[3]}` : null,
        url: e.url ?? e.link ?? null, location: e.venue?.name ?? e.venue ?? null, image: e.logo?.original?.url ?? e.image ?? null };
    }).filter(Boolean);
  } catch { return []; }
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
        location: typeof node.location?.name === "string" ? node.location.name
          : typeof node.location === "string" ? node.location : null,
        image: typeof node.image === "string" ? node.image
          : Array.isArray(node.image) && typeof node.image[0] === "string" ? node.image[0]
          : typeof node.image?.url === "string" ? node.image.url : null,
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

export const STATE_TZ = { AZ:"America/Phoenix",CA:"America/Los_Angeles",WA:"America/Los_Angeles",OR:"America/Los_Angeles",NV:"America/Los_Angeles",CO:"America/Denver",UT:"America/Denver",NM:"America/Denver",MT:"America/Denver",WY:"America/Denver",TX:"America/Chicago",IL:"America/Chicago",MN:"America/Chicago",WI:"America/Chicago",MO:"America/Chicago",TN:"America/Chicago",LA:"America/Chicago",OK:"America/Chicago",KS:"America/Chicago",NE:"America/Chicago",IA:"America/Chicago",AR:"America/Chicago",MS:"America/Chicago",AL:"America/Chicago",NY:"America/New_York",FL:"America/New_York",GA:"America/New_York",NC:"America/New_York",SC:"America/New_York",VA:"America/New_York",PA:"America/New_York",OH:"America/New_York",MI:"America/Detroit",MA:"America/New_York",NJ:"America/New_York",CT:"America/New_York",MD:"America/New_York",KY:"America/Kentucky/Louisville",IN:"America/Indiana/Indianapolis",AK:"America/Anchorage",HI:"Pacific/Honolulu",DE:"America/New_York",DC:"America/New_York",ID:"America/Boise",ME:"America/New_York",NH:"America/New_York",VT:"America/New_York",RI:"America/New_York",WV:"America/New_York",ND:"America/Chicago",SD:"America/Chicago",PR:"America/Puerto_Rico" };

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
    const pattern = rule.replace(/[.+^${}()|[\]\\?]/g, "\\$&")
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
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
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
  const tz = venue.tz ?? STATE_TZ[venue.state] ?? null;
  if (type === "squarespace-events") {
    rows = parseSquarespaceEventList(text).map((r) => ({
      ...r, url: new URL(r.path, url).href,
    }));
  } else if (type === "ical") {
    rows = parseICal(text, tz).map((r) => ({ ...r, url: r.url ?? venue.site ?? url, image: r.image ?? null }));
  } else if (type === "jsonld") {
    rows = parseJsonLdEvents(text).map((r) => ({ ...r, url: r.url ?? venue.site ?? url, image: r.image ?? null }));
  } else if (type === "rss") {
    rows = parseRssEvents(text).map((r) => ({ ...r, url: r.url ?? venue.site ?? url }));
  } else if (type === "wlcr-json") {
    rows = parseWlcrEvents(text).map((r) => ({ ...r, url: r.url ?? venue.site ?? url }));
  } else if (type === "jsonld-detail") {
    // Listing page enumerates event detail links; each detail carries
    // Event JSON-LD. Bounded: max 36 details, concurrency 4, robots
    // checked per origin (cached), edge cache on every fetch.
    const pattern = venue.feed.linkPattern ? new RegExp(venue.feed.linkPattern) : /\/(?:event|events|shows?)\//;
    const links = [...new Set([...text.matchAll(/href="([^"#]+)"/g)]
      .map(m => { try { return new URL(m[1], url).href; } catch { return null; } })
      .filter(u => u && new URL(u).origin === new URL(url).origin && pattern.test(new URL(u).pathname)))].slice(0, 36);
    rows = [];
    let idx = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (idx < links.length) {
        const link = links[idx++];
        if (!(await feedAllowedByRobots(link, fetchImpl))) continue;
        try {
          const dr = await fetchImpl(link, { headers: { "user-agent": "Encore/1.0 (+https://encoreroo.com)" }, redirect: "follow",
            signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
            cf: { cacheTtl: 21600, cacheEverything: true } });
          if (dr.status !== 200) continue;
          const dt = (await dr.text()).slice(0, 1_500_000);
          for (const r of parseJsonLdEvents(dt)) rows.push({ ...r, url: r.url ?? link, image: r.image ?? null });
        } catch { /* one detail failing never sinks the venue */ }
      }
    }));
  } else {
    throw Object.assign(new Error("feed type"), { reason: "unknown_feed_type" });
  }
  // Shared-feed room/location + title filters (registry data, not code)
  const locNeedle = venue.feed.locationContains?.toLowerCase();
  if (locNeedle) rows = rows.filter(r => !r.location || r.location.toLowerCase().includes(locNeedle));
  const excl = venue.feed.excludeTitleContains ?? [];
  if (excl.length) rows = rows.filter(r => !excl.some(x => r.title.toLowerCase().includes(x.toLowerCase())));
  const incl = venue.feed.titleContainsAny ?? [];
  if (incl.length) rows = rows.filter(r => incl.some(x => r.title.toLowerCase().includes(x.toLowerCase())));
  if (!rows.length)
    throw Object.assign(new Error("parse"), { reason: "parse" });
  return { rows, notes: [] };
}
