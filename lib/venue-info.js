// Venue info layer 2 (2026-12-29): the site crawls each registry
// venue's OWN official website for stated door / age / accessibility
// policies, and a human approves what goes live. Requested by Kim
// ("How can we get this info dynamically?" — the site does the work,
// not hand edits) after the first two venues were populated by hand
// into lib/venue-registry-data.js `info`.
//
// When crawling happens (Kim: "only as needed, not everyone every
// time the site is loaded"): never for all venues on page load.
// Reads serve stored data (registry + live list + approved
// overlay, via the cached maps below). A venue is crawled only
// when DUE — no crawl state on record, or its last attempt is
// older than the 45-day staleness window (VI_STALE_DAYS) — and
// only through two drivers: the daily checker (bounded backfill)
// and the CLICK path (Kim, 2026-12-29: "it needs to crawl for any
// and all venues clicked on at time of click") — opening a venue
// with no resolved door info crawls that one venue, once, inside
// the venue-info read. Positive and negative attempts alike are
// persisted per venue (encore:venue-info-crawl:state), so the
// steady state is incremental everywhere.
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
//   page it was found on, plus its source URL and fetch date. No
//   paraphrase, no inference. Tier 1 is the venue's OWN site
//   (registry domains, or a listing seed that passes the discovery
//   lane's validation + an on-page identity check). Tier 2 is a
//   DuckDuckGo web search, used only for fields tier 1 could not
//   produce; its rows carry sourceType "web-search" (+ the query)
//   and are labeled as web-found on display — never as the venue's
//   own site. Tier 1 wins per field whenever both exist.
// - The DAILY crawl never auto-publishes: its candidates land in
//   the review queue (encore:venue-info-candidates:pending), and
//   approval moves a row to the approved list, which is the
//   reviewed overlay.
// - CLICK path (Kim, 2026-12-29): when a visitor opens a venue
//   that has no resolved door info, the venue-info read crawls
//   THAT venue at that moment (due-gated, see below). Statements
//   it extracts display immediately as the venue's stated policy
//   (verbatim quote + source provenance) via the live list, and
//   simultaneously enter the review queue. This display-before-
//   review rule applies ONLY to the click path. Admin reject or
//   unpublish retracts a live statement (the row leaves the live
//   list), and a rejected quote is remembered so a re-crawl never
//   re-displays it.
// - When both tiers find nothing, the attempt persists a SEARCH
//   RECORD in the venue's crawl state (pages attempted, queries
//   run, per-field outcome, date). The detail view renders a
//   transparency note from that record — what was looked through
//   and what was looked for — plus a contribute prompt into the
//   door-report flow. Later loads serve the record from state;
//   nothing re-searches inside the 45-day window.
// - Site resolution on the click path (resolver v2, 2026-12-29
//   fix; v4 routes added by fix #3): (a) the registry's own
//   site, (a2) the curated site map (CURATED_VENUE_SITES —
//   hand-verified official sites for high-traffic non-registry
//   venues), (b) the listing seed the client passed
//   (re-validated; since fix #3 the client computes it from the
//   venue's whole loaded listing pool, not just the clicked
//   event), (b2) the site a previous crawl resolved for this
//   venue, (c) a DuckDuckGo "<venue> <city> official website"
//   search whose candidate pages must NAME the venue before
//   their domain is crawled as tier 1 (kept for completeness;
//   honestly identified, expected blocked — see v4 below).
//   Resolver v1
//   stopped at (b) with the single clicked event's seed, so
//   non-registry venues whose clicked listing carried no seed
//   ended at "no-site" without ever attempting a site; v1 crawl
//   records with that outcome are resolution failures, not true
//   negatives, and venueDueForCrawl treats them as due again
//   (see VI_RESOLVER_VERSION). True negatives (a site was
//   attempted and stated nothing) keep the 45-day cache.
// - Resolver v3 (2026-12-29 fix #2): v2's DuckDuckGo calls were
//   bot-blocked in production (non-browser UA -> HTTP 202
//   anomaly page), so v2 "no-site" records are the same
//   resolution failure and are invalidated the same way. v3 added
//   a lite-endpoint fallback; a venue whose every DDG query was
//   refused gets webSearchBlocked in its search record (the
//   transparency note says the search was blocked, not that it
//   found nothing); and a request carrying a site the stored
//   record never attempted (registry site or listing seed)
//   overrides a no-site record's freshness — see
//   venueDueForCrawl.
// - Resolver v4 (2026-12-29 fix #3): v3 briefly sent DDG a
//   browser UA to get past the bot check; Kim's legitimacy call
//   reverted that — DDG's HTML endpoints are for human browsers
//   and its terms prohibit automated access, so we do not
//   misidentify to evade the check. DDG requests identify
//   honestly ("Encore/1.0") again, and the expected production
//   outcome is webSearchBlocked:true, recorded truthfully;
//   NOTHING in the product may depend on DDG succeeding. Site
//   resolution is carried by deterministic routes instead: the
//   registry (a), a curated site map (a2, CURATED_VENUE_SITES),
//   and the listing-pool seed the client computes from the
//   venue's other loaded events (b). v3 "no-site" records are
//   the same resolution failure (DDG blocked), so they are due
//   again under v4 by the same version-general rule.
// - While a click crawl runs, the venue's crawl state carries an
//   "in-flight" marker, so a read in another isolate reports
//   `pending` (settled:false) instead of a false empty, and the
//   client keeps polling (bounded) until the crawl's outcome —
//   info or the tier-3 note — lands in the open view.
// - Resolved info goes live without a code deploy: consumers
//   resolve venue info as registry `info` merged UNDER the live
//   list, merged under the approved overlay (per field, tier 1
//   over tier 2 inside each layer). Unpublishing/rejecting removes
//   the row; the registry fallback, if any, shows again.
// - Fix #4 (2026-12-29): the v4 sweep's crawl worked, but the
//   extractor misfiled website boilerplate as venue policy and
//   the click path displayed it live — privacy-policy sentences
//   as age policies, website-accessibility statements as venue
//   accessibility, a data-security sentence as the Showroom's
//   accessibility. Boilerplate guards now sit at extraction
//   (page-type + field-context, see the extraction section) and
//   again at display (statementPassesDisplayGuard), so rows
//   already live stop rendering on deploy without an admin
//   rejection, while staying in storage and the review queue.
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
import {
  captureVenueUrl, isAddressLikeVenue, isRejectedSeedHost,
} from "./venue-discovery.js";

export const VI_PENDING_KEY = "encore:venue-info-candidates:pending";
export const VI_APPROVED_KEY = "encore:venue-info-candidates:approved";
export const VI_AUDIT_KEY = "encore:venue-info-candidates:audit";
// Click-crawled statements (Kim, 2026-12-29 redirect): a statement
// the site extracted when a visitor opened a venue with no door
// info displays immediately AND queues for review. These rows are
// the live list; admin reject/unpublish removes the row here too,
// which retracts the statement from display.
export const VI_LIVE_KEY = "encore:venue-info-candidates:live";
// Rejected rows are kept (bounded) so a later crawl never
// re-displays a statement a human already turned down.
export const VI_REJECTED_KEY = "encore:venue-info-candidates:rejected";
export const VI_PENDING_CAP = 500;
export const VI_APPROVED_CAP = 500;
export const VI_LIVE_CAP = 500;
export const VI_REJECTED_CAP = 500;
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

// ------------------------------------------------ boilerplate guards
// (fix #4, 2026-12-29): the v4 Phoenix sweep proved the crawl
// works, but the verbatim extractor filed website boilerplate as
// venue policy, and click-crawled rows display immediately, so
// the misfires went live: privacy-policy sentences about
// children's data became "age policies" (Valley Bar, Crescent
// Ballroom), website-accessibility statements became "venue
// accessibility" (Crescent, Maya), and a privacy sentence about
// secure servers became the Showroom's only field. Three layers
// of defense, all deterministic:
//  1. page-type guards (extractPolicyCandidates): a legal page
//     (privacy / terms / legal — by URL path or by the page's
//     own title) yields NO candidates for any field, and a
//     website-accessibility page yields no adaAccess candidates.
//  2. field-context guards (below): a sentence is only an age
//     policy when it is about ADMISSION, not data collection;
//     only venue accessibility when it carries physical-venue
//     access context and is not website/WCAG or data language.
//  3. the display guard (statementPassesDisplayGuard, applied in
//     statementMapFromRows): the same rules re-checked at
//     resolution time, so rows already live from earlier crawls
//     stop rendering the moment this deploys — no admin action
//     needed. The rows stay in storage and in the review queue.

