// Site-side venue-calendar auto-discovery (2026-12-22).
//
// Why: the venue lane only knew hand-registered rooms, so thin
// cities (Tucson/Cincinnati/Louisville/Colorado Springs/Albuquerque)
// had 0-1 local feeds and no automated path to learn more. This
// module is that path, run by the site itself inside the existing
// daily 9 AM checker (functions/api/saved.js) — never on a visitor
// request, never a new serverless function.
//
// How it works:
//  1. Seed capture (lib/zz-source-adapters.js): listing adapters
//     retain the official venue URL upstream already carries
//     (Songkick location.sameAs, JamBase non-ticketing offer hosts)
//     as an optional venueUrl field, validated by captureVenueUrl.
//  2. Mining: the checker fetches Songkick+JamBase pools for canary
//     cities (rotating, budgeted) and groups rows by venue.
//     Venues with >=2 listings and an official-site seed, not
//     already registry-fed, become candidates. No guessed domains:
//     a venue with no seed is recorded needs-site in the audit only.
//  3. Probe: robots.txt first, then a bounded set of known calendar
//     paths on the seed host only, parsed with the existing
//     structured parsers (JSON-LD, Squarespace event list, iCal,
//     RSS, JSON-LD detail enumeration). Every fetch goes through
//     fetchSubmitterUrl (SSRF guard, manual www/apex redirects,
//     streaming body cap). No social scraping, ever.
//  4. Verify: accept only with >=3 future titled events inside an
//     18-month horizon AND identity proof (page/rows name the venue
//     or city, or a row matches a known listing title+date) AND the
//     final host on the seed's own domain. Hijacked/parked seeds
//     (spam terms + no identity) and off-domain redirects reject.
//  5. Store: runtime registry rows + audit log in the existing
//     Upstash store. Accepted rows re-validate weekly, expire
//     after 3 consecutive failed re-probes, and rejected candidates
//     negative-cache for 30 days.
//  6. Serve: only in on-mode, only canary cities, merged into the
//     existing venue lane beside curated rows (hardened fetch).
//     Dedupe below ticketed sources is the existing merge's job.
//
// Flag: ENCORE_VENUE_DISCOVERY=off|audit|on. Unset = audit (the
// automation demonstrably runs and writes audit rows, publishes
// nothing); an invalid non-empty value = off (fail-closed on a
// typo); explicit off stops probing and serving. Serving requires
// the explicit on flip. ENCORE_VENUE_DISCOVERY_CITIES is the canary
// allowlist of SEO city slugs: unset = the five thin cities below,
// explicitly empty = no cities, otherwise exactly the listed slugs.
// Existing switches still win: ENCORE_VENUE_CALENDARS=off kills the
// whole venue lane incl. discovered rows;
// ENCORE_VENUE_CAL_<SLUG>=off kills one discovered venue
// (slug disc-<city>-<venue>). Any error anywhere in this module
// degrades to current behavior: probing skips, serving merges
// nothing, admin shows mode only. Rollback: set the flag off and
// redeploy; KV rows go inert (see docs/WORKFLOWS.md, incl. the
// <=6h cached venue-lane caveat).

import { redisCmd } from "./shared-store.js";
import {
  canonicalVenue, normVenue, parseICal, parseJsonLdEvents,
  parseRssEvents, parseSquarespaceEventList, robotsAllows,
  STATE_TZ, venueKillSwitchOff, VENUE_REGISTRY,
} from "./venue-calendars.js";
import {
  domainOf, fetchSubmitterUrl, httpsUrl, TICKET_DOMAINS,
} from "./venue-verify.js";

export const DISCOVERY_ROWS_KEY = "encore:venue-discovery:rows";
export const DISCOVERY_AUDIT_KEY = "encore:venue-discovery:audit";
export const DISCOVERY_LAST_RUN_KEY = "encore:venue-discovery:last-run";

// Canary config (city slugs + public 2dp centroids, same shape the
// SEO city table uses). This is rollout config, not a venue/event
// list: venues themselves are mined from live listings at runtime.
export const DISCOVERY_CANARY_PLACES = Object.freeze({
  tucson: { city: "Tucson", state: "AZ", lat: "32.22", lng: "-110.97" },
  cincinnati: { city: "Cincinnati", state: "OH", lat: "39.10", lng: "-84.51" },
  louisville: { city: "Louisville", state: "KY", lat: "38.25", lng: "-85.76" },
  "colorado-springs": { city: "Colorado Springs", state: "CO", lat: "38.83", lng: "-104.82" },
  albuquerque: { city: "Albuquerque", state: "NM", lat: "35.08", lng: "-106.65" },
});
export const DISCOVERY_DEFAULT_CITIES = Object.freeze(
  Object.keys(DISCOVERY_CANARY_PLACES));

/** off | audit | on. Unset/empty = audit; invalid = off. */
export function discoveryMode(env) {
  const raw = env?.ENCORE_VENUE_DISCOVERY;
  if (raw === undefined || raw === null || String(raw).trim() === "")
    return "audit";
  const v = String(raw).trim().toLowerCase();
  return v === "off" || v === "audit" || v === "on" ? v : "off";
}

