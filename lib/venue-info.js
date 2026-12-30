// Venue info layer 2 (2026-12-29): the site crawls each registry
// venue's OWN official website for stated door / age / accessibility
// policies, and a human approves what goes live. Requested by Kim
// ("How can we get this info dynamically?" — the site does the work,
// not hand edits) after the first two venues were populated by hand
// into lib/venue-registry-data.js `info`.
//
// When crawling happens (Kim: "only as needed, not everyone every
// time the site is loaded"): NEVER on page load and never in a read
// path. Reads serve stored data only (registry + KV overlay, via
// the cached overlay map below). A venue is crawled only when DUE —
// no crawl state on record, or its last attempt is older than the
// 45-day staleness window (VI_STALE_DAYS) — or when an admin
// triggers it manually. Positive and negative attempts alike are
// persisted per venue (encore:venue-info-crawl:state), and the
// recurring driver is the existing daily checker, so the steady
// state is incremental. The full-registry pass at launch was the
// one-time backfill that seeded the state.
//
// Read caching: the resolved info (registry merged under the
// approved overlay) is computed from loadVenueInfoOverlay's
// in-isolate cache of the KV approved list (60s TTL); review
// actions (approve / unpublish) clear that cache in the serving
// isolate immediately, and other isolates converge within the TTL.
// SEO HTML is additionally edge-cached by the SEO layer's own
// cache-control, and the app caches the venue-info response with
// react-query (5 min staleTime). No read ever triggers a crawl or
// a re-fetch of a venue site.
//
// Trust model (mirrors door-reports, lib/door-reports.js):
// - Candidates are EXACT QUOTES: the verbatim sentence from the
//   venue's own page, plus its source URL and fetch date. No
//   paraphrase, no inference, no aggregators — registry domains only.
// - Nothing auto-publishes. Candidates land in a review queue
//   (encore:venue-info-candidates:pending); approval moves a row to
//   the approved list, which IS the live overlay.
// - Approved info goes live without a code deploy: consumers resolve
//   venue info as registry `info` merged UNDER the approved overlay
//   (overlay wins per field). Rejecting an approved row (unpublish)
//   removes it from the overlay; the registry fallback, if any,
//   shows again.
// - The two hand-populated registry venues keep working as the
//   fallback everywhere, including with the store unconfigured.
//
// Crawl politeness: robots.txt first (same reader as the venue
// calendar lane), one fetch per page through the SSRF-guarded
// fetchSubmitterUrl, homepage + at most 3 linked policy pages
// (FAQ / visit / accessibility / know-before-you-go), bounded
// concurrency, and candidate dedupe against pending + approved +
// audited quotes so a daily re-crawl adds only genuinely new text.

import { redisCmd } from "./shared-store.js";
import {
  canonicalVenue, normVenue, robotsAllows, VENUE_REGISTRY,
} from "./venue-calendars.js";
import { fetchSubmitterUrl, listJson, listJsonRaw, newId } from "./venue-verify.js";

export const VI_PENDING_KEY = "encore:venue-info-candidates:pending";
export const VI_APPROVED_KEY = "encore:venue-info-candidates:approved";
export const VI_AUDIT_KEY = "encore:venue-info-candidates:audit";
export const VI_PENDING_CAP = 500;
export const VI_APPROVED_CAP = 500;
export const VI_FIELDS = Object.freeze(["doorPolicy", "agePolicy", "adaAccess"]);

export const venueInfoCrawlOff = (env) =>
  String(env?.ENCORE_VENUE_INFO_CRAWL ?? "").trim().toLowerCase() === "off";

// ------------------------------------------------------------ extraction

const decodeEntities = (s) => String(s ?? "")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&nbsp;/g, " ").replace(/&mdash;/g, "—").replace(/&ndash;/g, "–")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

/** HTML -> plain text: scripts, styles and site chrome dropped;
 * block-level tags become line breaks so adjacent blocks never
 * glue into one "sentence" (nav text merging into the first FAQ
 * answer is the classic failure this prevents). */
