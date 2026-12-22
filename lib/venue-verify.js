// Venue claim + show verification (2026-12-21).
//
// ELI5: anyone can claim "I run this venue" and submit shows, but
// nothing publishes on their word alone. The site cross-checks
// proof that is hard to fake cheaply, scores it into a tier, and a
// human approves in the admin queue. Only approved shows publish,
// carrying a verified-venue badge.
//
// Signals (each recorded on the record for the reviewer):
//  + email domain == official site domain (they control venue mail)
//  + calendar URL on the official domain, fetched live, and the
//    submitted show actually appears on it (artist + date match)
//  + ticket link on a known ticketing domain or the venue domain
//  + venue already in the curated registry
//  - free-mail contact, link shorteners, duplicate of a pending/
//    approved show, calendar unreachable or show absent from it
//
// Tiers: "verified" (calendar match, or domain email + on-domain
// calendar), "strong" (domain email or known ticket domain),
// "review" (some proof), "weak" (word only). Tier never publishes;
// it only sorts/explains the queue. Approval is always human.
//
// Storage (same Upstash store, no new function):
//  encore:venue-claims            hash id -> claim JSON
//  encore:submissions:pending     list (existing, now with ids)
//  encore:submissions:approved    list, read by the venue lane
//  encore:submissions:audit       list, every review decision
// Kill switch: ENCORE_VENUE_SUBMIT=off stops claim+submit intake
// and approved-show publishing.

import { redisCmd } from "./shared-store.js";
import {
  canonicalVenue, normVenue, parseICal, parseJsonLdEvents,
  parseRssEvents, parseSquarespaceEventList, robotsAllows,
} from "./venue-calendars.js";

export const CLAIMS_KEY = "encore:venue-claims";
export const APPROVED_KEY = "encore:submissions:approved";
export const AUDIT_KEY = "encore:submissions:audit";
export const PENDING_KEY = "encore:submissions:pending";

export const venueSubmitOff = (env) =>
  String(env?.ENCORE_VENUE_SUBMIT ?? "").trim().toLowerCase() === "off";

const FREE_MAIL = new Set(["gmail.com", "yahoo.com", "hotmail.com",
  "outlook.com", "icloud.com", "aol.com", "proton.me", "protonmail.com"]);
const SHORTENERS = new Set(["bit.ly", "tinyurl.com", "t.co", "goo.gl",
  "rb.gy", "shorturl.at", "is.gd", "buff.ly"]);
export const TICKET_DOMAINS = new Set(["ticketmaster.com", "livenation.com",
  "axs.com", "etix.com", "eventbrite.com", "dice.fm", "seetickets.us",
  "ticketweb.com", "stubhub.com", "vividseats.com", "seatgeek.com",
  "tixr.com", "showclix.com", "prekindle.com", "holdmyticket.com",
  "freshtix.com", "squadup.com", "universe.com", "ticketleap.com",
  "brownpapertickets.com", "eventim.com", "songkick.com", "bandsintown.com"]);

/** Registrable-ish domain: strip www, keep last 2 labels (3 for co.uk class). */
export function domainOf(value) {
  let host = "";
  try { host = new URL(String(value)).hostname.toLowerCase(); }
  catch {
    const m = /@([a-z0-9.-]+)$/i.exec(String(value ?? "").trim());
    host = m ? m[1].toLowerCase() : "";
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  if (!host || !host.includes(".")) return null;
  const parts = host.split(".");
  const twoLevel = /^(co|com|org|net|ac|gov)\.[a-z]{2}$/.test(parts.slice(-2).join("."));
  return parts.slice(twoLevel ? -3 : -2).join(".");
}

const httpsUrl = (v) => {
  if (v == null || v === "") return null;
  try {
    const u = new URL(String(v));
    if (u.protocol !== "https:" || u.username || u.password) return undefined;
    // SSRF guard: no IP literals, no localhost/internal names.
    if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname.includes(":") ||
        /^(localhost|.*\.(local|internal|lan))$/i.test(u.hostname))
      return undefined;
    return u.href.slice(0, 1000);
  } catch { return undefined; }
};
export { httpsUrl };

/**
 * Score verification signals -> { tier, score, signals[] }.
 * Pure; checks object carries booleans gathered by gatherSignals.
 */