// Data-collection context: the vocabulary of privacy policies.
// An admission sentence never talks about collecting personal
// information or deleting it from servers; a COPPA sentence
// always does. "under 18" is an age-policy signal only when the
// sentence is about admission, so this is the distinguishing
// test the classifier applies to every age match.
const AGE_DATA_RE =
  /(personally identifiable|personal (?:information|data)|such information|your (?:personal )?information|\bservers?\b|cookies?\b|\bcoppa\b|under the age of 13|data (?:collection|protection)|collect\w*\s+(?:\w+\s+){0,2}(?:information|data))/i;

/** True when an age-matching sentence is about ADMISSION (who
 * may attend), not about data collection. */
export function ageAdmissionContextOk(sentence) {
  return !AGE_DATA_RE.test(String(sentence ?? ""));
}

// Physical-venue access context. STRONG tokens name a concrete
// access feature (wheelchair, companion seats, accessible
// seating/parking/entrance, a ramp, a service animal); without
// one, a generic "accessible" must sit next to a physical-place
// noun (venue, theater, building, seating, guests...) to count.
// Website/WCAG language ("our website's accessibility", screen
// readers) and data language ("not accessible by third parties")
// never count: a strong physical token overrides web words
// ("accessible seating can be purchased online" is a venue
// fact), but web/data context with no physical token is
// boilerplate, not venue access.
const ADA_STRONG_RE =
  /\b(wheelchair|handicap|companion seats?|ramps?|mobility (?:device|impair\w*)|service animals?|assistive|hearing (?:loop|devices?)|sign language|accessible (?:seating|seats?|parking|entrance|entry|restrooms?|viewing|platform|areas?|sections?|tickets?|spaces?)|ada (?:seating|parking|entrance|entry|tickets?))\b/i;
const ADA_PLACE_RE =
  /\b(venue|theater|theatre|building|facility|facilities|premises|property|arena|stadium|ballroom|club|hall|entrance|entry|seating|parking|restrooms?|guests?|patrons?|visitors?|customers?)\b/i;
const ADA_WEB_RE =
  /\b(website|web site|webpage|web page|websites|online|wcag|screen readers?|digital|internet|browser)\b/i;
const ADA_DATA_RE =
  /(personal (?:information|data)|\bservers?\b|third parties|data (?:collection|protection|security))/i;

/** True when an accessibility-matching sentence is about access
 * to the physical venue, not the website or stored data. */
export function adaVenueContextOk(sentence) {
  const s = String(sentence ?? "");
  if (ADA_DATA_RE.test(s)) return false;
  const strong = ADA_STRONG_RE.test(s);
  if (ADA_WEB_RE.test(s) && !strong) return false;
  if (strong) return true;
  if (!/\baccessib/i.test(s)) return false;
  return ADA_PLACE_RE.test(s);
}

// A sentence that only says a list may change states no rule —
// it is meta-commentary about a list, not a door policy (the
// Marquee fragment that won display in the v4 sweep). It is
// rejected unless the same sentence ALSO states a concrete rule
// (a combined sentence keeps its real content).
const META_LIST_NOTE_RE = /\blist of (?:\w+ )?items is subject to change\b/i;
const CONCRETE_DOOR_RE =
  /\b(bags?|backpacks?|purses?|outside|weapons?|searched|re[-\s]?entry|coat check|metal detectors?|water bottles?)\b/i;

export function classifySentence(sentence) {
  const s = String(sentence ?? "");
  if (s.length < 20 || s.length > 400) return null;
  if (s.includes("?")) return null;
  // A colon-terminated line is a list lead-in ("The following
  // items are prohibited:"), a fragment that states no rule.
  if (/:\s*$/.test(s)) return null;
  if (META_LIST_NOTE_RE.test(s) && !CONCRETE_DOOR_RE.test(s)) return null;
  if (!FORCE_RE.test(s)) return null;
  // An accessibility or age match in the wrong context is that
  // topic's boilerplate, not another field's policy: reject it
  // outright instead of letting it fall through to a later group.
  if (ADA_RE.test(s)) return adaVenueContextOk(s) ? "adaAccess" : null;
  if (AGE_RE.test(s)) return ageAdmissionContextOk(s) ? "agePolicy" : null;
  if (DOOR_RE.test(s)) return "doorPolicy";
  return null;
}

// Page-type guards. A legal page is identified by its URL path
// (/privacy, /terms, /legal, /cookie segments) or by the page
// calling itself one in its title / first heading. A
// website-accessibility page is an /accessibility path whose
// text is about the WEBSITE's accessibility (WCAG, screen
// readers, "our website") — a venue accessibility page at the
// same path whose text is about the room is NOT this kind, and
// its sentences still face the field-context guards above.
const LEGAL_SEGMENT_RE = /privacy|terms|legal|cookie/i;
const LEGAL_TITLE_RE =
  /\b(privacy (?:policy|notice)|terms (?:of (?:use|service|sale)|and conditions)|cookie policy)\b/i;
const WEB_A11Y_TEXT_RE =
  /\b(wcag|screen readers?|web accessibility|website accessibility|accessibility of (?:this|our|the) (?:website|site)|our website|this website|the website|digital accessibility|web content accessibility)\b/i;

/** True when the URL path alone marks a legal boilerplate page
 * (privacy / terms / legal). Used by the display guard, where
 * only the stored source URL is available. */
export function isLegalPageUrl(pageUrl) {
  try {
    return new URL(pageUrl).pathname.split("/")
      .some((seg) => LEGAL_SEGMENT_RE.test(seg));
  } catch { return false; }
}

function pageTitleText(html) {
  const raw = String(html ?? "");
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  const h = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(raw);
  return htmlToText(`${t?.[1] ?? ""} ${h?.[1] ?? ""}`);
}

/** Classify a fetched page: "legal" | "web-accessibility" | null. */
export function pageKindOf(html, pageUrl, text = null) {
  if (isLegalPageUrl(pageUrl)) return "legal";
  if (LEGAL_TITLE_RE.test(pageTitleText(html))) return "legal";
  let segs = [];
  try { segs = new URL(pageUrl).pathname.split("/"); } catch { /* no path */ }
  if (segs.some((seg) => /accessibility/i.test(seg)) &&
      WEB_A11Y_TEXT_RE.test(text ?? htmlToText(html)))
    return "web-accessibility";
  return null;
}

const normQuote = (s) =>
  String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Candidate policy statements on one fetched page.
 * -> [{ field, quote, sourceUrl }] — quote is the verbatim sentence,
 * deduped within the page by normalized text.
 * Page-type guards (fix #4): a legal page (privacy / terms /
 * legal) yields NO candidates for any field — its sentences are
 * website boilerplate even when they mention ages or access —
 * and a website-accessibility page yields no adaAccess
 * candidates (its door/age sentences, if any, still face the
 * field-context guards in classifySentence).
 */
export function extractPolicyCandidates(html, pageUrl) {
  const text = htmlToText(html);
  const kind = pageKindOf(html, pageUrl, text);
  if (kind === "legal") return [];
  const seen = new Set(), out = [];
  for (const s of splitSentences(text)) {
    const field = classifySentence(s);
    if (!field) continue;
    if (kind === "web-accessibility" && field === "adaAccess") continue;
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

/** One displayable statement: the verbatim quote plus where it
 * came from, so the UI can label provenance honestly. */
const statementOf = (row) => ({
  quote: row.quote.trim(),
  sourceType: row.sourceType === "web-search" ? "web-search" : "venue-site",
  sourceUrl: typeof row.sourceUrl === "string" ? row.sourceUrl : null,
  viaSnippet: row.viaSnippet === true,
  searchQuery: typeof row.searchQuery === "string" ? row.searchQuery : null,
});

/**
 * Display guard (fix #4): may this stored row RENDER? The
 * boilerplate rules re-checked at resolution time — a row whose
 * source is a legal page (privacy / terms / legal URL) never
 * renders for any field; a fragment quote (list lead-in, meta
 * list note) never renders; an adaAccess row renders only when
 * its quote carries physical-venue access context (not
 * website/WCAG or data language); an agePolicy row only when its
 * quote is about admission, not data collection. Rows extracted before
 * the guards existed stop displaying the moment this deploys;
 * the rows themselves stay in storage and in the review queue
 * (the admin queue reads raw rows, not this map). Registry info
 * never passes through here — it is hand-verified and merges in
 * resolveFromMaps directly.
 */
export function statementPassesDisplayGuard(row) {
  if (!row || typeof row.quote !== "string" || !row.quote.trim())
    return false;
  if (typeof row.sourceUrl === "string" && row.sourceUrl &&
      isLegalPageUrl(row.sourceUrl)) return false;
  // Fragment classes the extractor now rejects (fix #4): a
  // colon-terminated list lead-in and a meta list note state no
  // rule in any field — a stored row of either shape (Marquee's
  // subject-to-change fragment is the production case) does not
  // render either.
  const quote = row.quote.trim();
  if (/:\s*$/.test(quote)) return false;
  if (META_LIST_NOTE_RE.test(quote) && !CONCRETE_DOOR_RE.test(quote))
    return false;
  if (row.field === "adaAccess" && !adaVenueContextOk(row.quote))
    return false;
  if (row.field === "agePolicy" && !ageAdmissionContextOk(row.quote))
    return false;
  return true;
}

/**
 * Rows of one status -> { [venueSlug]: { field: statement } }.
 * Rows arrive newest-first (LPUSH order). Per field, a tier-1
 * (venue-site) statement beats a tier-2 (web-search) one; within a
 * tier the newest row wins. Rows failing the display guard
 * (statementPassesDisplayGuard) are skipped: they remain stored
 * and reviewable, they just do not render.
 */
export function statementMapFromRows(rows, status) {
  const map = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.status !== status || !VI_FIELDS.includes(r.field)) continue;
    if (typeof r.quote !== "string" || !r.quote.trim()) continue;
    if (!statementPassesDisplayGuard(r)) continue;
    const entry = (map[r.venueSlug] ??= {});
    const cur = entry[r.field];
    const stmt = statementOf(r);
    if (!cur) { entry[r.field] = stmt; continue; }
    if (cur.sourceType === "web-search" && stmt.sourceType === "venue-site")
      entry[r.field] = stmt;
  }
  return map;
}