export function htmlToText(html) {
  return decodeEntities(String(html ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<header[\s\S]*?<\/header>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<aside[\s\S]*?<\/aside>/gi, " ")
    .replace(/<\/?(?:p|div|h[1-6]|li|ul|ol|tr|td|section|article|br|hr|table|blockquote|figure|figcaption)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** Split text into trimmed sentences; line breaks are boundaries
 * too (htmlToText emits one block per line). */
export function splitSentences(text) {
  const out = [];
  for (const chunk of String(text ?? "").split(/\n+/)) {
    for (const s of chunk.split(/(?<=[.!?])\s+/)) {
      const t = s.replace(/\s+/g, " ").trim();
      if (t) out.push(t);
    }
  }
  return out;
}

// Field keyword groups. A sentence is a candidate for the FIRST
// group it matches, in ada -> age -> door order: an accessibility
// sentence that also mentions bags is still an accessibility fact,
// and an age sentence ("all ages, no outside food") is filed as the
// age policy it primarily states. Deterministic, no scoring.
const ADA_RE =
  /\b(ada|wheelchair|handicap|accessible|accessibility|mobility (?:device|impair)|service animal)/i;
const AGE_RE =
  /\b(all ages|ages? (?:\d{1,2}\s*(?:\+|and (?:over|up|older))|\d{1,2}\+)|(?:18|21)\s*\+|(?:18|21) and (?:over|up|older)|minors?|under (?:18|21)|accompanied by (?:a |an )?(?:parent|guardian|adult))/i;
const DOOR_RE =
  /\b(bags?|backpacks?|purses?|camelbak|hydro ?flasks?|water bottles?|outside (?:food|drinks?|beverages?)|prohibited|clear bags?|re[-\s]?entry|metal detectors?|weapons?|searched|search(?:es)? (?:at|upon|before) (?:the )?entr|coat check)\b/i;
// Policy force: the sentence must STATE a rule, not mention a topic
// in passing ("our bagpiper plays Fridays" is not a door policy).
const FORCE_RE =
  /\b(no|not|never|prohibited|allowed|permitted|required|must|only|strictly|will be|subject to|welcome|available|provided|offered|located|reserved)\b/i;

export function classifySentence(sentence) {
  const s = String(sentence ?? "");
  if (s.length < 20 || s.length > 400) return null;
  if (s.includes("?")) return null;
  if (!FORCE_RE.test(s)) return null;
  if (ADA_RE.test(s)) return "adaAccess";
  if (AGE_RE.test(s)) return "agePolicy";
  if (DOOR_RE.test(s)) return "doorPolicy";
  return null;
}

const normQuote = (s) =>
  String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Candidate policy statements on one fetched page.
 * -> [{ field, quote, sourceUrl }] — quote is the verbatim sentence,
 * deduped within the page by normalized text.
 */
export function extractPolicyCandidates(html, pageUrl) {
  const seen = new Set(), out = [];
  for (const s of splitSentences(htmlToText(html))) {
    const field = classifySentence(s);
    if (!field) continue;
    const key = normQuote(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ field, quote: s, sourceUrl: pageUrl });
  }
  return out;
}

const POLICY_LINK_RE =
  /(faq|frequently-asked|visit|plan-your|know-before|accessib|polic|guest[-\s]?info|house[-\s]?rules|venue[-\s]?info|about[-\s]?the[-\s]?venue)/i;

/**
 * Same-origin policy-page links found on a page (homepage), in
 * document order, capped. The venue's own domain only — enforced by
 * the origin check here and again by fetchSubmitterUrl's host lock.
 */
export function findPolicyLinks(html, baseUrl, cap = 3) {
  const out = [], seen = new Set();
  let origin;
  try { origin = new URL(baseUrl).origin; } catch { return out; }
  for (const m of String(html ?? "").matchAll(/<a[^>]+href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (out.length >= cap) break;
    const label = `${m[1]} ${htmlToText(m[2])}`;
    if (!POLICY_LINK_RE.test(label)) continue;
    let u;
    try { u = new URL(m[1], baseUrl); } catch { continue; }
    if (u.origin !== origin) continue;
    if (/\.(?:jpe?g|png|gif|svg|pdf|zip|mp[34])$/i.test(u.pathname)) continue;
    const href = u.href;
    if (seen.has(href) || href === baseUrl) continue;
    seen.add(href);
    out.push(href);
  }
  return out;
}

// ------------------------------------------------------------ resolution

/**
 * Merge registry info UNDER an approved overlay entry: the overlay
 * wins per field; empty overlay fields fall back to the registry.
 * Either side may be null. Returns null when nothing remains.
 */
export function mergeVenueInfo(registryInfo, overlayInfo) {
  const out = {};
  for (const k of VI_FIELDS) {
    const o = typeof overlayInfo?.[k] === "string" ? overlayInfo[k].trim() : "";
    const r = typeof registryInfo?.[k] === "string" ? registryInfo[k].trim() : "";
    if (o) out[k] = o; else if (r) out[k] = r;
  }
  return Object.keys(out).length ? out : null;
}

/** Approved rows -> { [venueSlug]: { field: quote } }. Rows arrive
 * newest-first (LPUSH list order), so the FIRST row per field wins. */
export function overlayMapFromRows(rows) {
  const map = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.status !== "approved" || !VI_FIELDS.includes(r.field)) continue;
    if (typeof r.quote !== "string" || !r.quote.trim()) continue;
    const entry = (map[r.venueSlug] ??= {});
    if (!(r.field in entry)) entry[r.field] = r.quote.trim();
  }
  return map;
}

export async function listVenueInfoRows(store, key, fetchImpl = fetch, cap) {
  return listJson(store, key, fetchImpl, cap);
}

// Isolate-lifetime overlay cache (60s): admin approvals are rare and
// a minute of propagation is fine; this keeps page renders from
// hitting the store per request.
let overlayCache = null; // { at, map }
export async function loadVenueInfoOverlay(store, fetchImpl = fetch, nowMs = Date.now()) {
  if (overlayCache && nowMs - overlayCache.at < 60_000) return overlayCache.map;
  const rows = await listVenueInfoRows(store, VI_APPROVED_KEY, fetchImpl, VI_APPROVED_CAP)
    .catch(() => []);
  const map = overlayMapFromRows(rows);
  overlayCache = { at: nowMs, map };
  return map;
}
export const _resetOverlayCacheForTest = () => { overlayCache = null; };

/**
 * Resolved venue info for one venue NAME: registry `info` merged
 * under the approved overlay. Null when the venue is unknown or has
 * no info from either source. Store may be null (registry only).
 */
export async function resolveVenueInfo(store, venueName, fetchImpl = fetch) {
  const venue = canonicalVenue(venueName);
  if (!venue) return null;
  const registryInfo = venue.info ?? null;
  if (!store) return mergeVenueInfo(registryInfo, null);
  const map = await loadVenueInfoOverlay(store, fetchImpl);
  return mergeVenueInfo(registryInfo, map[venue.slug] ?? null);
}

// ------------------------------------------------------------ review queue

/** Store crawl candidates for review (bounded, newest first). */
export async function storeVenueInfoCandidates(store, candidates, fetchImpl = fetch) {
  for (const c of candidates) {
    await redisCmd(store,
      ["LPUSH", VI_PENDING_KEY, JSON.stringify(c)], fetchImpl);
  }
  if (candidates.length)
    await redisCmd(store,
      ["LTRIM", VI_PENDING_KEY, 0, VI_PENDING_CAP - 1], fetchImpl);
  return { stored: candidates.length };
}

const REVIEW_LUA = `
local removed = redis.call('LREM', KEYS[1], 1, ARGV[1])
if removed == 0 then return 0 end
if ARGV[2] == 'approve' then
  redis.call('LPUSH', KEYS[2], ARGV[3])
  redis.call('LTRIM', KEYS[2], 0, 499)
end
redis.call('LPUSH', KEYS[3], ARGV[4])
redis.call('LTRIM', KEYS[3], 0, 999)
return 1`;

const UNPUBLISH_LUA = `
local removed = redis.call('LREM', KEYS[1], 1, ARGV[1])
if removed == 0 then return 0 end
redis.call('LPUSH', KEYS[2], ARGV[2])
redis.call('LTRIM', KEYS[2], 0, 999)
return 1`;

/**
 * Human review decision, atomic (same Lua-move shape as
 * reviewDoorReport). approve publishes the quote into the overlay;
 * reject drops the candidate; both audit. Action "unpublish"
 * removes an APPROVED row from the overlay (the registry fallback,
 * if any, shows again) and audits.
 * -> { ok, action, id } | { error }
 */
export async function reviewVenueInfoCandidate(store, { id, action, note }, fetchImpl = fetch) {
  if (!["approve", "reject", "unpublish"].includes(action))
    return { error: "bad action" };
  const decidedAt = new Date().toISOString();
  const cleanNote = typeof note === "string" ? note.slice(0, 300) : null;
  if (action === "unpublish") {
    const approved = await listJsonRaw(store, VI_APPROVED_KEY, fetchImpl);
    const found = approved.find((r) => r.value?.id === id);
    if (!found) return { error: "not in approved overlay" };
    const auditEntry = { id, action, at: decidedAt,
      venue: found.value.venue, field: found.value.field, note: cleanNote };
    const won = await redisCmd(store, [
      "EVAL", UNPUBLISH_LUA, "2", VI_APPROVED_KEY, VI_AUDIT_KEY,
      found.raw, JSON.stringify(auditEntry),
    ], fetchImpl);
    if (Number(won) !== 1) return { error: "not in approved overlay" };
    overlayCache = null;
    return { ok: true, action, id };
  }
  const pending = await listJsonRaw(store, VI_PENDING_KEY, fetchImpl);
  const found = pending.find((r) => r.value?.id === id);
  if (!found) return { error: "not in pending queue" };
  const target = found.value;
  const approved = action === "approve"
    ? { ...target, status: "approved", approvedAt: decidedAt }
    : null;
  const auditEntry = { id, action, at: decidedAt,
    venue: target.venue, field: target.field, note: cleanNote };
  const won = await redisCmd(store, [
    "EVAL", REVIEW_LUA, "3", VI_PENDING_KEY, VI_APPROVED_KEY, VI_AUDIT_KEY,
    found.raw, action,
    approved ? JSON.stringify(approved) : "",
    JSON.stringify(auditEntry),
  ], fetchImpl);
  if (Number(won) !== 1) return { error: "not in pending queue" };
  if (action === "approve") overlayCache = null;
  return { ok: true, action, id };
}

// ------------------------------------------------------------ crawling
//
// Trigger rules (Kim, 2026-12-29: "Only as needed, not everyone
// every time"): the crawler NEVER runs on page load and never sits
// in a read path — reads serve registry + KV overlay only. A venue
// is crawled only when it is DUE:
//   (a) it has no crawl state on record, or
//   (b) its last attempt is older than VI_STALE_DAYS (45 days), or
//   (c) an admin triggers it manually (admin-venue-info-crawl,
//       optionally forced past the staleness window).
// Every attempt — positive or negative — writes per-venue state
// (encore:venue-info-crawl:state hash: lastAttemptedAt,
// lastSucceededAt, outcome), so a venue with no findable policy is
// not re-attempted until its window expires. The recurring driver
// is the existing daily checker run (same cadence as venue
// discovery), capped per run; the steady state is incremental.
// The one-time full-registry pass at launch was the backfill that
// seeded this state for every venue.

export const VI_STATE_KEY = "encore:venue-info-crawl:state";
export const VI_STALE_DAYS = 45;
export const VI_STALE_MS = VI_STALE_DAYS * 86_400_000;

const robotsCache = new Map();
async function robotsAllowsPath(url, fetchImpl) {
  const u = new URL(url);
  let text = robotsCache.get(u.origin);
  if (text === undefined) {
    try {
      const res = await fetchImpl(`${u.origin}/robots.txt`, {
        headers: { "user-agent": "Encore/1.0 (+https://encoreroo.com)" },
        signal: AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined,
      });
      text = res.status === 200 ? await res.text() : "";
    } catch { text = ""; }
    robotsCache.set(u.origin, text);
  }
  return robotsAllows(text, u.pathname + u.search);
}

/** All per-venue crawl state: { [slug]: {lastAttemptedAt, lastSucceededAt, outcome, pagesFetched, candidatesFound} }. */
export async function getCrawlState(store, fetchImpl = fetch) {
  if (!store) return {};
  const flat = await redisCmd(store, ["HGETALL", VI_STATE_KEY], fetchImpl)
    .catch(() => null);
  const out = {};
  if (Array.isArray(flat)) {
    for (let i = 0; i + 1 < flat.length; i += 2) {
      try { out[flat[i]] = JSON.parse(flat[i + 1]); } catch { /* skip bad row */ }
    }
  }
  return out;
}

export async function recordCrawlState(store, slug, entry, fetchImpl = fetch) {
  if (!store) return;
  await redisCmd(store,
    ["HSET", VI_STATE_KEY, slug, JSON.stringify(entry)], fetchImpl)
    .catch(() => {});
}

/** Due = never attempted, or last attempt older than the staleness window. */
export function venueDueForCrawl(stateEntry, nowMs = Date.now()) {
  if (!stateEntry?.lastAttemptedAt) return true;
  const at = Date.parse(stateEntry.lastAttemptedAt);
  return !Number.isFinite(at) || nowMs - at > VI_STALE_MS;
}

/**
 * Crawl ONE registry venue's own site: homepage + up to 3 linked
 * policy pages. -> { pagesFetched: [url], candidates, outcome }
 * outcome: no-site | robots-disallowed | unreachable |
 * no-policy-found | candidates. Never throws; a dead site is an
 * honest outcome, not an error.
 */
export async function crawlVenueSite(venue, { fetchImpl = fetch, nowMs = Date.now() } = {}) {
  const site = venue?.site;
  if (!site) return { pagesFetched: [], candidates: [], outcome: "no-site" };
  const fetchedAt = new Date(nowMs).toISOString();
  const pages = [], candidates = [], seenQuotes = new Set();
  const absorb = (html, url) => {
    for (const c of extractPolicyCandidates(html, url)) {
      const key = `${c.field}|${normQuote(c.quote)}`;
      if (seenQuotes.has(key)) continue;
      seenQuotes.add(key);
      candidates.push({
        id: newId("vi"), venueSlug: venue.slug, venue: venue.name,
        field: c.field, quote: c.quote, sourceUrl: c.sourceUrl,
        fetchedAt, status: "pending-review",
      });
    }
  };
  try {
    if (!(await robotsAllowsPath(site, fetchImpl)))
      return { pagesFetched: [], candidates: [], outcome: "robots-disallowed" };
    const home = await fetchSubmitterUrl(site, fetchImpl,
      { timeoutMs: 8000, accept: "text/html" }).catch(() => null);
    if (!home || home.status !== 200)
      return { pagesFetched: [], candidates: [], outcome: "unreachable" };
    pages.push(home.finalUrl ?? site);
    absorb(home.text, home.finalUrl ?? site);
    for (const link of findPolicyLinks(home.text, home.finalUrl ?? site)) {
      try {
        if (!(await robotsAllowsPath(link, fetchImpl))) continue;
        const page = await fetchSubmitterUrl(link, fetchImpl,
          { timeoutMs: 8000, accept: "text/html" }).catch(() => null);
        if (page && page.status === 200) {
          pages.push(page.finalUrl ?? link);
          absorb(page.text, page.finalUrl ?? link);
        }
      } catch { /* one page failing never sinks the venue */ }
    }
  } catch { /* unreachable site: honest outcome */ }
  if (!pages.length) return { pagesFetched: pages, candidates, outcome: "unreachable" };
  return {
    pagesFetched: pages, candidates,
    outcome: candidates.length ? "candidates" : "no-policy-found",
  };
}

/**
 * Crawl the venues that are DUE (see trigger rules above), storing
 * only candidates whose quote is not already pending or approved
 * for that venue+field, and writing per-venue crawl state for every
 * attempt. Options:
 *   slugs — restrict to these registry slugs (still due-gated
 *           unless force is set);
 *   force — crawl even when not due (backfill / manual trigger);
 *   limit — cap venues attempted this run (checker drains a large
 *           due backlog incrementally);
 *   collectOutcomes — include the per-venue outcome table.
 * Store may be null (dry run: no state, no writes; everything due).
 */
export async function runVenueInfoCrawl({
  store = null, env = {}, fetchImpl = fetch, nowMs = Date.now(),
  slugs = null, force = false, limit = null, concurrency = 3,
  collectOutcomes = false,
} = {}) {
  if (venueInfoCrawlOff(env)) return { skipped: "off" };
  const state = await getCrawlState(store, fetchImpl);
  let venues = VENUE_REGISTRY.filter((v) => !slugs || slugs.includes(v.slug));
  const due = [], notDue = [];
  for (const v of venues) {
    if (force || venueDueForCrawl(state[v.slug], nowMs)) due.push(v);
    else notDue.push(v);
  }
  const attempted = limit ? due.slice(0, limit) : due;
  const seen = new Set();
  if (store) {
    const [pending, approved] = await Promise.all([
      listVenueInfoRows(store, VI_PENDING_KEY, fetchImpl, VI_PENDING_CAP).catch(() => []),
      listVenueInfoRows(store, VI_APPROVED_KEY, fetchImpl, VI_APPROVED_CAP).catch(() => []),
    ]);
    for (const r of [...pending, ...approved])
      if (r?.venueSlug && r?.field && r?.quote)
        seen.add(`${r.venueSlug}|${r.field}|${normQuote(r.quote)}`);
  }
  const stats = {
    venuesConsidered: venues.length, due: due.length,
    notDue: notDue.length, attempted: attempted.length,
    venuesWithPages: 0, pagesFetched: 0,
    candidates: 0, newCandidates: 0,
    byField: { doorPolicy: 0, agePolicy: 0, adaAccess: 0 },
    outcomes: {},
  };
  const outcomes = collectOutcomes ? {} : null;
  const fresh = [];
  let idx = 0;
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (idx < attempted.length) {
      const venue = attempted[idx++];
      const { pagesFetched, candidates, outcome } =
        await crawlVenueSite(venue, { fetchImpl, nowMs });
      stats.pagesFetched += pagesFetched.length;
      if (pagesFetched.length) stats.venuesWithPages++;
      stats.candidates += candidates.length;
      stats.outcomes[outcome] = (stats.outcomes[outcome] ?? 0) + 1;
      if (outcomes) outcomes[venue.slug] = {
        venue: venue.name, outcome, pagesFetched: pagesFetched.length,
        candidates: candidates.length,
        byField: candidates.reduce((acc, c) => {
          acc[c.field] = (acc[c.field] ?? 0) + 1; return acc;
        }, {}),
      };
      const prev = state[venue.slug] ?? {};
      await recordCrawlState(store, venue.slug, {
        lastAttemptedAt: new Date(nowMs).toISOString(),
        lastSucceededAt: pagesFetched.length
          ? new Date(nowMs).toISOString() : prev.lastSucceededAt ?? null,
        outcome, pagesFetched: pagesFetched.length,
        candidatesFound: candidates.length,
      }, fetchImpl);
      for (const c of candidates) {
        stats.byField[c.field]++;
        const key = `${c.venueSlug}|${c.field}|${normQuote(c.quote)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        fresh.push(c);
      }
    }
  }));
  stats.newCandidates = fresh.length;
  if (store && fresh.length)
    await storeVenueInfoCandidates(store, fresh, fetchImpl);
  if (outcomes) stats.perVenue = outcomes;
  return stats;
}

/**
 * Non-registry venue (scope addendum, 2026-12-29): a room that
 * appears in live listings but is not in the registry yet. When the
 * listing lanes' seed capture resolved an official site for it, the
 * site is crawled exactly like a registry venue's, but candidates
 * queue under an `ext-<name>` key with registry:false — visibly
 * separate in the admin queue, ready to join the registry/overlay
 * later. Crawl state is recorded under the same ext key, so the
 * 45-day due rules apply to these too.
 */
export const externalVenueSlug = (name) =>
  `ext-${normVenue(name).replace(/ /g, "-")}`.slice(0, 80);

export async function crawlExternalVenueInfo(store, { name, site }, {
  fetchImpl = fetch, nowMs = Date.now(),
} = {}) {
  const slug = externalVenueSlug(name);
  const { pagesFetched, candidates, outcome } =
    await crawlVenueSite({ slug, name, site }, { fetchImpl, nowMs });
  const marked = candidates.map((c) => ({ ...c, registry: false }));
  const seen = new Set();
  if (store) {
    const [pending, approved] = await Promise.all([
      listVenueInfoRows(store, VI_PENDING_KEY, fetchImpl, VI_PENDING_CAP).catch(() => []),
      listVenueInfoRows(store, VI_APPROVED_KEY, fetchImpl, VI_APPROVED_CAP).catch(() => []),
    ]);
    for (const r of [...pending, ...approved])
      if (r?.venueSlug && r?.field && r?.quote)
        seen.add(`${r.venueSlug}|${r.field}|${normQuote(r.quote)}`);
  }
  const fresh = marked.filter((c) => {
    const key = `${c.venueSlug}|${c.field}|${normQuote(c.quote)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (store && fresh.length)
    await storeVenueInfoCandidates(store, fresh, fetchImpl);
  const prev = (await getCrawlState(store, fetchImpl))[slug] ?? {};
  await recordCrawlState(store, slug, {
    lastAttemptedAt: new Date(nowMs).toISOString(),
    lastSucceededAt: pagesFetched.length
      ? new Date(nowMs).toISOString() : prev.lastSucceededAt ?? null,
    outcome, pagesFetched: pagesFetched.length,
    candidatesFound: candidates.length,
  }, fetchImpl);
  return { slug, outcome, pagesFetched: pagesFetched.length,
    candidates: candidates.length, newCandidates: fresh.length };
}