/** Canary slugs. Unset = default five; explicitly empty = none. */
export function discoveryCities(env) {
  const raw = env?.ENCORE_VENUE_DISCOVERY_CITIES;
  if (raw === undefined || raw === null) return [...DISCOVERY_DEFAULT_CITIES];
  return [...new Set(String(raw).split(",")
    .map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

const slugify = (s) => normVenue(s).replace(/ /g, "-");
export const slugForCandidate = (citySlug, venueName) =>
  `disc-${citySlug}-${slugify(venueName)}`.slice(0, 80).replace(/-+$/, "");

// ------------------------------------------------------------ seed capture

// Hosts that are never a venue's own site: ticketing (TICKET_DOMAINS),
// aggregators, social, shorteners, and generic directories. A seed
// on one of these is discarded at capture, never probed.
const REJECT_SEED_DOMAINS = new Set([
  ...TICKET_DOMAINS,
  "songkick.com", "jambase.com", "eventbrite.com", "stubhub.com",
  "ticketweb.com", "ticketmaster.com", "dice.fm", "vividseats.com",
  "seatgeek.com", "bandsintown.com", "facebook.com", "instagram.com",
  "twitter.com", "x.com", "tiktok.com", "youtube.com", "youtu.be",
  "tumblr.com", "linktr.ee", "google.com", "yelp.com",
  "tripadvisor.com", "wikipedia.org", "bit.ly", "tinyurl.com",
  "t.co", "goo.gl", "rb.gy", "shorturl.at", "is.gd", "buff.ly",
  "prf.hn", "pxf.io", "link.dice.fm", "encoreroo.com",
  // Affiliate redirectors (JamBase offers carry these; the venue
  // is behind the redirect, never at this host).
  "evyy.net", "skimresources.com", "linksynergy.com",
  "anrdoezrs.net", "dpbolvw.net", "jdoqocy.com", "kqzyfj.com",
  "tkqlhce.com", "awin1.com", "shareasale.com",
]);

export const isRejectedSeedHost = (host) => {
  const domain = domainOf(`https://${String(host ?? "")}`);
  return !domain || REJECT_SEED_DOMAINS.has(domain);
};

const BAD_SEED_CHARS_RE = /[\s\u0000-\u001f\u007f\\"<>`]/;

/**
 * Validate one upstream official-venue-URL seed (string, or array of
 * candidates in preference order). Returns a normalized https URL
 * or null. Fail-open by contract: any junk shape returns null and
 * never throws, so adapters can call it inline on the core path.
 * http seeds are upgraded to https (sameAs is often http; probing
 * is https-only). Ticketing/aggregator/social/shortener hosts and
 * SSRF-shaped hosts (IP literal, localhost, internal, userinfo,
 * non-443 port) reject via the venue-verify guard.
 */
export function captureVenueUrl(values) {
  try {
    const list = Array.isArray(values) ? values.flat(2) : [values];
    for (const raw of list) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!trimmed || trimmed.length > 1000 ||
          BAD_SEED_CHARS_RE.test(trimmed)) continue;
      let url;
      try { url = new URL(trimmed); } catch { continue; }
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      url.protocol = "https:";
      url.search = ""; // seed is site identity; utm/tracking junk dies
      url.hash = "";
      const clean = httpsUrl(url.href);
      if (!clean) continue;
      if (isRejectedSeedHost(new URL(clean).hostname)) continue;
      return clean;
    }
    return null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ mining

const ADDRESS_LIKE_RE =
  /^\d+\s|^(?:\d+\s+)?(?:n|s|e|w|ne|nw|se|sw)?\s*\d*(?:st|nd|rd|th)?\s+(?:st|street|ave|avenue|blvd|boulevard|rd|road|dr|drive|ln|lane|ct|court|hwy|highway|pkwy|parkway)\b/i;
const GENERIC_VENUE_RE =
  /^(?:tba|tbd|various|multiple|online|virtual|livestream|unknown|venue|the venue|downtown|fairgrounds?|stadium|arena|theater|theatre|hall|club|bar|park|plaza|center|centre)$/i;

export const isAddressLikeVenue = (name) => {
  const n = String(name ?? "").trim();
  return !n || ADDRESS_LIKE_RE.test(n) || GENERIC_VENUE_RE.test(normVenue(n));
};

const validPair = (lat, lng) =>
  typeof lat === "number" && typeof lng === "number" &&
  Number.isFinite(lat) && Number.isFinite(lng) &&
  Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && lat !== 0 && lng !== 0;

const registrySiteDomains = () => new Set(
  VENUE_REGISTRY.flatMap((v) => [domainOf(v.site), domainOf(v.feed?.url)])
    .filter(Boolean));

/**
 * Group one city's listing pool into discovery candidates.
 * Pure. A candidate needs >=2 listings (frequency threshold) and an
 * official-site seed; frequent venues without a seed come back as
 * needsSite (audit only, never probed, domains never guessed).
 * Venues the registry already feeds are excluded.
 */
export function mineCandidates(events, { citySlug, place, today } = {}) {
  const groups = new Map();
  for (const e of Array.isArray(events) ? events : []) {
    const venue = typeof e?.venue === "string" ? e.venue.trim() : "";
    if (!venue || isAddressLikeVenue(venue)) continue;
    if (typeof e.date !== "string" || (today && e.date < today)) continue;
    const key = normVenue(venue);
    if (!key) continue;
    let g = groups.get(key);
    if (!g) {
      g = { venue, rows: [], seeds: new Map(), coords: null,
        city: null, state: null };
      groups.set(key, g);
    }
    g.rows.push(e);
    const seed = captureVenueUrl(e.venueUrl);
    if (seed) g.seeds.set(seed, (g.seeds.get(seed) ?? 0) + 1);
    if (!g.coords && validPair(e.lat, e.lng))
      g.coords = { lat: e.lat, lng: e.lng };
    if (!g.city && e.city) { g.city = e.city; g.state = e.state ?? null; }
  }
  const siteDomains = registrySiteDomains();
  const candidates = [], needsSite = [];
  for (const g of groups.values()) {
    if (g.rows.length < 2) continue;
    const registry = canonicalVenue(g.venue);
    if (registry?.feed) continue; // already served by a curated feed
    const seed = [...g.seeds.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
      ?? null;
    const base = {
      id: null, // minted below once seed/domain known
      slug: slugForCandidate(citySlug, g.venue),
      name: registry?.name ?? g.venue,
      city: g.city ?? place?.city ?? null,
      state: g.state ?? place?.state ?? null,
      lat: g.coords?.lat ?? null, lng: g.coords?.lng ?? null,
      citySlug, listingCount: g.rows.length,
      knownShows: g.rows.slice(0, 20).map((e) => ({
        title: String(e.artist ?? e.name ?? "").slice(0, 120),
        date: e.date,
      })).filter((s) => s.title),
    };
    if (!seed) { needsSite.push(base); continue; }
    if (siteDomains.has(domainOf(seed))) continue; // registry site already
    base.site = seed;
    base.id = `${domainOf(seed)}|${normVenue(g.venue)}`;
    candidates.push(base);
  }
  const byCount = (a, b) => b.listingCount - a.listingCount;
  return {
    candidates: candidates.sort(byCount),
    needsSite: needsSite.sort(byCount),
  };
}

// ------------------------------------------------------------ verification

const SPAM_RE =
  /\b(?:online casino|casino bonus|sports betting|betting odds|sportsbook|viagra|porn|adult dating|crypto casino|slots bonus|free spins)\b/i;

const todayInTz = (state, nowMs) => {
  const tz = STATE_TZ[state] ?? "America/Denver";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date(nowMs));
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
};

const addDays = (iso, days) =>
  new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000)
    .toISOString().slice(0, 10);

/** Future, titled, sane-horizon rows, deduped by title|date. */
export function futureRows(rows, today) {
  const horizon = addDays(today, 540); // placeholder-horizon guard
  const seen = new Set(), out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const title = typeof r?.title === "string" ? r.title.trim() : "";
    if (!title || typeof r.date !== "string") continue;
    if (r.date < today || r.date > horizon) continue;
    const key = `${normVenue(title)}|${r.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...r, title });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Identity proof that a probed page/feed belongs to the candidate
 * venue: page text names the venue (full name or all significant
 * tokens), or names the city plus a venue token, or a parsed row's
 * location names venue/city, or a row matches a known listing
 * title+date. Returns the basis string or null.
 */
export function identityBasis(candidate, { pageText = "", rows = [] } = {}) {
  const text = normVenue(pageText);
  const venueNorm = normVenue(candidate?.name);
  const tokens = venueNorm.split(" ")
    .filter((t) => t.length > 2 && t !== "the");
  const cityNorm = normVenue(candidate?.city);
  if (venueNorm && text.includes(venueNorm)) return "page_names_venue";
  if (tokens.length > 1 && tokens.every((t) => text.includes(t)))
    return "page_names_venue_tokens";
  if (cityNorm && tokens.length &&
      text.includes(cityNorm) && tokens.some((t) => text.includes(t)))
    return "page_names_city_and_venue";
  for (const r of rows) {
    const loc = normVenue(r.location);
    if (loc && venueNorm && (loc.includes(venueNorm) ||
        (cityNorm && loc.includes(cityNorm))))
      return "row_location_match";
  }
  const known = new Map((candidate?.knownShows ?? [])
    .map((s) => [`${normVenue(s.title)}|${s.date}`, s]));
  for (const r of rows) {
    const titleNorm = normVenue(r.title);
    for (const [key, show] of known) {
      if (show.date !== r.date) continue;
      const showNorm = normVenue(show.title);
      // Containment only for substantive titles: a 1-char row title
      // is "contained" in every known show and proves nothing.
      if (showNorm.length >= 4 && titleNorm.length >= 4 &&
          (titleNorm.includes(showNorm) ||
           showNorm.includes(titleNorm))) return "known_show_match";
      void key;
    }
  }
  return null;
}

/**
 * Pure accept/reject decision for one probed feed.
 * -> { accepted, reason, futureCount, identity }
 */
export function verifyDiscoveredRows(candidate, {
  rows = [], pageText = "", finalUrl = null, today,
} = {}) {
  const future = futureRows(rows, today);
  if (finalUrl && candidate?.site &&
      domainOf(finalUrl) !== domainOf(candidate.site))
    return { accepted: false, reason: "off_domain_redirect",
      futureCount: future.length, identity: null };
  const identity = identityBasis(candidate, { pageText, rows: future });
  if (!identity) {
    const spam = SPAM_RE.test(pageText) ||
      future.some((r) => SPAM_RE.test(r.title));
    return { accepted: false,
      reason: spam ? "hijacked_or_spam" : "identity_mismatch",
      futureCount: future.length, identity: null };
  }
  if (future.length < 3)
    return { accepted: false, reason: "too_few_future_events",
      futureCount: future.length, identity };
  return { accepted: true, reason: "verified",
    futureCount: future.length, identity };
}

// ------------------------------------------------------------ probing

const PROBE_PATHS = [
  "/events", "/events/", "/calendar", "/calendar/", "/shows",
  "/shows/", "/", "/events/?ical=1", "/calendar/?ical=1",
  "/?ical=1", "/events/feed",
];
const DETAIL_LINK_RE = /\/(?:event|events|show|shows|calendar)\/[^/]+\/?$/i;

const stripTags = (html) => String(html ?? "")
  .replace(/<script[\s\S]*?<\/script>/gi, " ")
  .replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/\s+/g, " ")
  .slice(0, 20_000);

const parseAll = (text, url) => {
  const rows = [
    ...parseJsonLdEvents(text).map((r) => ({ ...r, _type: "jsonld" })),
    ...parseSquarespaceEventList(text).map((r) => ({
      ...r, _type: "squarespace-events",
      url: (() => { try { return new URL(r.path, url).href; } catch { return url; } })(),
    })),
    ...parseICal(text).map((r) => ({ ...r, _type: "ical" })),
    ...parseRssEvents(text).map((r) => ({ ...r, _type: "rss" })),
  ];
  return rows;
};

const feedTypeOf = (rows) => {
  const counts = {};
  for (const r of rows) counts[r._type] = (counts[r._type] ?? 0) + 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0]
    ?? "jsonld";
};

/**
 * Probe one candidate's official site for a structured calendar.
 * Robots first; seed host only; bounded fetches via the shared
 * budget ({remaining}) and deadline. Never throws.
 * -> { accepted, reason, feed?, futureCount, identity, evidence }
 */
export async function probeCandidate(candidate, {
  fetchImpl = fetch, nowMs = Date.now(), budget = { remaining: 40 },
  deadlineMs = Date.now() + 8000,
} = {}) {
  const fail = (reason, extra = {}) => ({
    accepted: false, reason, futureCount: 0, identity: null,
    evidence: {}, ...extra,
  });
  const seed = captureVenueUrl(candidate?.site);
  if (!seed) return fail("bad_seed");
  const origin = new URL(seed).origin;
  const today = todayInTz(candidate.state, nowMs);
  const spend = () => {
    if (budget.remaining <= 0 || Date.now() > deadlineMs) return false;
    budget.remaining--;
    return true;
  };
  // Robots first (explicit disallow respected; unreachable robots
  // states no restriction, same posture as the curated lane).
  let robotsText = "";
  if (spend()) {
    robotsText = await fetchSubmitterUrl(`${origin}/robots.txt`,
      fetchImpl, { cap: 65_536, timeoutMs: 4000 })
      .then((r) => (r.status === 200 ? r.text : ""))
      .catch(() => "");
  }
  const seedPath = new URL(seed).pathname;
  const paths = [...new Set([
    ...(seedPath && seedPath !== "/" ? [seedPath] : []),
    ...PROBE_PATHS,
  ])];
  let best = null; // best partial verdict for the audit reason
  let robotsBlocked = 0, fetched = 0;
  const queue = [...paths];
  const queued = new Set(queue);
  while (queue.length) {
    const path = queue.shift();
    const url = `${origin}${path}`;
    if (!robotsAllows(robotsText, path)) { robotsBlocked++; continue; }
    if (!spend()) break;
    let page;
    try {
      page = await fetchSubmitterUrl(url, fetchImpl, {
        cap: 1_500_000, timeoutMs: 6000,
        accept: "text/html,text/calendar,application/rss+xml,*/*",
      });
    } catch (err) {
      if (!best) best = fail(err?.reason === "redirect"
        ? "off_domain_redirect" : "fetch_failed");
      continue;
    }
    fetched++;
    if (page.status !== 200 || page.oversized) {
      if (!best) best = fail(page.oversized ? "oversized" : `http_${page.status}`);
      continue;
    }
    const contentType = page.res?.headers?.get?.("content-type") ?? "";
    if (/^image\//i.test(contentType)) {
      if (!best) best = fail("seed_not_html");
      continue;
    }
    const text = page.text;
    const pageText = stripTags(text);
    // RSS/iCal autodiscovery from the page itself (same host only).
    for (const m of text.matchAll(
        /<link[^>]+rel=["']alternate["'][^>]*>/gi)) {
      const href = /href=["']([^"']+)["']/i.exec(m[0])?.[1];
      const type = /type=["']([^"']+)["']/i.exec(m[0])?.[1] ?? "";
      if (!href || !/(rss|atom|calendar)/i.test(type)) continue;
      try {
        const u = new URL(href, page.finalUrl);
        if (u.origin === origin && !queued.has(u.pathname + u.search)) {
          queued.add(u.pathname + u.search);
          queue.push(u.pathname + u.search);
        }
      } catch { /* junk href: skip */ }
    }
    let rows = parseAll(text, page.finalUrl);
    let feed = null;
    let verdict = verifyDiscoveredRows(candidate, {
      rows, pageText, finalUrl: page.finalUrl, today,
    });
    if (verdict.accepted) {
      feed = { type: feedTypeOf(futureRows(rows, today)), url: page.finalUrl };
    } else if (verdict.identity && verdict.futureCount < 3) {
      // Listing page may enumerate detail pages carrying JSON-LD.
      const links = [...new Set(
        [...text.matchAll(/href="([^"#]+)"/g)]
          .map((m) => {
            try { return new URL(m[1], page.finalUrl); } catch { return null; }
          })
          .filter((u) => u && u.origin === origin &&
            DETAIL_LINK_RE.test(u.pathname))
          .map((u) => u.href))].slice(0, 12);
      if (links.length >= 3) {
        const detailRows = [];
        for (const link of links) {
          const u = new URL(link);
          if (!robotsAllows(robotsText, u.pathname + u.search)) continue;
          if (!spend()) break;
          try {
            const d = await fetchSubmitterUrl(link, fetchImpl, {
              cap: 1_500_000, timeoutMs: 6000,
            });
            if (d.status !== 200) continue;
            for (const r of parseJsonLdEvents(d.text))
              detailRows.push({ ...r, url: r.url ?? link, _type: "jsonld-detail" });
          } catch { /* one detail failing never sinks the probe */ }
        }
        if (detailRows.length) {
          const v2 = verifyDiscoveredRows(candidate, {
            rows: detailRows, pageText, finalUrl: page.finalUrl, today,
          });
          if (v2.accepted || v2.futureCount > verdict.futureCount) {
            rows = detailRows;
            verdict = v2;
            if (v2.accepted) {
              const seg = new URL(links[0]).pathname.split("/")[1];
              feed = {
                type: "jsonld-detail", url: page.finalUrl,
                linkPattern: `^/${seg}/[^/]+/?$`,
              };
            }
          }
        }
      }
    }
    const result = {
      accepted: verdict.accepted, reason: verdict.reason,
      futureCount: verdict.futureCount, identity: verdict.identity,
      ...(feed ? { feed } : {}),
      evidence: {
        probedUrl: page.finalUrl, robots: "allowed",
        sampleTitles: futureRows(rows, today).slice(0, 5)
          .map((r) => `${r.date} ${r.title}`.slice(0, 140)),
      },
    };
    if (verdict.accepted) return result;
    if (!best || result.futureCount > (best.futureCount ?? 0) ||
        (result.identity && !best.identity)) best = result;
  }
  if (!fetched && robotsBlocked > 0) return fail("robots_disallowed");
  return best ?? fail("no_structured_events");
}

// ------------------------------------------------------------ store

const parseHash = (raw) => {
  const out = new Map();
  const put = (k, v) => {
    try { out.set(String(k), JSON.parse(v)); } catch { /* skip corrupt */ }
  };
  if (Array.isArray(raw))
    for (let i = 1; i < raw.length; i += 2) put(raw[i - 1], raw[i]);
  else if (raw && typeof raw === "object")
    for (const [k, v] of Object.entries(raw)) put(k, v);
  return out;
};

export async function readDiscoveryRows(store, fetchImpl = fetch) {
  if (!store) return new Map();
  const raw = await redisCmd(store, ["HGETALL", DISCOVERY_ROWS_KEY], fetchImpl);
  return parseHash(raw);
}

async function writeRow(store, row, fetchImpl) {
  await redisCmd(store,
    ["HSET", DISCOVERY_ROWS_KEY, row.id, JSON.stringify(row)], fetchImpl);
}

async function appendAudit(store, entry, fetchImpl) {
  await redisCmd(store, ["LPUSH", DISCOVERY_AUDIT_KEY,
    JSON.stringify(entry)], fetchImpl).catch(() => {});
  await redisCmd(store, ["LTRIM", DISCOVERY_AUDIT_KEY, 0, 999], fetchImpl)
    .catch(() => {});
}

const iso = (ms) => new Date(ms).toISOString();
const DAY_MS = 86_400_000;

/**
 * One budgeted discovery run (daily checker). Mines canary pools,
 * probes new candidates and due re-validations, writes rows+audit.
 * Publishes nothing by itself: serving is gated separately on
 * on-mode. Never throws; every failure is a counted skip.
 */
export async function runDiscovery({
  store, env = {}, fetchImpl = fetch, sourceImpl, poolImpl,
  nowMs = Date.now(), budgetMs = 8000, maxProbes = 5,
  maxFetches = 40, maxCities = 2,
} = {}) {
  const mode = discoveryMode(env);
  const cities = discoveryCities(env);
  const summary = {
    mode, cities, mined: 0, needsSite: 0, probed: 0,
    accepted: 0, rejected: 0, revalidated: 0, expired: 0,
    skipped: null,
  };
  if (mode === "off") { summary.skipped = "flag_off"; return summary; }
  if (!store) { summary.skipped = "store_unavailable"; return summary; }
  if (!cities.length) { summary.skipped = "no_canary_cities"; return summary; }
  const deadlineMs = Date.now() + budgetMs;
  const budget = { remaining: maxFetches };
  try {
    const rows = await readDiscoveryRows(store, fetchImpl);
    const queue = [];
    // Due re-validations first: accepted rows probed >7d ago.
    for (const row of rows.values()) {
      if (row.status !== "accepted") continue;
      const last = Date.parse(row.lastProbeAt ?? "") || 0;
      if (nowMs - last >= 7 * DAY_MS) queue.push({ candidate: row, revalidate: true });
    }
    // Mine canary pools (rotating start so every city gets turns).
    // poolImpl (checker) reads the shared city cache: live lane
    // calls measured ~12s for one city, which would bust the
    // checker budget; SEO/sitemap/app traffic keeps those cache
    // entries warm. sourceImpl live mining remains for tests and
    // manual runs. A cold cache mines nothing that day and the
    // summary says so (cacheCold), never a silent zero.
    if (typeof poolImpl === "function" ||
        typeof sourceImpl === "function") {
      const day = Math.floor(nowMs / DAY_MS);
      const ordered = cities.map((_, i) => cities[(day + i) % cities.length]);
      let citiesMined = 0;
      for (const slug of ordered) {
        if (citiesMined >= maxCities || Date.now() > deadlineMs) break;
        const place = DISCOVERY_CANARY_PLACES[slug];
        if (!place) continue; // unknown slug: no place config to mine
        citiesMined++;
        const today = todayInTz(place.state, nowMs);
        let events;
        if (typeof poolImpl === "function") {
          events = await poolImpl(slug, place).catch(() => null);
          if (!Array.isArray(events) || !events.length) {
            summary.cacheCold = (summary.cacheCold ?? 0) + 1;
            continue;
          }
        } else {
          const pools = await Promise.allSettled([
            sourceImpl("songkick", { ...place }, { fetchImpl, now: nowMs, env }),
            sourceImpl("jambase", { ...place }, { fetchImpl, now: nowMs, env }),
          ]);
          events = pools.flatMap((p) =>
            p.status === "fulfilled" ? p.value?.events ?? [] : []);
        }
        const { candidates, needsSite } = mineCandidates(events, {
          citySlug: slug, place, today,
        });
        summary.mined += candidates.length;
        summary.needsSite += needsSite.length;
        for (const c of candidates) {
          const existing = rows.get(c.id);
          if (existing?.status === "accepted") continue;
          if (existing && Date.parse(existing.expiresAt ?? "") > nowMs)
            continue; // negative cache still fresh
          queue.push({ candidate: c, revalidate: false });
        }
        for (const n of needsSite.slice(0, 5)) {
          await appendAudit(store, {
            at: iso(nowMs), action: "needs_site", citySlug: slug,
            venue: n.name, listingCount: n.listingCount,
          }, fetchImpl);
        }
      }
    }
    // Probe queue, bounded.
    for (const item of queue) {
      if (summary.probed >= maxProbes || Date.now() > deadlineMs ||
          budget.remaining <= 0) break;
      const c = item.candidate;
      summary.probed++;
      if (item.revalidate) summary.revalidated++;
      const result = await probeCandidate(c, {
        fetchImpl, nowMs, budget, deadlineMs,
      }).catch(() => ({ accepted: false, reason: "probe_failed",
        futureCount: 0, identity: null, evidence: {} }));
      const prior = rows.get(c.id);
      let row;
      if (result.accepted) {
        summary.accepted++;
        row = {
          ...c, status: "accepted", reason: result.reason,
          feed: result.feed, failures: 0,
          firstSeenAt: prior?.firstSeenAt ?? iso(nowMs),
          lastProbeAt: iso(nowMs),
          expiresAt: iso(nowMs + 14 * DAY_MS),
          evidence: { ...result.evidence, identity: result.identity,
            futureCount: result.futureCount },
        };
      } else if (item.revalidate) {
        const failures = (prior?.failures ?? 0) + 1;
        const expired = failures >= 3;
        if (expired) summary.expired++; else summary.rejected++;
        row = {
          ...prior, failures,
          status: expired ? "expired" : "accepted",
          reason: result.reason, lastProbeAt: iso(nowMs),
          // A failing accepted row stops serving at its existing
          // expiry (<=14d from last success) even before 3 strikes.
          expiresAt: expired ? iso(nowMs + 30 * DAY_MS) : prior.expiresAt,
          evidence: { ...(prior.evidence ?? {}),
            lastFailure: result.reason, identity: result.identity },
        };
      } else {
        summary.rejected++;
        row = {
          ...c, status: "rejected", reason: result.reason,
          feed: null, failures: 0,
          firstSeenAt: prior?.firstSeenAt ?? iso(nowMs),
          lastProbeAt: iso(nowMs),
          expiresAt: iso(nowMs + 30 * DAY_MS),
          evidence: { ...result.evidence, identity: result.identity,
            futureCount: result.futureCount },
        };
      }
      rows.set(row.id, row);
      await writeRow(store, row, fetchImpl).catch(() => {});
      await appendAudit(store, {
        at: iso(nowMs),
        action: result.accepted ? "accepted"
          : item.revalidate ? "revalidation_failed" : "rejected",
        citySlug: row.citySlug, venue: row.name, slug: row.slug,
        site: row.site, feed: row.feed ?? null, reason: result.reason,
        futureCount: result.futureCount, identity: result.identity,
      }, fetchImpl);
    }
    await redisCmd(store, ["SET", DISCOVERY_LAST_RUN_KEY,
      JSON.stringify({ at: iso(nowMs), ...summary })], fetchImpl)
      .catch(() => {});
  } catch {
    summary.skipped = summary.skipped ?? "run_failed";
  }
  return summary;
}

// ------------------------------------------------------------ serving

const placeSlug = (place) => {
  const city = normVenue(place?.city);
  const state = String(place?.state ?? "").toUpperCase();
  for (const [slug, p] of Object.entries(DISCOVERY_CANARY_PLACES))
    if (normVenue(p.city) === city && p.state === state) return slug;
  return city.replace(/ /g, "-");
};

/**
 * Accepted runtime-registry venues serving this place. On-mode +
 * canary only; audit/off return [] without touching the store, so
 * the venue lane is byte-identical until the explicit on flip.
 * Any error -> [] (current behavior).
 */
export async function discoveredVenuesForPlace({
  store, env = {}, place, fetchImpl = fetch, nowMs = Date.now(),
} = {}) {
  try {
    if (discoveryMode(env) !== "on") return [];
    const slug = placeSlug(place);
    if (!discoveryCities(env).includes(slug)) return [];
    if (!store) return [];
    const rows = await readDiscoveryRows(store, fetchImpl);
    const out = [];
    for (const row of rows.values()) {
      if (row.status !== "accepted" || row.citySlug !== slug) continue;
      if (!(Date.parse(row.expiresAt ?? "") > nowMs)) continue;
      if (!row.feed?.url || !row.feed?.type) continue;
      if (venueKillSwitchOff(row, env)) continue;
      out.push({
        slug: row.slug, name: row.name, city: row.city,
        state: row.state, lat: row.lat, lng: row.lng,
        site: row.site, feed: row.feed, discovered: true,
        metroCities: [`${normVenue(row.city)}|${row.state}`],
        aliases: [],
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ------------------------------------------------------------ admin audit

/** venueCoverage.discovery block. Allowlisted fields; never throws. */
export async function discoveryAdminSummary({
  store, env = {}, fetchImpl = fetch,
} = {}) {
  const base = { mode: discoveryMode(env), cities: discoveryCities(env) };
  if (!store) return { ...base, counts: null, error: "store_unavailable" };
  try {
    const [rows, auditRaw, lastRunRaw] = await Promise.all([
      readDiscoveryRows(store, fetchImpl),
      redisCmd(store, ["LRANGE", DISCOVERY_AUDIT_KEY, 0, 19], fetchImpl)
        .catch(() => []),
      redisCmd(store, ["GET", DISCOVERY_LAST_RUN_KEY], fetchImpl)
        .catch(() => null),
    ]);
    const counts = { accepted: 0, rejected: 0, expired: 0, total: 0 };
    const venues = [];
    for (const row of rows.values()) {
      counts.total++;
      if (counts[row.status] !== undefined) counts[row.status]++;
      venues.push({
        slug: row.slug, name: row.name, city: row.city,
        state: row.state, citySlug: row.citySlug, site: row.site,
        feed: row.feed ?? null, status: row.status,
        reason: row.reason ?? null, listingCount: row.listingCount ?? null,
        lastProbeAt: row.lastProbeAt ?? null,
        expiresAt: row.expiresAt ?? null,
        failures: row.failures ?? 0,
        identity: row.evidence?.identity ?? null,
        futureCount: row.evidence?.futureCount ?? null,
      });
    }
    venues.sort((a, b) =>
      String(b.lastProbeAt).localeCompare(String(a.lastProbeAt)));
    const audit = (Array.isArray(auditRaw) ? auditRaw : []).map((raw) => {
      try { return JSON.parse(raw); } catch { return null; }
    }).filter(Boolean);
    let lastRun = null;
    try { lastRun = lastRunRaw ? JSON.parse(lastRunRaw) : null; }
    catch { lastRun = null; }
    return { ...base, counts, venues: venues.slice(0, 50), audit, lastRun };
  } catch {
    return { ...base, counts: null, error: "store_unavailable" };
  }
}

// ------------------------------------------------------------ serving fetch

const SAFE_LINK_PATTERN_RE = /^\^\/[a-z0-9\-_/]+\[\^\/\]\+\/\?\$$/;

/**
 * Fetch one discovered venue's calendar through the hardened path:
 * SSRF-validated URL, robots first, manual www/apex redirects only
 * (an off-host redirect target is never fetched), streaming body
 * cap, same-origin detail links. Curated registry rows keep using
 * fetchVenueCalendar unchanged. Throws {reason} like it does.
 */
export async function fetchDiscoveredCalendar(venue, {
  fetchImpl = fetch,
} = {}) {
  const feed = venue?.feed;
  const url = httpsUrl(feed?.url);
  if (!feed || !url)
    throw Object.assign(new Error("bad feed"), { reason: "bad_feed_url" });
  const origin = new URL(url).origin;
  const robotsText = await fetchSubmitterUrl(`${origin}/robots.txt`,
    fetchImpl, { cap: 65_536, timeoutMs: 4000 })
    .then((r) => (r.status === 200 ? r.text : ""))
    .catch(() => "");
  const u = new URL(url);
  if (!robotsAllows(robotsText, u.pathname + u.search))
    throw Object.assign(new Error("robots"), { reason: "robots_disallowed" });
  let page;
  try {
    page = await fetchSubmitterUrl(url, fetchImpl, {
      cap: 1_500_000, timeoutMs: 8000,
      accept: "text/html,text/calendar,application/rss+xml,*/*",
    });
  } catch (err) {
    throw Object.assign(new Error("connect"), {
      reason: err?.reason === "redirect" ? "redirect"
        : err?.name === "TimeoutError" || err?.name === "AbortError"
          ? "upstream_timeout" : "connect",
    });
  }
  if (page.status !== 200)
    throw Object.assign(new Error("http"), { reason: `http_${page.status}` });
  if (page.oversized)
    throw Object.assign(new Error("oversized"), { reason: "oversized" });
  const text = page.text;
  let rows;
  if (feed.type === "squarespace-events") {
    rows = parseSquarespaceEventList(text).map((r) => ({
      ...r, url: new URL(r.path, page.finalUrl).href,
    }));
  } else if (feed.type === "ical") {
    rows = parseICal(text, STATE_TZ[venue.state] ?? null)
      .map((r) => ({ ...r, url: r.url ?? venue.site ?? url, image: null }));
  } else if (feed.type === "jsonld") {
    rows = parseJsonLdEvents(text)
      .map((r) => ({ ...r, url: r.url ?? venue.site ?? url }));
  } else if (feed.type === "rss") {
    rows = parseRssEvents(text)
      .map((r) => ({ ...r, url: r.url ?? venue.site ?? url }));
  } else if (feed.type === "jsonld-detail") {
    const pattern = typeof feed.linkPattern === "string" &&
        SAFE_LINK_PATTERN_RE.test(feed.linkPattern)
      ? new RegExp(feed.linkPattern) : DETAIL_LINK_RE;
    const links = [...new Set(
      [...text.matchAll(/href="([^"#]+)"/g)]
        .map((m) => {
          try { return new URL(m[1], page.finalUrl); } catch { return null; }
        })
        .filter((x) => x && x.origin === origin && pattern.test(x.pathname))
        .map((x) => x.href))].slice(0, 24);
    rows = [];
    let idx = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (idx < links.length) {
        const link = links[idx++];
        const lu = new URL(link);
        if (!robotsAllows(robotsText, lu.pathname + lu.search)) continue;
        try {
          const d = await fetchSubmitterUrl(link, fetchImpl, {
            cap: 1_500_000, timeoutMs: 8000,
          });
          if (d.status !== 200) continue;
          for (const r of parseJsonLdEvents(d.text))
            rows.push({ ...r, url: r.url ?? link });
        } catch { /* one detail failing never sinks the venue */ }
      }
    }));
  } else {
    throw Object.assign(new Error("feed type"),
      { reason: "unknown_feed_type" });
  }
  if (!rows.length)
    throw Object.assign(new Error("parse"), { reason: "parse" });
  return { rows, notes: [] };
}
