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
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    if (u.protocol !== "https:" || u.username || u.password ||
        (u.port && u.port !== "443")) return undefined;
    // SSRF guard: no IP literals (v4/v6, incl. metadata), no
    // localhost/internal/metadata names, no DNS-rebinding helper
    // domains, no single-label or underscore hosts.
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") ||
        host.startsWith("[") || !host.includes(".") || host.includes("_") ||
        /^(localhost|metadata\.google\.internal|.*\.(local|internal|lan|home|corp|intranet))$/i.test(host) ||
        /(^|\.)(nip\.io|sslip\.io|xip\.io|localtest\.me)$/i.test(host))
      return undefined;
    u.hostname = host;
    u.hash = "";
    return u.href.slice(0, 1000);
  } catch { return undefined; }
};
export { httpsUrl };

export const SUBMITTER_BODY_CAP = 1_500_000;
const cancelBody = (res) => { try { res?.body?.cancel?.()?.catch?.(() => {}); } catch {} };
/** Read at most cap bytes; never buffer an unbounded submitter body. */
export async function readCappedText(res, cap = SUBMITTER_BODY_CAP) {
  const declared = Number(res?.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > cap * 4) {
    cancelBody(res);
    return { text: "", truncated: true, oversized: true };
  }
  if (res?.body?.getReader) {
    const reader = res.body.getReader();
    const chunks = []; let total = 0, truncated = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = value instanceof Uint8Array ? value : new Uint8Array(value);
        if (total + buf.length > cap) {
          chunks.push(buf.subarray(0, cap - total));
          total = cap; truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(buf); total += buf.length;
      }
    } finally { try { reader.releaseLock(); } catch {} }
    const merged = new Uint8Array(total); let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.length; }
    return { text: new TextDecoder().decode(merged), truncated };
  }
  const text = String(await res.text());
  return { text: text.slice(0, cap), truncated: text.length > cap };
}
const sameSubmitterHost = (a, b) =>
  a === b || a === `www.${b}` || b === `www.${a}`;
/**
 * Fetch a submitter-supplied URL: manual redirects only, every hop
 * re-validated and confined to the original host (www/apex pair),
 * body capped while streaming. Off-host/internal redirect targets
 * are never fetched.
 */
export async function fetchSubmitterUrl(rawUrl, fetchImpl = fetch,
  { cap = SUBMITTER_BODY_CAP, timeoutMs = 8000, accept } = {}) {
  let current = httpsUrl(rawUrl);
  if (!current) throw Object.assign(new Error("bad_url"), { reason: "bad_url" });
  const firstHost = new URL(current).hostname;
  const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout
    ? AbortSignal.timeout(timeoutMs) : undefined;
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetchImpl(current, {
      headers: { "user-agent": "Encore/1.0 (+https://encoreroo.com)",
        ...(accept ? { accept } : {}) },
      redirect: "manual", signal,
    });
    if (![301, 302, 303, 307, 308].includes(res.status)) {
      const body = await readCappedText(res, cap);
      return { res, status: res.status, finalUrl: current, ...body };
    }
    const location = res.headers?.get?.("location");
    cancelBody(res);
    if (hop === 3 || !location || /[\s\u0000-\u001f\u007f\\]/.test(location))
      throw Object.assign(new Error("redirect"), { reason: "redirect" });
    let next;
    try { next = httpsUrl(new URL(location, current).href); } catch { next = undefined; }
    if (!next || !sameSubmitterHost(new URL(next).hostname, firstHost))
      throw Object.assign(new Error("redirect"), { reason: "redirect" });
    current = next;
  }
  throw Object.assign(new Error("redirect"), { reason: "redirect" });
}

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
    const robots = await fetchSubmitterUrl(`${origin}/robots.txt`, fetchImpl,
      { cap: 65_536, timeoutMs: 4000 })
      .then((r) => (r.status === 200 ? r.text : "")).catch(() => "");
    const u = new URL(url);
    if (!robotsAllows(robots, u.pathname + u.search)) {
      out.reason = "robots_disallowed"; return out;
    }
    const fetched = await fetchSubmitterUrl(url, fetchImpl, {
      cap: SUBMITTER_BODY_CAP, timeoutMs: 8000,
      accept: "text/html,text/calendar,application/rss+xml,*/*" });
    if (fetched.status !== 200) { out.reason = `http_${fetched.status}`; return out; }
    if (fetched.oversized) { out.reason = "oversized"; return out; }
    const text = fetched.text;
    out.truncated = fetched.truncated;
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
      const r = await fetchSubmitterUrl(claim.officialSite, fetchImpl,
        { cap: 65_536, timeoutMs: 6000 });
      checks.siteReachable = r.status >= 200 && r.status < 400;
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