/** Approved rows -> { [venueSlug]: { field: quote } } (quotes-only
 * view of statementMapFromRows for the original callers). */
export function overlayMapFromRows(rows) {
  const detailed = statementMapFromRows(rows, "approved");
  const map = {};
  for (const [slug, fields] of Object.entries(detailed)) {
    map[slug] = {};
    for (const [f, s] of Object.entries(fields)) map[slug][f] = s.quote;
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

// Detailed statement maps (approved + live), same 60s isolate TTL.
// Review actions and click-crawl stores clear both caches in the
// serving isolate; other isolates converge within the TTL.
let stmtCache = null; // { at, approved, live }
async function loadStatementMaps(store, fetchImpl = fetch, nowMs = Date.now()) {
  if (stmtCache && nowMs - stmtCache.at < 60_000) return stmtCache;
  const [approvedRows, liveRows] = await Promise.all([
    listVenueInfoRows(store, VI_APPROVED_KEY, fetchImpl, VI_APPROVED_CAP).catch(() => []),
    listVenueInfoRows(store, VI_LIVE_KEY, fetchImpl, VI_LIVE_CAP).catch(() => []),
  ]);
  stmtCache = {
    at: nowMs,
    approved: statementMapFromRows(approvedRows, "approved"),
    live: statementMapFromRows(liveRows, "live"),
  };
  return stmtCache;
}
export async function loadVenueInfoLive(store, fetchImpl = fetch, nowMs = Date.now()) {
  return (await loadStatementMaps(store, fetchImpl, nowMs)).live;
}
const clearVenueInfoCaches = () => { overlayCache = null; stmtCache = null; };
export const _resetOverlayCacheForTest = () => { clearVenueInfoCaches(); };

const REGISTRY_SOURCE = Object.freeze({
  sourceType: "registry", sourceUrl: null, viaSnippet: false, searchQuery: null,
});

/**
 * Detailed resolution for one venue: per field, approved beats
 * live (click-crawled) beats registry. -> { info, sources } where
 * sources[field] describes the winning statement's provenance, or
 * null when no source has anything.
 */
export function resolveFromMaps(registryInfo, liveEntry, approvedEntry) {
  const info = {}, sources = {};
  for (const f of VI_FIELDS) {
    const approved = approvedEntry?.[f] ?? null;
    const live = liveEntry?.[f] ?? null;
    const pick = approved ?? live;
    if (pick) {
      info[f] = pick.quote;
      sources[f] = { ...pick, reviewed: Boolean(approved) };
    } else if (typeof registryInfo?.[f] === "string" && registryInfo[f].trim()) {
      info[f] = registryInfo[f].trim();
      sources[f] = { ...REGISTRY_SOURCE, reviewed: true };
    }
  }
  return Object.keys(info).length ? { info, sources } : null;
}

/**
 * Resolved venue info + provenance for one venue NAME: registry
 * `info` merged under the live list, merged under the approved
 * overlay. Non-registry venues resolve under their ext- slug.
 * Null when the venue has no info from any source. Store may be
 * null (registry only).
 */
export async function resolveVenueInfoDetailed(store, venueName, fetchImpl = fetch) {
  const venue = canonicalVenue(venueName);
  const slug = venue?.slug ?? externalVenueSlug(venueName ?? "");
  const registryInfo = venue?.info ?? null;
  if (!store) return resolveFromMaps(registryInfo, null, null);
  const { approved, live } = await loadStatementMaps(store, fetchImpl);
  return resolveFromMaps(registryInfo, live[slug] ?? null, approved[slug] ?? null);
}

/**
 * Resolved venue info for one venue NAME (quotes only; see
 * resolveVenueInfoDetailed for provenance).
 */
export async function resolveVenueInfo(store, venueName, fetchImpl = fetch) {
  const detailed = await resolveVenueInfoDetailed(store, venueName, fetchImpl);
  return detailed?.info ?? null;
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

/** Remove a live-list row by candidate id (retraction path for
 * click-crawled statements). Returns true when a row was removed. */
async function removeLiveRow(store, id, fetchImpl) {
  const live = await listJsonRaw(store, VI_LIVE_KEY, fetchImpl).catch(() => []);
  const found = live.find((r) => r.value?.id === id);
  if (!found) return false;
  const removed = await redisCmd(store,
    ["LREM", VI_LIVE_KEY, "1", found.raw], fetchImpl).catch(() => 0);
  return Number(removed) === 1;
}

/**
 * Human review decision, atomic (same Lua-move shape as
 * reviewDoorReport). approve publishes the quote into the overlay;
 * reject drops the candidate; both audit. Action "unpublish"
 * removes an APPROVED row from the overlay (the registry fallback,
 * if any, shows again) and audits.
 *
 * Click-path retraction (2026-12-29): a click-crawled candidate
 * also sits in the live list, displaying before review. Approving
 * supersedes the live row (removed; the approved row now serves),
 * rejecting REMOVES the live row (the statement retracts from
 * display) and keeps the rejected row in VI_REJECTED_KEY so a
 * later crawl never re-displays it, and "unpublish" falls back to
 * the live list when the id is not in the approved overlay, so a
 * displayed click statement can always be pulled.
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
    if (!found) {
      // Not an approved row — a live click-crawled statement can be
      // unpublished directly out of the live list.
      const live = await listJsonRaw(store, VI_LIVE_KEY, fetchImpl).catch(() => []);
      const liveFound = live.find((r) => r.value?.id === id);
      if (!liveFound) return { error: "not in approved overlay" };
      const auditEntry = { id, action, at: decidedAt,
        venue: liveFound.value.venue, field: liveFound.value.field, note: cleanNote };
      const wonLive = await redisCmd(store, [
        "EVAL", UNPUBLISH_LUA, "2", VI_LIVE_KEY, VI_AUDIT_KEY,
        liveFound.raw, JSON.stringify(auditEntry),
      ], fetchImpl);
      if (Number(wonLive) !== 1) return { error: "not in approved overlay" };
      clearVenueInfoCaches();
      return { ok: true, action, id };
    }
    const auditEntry = { id, action, at: decidedAt,
      venue: found.value.venue, field: found.value.field, note: cleanNote };
    const won = await redisCmd(store, [
      "EVAL", UNPUBLISH_LUA, "2", VI_APPROVED_KEY, VI_AUDIT_KEY,
      found.raw, JSON.stringify(auditEntry),
    ], fetchImpl);
    if (Number(won) !== 1) return { error: "not in approved overlay" };
    clearVenueInfoCaches();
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
  // Click-path bookkeeping: the live row for this candidate is now
  // either superseded (approve) or retracted (reject).
  await removeLiveRow(store, id, fetchImpl).catch(() => false);
  if (action === "reject") {
    await redisCmd(store, ["LPUSH", VI_REJECTED_KEY, JSON.stringify({
      ...target, status: "rejected", rejectedAt: decidedAt,
    })], fetchImpl).catch(() => {});
    await redisCmd(store,
      ["LTRIM", VI_REJECTED_KEY, 0, VI_REJECTED_CAP - 1], fetchImpl).catch(() => {});
  }
  clearVenueInfoCaches();
  return { ok: true, action, id };
}

// ------------------------------------------------------------ crawling
//
// Trigger rules (Kim, 2026-12-29: "Only as needed, not everyone
// every time" + the click redirect the same evening): the crawler
// never runs for all venues on page load. A venue is crawled only
// when it is DUE:
//   (a) it has no crawl state on record, or
//   (b) its last attempt is older than VI_STALE_DAYS (45 days), or
//   (c) an admin triggers it manually (admin-venue-info-crawl,
//       optionally forced past the staleness window).
// Two drivers act on due venues: the daily checker (bounded
// backfill, candidates queue for review only) and the CLICK path —
// the venue-info read for a venue with no resolved door info
// crawls that one venue at that moment (ensureVenueInfoForView),
// deduped per venue while in flight. Every attempt — positive or
// negative — writes per-venue state (encore:venue-info-crawl:state
// hash: lastAttemptedAt, lastSucceededAt, outcome, search), so a
// venue with no findable policy is not re-attempted until its
// window expires, and its transparency note renders from the
// stored search record in the meantime.
//
// Fallback chain per venue (Kim, 2026-12-29): tier 1 is the
// venue's own site. Fields tier 1 cannot produce fall to tier 2 —
// a DuckDuckGo web search whose top result pages are fetched and
// run through the same verbatim extraction (provenance
// "web-search", labeled on display). When both tiers find nothing,
// the attempt's search record IS the tier-3 result: the client
// shows what was looked through and invites a contribution
// through the door-report flow.

export const VI_STATE_KEY = "encore:venue-info-crawl:state";
export const VI_STALE_DAYS = 45;
export const VI_STALE_MS = VI_STALE_DAYS * 86_400_000;
// Crawl-state resolver version. v1 (no version field) resolved a
// venue's site from the registry or the single clicked event's
// seed only; its "no-site" records never attempted a site and are
// invalidated by venueDueForCrawl. v2 added search-based site
// resolution, but its DuckDuckGo calls were bot-blocked in
// production (non-browser UA -> anomaly page), so v2 "no-site"
// records never attempted a site either. v3 fixed the DDG client
// (lite fallback, honest blocked state, seed override) but its
// search resolution still depended on DDG, which refuses the
// production network outright — v3 "no-site" records (Crescent
// Ballroom, Valley Bar) never attempted a site. v4 carries
// resolution on deterministic routes (registry, curated site
// map, listing-pool seed) and reverts the DDG fetcher to an
// honest user agent (see the tier-2 header). All three are the
// same resolution failure, and the invalidation is
// version-general: ANY record from an older resolver version
// whose tier 1 never attempted a site is due again. True
// negatives (a site was attempted) keep their cache at every
// version. Every write through recordCrawlState stamps the
// current version.
export const VI_RESOLVER_VERSION = 4;
// A crawl that started this recently is treated as still running
// (its state entry is the in-flight marker); older than this, the
// crawl is presumed dead (function killed mid-flight) and the
// venue is due again.
export const VI_IN_FLIGHT_MS = 120_000;

const robotsCache = new Map();
async function robotsAllowsPath(url, fetchImpl, timeoutMs = 4000) {
  const u = new URL(url);
  let text = robotsCache.get(u.origin);
  if (text === undefined) {
    try {
      const res = await fetchImpl(`${u.origin}/robots.txt`, {
        headers: { "user-agent": "Encore/1.0 (+https://encoreroo.com)" },
        signal: AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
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
  // The version stamp goes last on purpose: any write means a
  // crawl (or crawl start) ran under the current resolver, even
  // when the entry merges fields from an older record.
  const stamped = { ...entry, resolverVersion: VI_RESOLVER_VERSION };
  await redisCmd(store,
    ["HSET", VI_STATE_KEY, slug, JSON.stringify(stamped)], fetchImpl)
    .catch(() => {});
}

/**
 * Due = never attempted, or last attempt older than the staleness
 * window — with three exceptions:
 * - an "in-flight" marker is due only once it is older than
 *   VI_IN_FLIGHT_MS (a live crawl owns the venue until then; a
 *   marker older than that is a crawl that died mid-flight);
 * - a record from an OLDER resolver version whose tier 1 never
 *   attempted a site (tier1Outcome / outcome "no-site") is a
 *   RESOLUTION failure from a defective resolver (v1: no search
 *   resolution; v2: search resolution bot-blocked), not a true
 *   negative, and is due again immediately. Older records that
 *   did attempt a site (no-policy-found, unreachable,
 *   robots-disallowed, identity-unproven, candidates) keep their
 *   45-day cache;
 * - SEED OVERRIDE (v3; curated-map sites included since v4): a
 *   "no-site" record of ANY version is due when the caller can
 *   offer a site (registry site, curated-map site, or a listing
 *   seed) the record never attempted. Resolution inputs changed,
 *   so the no-site negative is stale by definition — proven live
 *   when Crescent Ballroom, handed its own crescentphx.com seed,
 *   was served the cached no-site record (crawled:false) because
 *   the v2 record was still fresh. A record that DID attempt a
 *   site is a true negative and is not overridden.
 * The offered site is compared by host against the site the
 * record attempted (search.site); pass it as { site }.
 */
export function venueDueForCrawl(stateEntry, nowMs = Date.now(), { site = null } = {}) {
  if (!stateEntry?.lastAttemptedAt) return true;
  const at = Date.parse(stateEntry.lastAttemptedAt);
  if (!Number.isFinite(at)) return true;
  if (stateEntry.outcome === "in-flight")
    return nowMs - at > VI_IN_FLIGHT_MS;
  const tier1 = stateEntry.search?.tier1Outcome ?? stateEntry.outcome;
  if (tier1 === "no-site") {
    if (Number(stateEntry.resolverVersion ?? 1) < VI_RESOLVER_VERSION)
      return true;
    if (site) {
      const offered = captureVenueUrl([site]);
      if (offered) {
        const attempted = stateEntry.search?.site
          ? captureVenueUrl([stateEntry.search.site]) : null;
        let offeredHost = null, attemptedHost = null;
        try { offeredHost = new URL(offered).hostname; } catch { /* ignore */ }
        try { attemptedHost = attempted ? new URL(attempted).hostname : null; }
        catch { /* ignore */ }
        if (offeredHost && offeredHost !== attemptedHost) return true;
      }
    }
  }
  return nowMs - at > VI_STALE_MS;
}

/** Does a page's text name the venue (full normalized name, or
 * every significant name token)? The identity gate for venues
 * whose site came from a listing seed or a web search rather than
 * the registry: a page that never names the venue cannot be the
 * source of that venue's stated policy. */
export function pageNamesVenue(text, name) {
  const hay = normVenue(text);
  const needle = normVenue(name);
  if (!hay || !needle) return false;
  if (hay.includes(needle)) return true;
  const tokens = needle.split(" ").filter((t) => t.length > 2 && t !== "the");
  return tokens.length > 0 && tokens.every((t) => hay.includes(t));
}

/**
 * Crawl ONE venue's own site: homepage + up to 3 linked policy
 * pages. -> { pagesFetched: [url], candidates, outcome }
 * outcome: no-site | robots-disallowed | unreachable |
 * no-policy-found | candidates | identity-unproven. Never throws;
 * a dead site is an honest outcome, not an error.
 * Options: timeoutMs per fetch (the click path tightens it),
 * deadlineMs (real-clock budget; no new page fetch starts after
 * it), requireIdentity (drop candidates unless a fetched page
 * names the venue — for seed/search-sourced sites).
 */
export async function crawlVenueSite(venue, {
  fetchImpl = fetch, nowMs = Date.now(),
  timeoutMs = 8000, deadlineMs = null, requireIdentity = false,
} = {}) {
  const site = venue?.site;
  if (!site) return { pagesFetched: [], candidates: [], outcome: "no-site" };
  // Per-fetch timeout clamped to the remaining deadline budget, so
  // one slow page cannot overrun the caller's whole budget several
  // times over (the v1 click path's 25-second Crescent crawl).
  const t = () => deadlineMs
    ? Math.max(1, Math.min(timeoutMs, deadlineMs - Date.now()))
    : timeoutMs;
  const fetchedAt = new Date(nowMs).toISOString();
  const pages = [], candidates = [], seenQuotes = new Set();
  let identityOk = !requireIdentity;
  const absorb = (html, url) => {
    if (requireIdentity && !identityOk &&
        pageNamesVenue(htmlToText(html), venue.name)) identityOk = true;
    for (const c of extractPolicyCandidates(html, url)) {
      const key = `${c.field}|${normQuote(c.quote)}`;
      if (seenQuotes.has(key)) continue;
      seenQuotes.add(key);
      candidates.push({
        id: newId("vi"), venueSlug: venue.slug, venue: venue.name,
        field: c.field, quote: c.quote, sourceUrl: c.sourceUrl,
        fetchedAt, status: "pending-review", sourceType: "venue-site",
      });
    }
  };
  try {
    if (!(await robotsAllowsPath(site, fetchImpl, t())))
      return { pagesFetched: [], candidates: [], outcome: "robots-disallowed" };
    const home = await fetchSubmitterUrl(site, fetchImpl,
      { timeoutMs: t(), accept: "text/html" }).catch(() => null);
    if (!home || home.status !== 200)
      return { pagesFetched: [], candidates: [], outcome: "unreachable" };
    pages.push(home.finalUrl ?? site);
    absorb(home.text, home.finalUrl ?? site);
    for (const link of findPolicyLinks(home.text, home.finalUrl ?? site)) {
      if (deadlineMs && Date.now() > deadlineMs) break;
      try {
        if (!(await robotsAllowsPath(link, fetchImpl, t()))) continue;
        const page = await fetchSubmitterUrl(link, fetchImpl,
          { timeoutMs: t(), accept: "text/html" }).catch(() => null);
        if (page && page.status === 200) {
          pages.push(page.finalUrl ?? link);
          absorb(page.text, page.finalUrl ?? link);
        }
      } catch { /* one page failing never sinks the venue */ }
    }
  } catch { /* unreachable site: honest outcome */ }
  if (!pages.length) return { pagesFetched: pages, candidates, outcome: "unreachable" };
  if (requireIdentity && !identityOk)
    return { pagesFetched: pages, candidates: [], outcome: "identity-unproven" };
  return {
    pagesFetched: pages, candidates,
    outcome: candidates.length ? "candidates" : "no-policy-found",
  };
}

// ------------------------------------------------- candidate storage

const quoteKey = (r) => `${r.venueSlug}|${r.field}|${normQuote(r.quote)}`;

/** Quote keys already known anywhere in the system: pending,
 * approved, live, and — decisively — rejected, so a human's "no"
 * is never re-asked or re-displayed by a later crawl. */
export async function seenQuoteKeys(store, fetchImpl = fetch) {
  const seen = new Set();
  if (!store) return seen;
  const [pending, approved, live, rejected] = await Promise.all([
    listVenueInfoRows(store, VI_PENDING_KEY, fetchImpl, VI_PENDING_CAP).catch(() => []),
    listVenueInfoRows(store, VI_APPROVED_KEY, fetchImpl, VI_APPROVED_CAP).catch(() => []),
    listVenueInfoRows(store, VI_LIVE_KEY, fetchImpl, VI_LIVE_CAP).catch(() => []),
    listVenueInfoRows(store, VI_REJECTED_KEY, fetchImpl, VI_REJECTED_CAP).catch(() => []),
  ]);
  for (const r of [...pending, ...approved, ...live, ...rejected])
    if (r?.venueSlug && r?.field && r?.quote) seen.add(quoteKey(r));
  return seen;
}

/**
 * Store freshly extracted candidates: every new quote enters the
 * review queue (status pending-review); with `live: true` (the
 * click path only) the same rows also enter the live list with
 * status "live" so they display immediately, per Kim's click-path
 * rule. Returns the rows actually stored.
 */
export async function storeFoundCandidates(store, candidates, {
  fetchImpl = fetch, live = false, seen = null,
} = {}) {
  if (!store || !candidates?.length) return [];
  const known = seen ?? await seenQuoteKeys(store, fetchImpl);
  const fresh = [];
  for (const c of candidates) {
    const key = quoteKey(c);
    if (known.has(key)) continue;
    known.add(key);
    fresh.push(c);
  }
  if (!fresh.length) return [];
  await storeVenueInfoCandidates(store, fresh, fetchImpl);
  if (live) {
    for (const c of fresh) {
      await redisCmd(store, ["LPUSH", VI_LIVE_KEY, JSON.stringify({
        ...c, status: "live",
      })], fetchImpl);
    }
    await redisCmd(store,
      ["LTRIM", VI_LIVE_KEY, 0, VI_LIVE_CAP - 1], fetchImpl);
    clearVenueInfoCaches();
  }
  return fresh;
}

// ------------------------------------------------------- tier 2: DDG
//
// DuckDuckGo fallback (Kim, 2026-12-29): when tier 1 cannot
// produce a field, search DDG's HTML endpoint for it, fetch the
// top result pages, and run the SAME verbatim extraction. Quotes
// come from fetched pages; a search snippet is used only when it
// is itself a complete policy sentence for the field AND the page
// fetch failed — and is flagged viaSnippet so display can say so.
// Every tier-2 row carries sourceType "web-search" and its query.
//
// Resolver v3 (2026-12-29 fix #2) added the lite-endpoint
// fallback (different markup, own parser) for when the html
// endpoint returns non-200 or an anomaly page, and the honest
// blocked state: when EVERY DDG query for a venue is refused,
// the search record says so (webSearchBlocked) instead of
// implying a clean search that simply found nothing.
//
// Resolver v4 (2026-12-29 fix #3, Kim's legitimacy call): DDG
// bot-blocks non-browser user agents — the honest "Encore/1.0"
// UA gets HTTP 202 with an anomaly/challenge page (zero result
// links) from BOTH endpoints. v3 briefly sent a browser UA to
// get past that check; that is REVERTED. DDG's HTML endpoints
// are for human browsers and its terms prohibit automated
// access, so we do not misidentify to evade the bot check.
// DDG requests identify honestly, the expected production
// outcome is blocked, and the blocked state above records it
// truthfully. Nothing in the product may depend on DDG
// succeeding: tier 2 is a best-effort extra, and site
// resolution is carried by the registry, the curated site
// map, and listing-pool seeds.

export const ddgQueryFor = (venueName, city, field) => {
  const place = city ? ` ${city}` : "";
  if (field === "doorPolicy")
    return `${venueName}${place} door policy bag policy`;
  if (field === "agePolicy")
    return `${venueName}${place} age policy all ages`;
  return `${venueName}${place} accessibility wheelchair`;
};

function ddgResultUrl(href) {
  try {
    const u = new URL(decodeEntities(href), "https://duckduckgo.com");
    const target = u.searchParams.get("uddg");
    const clean = target ? decodeURIComponent(target) : u.href;
    const host = new URL(clean).hostname;
    if (/(^|\.)duckduckgo\.com$/i.test(host)) return null;
    return clean;
  } catch { return null; }
}

// Result parsing pairs each result anchor with the first snippet
// element that follows it (before the next result anchor). A
// single regex with an optional trailing snippet group cannot do
// this: with ANY markup between the title anchor and the snippet
// — always the case in real DDG pages — the lazy gap match plus
// the optional group settles for no snippet at all, so the
// snippet fallback would silently never fire in production.
const DDG_ANCHOR_RE =
  /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
const DDG_SNIPPET_RE =
  /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<td[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/td>/gi;
// DDG lite endpoint markup: result anchors carry class
// 'result-link' (single-quoted, href before class) and snippets
// live in a following <td class='result-snippet'>. Links are the
// same //duckduckgo.com/l/?uddg=... redirects as the html one.
const DDG_LITE_ANCHOR_RE =
  /<a(?=[^>]*href="([^"]+)")(?=[^>]*class=['"]result-link['"])[^>]*>([\s\S]*?)<\/a>/gi;
const DDG_LITE_SNIPPET_RE =
  /<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi;

function pairDdgResults(html, anchorRe, snippetRe, cap) {
  const text = String(html ?? "");
  const anchors = [...text.matchAll(anchorRe)];
  const snippets = [...text.matchAll(snippetRe)];
  const out = [];
  for (let i = 0; i < anchors.length; i++) {
    const url = ddgResultUrl(anchors[i][1]);
    if (!url) continue;
    const start = anchors[i].index + anchors[i][0].length;
    const end = i + 1 < anchors.length ? anchors[i + 1].index : text.length;
    const snip = snippets.find((s) => s.index >= start && s.index < end);
    out.push({
      url,
      title: htmlToText(anchors[i][2] ?? ""),
      snippet: snip ? htmlToText(snip[1] ?? snip[2] ?? "") : "",
    });
    if (out.length >= cap) break;
  }
  return out;
}

/** Parse DDG HTML results: [{ url, title, snippet }] in rank order. */
export function parseDdgResults(html, cap = 5) {
  return pairDdgResults(html, DDG_ANCHOR_RE, DDG_SNIPPET_RE, cap);
}

/** Parse DDG lite results: [{ url, title, snippet }] in rank order. */
export function parseDdgLiteResults(html, cap = 5) {
  return pairDdgResults(html, DDG_LITE_ANCHOR_RE, DDG_LITE_SNIPPET_RE, cap);
}

// The honest crawler UA, identical to the one the venue-site
// crawl and robots reader use. DDG serves its anomaly/challenge
// page (HTTP 202, no results) to it — accepted and recorded as
// blocked (v4 note above); we do not spoof a browser UA to
// evade that check.
export const DDG_USER_AGENT = "Encore/1.0 (+https://encoreroo.com)";
const DDG_ANOMALY_RE = /anomaly-modal|anomaly-modal-image|challenge-form/i;

/** One DDG endpoint attempt. -> { results } on a clean results
 * page (possibly an honestly empty one), or { blocked: true }
 * when the endpoint refused to serve results at all (non-200,
 * network failure, or the anomaly/challenge page). */
async function fetchDdgEndpoint(url, parse, fetchImpl, timeoutMs) {
  try {
    const res = await fetchImpl(url, {
      headers: { "user-agent": DDG_USER_AGENT },
      signal: AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    if (!res || res.status !== 200) return { blocked: true };
    const text = await res.text();
    if (DDG_ANOMALY_RE.test(text)) return { blocked: true };
    return { results: parse(text) };
  } catch { return { blocked: true }; }
}

/**
 * Search DDG for one query: html endpoint first, lite endpoint
 * when the first is blocked or yields no parseable results.
 * -> { results, blocked } — blocked is true only when NEITHER
 * endpoint produced a clean results page; a clean page with zero
 * results is an honest empty search, not a block. The two
 * attempts share the caller's timeout budget. Never throws.
 */
async function fetchDdgResults(query, fetchImpl, timeoutMs) {
  const budget = Math.max(1, timeoutMs || 1);
  const deadline = Date.now() + budget;
  const left = () => Math.max(1, deadline - Date.now());
  const q = encodeURIComponent(query);
  const first = await fetchDdgEndpoint(
    `https://html.duckduckgo.com/html/?q=${q}`,
    parseDdgResults, fetchImpl, left());
  if (!first.blocked && first.results.length)
    return { results: first.results, blocked: false };
  const second = await fetchDdgEndpoint(
    `https://lite.duckduckgo.com/lite/?q=${q}`,
    parseDdgLiteResults, fetchImpl, left());
  if (!second.blocked) return { results: second.results, blocked: false };
  // Lite was blocked but the html endpoint answered cleanly (an
  // empty result set): the search ran, it just found nothing.
  if (!first.blocked) return { results: [], blocked: false };
  return { results: [], blocked: true };
}

/**
 * Tier-2 search for ONE missing field of ONE venue.
 * -> { candidates, query, pagesFetched: [url], blocked }
 * `blocked` is true when DDG refused to serve this query's
 * results at all (see fetchDdgResults). Candidates are capped at
 * 2 and every one names the venue on its page (or, for the
 * snippet fallback, in the result title).
 */
export async function searchWebForField({
  venueName, city = null, field, slug,
  fetchImpl = fetch, nowMs = Date.now(), timeoutMs = 3000, deadlineMs = null,
} = {}) {
  const query = ddgQueryFor(venueName, city, field);
  const fetchedAt = new Date(nowMs).toISOString();
  // Same budget discipline as the site crawl: every fetch clamps
  // to what is left of the caller's deadline.
  const t = () => deadlineMs
    ? Math.max(1, Math.min(timeoutMs, deadlineMs - Date.now()))
    : timeoutMs;
  const { results, blocked } = await fetchDdgResults(query, fetchImpl, t());
  const candidates = [], pagesFetched = [];
  const mk = (quote, sourceUrl, viaSnippet) => ({
    id: newId("vi"), venueSlug: slug, venue: venueName,
    field, quote, sourceUrl, fetchedAt, status: "pending-review",
    sourceType: "web-search", searchQuery: query, viaSnippet,
  });
  for (const r of results.slice(0, 3)) {
    if (candidates.length >= 2) break;
    if (deadlineMs && Date.now() > deadlineMs) break;
    let pageCandidates = [];
    try {
      if (await robotsAllowsPath(r.url, fetchImpl, t())) {
        const page = await fetchSubmitterUrl(r.url, fetchImpl,
          { timeoutMs: t(), accept: "text/html" }).catch(() => null);
        if (page && page.status === 200) {
          pagesFetched.push(page.finalUrl ?? r.url);
          if (pageNamesVenue(htmlToText(page.text), venueName)) {
            pageCandidates = extractPolicyCandidates(page.text, page.finalUrl ?? r.url)
              .filter((c) => c.field === field);
          }
        }
      }
    } catch { /* one result failing never sinks the search */ }
    if (pageCandidates.length) {
      for (const c of pageCandidates.slice(0, 2 - candidates.length))
        candidates.push(mk(c.quote, c.sourceUrl, false));
      continue;
    }
    // Snippet fallback: only a complete policy sentence for this
    // field, only from a result whose title names the venue, and
    // always labeled as a snippet.
    if (r.snippet && pageNamesVenue(r.title, venueName)) {
      for (const s of splitSentences(r.snippet)) {
        if (classifySentence(s) === field) {
          candidates.push(mk(s, r.url, true));
          break;
        }
      }
    }
  }
  return { candidates, query, pagesFetched, blocked };
}

// ------------------------------------- site resolution via search
//
// Resolver step (c) (v2, 2026-12-29 fix): when neither the
// registry nor the clicked listing's seed names a site, search
// DuckDuckGo for the venue's official website and verify identity
// on the fetched page — the page must NAME the venue — before its
// domain is trusted as the venue's own site. A result for a
// different business is fetched once for the identity check and
// never crawled: its policy sentences cannot become this venue's
// candidates (tier 1 additionally re-checks identity via
// requireIdentity for non-registry venues). Rejected seed hosts
// (ticketing, aggregators, social) never resolve as a site.

export const ddgSiteQueryFor = (venueName, city) =>
  `${venueName}${city ? ` ${city}` : ""} official website`;

/**
 * Resolve a venue's official site via web search, with the DDG
 * outcome attached.
 * -> { site, blocked }: site is the site root URL
 * ("https://host/") or null; blocked is true when DDG refused to
 * serve the search at all (see fetchDdgResults), as opposed to a
 * clean search whose results simply did not resolve. Never throws.
 */
export async function resolveVenueSiteViaSearchDetailed({
  name, city = null, fetchImpl = fetch, timeoutMs = 3500, deadlineMs = null,
} = {}) {
  const t = () => deadlineMs
    ? Math.max(1, Math.min(timeoutMs, deadlineMs - Date.now()))
    : timeoutMs;
  const { results, blocked } = await fetchDdgResults(
    ddgSiteQueryFor(name, city), fetchImpl, t())
    .catch(() => ({ results: [], blocked: false }));
  for (const r of results.slice(0, 4)) {
    if (deadlineMs && Date.now() > deadlineMs) break;
    let host;
    try { host = new URL(r.url).hostname; } catch { continue; }
    if (isRejectedSeedHost(host)) continue;
    try {
      if (!(await robotsAllowsPath(r.url, fetchImpl, t()))) continue;
      const page = await fetchSubmitterUrl(r.url, fetchImpl,
        { timeoutMs: t(), accept: "text/html" }).catch(() => null);
      if (!page || page.status !== 200) continue;
      if (!pageNamesVenue(htmlToText(page.text), name)) continue;
      const origin = new URL(page.finalUrl ?? r.url).origin;
      const site = captureVenueUrl([`${origin}/`]);
      if (site) return { site, blocked };
    } catch { /* one result failing never sinks the resolution */ }
  }
  return { site: null, blocked };
}

/**
 * Resolve a venue's official site via web search.
 * -> the site root URL ("https://host/") or null. Never throws.
 */
export async function resolveVenueSiteViaSearch(opts = {}) {
  return (await resolveVenueSiteViaSearchDetailed(opts)).site;
}

// ------------------------------------------- fallback chain per venue

/**
 * The tier-3 search record: what was looked through and what was
 * looked for, persisted in the venue's crawl state so the
 * transparency note renders from cache on later loads.
 */
export function buildSearchRecord({
  venueName, at, site = null, sitePages = [], tier1Outcome = null,
  ddgQueries = [], fieldsFound = {}, webSearchBlocked = false,
}) {
  const fields = {};
  for (const f of VI_FIELDS) fields[f] = fieldsFound[f] ? "found" : "not-found";
  return {
    venue: venueName, at, site, sitePages, tier1Outcome, ddgQueries, fields,
    // True only when EVERY DuckDuckGo query for this venue was
    // refused (non-200 / anomaly page) — the search never really
    // ran, so the note must not imply a clean, completed search.
    webSearchBlocked: webSearchBlocked === true,
  };
}

/** Client-shaped view of a search record (what the detail view
 * needs to write its transparency note; nothing more). */
export function searchRecordForClient(record) {
  if (!record?.at) return null;
  const labels = {
    doorPolicy: "bag and door policy", agePolicy: "age policy",
    adaAccess: "accessibility info",
  };
  const missing = VI_FIELDS.filter((f) => record.fields?.[f] !== "found");
  return {
    venue: record.venue ?? null,
    at: record.at,
    siteAttempted: Boolean(record.site) || (record.sitePages?.length ?? 0) > 0,
    webSearched: (record.ddgQueries?.length ?? 0) > 0,
    webSearchBlocked: record.webSearchBlocked === true,
    missing: missing.map((f) => labels[f]),
  };
}

/**
 * Run the full fallback chain for ONE venue:
 * tier 1 (own site) -> tier 2 (DDG, only for fields tier 1 and
 * the already-resolved info both lack) -> search record.
 * -> { outcome, pagesFetched, candidates, search, fieldsFound }
 * `resolvedInfo` is what the venue already displays (registry /
 * live / approved): fields it covers are never re-searched.
 * `siteSearchBlocked` carries the blocked outcome of the
 * caller's site-resolution DDG search (resolver step c), when one
 * ran, into the search record's webSearchBlocked aggregate.
 * Never throws.
 */
export async function crawlVenueWithFallback({
  slug, name, site = null, city = null, registry = true,
  resolvedInfo = null, fetchImpl = fetch, nowMs = Date.now(),
  timeoutMs = 3500, deadlineMs = null, tier2 = true,
  siteSearchBlocked = null,
} = {}) {
  const have = (f) => Boolean(resolvedInfo?.[f]);
  const tier1 = site
    ? await crawlVenueSite({ slug, name, site },
      { fetchImpl, nowMs, timeoutMs, deadlineMs, requireIdentity: !registry })
    : { pagesFetched: [], candidates: [], outcome: "no-site" };
  const candidates = [...tier1.candidates];
  const fieldsFound = {};
  for (const f of VI_FIELDS)
    fieldsFound[f] = have(f) || candidates.some((c) => c.field === f);
  const ddgQueries = [], webPages = [];
  // One blocked flag per DDG interaction for this venue (the
  // site-resolution search, when the caller ran one, plus each
  // tier-2 field query). webSearchBlocked is set only when at
  // least one query ran and EVERY one was refused — a single
  // clean answer proves the search itself worked.
  const ddgBlocked = [];
  if (typeof siteSearchBlocked === "boolean")
    ddgBlocked.push(siteSearchBlocked);
  if (tier2) {
    for (const f of VI_FIELDS) {
      if (fieldsFound[f]) continue;
      if (deadlineMs && Date.now() > deadlineMs) break;
      const out = await searchWebForField({
        venueName: name, city, field: f, slug,
        fetchImpl, nowMs, timeoutMs, deadlineMs,
      }).catch(() => ({ candidates: [], query: ddgQueryFor(name, city, f), pagesFetched: [], blocked: false }));
      ddgQueries.push(out.query);
      ddgBlocked.push(out.blocked === true);
      webPages.push(...out.pagesFetched);
      if (out.candidates.length) {
        candidates.push(...out.candidates);
        fieldsFound[f] = true;
      }
    }
  }
  const search = buildSearchRecord({
    venueName: name, at: new Date(nowMs).toISOString(),
    site, sitePages: tier1.pagesFetched, tier1Outcome: tier1.outcome,
    ddgQueries, fieldsFound,
    webSearchBlocked: ddgBlocked.length > 0 && ddgBlocked.every(Boolean),
  });
  return {
    outcome: candidates.length ? "candidates" : tier1.outcome,
    pagesFetched: [...tier1.pagesFetched, ...webPages],
    tier1Outcome: tier1.outcome,
    candidates, search, fieldsFound,
  };
}

// ------------------------------------------- curated site map (a2)
//
// Resolver v4 (2026-12-29 fix #3): hand-verified official sites
// for non-registry venues that headline the Phoenix listings
// week — the deterministic replacement for search-based site
// resolution, which cannot work from the production network
// (DDG refuses it; see the tier-2 header). Every entry was
// verified by hand on 2026-12-29: the domain was fetched and
// its page names the venue (the crawl re-checks identity
// on-page anyway — these venues resolve with requireIdentity
// like any non-registry venue). The full per-venue record
// (domain, page verified, date, and the venues that could NOT
// be verified) lives in the build notes:
// venue-site-map-2026-12-29.md (goals workspace, hidden_files).
// Keyed exactly like crawl state: the registry slug for a
// registry venue, the ext- slug otherwise. A map site the
// stored record never attempted defeats a cached "no-site"
// record through the same override as a listing seed (see
// venueDueForCrawl) — the map IS a resolution input.
// One documented exception: Showroom at Casino Arizona has no
// site of its own; its entry is the venue's own page on the
// casino's site, because the casino homepage's only "Showroom"
// mention sits in the nav chrome htmlToText strips, so a crawl
// starting at the root could never pass the identity gate.
export const CURATED_VENUE_SITES = Object.freeze({
  "ext-valley-bar": "https://www.valleybarphx.com/",
  "ext-musical-instrument-museum-mim": "https://mim.org/",
  "ext-phoenix-raceway": "https://www.phoenixraceway.com/",
  "ext-grass-clippings-rolling-hills": "https://grassclippingsaz.com/",
  "ext-wasted-grain": "https://wastedgrain.com/",
  "ext-crescent-ballroom": "https://www.crescentphx.com/",
  "ext-roosevelt": "https://therooseveltphx.com/",
  "ext-club-contact": "https://club-contact.com/",
  "ext-maya-day-nightclub": "https://mayaclubaz.com/",
  "ext-walter-studios": "https://www.walterstudios.com/",
  "ext-rhythm-room": "https://www.rhythmroom.com/",
  "ext-walter-where-house": "https://www.walterwherehouse.com/",
  "ext-sunbar-tempe": "https://www.sunbaraz.com/",
  "ext-the-rebel-lounge": "https://www.therebellounge.com/",
  "ext-marquee-theatre": "https://www.marqueetheatreaz.com/",
  "ext-stratus-event-center": "https://stratuseventcenteraz.com/",
  "ext-showroom-at-casino-arizona":
    "https://www.casinoarizona.com/entertainment/the-showroom/",
});

/** The curated-map site for a venue name, or null. Keyed the
 * same way ensureVenueInfoForView keys crawl state. */
export function curatedVenueSite(name) {
  if (typeof name !== "string" || !name.trim()) return null;
  const slug = canonicalVenue(name)?.slug ?? externalVenueSlug(name);
  return CURATED_VENUE_SITES[slug] ?? null;
}

// ------------------------------------------------ click-path driver
//
// Kim (2026-12-29): "it needs to crawl for any and all venues
// clicked on at time of click. If we see venue info, we need to
// see door info too." The venue-info READ is the click: when the
// resolved info has no door policy and the venue is due, this runs
// the fallback chain for that one venue, stores what it finds
// (queue + live list), records the attempt (positive or negative),
// and returns the fresh resolution. Concurrent clicks on the same
// venue share one in-flight crawl inside the isolate; across
// isolates, the crawl writes an "in-flight" marker into its crawl
// state before it starts, and a read that finds a fresh marker
// answers `pending` (settled:false) instead of a false empty —
// the client polls on that signal until the outcome lands.
// Every response carries `settled`: false only while a crawl for
// this venue is known to be running. Per-fetch timeouts clamp to
// the crawl's deadline, so the read answers inside its budget;
// on timeout the attempt is recorded and what exists is returned.

const clickInFlight = new Map(); // slug -> Promise

export async function ensureVenueInfoForView(store, {
  name, siteHint = null, city = null,
} = {}, {
  fetchImpl = fetch, nowMs = Date.now(), env = {},
  allowCrawl = true, budgetMs = 11_000,
} = {}) {
  const venueName = typeof name === "string" ? name.trim() : "";
  const empty = { info: null, sources: null, search: null,
    crawled: false, pending: false, settled: true };
  if (!venueName || !store) {
    const d = await resolveVenueInfoDetailed(store, venueName, fetchImpl)
      .catch(() => null);
    return { ...empty, info: d?.info ?? null, sources: d?.sources ?? null };
  }
  const registryVenue = canonicalVenue(venueName);
  const slug = registryVenue?.slug ?? externalVenueSlug(venueName);
  const detailed = await resolveVenueInfoDetailed(store, venueName, fetchImpl)
    .catch(() => null);
  const state = await getCrawlState(store, fetchImpl).catch(() => ({}));
  const entry = state[slug];
  const searchFromState = detailed?.info ? null
    : searchRecordForClient(entry?.search);
  if (detailed?.info?.doorPolicy) {
    return {
      info: detailed.info, sources: detailed.sources ?? null,
      search: null, crawled: false, pending: false, settled: true,
      outcome: entry?.outcome ?? null,
    };
  }
  if (clickInFlight.has(slug)) {
    await clickInFlight.get(slug).catch(() => {});
    const after = await resolveVenueInfoDetailed(store, venueName, fetchImpl)
      .catch(() => null);
    const stateNow = await getCrawlState(store, fetchImpl).catch(() => ({}));
    return {
      info: after?.info ?? null, sources: after?.sources ?? null,
      search: after?.info ? null
        : searchRecordForClient(stateNow[slug]?.search) ?? searchFromState,
      crawled: true, pending: false, settled: true, outcome: null,
    };
  }
  // Another isolate is crawling this venue right now: report the
  // stored state (previous search record, if any) as pending so
  // the open view keeps polling instead of settling on empty.
  const markerAge = entry?.lastAttemptedAt
    ? nowMs - Date.parse(entry.lastAttemptedAt) : NaN;
  if (entry?.outcome === "in-flight" && Number.isFinite(markerAge) &&
      markerAge < VI_IN_FLIGHT_MS) {
    return {
      info: detailed?.info ?? null, sources: detailed?.sources ?? null,
      search: searchFromState, crawled: false,
      pending: true, settled: false, outcome: "in-flight",
    };
  }
  // The site this request can already name — (a) the registry's
  // own site, (a2) the curated site map, or (b) the listing seed
  // the client passed, re-validated with the discovery lane's
  // rules (cleaned URL, rejected hosts out). Computed before the
  // due check because of the seed override in venueDueForCrawl:
  // a stored no-site record never attempted this site, so it
  // cannot stand against a request that brings one.
  let offeredSite = registryVenue?.site ?? null;
  if (!offeredSite) offeredSite = curatedVenueSite(venueName);
  if (!offeredSite && siteHint) {
    try {
      const seed = captureVenueUrl([siteHint]);
      if (seed && !isRejectedSeedHost(new URL(seed).hostname))
        offeredSite = seed;
    } catch { offeredSite = null; }
  }
  if (!allowCrawl || venueInfoCrawlOff(env) ||
      !venueDueForCrawl(entry, nowMs, { site: offeredSite }) ||
      isAddressLikeVenue(venueName)) {
    return {
      info: detailed?.info ?? null, sources: detailed?.sources ?? null,
      search: searchFromState, crawled: false,
      pending: false, settled: true,
      outcome: entry?.outcome ?? null,
    };
  }
  const run = (async () => {
    // Claim the venue before crawling: the in-flight marker (the
    // previous record's fields ride along, so its search note can
    // still render) tells other isolates a crawl is running.
    const prev = entry ?? {};
    await recordCrawlState(store, slug, {
      ...prev,
      lastAttemptedAt: new Date(nowMs).toISOString(),
      outcome: "in-flight",
    }, fetchImpl);
    // Site resolution, strongest source first: (a) the registry's
    // own site; (a2) the curated site map; (b) the listing seed
    // the client passed (all three already resolved into
    // offeredSite above); (b2) the site a previous crawl resolved
    // for this venue (persisted in its search record); (c) a
    // DuckDuckGo "official website" search whose result pages
    // must name the venue before their domain is crawled as
    // tier 1 (honestly identified; expected blocked — kept so a
    // network where DDG answers still resolves, never depended
    // on).
    let site = offeredSite;
    if (!site && prev.search?.site) {
      const prior = captureVenueUrl([prev.search.site]);
      if (prior && !isRejectedSeedHost(new URL(prior).hostname)) site = prior;
    }
    const deadlineMs = Date.now() + budgetMs;
    let siteSearchBlocked = null;
    if (!site) {
      const resolved = await resolveVenueSiteViaSearchDetailed({
        name: registryVenue?.name ?? venueName,
        city: city ?? registryVenue?.city ?? null,
        fetchImpl, deadlineMs,
      }).catch(() => ({ site: null, blocked: false }));
      site = resolved.site;
      siteSearchBlocked = resolved.blocked;
    }
    const out = await crawlVenueWithFallback({
      slug, name: registryVenue?.name ?? venueName, site,
      city: city ?? registryVenue?.city ?? null,
      registry: Boolean(registryVenue),
      resolvedInfo: detailed?.info ?? null,
      fetchImpl, nowMs, deadlineMs,
      siteSearchBlocked,
    }).catch(() => null);
    await recordCrawlState(store, slug, {
      lastAttemptedAt: new Date(nowMs).toISOString(),
      lastSucceededAt: out?.pagesFetched?.length
        ? new Date(nowMs).toISOString() : prev.lastSucceededAt ?? null,
      outcome: out?.outcome ?? "unreachable",
      pagesFetched: out?.pagesFetched?.length ?? 0,
      candidatesFound: out?.candidates?.length ?? 0,
      search: out?.search ?? prev.search ?? null,
    }, fetchImpl);
    if (out?.candidates?.length) {
      const marked = registryVenue
        ? out.candidates : out.candidates.map((c) => ({ ...c, registry: false }));
      await storeFoundCandidates(store, marked, { fetchImpl, live: true })
        .catch(() => []);
    }
    return out;
  })();
  clickInFlight.set(slug, run);
  let out = null;
  try { out = await run; } finally { clickInFlight.delete(slug); }
  const after = await resolveVenueInfoDetailed(store, venueName, fetchImpl)
    .catch(() => null);
  const stateAfter = await getCrawlState(store, fetchImpl).catch(() => ({}));
  return {
    info: after?.info ?? null, sources: after?.sources ?? null,
    search: after?.info ? null
      : searchRecordForClient(stateAfter[slug]?.search) ?? searchFromState,
    crawled: true, pending: false, settled: true,
    outcome: out?.outcome ?? null,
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
  collectOutcomes = false, tier2Limit = 8,
} = {}) {
  if (venueInfoCrawlOff(env)) return { skipped: "off" };
  const state = await getCrawlState(store, fetchImpl);
  let venues = VENUE_REGISTRY.filter((v) => !slugs || slugs.includes(v.slug));
  const due = [], notDue = [];
  for (const v of venues) {
    if (force || venueDueForCrawl(state[v.slug], nowMs, { site: v.site ?? null }))
      due.push(v);
    else notDue.push(v);
  }
  const attempted = limit ? due.slice(0, limit) : due;
  const seen = store ? await seenQuoteKeys(store, fetchImpl) : new Set();
  const stats = {
    venuesConsidered: venues.length, due: due.length,
    notDue: notDue.length, attempted: attempted.length,
    venuesWithPages: 0, pagesFetched: 0,
    candidates: 0, newCandidates: 0, webCandidates: 0, tier2Venues: 0,
    byField: { doorPolicy: 0, agePolicy: 0, adaAccess: 0 },
    outcomes: {},
  };
  const outcomes = collectOutcomes ? {} : null;
  let idx = 0, tier2Used = 0;
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (idx < attempted.length) {
      const venue = attempted[idx++];
      // Same fallback chain as the click path, with two daily-run
      // differences: candidates queue for review ONLY (never the
      // live list — display-before-review is the click rule), and
      // tier 2 is budgeted per run so a backfill cannot hammer
      // the search endpoint.
      const useTier2 = tier2Used < tier2Limit;
      const out = await crawlVenueWithFallback({
        slug: venue.slug, name: venue.name, site: venue.site,
        city: venue.city ?? null, registry: true,
        resolvedInfo: venue.info ?? null,
        fetchImpl, nowMs, timeoutMs: 6000, tier2: useTier2,
      });
      const { pagesFetched, candidates, outcome } = out;
      if (out.search.ddgQueries.length) {
        tier2Used++;
        stats.tier2Venues++;
      }
      stats.pagesFetched += pagesFetched.length;
      if (pagesFetched.length) stats.venuesWithPages++;
      stats.candidates += candidates.length;
      stats.webCandidates += candidates
        .filter((c) => c.sourceType === "web-search").length;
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
        search: out.search,
      }, fetchImpl);
      for (const c of candidates) stats.byField[c.field]++;
      const fresh = store
        ? await storeFoundCandidates(store, candidates,
          { fetchImpl, live: false, seen })
        : candidates;
      stats.newCandidates += fresh.length;
    }
  }));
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
  const fresh = store
    ? await storeFoundCandidates(store, marked, { fetchImpl, live: false })
    : marked;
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