export function scoreVerification(c = {}) {
  const signals = [];
  let score = 0;
  const add = (points, label) => { score += points; signals.push(label); };
  if (c.calendarShowMatch) add(50, "show found on venue calendar");
  if (c.emailDomainMatch) add(30, "contact email is on the venue domain");
  if (c.calendarOnDomain) add(15, "calendar URL is on the venue domain");
  if (c.calendarEventsFound > 0) add(10, `calendar readable (${c.calendarEventsFound} events)`);
  if (c.ticketKnownDomain) add(15, "ticket link on a known ticketing site");
  if (c.ticketOnDomain) add(10, "ticket link on the venue domain");
  if (c.inRegistry) add(10, "venue already in Encore registry");
  if (c.siteReachable) add(5, "official site reachable");
  if (c.freeMail) add(-10, "contact is free-mail (gmail class)");
  if (c.shortenerLink) add(-20, "link shortener used");
  if (c.duplicate) add(-30, "duplicate of an existing submission");
  if (c.calendarChecked && !c.calendarShowMatch && c.calendarEventsFound > 0)
    add(-15, "show NOT found on the venue calendar");
  const tier = c.calendarShowMatch ||
      (c.emailDomainMatch && c.calendarOnDomain) ? "verified"
    : score >= 30 ? "strong" : score >= 10 ? "review" : "weak";
  return { tier, score, signals };
}

/** Fetch a calendar URL and look for the submitted show. Robots respected. */
export async function crossCheckCalendar(calendarUrl, { artist, date }, fetchImpl = fetch) {
  const out = { checked: false, eventsFound: 0, showMatch: false, reason: null };
  const url = httpsUrl(calendarUrl);
  if (!url) { out.reason = "bad_url"; return out; }
  try {
    const origin = new URL(url).origin;
    const robots = await fetchImpl(`${origin}/robots.txt`, {
      headers: { "user-agent": "Encore/1.0 (+https://encoreroo.com)" },
      signal: AbortSignal.timeout?.(4000),
    }).then(async (r) => (r.status === 200 ? r.text() : "")).catch(() => "");
    const u = new URL(url);
    if (!robotsAllows(robots, u.pathname + u.search)) {
      out.reason = "robots_disallowed"; return out;
    }
    const res = await fetchImpl(url, {
      headers: { "user-agent": "Encore/1.0 (+https://encoreroo.com)",
        accept: "text/html,text/calendar,application/rss+xml,*/*" },
      redirect: "follow", signal: AbortSignal.timeout?.(8000),
    });
    if (res.status !== 200) { out.reason = `http_${res.status}`; return out; }
    const text = (await res.text()).slice(0, 1_500_000);
    const rows = [
      ...parseJsonLdEvents(text), ...parseSquarespaceEventList(text),
      ...parseICal(text), ...parseRssEvents(text),
    ];
    out.checked = true;
    out.eventsFound = rows.length;
    const artistNorm = normVenue(artist);
    const tokens = artistNorm.split(" ").filter((t) => t.length > 2);
    out.showMatch = rows.some((r) => {
      if (r.date !== date) return false;
      const title = normVenue(r.title);
      return title.includes(artistNorm) ||
        (tokens.length > 0 && tokens.every((t) => title.includes(t)));
    });
    return out;
  } catch { out.reason = "fetch_failed"; return out; }
}

/**
 * Gather every signal for a claim/show pair. Network checks are
 * bounded (site HEAD-ish GET + calendar) and failure is a signal,
 * never a throw.
 */
export async function gatherSignals({ claim, show, duplicate = false }, fetchImpl = fetch) {
  const siteDomain = domainOf(claim?.officialSite);
  const emailDomain = domainOf(claim?.contactEmail ?? show?.contact);
  const calendarDomain = domainOf(claim?.calendarUrl);
  const ticketDomain = domainOf(show?.link);
  const checks = {
    emailDomainMatch: Boolean(siteDomain && emailDomain === siteDomain),
    freeMail: Boolean(emailDomain && FREE_MAIL.has(emailDomain)),
    calendarOnDomain: Boolean(siteDomain && calendarDomain === siteDomain),
    ticketKnownDomain: Boolean(ticketDomain && TICKET_DOMAINS.has(ticketDomain)),
    ticketOnDomain: Boolean(siteDomain && ticketDomain === siteDomain),
    shortenerLink: Boolean(ticketDomain && SHORTENERS.has(ticketDomain)),
    inRegistry: Boolean(canonicalVenue(claim?.venue ?? show?.venue ?? "")),
    duplicate, siteReachable: false,
    calendarChecked: false, calendarEventsFound: 0, calendarShowMatch: false,
  };
  if (claim?.officialSite) {
    try {
      const r = await fetchImpl(claim.officialSite, {
        headers: { "user-agent": "Encore/1.0 (+https://encoreroo.com)" },
        redirect: "follow", signal: AbortSignal.timeout?.(6000),
      });
      checks.siteReachable = r.status >= 200 && r.status < 400;
      await r.text().catch(() => "");
    } catch { /* unreachable is the signal */ }
  }
  if (claim?.calendarUrl && show) {
    const cc = await crossCheckCalendar(claim.calendarUrl, show, fetchImpl);
    checks.calendarChecked = cc.checked;
    checks.calendarEventsFound = cc.eventsFound;
    checks.calendarShowMatch = cc.showMatch;
    checks.calendarReason = cc.reason;
  }
  return checks;
}