export async function listJsonRaw(store, key, fetchImpl = fetch, cap = 500) {
  const rows = await redisCmd(store, ["LRANGE", key, 0, cap - 1], fetchImpl);
  return (Array.isArray(rows) ? rows : []).map((raw) => {
    try { return { raw: String(raw), value: JSON.parse(raw) }; }
    catch { return null; }
  }).filter(Boolean);
}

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

const REVIEW_LUA = `
local removed = redis.call('LREM', KEYS[1], 1, ARGV[1])
if removed == 0 then return 0 end
if ARGV[2] == 'approve' then
  redis.call('LPUSH', KEYS[2], ARGV[3])
  redis.call('LTRIM', KEYS[2], 0, 1999)
end
redis.call('LPUSH', KEYS[3], ARGV[4])
redis.call('LTRIM', KEYS[3], 0, 999)
return 1`;

/**
 * Human review decision, atomic under concurrency: one Lua script
 * removes exactly the decided pending element and (on approve)
 * publishes + audits. Concurrent submissions are never rewritten
 * away, and a second decision on the same record loses cleanly
 * instead of double-publishing. Claim verification follows.
 * -> { ok, action, id } | { error }
 */
export async function reviewSubmission(store, { id, action, note }, fetchImpl = fetch) {
  if (!["approve", "reject"].includes(action)) return { error: "bad action" };
  const pending = await listJsonRaw(store, PENDING_KEY, fetchImpl);
  const found = pending.find((r) => r.value?.id === id);
  if (!found) return { error: "not in pending queue" };
  const target = found.value;
  const decidedAt = new Date().toISOString();
  const approved = action === "approve"
    ? { ...target, status: "approved", approvedAt: decidedAt, verifiedVenue: true }
    : null;
  const auditEntry = { id, action, at: decidedAt,
    artist: target.artist, venue: target.venue, date: target.date,
    tier: target.verification?.tier ?? null,
    note: typeof note === "string" ? note.slice(0, 300) : null };
  const won = await redisCmd(store, [
    "EVAL", REVIEW_LUA, "3", PENDING_KEY, APPROVED_KEY, AUDIT_KEY,
    found.raw, action,
    approved ? JSON.stringify(approved) : "",
    JSON.stringify(auditEntry),
  ], fetchImpl);
  if (Number(won) !== 1) return { error: "not in pending queue" };
  if (action === "approve" && target.claimId) {
    const claims = await listClaims(store, fetchImpl);
    const claim = claims.find((c) => c.id === target.claimId);
    if (claim) await storeClaim(store,
      { ...claim, status: "verified", verifiedAt: decidedAt }, fetchImpl);
  }
  return { ok: true, action, id };
}

/**
 * Approved shows serving this place, for the venue lane. Metro rule
 * (same as registry venues): a registry venue's approved show serves
 * every metro city the venue serves, not only its filed-under city
 * (a Tempe room appears in Phoenix browse). Unknown venues match
 * their exact city/state only; nothing is inferred for them.
 * Yesterday floor: venue-local tonight must survive UTC rollover;
 * the adapter's past-event rule makes the final call.
 */
export async function approvedShowsForPlace(store, place, env, fetchImpl = fetch) {
  if (!store || venueSubmitOff(env)) return [];
  const rows = await listJson(store, APPROVED_KEY, fetchImpl, 2000).catch(() => []);
  const city = normVenue(place?.city);
  const state = String(place?.state ?? "").toUpperCase();
  const floor = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const placeKey = `${city}|${state}`;
  return rows.filter((r) => {
    if (r.status !== "approved" || r.date < floor) return false;
    if (normVenue(r.city) === city &&
        String(r.state).toUpperCase() === state) return true;
    const venue = canonicalVenue(r.venue ?? "");
    if (!venue) return false;
    if (`${normVenue(venue.city)}|${venue.state}` === placeKey) return true;
    return (venue.metroCities ?? []).some((m) => {
      const [c, st] = String(m).split("|");
      return `${normVenue(c)}|${String(st ?? "").toUpperCase()}` === placeKey;
    });
  });
}