export const newId = (prefix) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** Duplicate key: same artist+venue+date already pending or approved. */
export const showKey = (s) =>
  `${normVenue(s?.artist)}|${normVenue(s?.venue)}|${s?.date ?? ""}`;

export async function listJson(store, key, fetchImpl = fetch, cap = 500) {
  const rows = await redisCmd(store, ["LRANGE", key, 0, cap - 1], fetchImpl);
  return (Array.isArray(rows) ? rows : []).map((r) => {
    try { return JSON.parse(r); } catch { return null; }
  }).filter(Boolean);
}

export async function isDuplicateShow(store, show, fetchImpl = fetch) {
  const key = showKey(show);
  for (const listKey of [PENDING_KEY, APPROVED_KEY]) {
    const rows = await listJson(store, listKey, fetchImpl).catch(() => []);
    if (rows.some((r) => showKey(r) === key)) return true;
  }
  return false;
}

export async function storeClaim(store, claim, fetchImpl = fetch) {
  await redisCmd(store, ["HSET", CLAIMS_KEY, claim.id, JSON.stringify(claim)], fetchImpl);
  return claim;
}

export async function listClaims(store, fetchImpl = fetch) {
  const raw = await redisCmd(store, ["HGETALL", CLAIMS_KEY], fetchImpl).catch(() => null);
  const out = [];
  if (Array.isArray(raw))
    for (let i = 1; i < raw.length; i += 2) {
      try { out.push(JSON.parse(raw[i])); } catch { /* skip corrupt */ }
    }
  else if (raw && typeof raw === "object")
    for (const v of Object.values(raw)) {
      try { out.push(JSON.parse(v)); } catch { /* skip corrupt */ }
    }
  return out.sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
}

async function audit(store, entry, fetchImpl) {
  await redisCmd(store, ["LPUSH", AUDIT_KEY, JSON.stringify(entry)], fetchImpl)
    .catch(() => {});
  await redisCmd(store, ["LTRIM", AUDIT_KEY, 0, 999], fetchImpl).catch(() => {});
}

/**
 * Human review decision. Approve moves a pending show to the
 * approved list (the venue lane publishes from there) and marks
 * its claim verified; reject drops it. Every decision is audited.
 * -> { ok, action, id } | { error }
 */
export async function reviewSubmission(store, { id, action, note }, fetchImpl = fetch) {
  if (!["approve", "reject"].includes(action)) return { error: "bad action" };
  const pending = await listJson(store, PENDING_KEY, fetchImpl);
  const target = pending.find((r) => r.id === id);
  if (!target) return { error: "not in pending queue" };
  const rest = pending.filter((r) => r.id !== id);
  // Rewrite pending without the decided record.
  await redisCmd(store, ["DEL", PENDING_KEY], fetchImpl);
  if (rest.length)
    await redisCmd(store,
      ["RPUSH", PENDING_KEY, ...rest.map((r) => JSON.stringify(r))], fetchImpl);
  const decidedAt = new Date().toISOString();
  if (action === "approve") {
    const approved = { ...target, status: "approved", approvedAt: decidedAt,
      verifiedVenue: true };
    await redisCmd(store, ["LPUSH", APPROVED_KEY, JSON.stringify(approved)], fetchImpl);
    await redisCmd(store, ["LTRIM", APPROVED_KEY, 0, 1999], fetchImpl);
    if (target.claimId) {
      const claims = await listClaims(store, fetchImpl);
      const claim = claims.find((c) => c.id === target.claimId);
      if (claim) await storeClaim(store,
        { ...claim, status: "verified", verifiedAt: decidedAt }, fetchImpl);
    }
  }
  await audit(store, { id, action, at: decidedAt,
    artist: target.artist, venue: target.venue, date: target.date,
    tier: target.verification?.tier ?? null,
    note: typeof note === "string" ? note.slice(0, 300) : null }, fetchImpl);
  return { ok: true, action, id };
}

/** Approved shows for one city, for the venue lane. Past shows dropped. */
export async function approvedShowsForPlace(store, place, env, fetchImpl = fetch) {
  if (!store || venueSubmitOff(env)) return [];
  const rows = await listJson(store, APPROVED_KEY, fetchImpl, 2000).catch(() => []);
  const city = normVenue(place?.city);
  const state = String(place?.state ?? "").toUpperCase();
  const today = new Date().toISOString().slice(0, 10);
  return rows.filter((r) =>
    r.status === "approved" && r.date >= today &&
    normVenue(r.city) === city && String(r.state).toUpperCase() === state);
}
