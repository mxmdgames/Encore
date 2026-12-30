// Dynamic venue info (2026-12-29): layer 1 per-show parsing from
// listing text + layer 2 venue-site crawl with a human review gate.
// Run: node --test lib/venue-info.test.mjs (also in test:core).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  backfillDoorNote, parseAgeRestriction, parseDoorNote,
} from "./zz-source-adapters.js";
import { mergeEvents } from "../src/encore-merge.js";
import {
  CURATED_VENUE_SITES, DDG_USER_AGENT,
  VI_APPROVED_KEY, VI_AUDIT_KEY, VI_IN_FLIGHT_MS, VI_LIVE_KEY,
  VI_PENDING_KEY, VI_RESOLVER_VERSION, VI_STATE_KEY, VI_STALE_MS,
  adaVenueContextOk, ageAdmissionContextOk,
  classifySentence, crawlVenueSite, crawlVenueWithFallback,
  curatedVenueSite,
  ddgSiteQueryFor, ensureVenueInfoForView, extractPolicyCandidates,
  findPolicyLinks, getCrawlState, htmlToText, isLegalPageUrl,
  listVenueInfoRows,
  loadVenueInfoOverlay, mergeVenueInfo, overlayMapFromRows, pageKindOf,
  parseDdgLiteResults, parseDdgResults,
  resolveFromMaps, resolveVenueInfo, resolveVenueInfoDetailed,
  resolveVenueSiteViaSearch, reviewVenueInfoCandidate,
  runVenueInfoCrawl, statementMapFromRows, statementPassesDisplayGuard,
  venueDueForCrawl, _resetOverlayCacheForTest,
} from "./venue-info.js";
import { redisCmd } from "./shared-store.js";
import { onRequestGet } from "../functions/api/saved.js";

// ------------------------------------------------------------ fake Redis
// In-memory Upstash REST emulation for the commands venue-info uses.
// EVAL is special-cased to the two Lua shapes (3-key review move,
// 2-key unpublish move), mirroring lib/door-reports.test.mjs.
function fakeRedis() {
  const lists = new Map(), hashes = new Map();
  const run = (cmd) => {
    const [op, ...args] = cmd;
    if (op === "LPUSH") {
      const l = lists.get(args[0]) ?? []; l.unshift(args[1]); lists.set(args[0], l);
      return l.length;
    }
    if (op === "LTRIM") {
      const l = lists.get(args[0]) ?? [];
      lists.set(args[0], l.slice(Number(args[1]), Number(args[2]) + 1));
      return "OK";
    }
    if (op === "LRANGE") {
      const l = lists.get(args[0]) ?? [];
      const end = Number(args[2]) < 0 ? l.length : Number(args[2]) + 1;
      return l.slice(Number(args[1]), end);
    }
    if (op === "LREM") {
      const l = lists.get(args[0]) ?? [];
      const idx = l.indexOf(args[2]);
      if (idx !== -1) l.splice(idx, 1);
      lists.set(args[0], l);
      return idx === -1 ? 0 : 1;
    }
    if (op === "HINCRBY") {
      const h = hashes.get(args[0]) ?? {};
      h[args[1]] = String((Number(h[args[1]] ?? 0) || 0) + Number(args[2]));
      hashes.set(args[0], h);
      return Number(h[args[1]]);
    }
    if (op === "INCR") return 1;
    if (op === "EXPIRE") return 1;
    if (op === "TTL") return 3600;
    if (op === "HSET") {
      const h = hashes.get(args[0]) ?? {}; h[args[1]] = args[2]; hashes.set(args[0], h);
      return 1;
    }
    if (op === "HGETALL") {
      const h = hashes.get(args[0]) ?? {};
      return Object.entries(h).flatMap(([k, v]) => [k, String(v)]);
    }
    if (op === "EVAL") {
      // body shape: ["EVAL", script, numKeys, ...keys, ...values]
      const numKeys = Number(args[1]);
      const keys = args.slice(2, 2 + numKeys);
      const vals = args.slice(2 + numKeys);
      if (numKeys === 3) {
        const [kP, kA, kAu] = keys;
        const [raw, action, approvedJson, auditJson] = vals;
        const l = lists.get(kP) ?? []; const idx = l.indexOf(raw);
        if (idx === -1) return 0;
        l.splice(idx, 1);
        if (action === "approve") {
          const a = lists.get(kA) ?? []; a.unshift(approvedJson); lists.set(kA, a);
        }
        const au = lists.get(kAu) ?? []; au.unshift(auditJson); lists.set(kAu, au);
        return 1;
      }
      const [kA, kAu] = keys;
      const [raw, auditJson] = vals;
      const l = lists.get(kA) ?? []; const idx = l.indexOf(raw);
      if (idx === -1) return 0;
      l.splice(idx, 1);
      const au = lists.get(kAu) ?? []; au.unshift(auditJson); lists.set(kAu, au);
      return 1;
    }
    throw new Error(`fake redis: unhandled ${op}`);
  };
  const fetchImpl = async (url, opts) => {
    const parsed = JSON.parse(opts.body);
    if (Array.isArray(parsed[0])) { // Upstash pipeline: array of commands
      return { ok: true, json: async () => parsed.map((c) => ({ result: run(c) })) };
    }
    return { ok: true, json: async () => ({ result: run(parsed) }) };
  };
  return { fetchImpl, lists, hashes, store: { url: "https://fake", token: "t" } };
}

const NOW = Date.parse("2026-12-29T19:00:00Z");

// ------------------------------------------------------- layer 1: parsing

test("layer1 age: explicit statements in listing text parse; brands and bar rules do not", () => {
  // Real production text (Eventbrite Austin, 2026-12-29).
  assert.equal(
    parseAgeRestriction("Dance into 2027 with Poranguí at Fair Market in Austin. All ages, alcohol-free. Doors open at 6:30 PM."),
    "All ages");
  // Real production text (Eventbrite Nashville summary).
  assert.equal(parseAgeRestriction("Venue: She's Lost Control Presents NEW YEARS EVIL. 18 and UP +"), "18+");
  assert.equal(parseAgeRestriction("This event is 21 and over."), "21+");
  assert.equal(parseAgeRestriction("Ages 16+ welcome."), "16+");
  // Bar rule, not admission — skipped even when an explicit
  // all-ages statement shares the text.
  assert.equal(parseAgeRestriction("21+ to drink. All ages welcome."), "All ages");
  assert.equal(parseAgeRestriction("21+ to drink, all are welcome."), null);
  assert.equal(parseAgeRestriction("You must be 21+ to drink."), null);
  // Organizer brand in a name-like string: out-of-range numbers never parse.
  assert.equal(parseAgeRestriction("30 & Up Nashville Presents The Last Day Party Of The Year"), null);
  // Nothing stated -> nothing shown.
  assert.equal(parseAgeRestriction("Steel Pulse at Belly Up Tavern at 2026-12-29T20:00:00-0800"), null);
  assert.equal(parseAgeRestriction(null, undefined), null);
});

test("layer1 door note: verbatim explicit sentences only", () => {
  assert.equal(
    parseDoorNote("Doors at 7. No outside food or drinks are allowed."),
    "No outside food or drinks are allowed.");
  assert.equal(
    parseDoorNote("All bags will be searched before entry."),
    "All bags will be searched before entry.");
  assert.equal(
    parseDoorNote("<p>Only clear bags are permitted. No backpacks allowed.</p>"),
    "Only clear bags are permitted.");
  // Topic without policy force is not a statement.
  assert.equal(parseDoorNote("Our bagpiper opens the show at eight."), null);
  // Questions are not statements.
  assert.equal(parseDoorNote("Can I bring a water bottle?"), null);
  // Boilerplate listing text carries nothing.
  assert.equal(parseDoorNote("Mindchatter at Walter Where?House on Dec 31, 2026"), null);
  assert.equal(parseDoorNote("Tickets are on sale now, get yours today."), null);
  assert.equal(parseDoorNote(null), null);
});

test("layer1 backfill: door note donates only into an empty retained copy", () => {
  const retained = { doorNote: null, doorNoteSource: null };
  backfillDoorNote(retained,
    { doorNote: "No backpacks permitted.", doorNoteSource: "Eventbrite" });
  assert.equal(retained.doorNote, "No backpacks permitted.");
  assert.equal(retained.doorNoteSource, "Eventbrite");
  const stated = { doorNote: "All bags will be searched.", doorNoteSource: "Songkick" };
  backfillDoorNote(stated,
    { doorNote: "No backpacks permitted.", doorNoteSource: "Eventbrite" });
  assert.equal(stated.doorNote, "All bags will be searched.");
  assert.equal(stated.doorNoteSource, "Songkick");
});

test("layer1 client merge: door note carries its donor like the age policy", () => {
  const ev = (over = {}) => ({
    name: "Test Artist", artist: "Test Artist", artists: ["Test Artist"],
    venue: "The Venue", city: "Tempe", state: "AZ", date: "2026-12-20",
    time: "20:00", endDate: null, url: "https://example.com/show",
    source: "Songkick", image: null, isFestival: false, festivalBasis: "none",
    festivalSignals: [], editionYear: null, vlogEligible: false,
    lat: null, lng: null, distanceMiles: null,
    price: null, priceSource: null, priceUrl: null, priceFrom: true,
    soldOut: null, ...over,
  });
  const silent = ev();
  const stated = ev({
    source: "Eventbrite",
    doorNote: "No outside food or drinks are allowed.",
    doorNoteSource: "Eventbrite",
  });
  const merged = mergeEvents(silent, stated);
  assert.equal(merged.doorNote, "No outside food or drinks are allowed.");
  assert.equal(merged.doorNoteSource, "Eventbrite");
  const winnerStated = mergeEvents(stated, ev({
    doorNote: "All bags will be searched.", doorNoteSource: "Songkick",
  }));
  assert.equal(winnerStated.doorNote, "No outside food or drinks are allowed.");
  const neither = mergeEvents(ev(), ev());
  assert.equal(neither.doorNote, null);
});

// ---------------------------------------------------- layer 2: extraction

const FAQ_HTML = `<!doctype html><html><head><style>.x{color:red}</style>
<script>var bags = "no bags allowed in this script";</script></head><body>
<nav><a href="/events">Events</a> <a href="/faq">FAQ</a>
<a href="https://tickets.example.com/faq">Offsite FAQ</a></nav>
<h1>Frequently asked questions</h1>
<p>All bags will be searched before entry.</p>
<p>This is an all ages venue and everyone is welcome.</p>
<p>Wheelchair accessible seating is available on the main floor.</p>
<p>Can I bring a water bottle?</p>
<p>Our bagpiper plays the lobby on Fridays.</p>
<p>Tickets are available at the box office.</p>
</body></html>`;

test("layer2 extraction: verbatim quotes, classified, chrome and questions excluded", () => {
  const text = htmlToText(FAQ_HTML);
  assert.ok(!text.includes("this script"));
  const found = extractPolicyCandidates(FAQ_HTML, "https://venue.example/faq");
  const byField = Object.fromEntries(found.map((c) => [c.field, c.quote]));
  assert.equal(byField.doorPolicy, "All bags will be searched before entry.");
  assert.equal(byField.agePolicy, "This is an all ages venue and everyone is welcome.");
  assert.equal(byField.adaAccess,
    "Wheelchair accessible seating is available on the main floor.");
  assert.equal(found.length, 3);
  assert.ok(found.every((c) => c.sourceUrl === "https://venue.example/faq"));
});

test("layer2 classification: ada beats age beats door; force is required", () => {
  assert.equal(
    classifySentence("Accessible seating is available, and no bags are allowed."),
    "adaAccess");
  assert.equal(
    classifySentence("This show is 18 and over, and no outside drinks are permitted."),
    "agePolicy");
  assert.equal(classifySentence("The water bottle refill station is by the bar."), null);
  assert.equal(classifySentence("Short."), null);
});

test("layer2 policy links: same-origin, pattern-matched, capped", () => {
  const links = findPolicyLinks(FAQ_HTML, "https://venue.example/");
  assert.deepEqual(links, ["https://venue.example/faq"]);
});

// ----------------------------------------------------- layer 2: resolution

test("layer2 merge: overlay wins per field, registry is the fallback", () => {
  const reg = { doorPolicy: "Registry door text.", agePolicy: "21+" };
  assert.deepEqual(
    mergeVenueInfo(reg, { doorPolicy: "Overlay door quote." }),
    { doorPolicy: "Overlay door quote.", agePolicy: "21+" });
  assert.deepEqual(mergeVenueInfo(reg, null), reg);
  assert.deepEqual(mergeVenueInfo(null, { adaAccess: "Overlay ada." }),
    { adaAccess: "Overlay ada." });
  assert.equal(mergeVenueInfo(null, null), null);
  assert.equal(mergeVenueInfo({}, {}), null);
});

test("layer2 overlay map: newest approved row per field wins", () => {
  const map = overlayMapFromRows([
    { venueSlug: "v", field: "doorPolicy", quote: "Newer quote.", status: "approved" },
    { venueSlug: "v", field: "doorPolicy", quote: "Older quote.", status: "approved" },
    { venueSlug: "v", field: "agePolicy", quote: "All ages.", status: "approved" },
    { venueSlug: "v", field: "doorPolicy", quote: "Pending.", status: "pending-review" },
  ]);
  assert.deepEqual(map, { v: { doorPolicy: "Newer quote.", agePolicy: "All ages." } });
});

// ------------------------------------------- layer 2: review + resolution

const candidate = (over = {}) => ({
  id: "vi_test1", venueSlug: "thunderbird-lounge", venue: "Thunderbird Lounge",
  field: "doorPolicy", quote: "All bags will be searched before entry.",
  sourceUrl: "https://thunderbirdloungephx.com/faq.html",
  fetchedAt: new Date(NOW).toISOString(), status: "pending-review", ...over,
});

test("layer2 review: approve publishes to the overlay; unpublish removes it", async () => {
  const { fetchImpl, lists, store } = fakeRedis();
  lists.set(VI_PENDING_KEY, [JSON.stringify(candidate())]);
  _resetOverlayCacheForTest();
  // Pending is not public: Thunderbird resolves to registry info only.
  const before = await resolveVenueInfo(store, "Thunderbird Lounge", fetchImpl);
  assert.equal(before.doorPolicy.includes("No backpacks"), true);
  const ok = await reviewVenueInfoCandidate(store,
    { id: "vi_test1", action: "approve" }, fetchImpl);
  assert.deepEqual(ok, { ok: true, action: "approve", id: "vi_test1" });
  assert.equal((lists.get(VI_PENDING_KEY) ?? []).length, 0);
  assert.equal((lists.get(VI_APPROVED_KEY) ?? []).length, 1);
  assert.equal((lists.get(VI_AUDIT_KEY) ?? []).length, 1);
  _resetOverlayCacheForTest();
  const live = await resolveVenueInfo(store, "Thunderbird Lounge", fetchImpl);
  assert.equal(live.doorPolicy, "All bags will be searched before entry.");
  assert.equal(live.agePolicy, "21+"); // registry fallback still applies
  const un = await reviewVenueInfoCandidate(store,
    { id: "vi_test1", action: "unpublish" }, fetchImpl);
  assert.equal(un.ok, true);
  assert.equal((lists.get(VI_APPROVED_KEY) ?? []).length, 0);
  _resetOverlayCacheForTest();
  const after = await resolveVenueInfo(store, "Thunderbird Lounge", fetchImpl);
  assert.equal(after.doorPolicy.includes("No backpacks"), true);
  const bad = await reviewVenueInfoCandidate(store,
    { id: "vi_test1", action: "delete" }, fetchImpl);
  assert.equal(bad.error, "bad action");
});

test("layer2 review: reject drops the candidate and audits", async () => {
  const { fetchImpl, lists, store } = fakeRedis();
  lists.set(VI_PENDING_KEY, [JSON.stringify(candidate())]);
  const ok = await reviewVenueInfoCandidate(store,
    { id: "vi_test1", action: "reject", note: "not a policy" }, fetchImpl);
  assert.equal(ok.ok, true);
  assert.equal((lists.get(VI_PENDING_KEY) ?? []).length, 0);
  assert.equal((lists.get(VI_APPROVED_KEY) ?? []).length, 0);
  const audit = JSON.parse(lists.get(VI_AUDIT_KEY)[0]);
  assert.equal(audit.action, "reject");
  assert.equal(audit.note, "not a policy");
});

// ------------------------------------------------------- layer 2: due rules

test("layer2 due rules: never attempted is due; inside 45 days is not; stale is due", () => {
  assert.equal(venueDueForCrawl(null, NOW), true);
  assert.equal(venueDueForCrawl({}, NOW), true);
  assert.equal(venueDueForCrawl(
    { lastAttemptedAt: new Date(NOW - 44 * 86_400_000).toISOString() }, NOW), false);
  assert.equal(venueDueForCrawl(
    { lastAttemptedAt: new Date(NOW - VI_STALE_MS - 1).toISOString() }, NOW), true);
});

// ---------------------------------------------------------- layer 2: crawl

function stubVenueFetch(pages) {
  // pages: { url: {status, text} | "throw" }; robots.txt always permissive.
  return async (url) => {
    const u = String(url);
    if (u.endsWith("/robots.txt"))
      return { status: 200, text: async () => "", ok: true, headers: { get: () => null } };
    const page = pages[u];
    if (!page || page === "throw") throw new Error("connect");
    return {
      status: page.status ?? 200, ok: (page.status ?? 200) === 200,
      headers: { get: () => null },
      text: async () => page.text ?? "",
    };
  };
}

test("layer2 crawl: homepage + linked FAQ yield candidates and a candidates outcome", async () => {
  const fetchImpl = stubVenueFetch({
    "https://venue.example/": { text: `<html><body><a href="/faq">FAQ</a><p>Welcome to the room.</p></body></html>` },
    "https://venue.example/faq": { text: FAQ_HTML },
  });
  const out = await crawlVenueSite(
    { slug: "v", name: "Venue", site: "https://venue.example" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.outcome, "candidates");
  assert.equal(out.pagesFetched.length, 2);
  assert.ok(out.candidates.length >= 3);
  assert.ok(out.candidates.every((c) => c.status === "pending-review"));
});

test("layer2 crawl outcomes: no-site, unreachable, no-policy-found", async () => {
  const dead = stubVenueFetch({});
  assert.equal((await crawlVenueSite(
    { slug: "v", name: "V", site: null }, { fetchImpl: dead, nowMs: NOW })).outcome,
    "no-site");
  assert.equal((await crawlVenueSite(
    { slug: "v", name: "V", site: "https://dead.example" }, { fetchImpl: dead, nowMs: NOW })).outcome,
    "unreachable");
  const plain = stubVenueFetch({
    "https://plain.example/": { text: "<html><body><p>Great shows every night.</p></body></html>" },
  });
  const out = await crawlVenueSite(
    { slug: "v", name: "V", site: "https://plain.example" }, { fetchImpl: plain, nowMs: NOW });
  assert.equal(out.outcome, "no-policy-found");
  assert.equal(out.pagesFetched.length, 1);
});

test("layer2 run: state is written per attempt and a fresh venue is not re-crawled", async () => {
  const { fetchImpl, lists, hashes, store } = fakeRedis();
  // Route by URL: the fake store's URL goes to the fake Redis;
  // everything else is a venue page fetch.
  const venueFetch = stubVenueFetch({
    "https://yuccatap.com/": { text: "<html><body><p>Shows nightly.</p></body></html>" },
  });
  const routed = async (url, opts) =>
    String(url) === store.url ? fetchImpl(url, opts) : venueFetch(url, opts);
  const stats = await runVenueInfoCrawl({
    store, fetchImpl: routed, nowMs: NOW, slugs: ["yucca-tap-room"],
  });
  assert.equal(stats.attempted, 1);
  const state = await getCrawlState(store, routed);
  assert.equal(state["yucca-tap-room"].outcome, "no-policy-found");
  assert.equal(state["yucca-tap-room"].lastAttemptedAt, new Date(NOW).toISOString());
  // Second run inside the window: not due, nothing attempted.
  const again = await runVenueInfoCrawl({
    store, fetchImpl: routed, nowMs: NOW + 86_400_000, slugs: ["yucca-tap-room"],
  });
  assert.equal(again.attempted, 0);
  assert.equal(again.notDue, 1);
  // Forced run ignores the window.
  const forced = await runVenueInfoCrawl({
    store, fetchImpl: routed, nowMs: NOW + 86_400_000,
    slugs: ["yucca-tap-room"], force: true,
  });
  assert.equal(forced.attempted, 1);
  assert.ok(hashes.get(VI_STATE_KEY)["yucca-tap-room"]);
  assert.equal((lists.get(VI_PENDING_KEY) ?? []).length, 0);
});

test("layer2 overlay cache: loadVenueInfoOverlay caches within the TTL", async () => {
  const { fetchImpl, lists, store } = fakeRedis();
  lists.set(VI_APPROVED_KEY, [JSON.stringify({
    ...candidate(), status: "approved", approvedAt: new Date(NOW).toISOString(),
  })]);
  _resetOverlayCacheForTest();
  const a = await loadVenueInfoOverlay(store, fetchImpl, NOW);
  assert.equal(a["thunderbird-lounge"].doorPolicy,
    "All bags will be searched before entry.");
  lists.set(VI_APPROVED_KEY, []);
  const b = await loadVenueInfoOverlay(store, fetchImpl, NOW + 1000);
  assert.equal(b, a); // same cached object inside the TTL
  const c = await loadVenueInfoOverlay(store, fetchImpl, NOW + 61_000);
  assert.deepEqual(c, {}); // TTL expired: re-read
});

// ------------------------------------------------- click crawl + tiers
// Kim's redirect (2026-12-29): crawl the clicked venue at click
// time; own site first (tier 1), DuckDuckGo fallback per missing
// field (tier 2), transparent search record when both fail
// (tier 3). Click-crawled statements display immediately AND queue
// for review; reject/unpublish retracts them.

const uddg = (target) =>
  `//duckduckgo.com/l/?uddg=${encodeURIComponent(target)}`;
const ddgPage = (results) => `<html><body>${results.map((r) =>
  `<div class="result"><a class="result__a" href="${r.href}">${r.title}</a>` +
  `<a class="result__snippet" href="${r.href}">${r.snippet}</a></div>`,
).join("")}</body></html>`;

// Web fetch with DDG routing on top of the venue-page stub; the
// store's own URL always goes to the fake Redis.
function clickFetch(store, redisFetch, { ddg = {}, pages = {} } = {}) {
  const fetched = [];
  const venueFetch = stubVenueFetch(pages);
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    if (u === store.url) return redisFetch(url, opts);
    fetched.push(u);
    if (u.startsWith("https://html.duckduckgo.com/")) {
      const q = new URL(u).searchParams.get("q") ?? "";
      const hit = Object.entries(ddg).find(([frag]) => q.includes(frag));
      return { status: 200, ok: true, headers: { get: () => null },
        text: async () => (hit ? ddgPage(hit[1]) : ddgPage([])) };
    }
    return venueFetch(url, opts);
  };
  return { fetchImpl, fetched };
}

const BROADBERRY_PAGES = {
  "https://thebroadberry.com/": { text:
    `<html><body><p>The Broadberry is a live music venue in Richmond. No outside food or drink.</p></body></html>` },
  "https://thebroadberry.com/robots.txt": { text: "User-agent: *\nAllow: /" },
};

test("click: no info -> crawl on click, display-before-review, then cached", async () => {
  const { fetchImpl: redisFetch, lists, store } = fakeRedis();
  const { fetchImpl } = clickFetch(store, redisFetch, { pages: BROADBERRY_PAGES });
  _resetOverlayCacheForTest();
  const first = await ensureVenueInfoForView(store,
    { name: "The Broadberry" }, { fetchImpl, nowMs: NOW });
  assert.equal(first.crawled, true);
  assert.equal(first.outcome, "candidates");
  assert.equal(first.info.doorPolicy, "No outside food or drink.");
  assert.equal(first.sources.doorPolicy.sourceType, "venue-site");
  assert.equal(first.sources.doorPolicy.reviewed, false);
  // Display-before-review: the statement is on the live list AND
  // in the review queue at the same time.
  assert.ok((lists.get(VI_LIVE_KEY) ?? []).length >= 1);
  assert.ok((lists.get(VI_PENDING_KEY) ?? []).length >= 1);
  // Second view inside the window: no crawl, same info from store.
  const second = await ensureVenueInfoForView(store,
    { name: "The Broadberry" }, { fetchImpl, nowMs: NOW + 60_000 });
  assert.equal(second.crawled, false);
  assert.equal(second.info.doorPolicy, "No outside food or drink.");
});

test("click: concurrent views dedupe to one in-flight crawl", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl: base } = clickFetch(store, redisFetch, { pages: BROADBERRY_PAGES });
  let homeFetches = 0;
  const slow = async (url, opts) => {
    if (String(url) === "https://thebroadberry.com/") {
      homeFetches += 1;
      await new Promise((r) => setTimeout(r, 40));
    }
    return base(url, opts);
  };
  _resetOverlayCacheForTest();
  const [a, b] = await Promise.all([
    ensureVenueInfoForView(store, { name: "The Broadberry" }, { fetchImpl: slow, nowMs: NOW }),
    ensureVenueInfoForView(store, { name: "The Broadberry" }, { fetchImpl: slow, nowMs: NOW }),
  ]);
  assert.equal(homeFetches, 1);
  assert.equal(a.info.doorPolicy, "No outside food or drink.");
  assert.equal(b.info.doorPolicy, "No outside food or drink.");
});

test("click: both tiers empty -> search record, negative cached, stale re-crawls", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl, fetched } = clickFetch(store, redisFetch, { pages: {
    "https://yuccatap.com/": { text: "<html><body><p>Yucca Tap Room. Shows nightly in Tempe.</p></body></html>" },
  } });
  _resetOverlayCacheForTest();
  const first = await ensureVenueInfoForView(store,
    { name: "Yucca Tap Room" }, { fetchImpl, nowMs: NOW });
  assert.equal(first.crawled, true);
  assert.equal(first.info, null);
  assert.ok(first.search, "tier-3 search record returned");
  assert.equal(first.search.siteAttempted, true);
  assert.equal(first.search.webSearched, true);
  assert.deepEqual(first.search.missing,
    ["bag and door policy", "age policy", "accessibility info"]);
  assert.ok(fetched.some((u) => u.startsWith("https://html.duckduckgo.com/")));
  // Negative cached: a later view renders the record, no re-search.
  const before = fetched.length;
  const second = await ensureVenueInfoForView(store,
    { name: "Yucca Tap Room" }, { fetchImpl, nowMs: NOW + 86_400_000 });
  assert.equal(second.crawled, false);
  assert.deepEqual(second.search.missing, first.search.missing);
  assert.equal(fetched.length, before);
  // Past the 45-day window the venue is due again.
  const state = await getCrawlState(store, fetchImpl);
  await redisCmd(store, ["HSET", VI_STATE_KEY, "yucca-tap-room",
    JSON.stringify({ ...state["yucca-tap-room"],
      lastAttemptedAt: new Date(NOW - VI_STALE_MS - 1000).toISOString() })],
    fetchImpl);
  const third = await ensureVenueInfoForView(store,
    { name: "Yucca Tap Room" }, { fetchImpl, nowMs: NOW });
  assert.equal(third.crawled, true);
});

test("tiers: own-site success means no web search for covered fields", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl, fetched } = clickFetch(store, redisFetch, {
    pages: BROADBERRY_PAGES,
    ddg: { "age policy": [{
      href: uddg("https://richmond.example/broadberry-guide"),
      title: "The Broadberry visitor guide",
      snippet: "Plan your night.",
    }] },
  });
  // The DDG result page for the age query:
  const base = fetchImpl;
  const withGuide = async (url, opts) => {
    if (String(url) === "https://richmond.example/broadberry-guide")
      return { status: 200, ok: true, headers: { get: () => null },
        text: async () => `<html><body><p>The Broadberry is a Richmond music room.</p><p>Guests must be 18 and up to enter without a parent.</p></body></html>` };
    if (String(url) === "https://richmond.example/robots.txt")
      return { status: 200, ok: true, headers: { get: () => null },
        text: async () => "User-agent: *\nAllow: /" };
    return base(url, opts);
  };
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "The Broadberry", city: "Richmond" }, { fetchImpl: withGuide, nowMs: NOW });
  // Tier 1 wins the door field; tier 2 fills only the missing age.
  assert.equal(out.info.doorPolicy, "No outside food or drink.");
  assert.equal(out.sources.doorPolicy.sourceType, "venue-site");
  assert.equal(out.info.agePolicy, "Guests must be 18 and up to enter without a parent.");
  assert.equal(out.sources.agePolicy.sourceType, "web-search");
  assert.equal(out.sources.agePolicy.sourceUrl, "https://richmond.example/broadberry-guide");
  const ddgQueries = fetched.filter((u) => u.startsWith("https://html.duckduckgo.com/"))
    .map((u) => new URL(u).searchParams.get("q"));
  // The door query never ran (tier 1 covered it); only the fields
  // tier 1 missed were searched.
  assert.ok(ddgQueries.length >= 1);
  assert.ok(ddgQueries.some((q) => q.includes("age policy")));
  assert.ok(ddgQueries.every((q) => !q.includes("door policy")));
});

test("tiers: unreachable own site escalates to web search; reject retracts tier 2", async () => {
  const { fetchImpl: redisFetch, lists, store } = fakeRedis();
  const { fetchImpl: base } = clickFetch(store, redisFetch, {
    ddg: { "door policy": [{
      href: uddg("https://www.indystar.com/rabbit"),
      title: "White Rabbit Cabaret door policy",
      snippet: "Plan your visit.",
    }] },
  });
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    if (u === "https://www.indystar.com/rabbit")
      return { status: 200, ok: true, headers: { get: () => null },
        text: async () => `<html><body><p>The White Rabbit Cabaret is a Fountain Square cabaret.</p><p>All bags are subject to search at the door.</p></body></html>` };
    if (u === "https://www.indystar.com/robots.txt")
      return { status: 200, ok: true, headers: { get: () => null },
        text: async () => "User-agent: *\nAllow: /" };
    return base(url, opts);
  };
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "The White Rabbit Cabaret", city: "Indianapolis" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.info.doorPolicy, "All bags are subject to search at the door.");
  assert.equal(out.sources.doorPolicy.sourceType, "web-search");
  assert.equal(out.sources.doorPolicy.sourceUrl, "https://www.indystar.com/rabbit");
  // The tier-2 row sits in the review queue flagged web-sourced.
  const pending = await listVenueInfoRows(store, VI_PENDING_KEY, fetchImpl);
  const row = pending.find((r) => r.sourceType === "web-search");
  assert.ok(row, "web-search candidate queued");
  assert.ok(row.searchQuery.includes("door policy"));
  // Reject retracts the displayed statement.
  const rej = await reviewVenueInfoCandidate(store,
    { id: row.id, action: "reject" }, fetchImpl);
  assert.equal(rej.ok, true);
  _resetOverlayCacheForTest();
  const after = await resolveVenueInfoDetailed(store,
    "The White Rabbit Cabaret", fetchImpl);
  assert.equal(after?.info ?? null, null);
  assert.equal((lists.get(VI_LIVE_KEY) ?? []).length, 0);
});

test("tiers: snippet fallback only when the page fetch fails, flagged as snippet", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl: base } = clickFetch(store, redisFetch, {
    ddg: { "door policy": [{
      href: uddg("https://dead.example/rabbit-faq"),
      title: "The White Rabbit Cabaret — FAQs",
      snippet: "All bags must be checked at the door before entry.",
    }] },
  });
  const fetchImpl = async (url, opts) => {
    if (String(url).startsWith("https://dead.example")) throw new Error("connect");
    return base(url, opts);
  };
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "The White Rabbit Cabaret", city: "Indianapolis" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.info.doorPolicy, "All bags must be checked at the door before entry.");
  assert.equal(out.sources.doorPolicy.sourceType, "web-search");
  assert.equal(out.sources.doorPolicy.viaSnippet, true);
});

test("click endpoint: GET venue-info crawls a due venue once, then serves cache", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl } = clickFetch(store, redisFetch, { pages: BROADBERRY_PAGES });
  const env = {
    UPSTASH_REDIS_REST_URL: store.url, UPSTASH_REDIS_REST_TOKEN: store.token,
  };
  const get = () => onRequestGet({
    request: new Request(
      "https://encoreroo.com/api/saved?updates=venue-info&venue=The%20Broadberry"),
    env, fetchImpl,
  });
  _resetOverlayCacheForTest();
  const first = await (await get()).json();
  assert.equal(first.crawled, true);
  assert.equal(first.info.doorPolicy, "No outside food or drink.");
  const second = await (await get()).json();
  assert.equal(second.crawled, false);
  assert.equal(second.info.doorPolicy, "No outside food or drink.");
});

test("placement: door info renders once, inside Venue & links, after the maps links", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const blockUses = app.split("<VenueInfoBlock").length - 1;
  assert.equal(blockUses, 1);
  const sectionAt = app.indexOf("Venue &amp; links");
  const mapsAt = app.indexOf("Street address not listed");
  const blockAt = app.indexOf("<VenueInfoBlock");
  assert.ok(sectionAt !== -1 && mapsAt !== -1 && blockAt !== -1);
  assert.ok(sectionAt < blockAt, "block is inside the venue section");
  assert.ok(mapsAt < blockAt, "block renders after the maps/directions element");
  assert.equal(app.split("<VenueSearchNoteBlock").length - 1, 1);
});

// ------------------------------------------- resolver v2 (fix pass)
// The Phoenix acceptance sweep (2026-12-29) exposed two defects:
// (1) click-path site resolution stopped at the registry site or
// the single clicked event's seed, so non-registry venues whose
// clicked listing carried no seed (Crescent Ballroom, Marquee
// Theatre, Valley Bar) ended at "no-site" with siteAttempted
// false — the dry run had resolved their sites across the whole
// listing pool; (2) the detail view rendered nothing for its own
// click when the crawl's response landed late, because the client
// fetched exactly once and never refetched. The tests below pin
// the unified resolution order (registry > seed > prior resolved
// site > identity-verified web search), the v1 no-site cache
// invalidation, the in-flight pending signal, and the exact
// server->client search-record contract the note renders from.

const CRESCENT_PAGES = {
  "https://www.crescentphx.com/": { text:
    `<html><body><h1>Crescent Ballroom</h1>` +
    `<p>Crescent Ballroom is a music venue and lounge in downtown Phoenix.</p>` +
    `<p>All bags are subject to search upon entry.</p></body></html>` },
};
const CRESCENT_DDG = { "official website": [{
  href: uddg("https://www.crescentphx.com/"),
  title: "Crescent Ballroom | Phoenix, AZ",
  snippet: "Live music in downtown Phoenix.",
}] };

test("resolution (a): the registry site wins over the seed and web search", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl, fetched } = clickFetch(store, redisFetch, {
    pages: {
      ...BROADBERRY_PAGES,
      "https://seed.example/": { text:
        `<html><body><p>The Broadberry seed trap.</p>` +
        `<p>All bags are subject to search upon entry.</p></body></html>` },
    },
    ddg: CRESCENT_DDG,
  });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "The Broadberry", siteHint: "https://seed.example/",
      city: "Richmond" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.info.doorPolicy, "No outside food or drink.");
  assert.equal(out.sources.doorPolicy.sourceUrl,
    "https://thebroadberry.com/");
  assert.ok(!fetched.some((u) => u.includes("seed.example")),
    "seed never fetched when the registry has a site");
  assert.ok(!fetched.some((u) =>
    u.startsWith("https://html.duckduckgo.com/") &&
    new URL(u).searchParams.get("q")?.includes("official website")),
    "no official-website search when the registry has a site");
});

test("resolution (b): the listing seed beats web search for a non-registry venue", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl, fetched } = clickFetch(store, redisFetch, {
    pages: {
      "https://seedroom.example/": { text:
        `<html><body><p>The Seed Room is a listening room in Phoenix.</p>` +
        `<p>No outside drinks are permitted inside.</p></body></html>` },
    },
    ddg: CRESCENT_DDG,
  });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "The Seed Room", siteHint: "https://seedroom.example",
      city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, true);
  assert.equal(out.info.doorPolicy, "No outside drinks are permitted inside.");
  assert.equal(out.sources.doorPolicy.sourceType, "venue-site");
  assert.ok(!fetched.some((u) =>
    u.startsWith("https://html.duckduckgo.com/") &&
    new URL(u).searchParams.get("q")?.includes("official website")),
    "no official-website search when a seed resolves the site");
});

// The Copper Room DDG fixture for the clickFetch (html-endpoint)
// stub: its official-website query returns the venue's own site.
const COPPER_DDG = {
  "official website": [{
    href: uddg("https://copperroom.example/"),
    title: "The Copper Room — Official Site",
    snippet: "The Copper Room, a listening room in downtown Phoenix.",
  }],
};

test("resolution (c): web search resolves the official site when there is no seed and no map entry", async () => {
  // Under v2/v3 this ran on Crescent Ballroom; the v4 curated
  // map resolves Crescent at (a2), before the search. The Copper
  // Room has no deterministic route, so the search path is what
  // carries it — same assertions, route-less venue.
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl, fetched } = clickFetch(store, redisFetch, {
    pages: COPPER_PAGES, ddg: COPPER_DDG,
  });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "The Copper Room", city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, true);
  assert.equal(out.outcome, "candidates");
  // Tier 1 fired on the search-resolved site: the quote is a
  // venue-site statement from the venue's own domain, not a web
  // search snippet.
  assert.equal(out.info.doorPolicy, "All bags are subject to search upon entry.");
  assert.equal(out.sources.doorPolicy.sourceType, "venue-site");
  assert.ok(out.sources.doorPolicy.sourceUrl.startsWith(
    "https://copperroom.example"));
  assert.ok(fetched.some((u) =>
    u.startsWith("https://html.duckduckgo.com/") &&
    new URL(u).searchParams.get("q") ===
      "The Copper Room Phoenix official website"));
  // The resolved site persists in the search record, so the next
  // due crawl reuses it (resolution step b2) and the record
  // truthfully reports the site as attempted.
  const state = await getCrawlState(store, fetchImpl);
  const entry = state["ext-the-copper-room"];
  assert.equal(entry.search.site, "https://copperroom.example/");
  assert.equal(entry.search.tier1Outcome, "candidates");
  assert.equal(entry.resolverVersion, VI_RESOLVER_VERSION);
});

test("resolution (c): a search result for a different business is never crawled as the venue", async () => {
  const { fetchImpl: redisFetch, lists, store } = fakeRedis();
  const { fetchImpl } = clickFetch(store, redisFetch, {
    pages: {
      "https://www.velvetnote.example/": { text:
        `<html><body><p>The Velvet Note is a jazz club in Chicago.</p>` +
        `<p>All bags are subject to search upon entry.</p></body></html>` },
    },
    ddg: { "official website": [{
      href: uddg("https://www.velvetnote.example/"),
      title: "The Velvet Note | Chicago jazz",
      snippet: "A Chicago jazz club.",
    }] },
  });
  _resetOverlayCacheForTest();
  // The resolver itself refuses the other business's page. (The
  // venue here is the route-less Copper Room: under v4 the map
  // would resolve Crescent Ballroom before the search ran.)
  const site = await resolveVenueSiteViaSearch(
    { name: "The Copper Room", city: "Phoenix", fetchImpl });
  assert.equal(site, null);
  // End to end: the other business's policy sentence never becomes
  // a candidate for this venue anywhere (queue, live list), and
  // the attempt records an honest no-site search record.
  const out = await ensureVenueInfoForView(store,
    { name: "The Copper Room", city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.info, null);
  assert.equal(out.search.siteAttempted, false);
  for (const key of [VI_PENDING_KEY, VI_LIVE_KEY]) {
    const rows = lists.get(key) ?? [];
    assert.ok(!rows.some((r) => r.includes("velvetnote.example")),
      `no velvetnote rows in ${key}`);
    assert.ok(!rows.some((r) => r.includes("All bags are subject")),
      `no borrowed quotes in ${key}`);
  }
});

test("invalidation: v1 no-site records are due again; v1 true negatives keep their cache", async () => {
  const at = new Date(NOW).toISOString();
  const v1 = (outcome, tier1Outcome) => ({
    lastAttemptedAt: at, outcome,
    search: { venue: "X", at, site: null, sitePages: [],
      tier1Outcome, ddgQueries: ["q"], fields: {} },
  });
  // The defective v1 outcome: resolution failed before any site
  // was attempted — due again even inside the 45-day window.
  assert.equal(venueDueForCrawl(v1("no-site", "no-site"), NOW), true);
  // True negatives: a site WAS attempted — the cache stands.
  assert.equal(venueDueForCrawl(v1("no-policy-found", "no-policy-found"), NOW), false);
  assert.equal(venueDueForCrawl(v1("unreachable", "unreachable"), NOW), false);
  assert.equal(venueDueForCrawl(v1("robots-disallowed", "robots-disallowed"), NOW), false);
  // A CURRENT-version no-site record with no new inputs is a
  // genuine negative (search resolution ran and found nothing
  // crawlable): it keeps the cache too. (The seed override that
  // can still revive it is pinned in the v3 tests below.)
  assert.equal(venueDueForCrawl(
    { ...v1("no-site", "no-site"), resolverVersion: VI_RESOLVER_VERSION },
    NOW), false);
  // In-flight markers: fresh is not due, stale (dead crawl) is.
  assert.equal(venueDueForCrawl(
    { lastAttemptedAt: at, outcome: "in-flight" }, NOW), false);
  assert.equal(venueDueForCrawl(
    { lastAttemptedAt: new Date(NOW - VI_IN_FLIGHT_MS - 1000).toISOString(),
      outcome: "in-flight" }, NOW), true);
});

test("invalidation end to end: a fresh v1 no-site record does not block the fixed resolver", async () => {
  const { fetchImpl: redisFetch, hashes, store } = fakeRedis();
  const { fetchImpl } = clickFetch(store, redisFetch, {
    pages: CRESCENT_PAGES, ddg: CRESCENT_DDG,
  });
  // Exactly what the acceptance sweep wrote for Crescent: a v1
  // (unstamped) no-site record, attempted seconds ago.
  hashes.set(VI_STATE_KEY, { "ext-crescent-ballroom": JSON.stringify({
    lastAttemptedAt: new Date(NOW).toISOString(),
    lastSucceededAt: null, outcome: "no-site", pagesFetched: 0,
    candidatesFound: 0,
    search: { venue: "Crescent Ballroom",
      at: new Date(NOW).toISOString(), site: null, sitePages: [],
      tier1Outcome: "no-site",
      ddgQueries: ["Crescent Ballroom Phoenix door policy bag policy"],
      fields: { doorPolicy: "not-found", agePolicy: "not-found",
        adaAccess: "not-found" } },
  }) });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "Crescent Ballroom", city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, true);
  assert.equal(out.info.doorPolicy, "All bags are subject to search upon entry.");
});

test("invalidation end to end: a fresh v1 true negative (Yucca) is served from cache, no re-crawl", async () => {
  const { fetchImpl: redisFetch, hashes, store } = fakeRedis();
  const { fetchImpl, fetched } = clickFetch(store, redisFetch, { pages: {} });
  hashes.set(VI_STATE_KEY, { "yucca-tap-room": JSON.stringify({
    lastAttemptedAt: new Date(NOW).toISOString(),
    lastSucceededAt: new Date(NOW).toISOString(),
    outcome: "no-policy-found", pagesFetched: 1, candidatesFound: 0,
    search: { venue: "Yucca Tap Room",
      at: new Date(NOW).toISOString(), site: "https://yuccatap.com",
      sitePages: ["https://yuccatap.com/"],
      tier1Outcome: "no-policy-found",
      ddgQueries: ["Yucca Tap Room Tempe door policy bag policy"],
      fields: { doorPolicy: "not-found", agePolicy: "not-found",
        adaAccess: "not-found" } },
  }) });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "Yucca Tap Room", city: "Tempe" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, false);
  assert.equal(out.settled, true);
  assert.equal(out.info, null);
  assert.equal(out.search.siteAttempted, true);
  assert.deepEqual(out.search.missing,
    ["bag and door policy", "age policy", "accessibility info"]);
  assert.equal(fetched.length, 0, "no web fetch at all on a cached negative");
});

test("in-flight: a fresh marker answers pending (settled:false) without fetching; a stale one re-crawls", async () => {
  const { fetchImpl: redisFetch, hashes, store } = fakeRedis();
  const { fetchImpl, fetched } = clickFetch(store, redisFetch, {
    pages: BROADBERRY_PAGES,
  });
  hashes.set(VI_STATE_KEY, { "the-broadberry": JSON.stringify({
    lastAttemptedAt: new Date(NOW).toISOString(),
    lastSucceededAt: null, outcome: "in-flight", pagesFetched: 0,
    candidatesFound: 0, search: null,
    resolverVersion: VI_RESOLVER_VERSION,
  }) });
  _resetOverlayCacheForTest();
  const pending = await ensureVenueInfoForView(store,
    { name: "The Broadberry" }, { fetchImpl, nowMs: NOW });
  assert.equal(pending.crawled, false);
  assert.equal(pending.pending, true);
  assert.equal(pending.settled, false);
  assert.equal(fetched.length, 0, "no second crawl piles onto a live one");
  // The marker goes stale (the crawl that wrote it died): the
  // next view takes over and crawls.
  hashes.set(VI_STATE_KEY, { "the-broadberry": JSON.stringify({
    lastAttemptedAt: new Date(NOW - VI_IN_FLIGHT_MS - 1000).toISOString(),
    lastSucceededAt: null, outcome: "in-flight", pagesFetched: 0,
    candidatesFound: 0, search: null,
    resolverVersion: VI_RESOLVER_VERSION,
  }) });
  const taken = await ensureVenueInfoForView(store,
    { name: "The Broadberry" }, { fetchImpl, nowMs: NOW });
  assert.equal(taken.crawled, true);
  assert.equal(taken.settled, true);
  assert.equal(taken.info.doorPolicy, "No outside food or drink.");
});

test("render regression: the endpoint's search-record response is exactly the shape the detail view renders", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl } = clickFetch(store, redisFetch, { pages: {
    "https://yuccatap.com/": { text:
      "<html><body><p>Yucca Tap Room. Shows nightly in Tempe.</p></body></html>" },
  } });
  const env = {
    UPSTASH_REDIS_REST_URL: store.url, UPSTASH_REDIS_REST_TOKEN: store.token,
  };
  _resetOverlayCacheForTest();
  const res = await onRequestGet({
    request: new Request(
      "https://encoreroo.com/api/saved?updates=venue-info&venue=Yucca%20Tap%20Room&city=Tempe"),
    env, fetchImpl,
  });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.info, null);
  assert.equal(body.settled, true);
  // The exact client contract (VenueSearchRecord in src/App.tsx):
  // the note's wording is built from these fields and no others.
  assert.deepEqual(Object.keys(body.search).sort(),
    ["at", "missing", "siteAttempted", "venue", "webSearchBlocked", "webSearched"]);
  assert.equal(body.search.venue, "Yucca Tap Room");
  assert.equal(typeof body.search.at, "string");
  assert.equal(body.search.siteAttempted, true);
  assert.equal(body.search.webSearched, true);
  // The stub serves clean (empty) DDG pages: the search ran and
  // found nothing — it was NOT blocked (v3 honesty flag).
  assert.equal(body.search.webSearchBlocked, false);
  assert.deepEqual(body.search.missing,
    ["bag and door policy", "age policy", "accessibility info"]);
  // Client wiring: the query maps data.search into the note and
  // data.settled drives the bounded poll, and the note renders
  // inside Venue & links, after the maps element — so the outcome
  // of a venue's own click lands in the open view.
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.ok(app.includes(
    "search: (data.search ?? null) as VenueSearchRecord | null"));
  assert.ok(app.includes("refetchInterval"));
  assert.ok(app.includes("d.settled !== false"));
  const sectionAt = app.indexOf("Venue &amp; links");
  const mapsAt = app.indexOf("Street address not listed");
  const noteAt = app.indexOf("<VenueSearchNoteBlock");
  assert.ok(sectionAt !== -1 && mapsAt !== -1 && noteAt !== -1);
  assert.ok(sectionAt < noteAt, "note is inside the venue section");
  assert.ok(mapsAt < noteAt, "note renders after the maps/directions element");
  assert.equal(ddgSiteQueryFor("Crescent Ballroom", "Phoenix"),
    "Crescent Ballroom Phoenix official website");
});

// ------------------------------------------- resolver v3 (fix #2)
// The v2 fix shipped search-based site resolution, but production
// proved it dead on arrival: DuckDuckGo bot-blocks the plain
// "Encore/1.0" user agent — HTTP 202 with an anomaly/challenge
// page and zero result links — so fetchDdgResults (which required
// status 200) silently returned [] for EVERY query, tier 2 and
// site resolution alike. Crescent Ballroom and Valley Bar
// re-crawled under v2 and still ended no-site / siteAttempted
// false, and Crescent handed its own crescentphx.com seed was
// served the cached no-site record (crawled:false). v3: DDG
// fetches fall back from the html endpoint to the lite endpoint
// (own markup, own parser), record an honest webSearchBlocked
// when every query was refused, treat a site the record never
// attempted (registry site or listing seed) as overriding a
// no-site record's freshness, and stamp resolver version 3 —
// older-version no-site records (v2's included) are due again,
// older true negatives keep their cache.
// v4 (fix #3) note: v3 briefly sent DDG a browser UA; Kim's
// legitimacy call reverted it (DDG's HTML endpoints are for
// human browsers; we do not misidentify to evade the bot
// check). DDG requests carry the honest Encore UA again and the
// expected production outcome is blocked. Resolution is carried
// by the registry, the curated site map, and listing-pool
// seeds; the tests below pin the honest UA and the v4 routes.

const litePage = (results) => `<html><body><table>${results.map((r) =>
  `<tr><td valign="top">1.&nbsp;</td><td>` +
  `<a rel="nofollow" href="${r.href}" class='result-link'>${r.title}</a>` +
  `</td></tr>` +
  `<tr><td>&nbsp;&nbsp;&nbsp;</td>` +
  `<td class='result-snippet'>${r.snippet}</td></tr>`,
).join("")}</table></body></html>`;

// What DDG actually serves a bot-style UA: HTTP 202 and an
// anomaly/challenge page with no result links at all.
const DDG_ANOMALY_RES = {
  status: 202, ok: false, headers: { get: () => null },
  text: async () =>
    `<html><body><div class="anomaly-modal">` +
    `<div class="anomaly-modal-image-0"></div>` +
    `<p>Please complete a challenge to continue.</p></div></body></html>`,
};
// Same refusal with a 200 status: the anomaly marker alone must
// still read as blocked, never as an (empty) results page.
const DDG_ANOMALY_200_RES = {
  status: 200, ok: true, headers: { get: () => null },
  text: async () =>
    `<html><body><div class="anomaly-modal">` +
    `<p>Please complete a challenge to continue.</p></div></body></html>`,
};
const ddgOk = (body) => ({
  status: 200, ok: true, headers: { get: () => null },
  text: async () => body,
});

// Web fetch routing BOTH DDG endpoints separately (html / lite),
// on top of the venue-page stub; the store URL goes to fake Redis.
// htmlDdg / liteDdg: a response object, or (url, opts) -> response.
function ddgDualFetch(store, redisFetch, { htmlDdg, liteDdg, pages = {} } = {}) {
  const fetched = [], uas = [];
  const venueFetch = stubVenueFetch(pages);
  const pick = (spec, url, opts) =>
    typeof spec === "function" ? spec(url, opts) : spec;
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    if (u === store.url) return redisFetch(url, opts);
    fetched.push(u);
    if (u.startsWith("https://html.duckduckgo.com/")) {
      uas.push(opts?.headers?.["user-agent"] ?? null);
      return pick(htmlDdg, u, opts) ?? ddgOk(ddgPage([]));
    }
    if (u.startsWith("https://lite.duckduckgo.com/")) {
      uas.push(opts?.headers?.["user-agent"] ?? null);
      return pick(liteDdg, u, opts) ?? ddgOk(litePage([]));
    }
    return venueFetch(url, opts);
  };
  return { fetchImpl, fetched, uas };
}

const CRESCENT_LITE_DDG = [{
  href: uddg("https://www.crescentphx.com/"),
  title: "Upcoming Shows - Crescent Ballroom PHX",
  snippet: "<b>Crescent Ballroom</b> is a music venue and lounge in Downtown Phoenix.",
}, {
  href: uddg("https://dtphx.org/go/crescent-ballroom"),
  title: "Crescent Ballroom | Downtown Phoenix",
  snippet: "Events and directions.",
}];

test("v3 ddg parsers: html markup unwraps uddg redirects; lite markup parses with its own shape", () => {
  const htmlOut = parseDdgResults(ddgPage(CRESCENT_DDG["official website"]));
  assert.equal(htmlOut.length, 1);
  assert.equal(htmlOut[0].url, "https://www.crescentphx.com/");
  assert.equal(htmlOut[0].title, "Crescent Ballroom | Phoenix, AZ");
  // Lite: single-quoted class attributes, href before class, the
  // &rut= tail on the redirect, <b> tags inside the snippet.
  const liteOut = parseDdgLiteResults(litePage(CRESCENT_LITE_DDG));
  assert.equal(liteOut.length, 2);
  assert.equal(liteOut[0].url, "https://www.crescentphx.com/");
  assert.equal(liteOut[0].title, "Upcoming Shows - Crescent Ballroom PHX");
  assert.equal(liteOut[0].snippet,
    "Crescent Ballroom is a music venue and lounge in Downtown Phoenix.");
  assert.equal(liteOut[1].url, "https://dtphx.org/go/crescent-ballroom");
  // An anomaly page parses to nothing on either parser.
  assert.deepEqual(parseDdgResults(DDG_ANOMALY_RES.text()), []);
  assert.deepEqual(parseDdgLiteResults(DDG_ANOMALY_RES.text()), []);
});

// A non-registry venue with NO curated-map entry, so resolution
// route (c) — the DDG search — is the only way to its site. (The
// Phoenix venues the map covers resolve at (a2) and never reach
// the search; Crescent's own lite test moved here for that
// reason when the map landed.)
const COPPER_PAGES = {
  "https://copperroom.example/": { text:
    "<html><head><title>The Copper Room — Phoenix</title></head><body>" +
    "<p>The Copper Room is a listening room in downtown Phoenix.</p>" +
    "<p>All bags are subject to search upon entry.</p></body></html>" },
  "https://copperroom.example/robots.txt": { status: 404 },
};
const COPPER_LITE_DDG = [{
  href: "//duckduckgo.com/l/?uddg=https%3A%2F%2Fcopperroom.example%2F",
  title: "The Copper Room — Official Site",
  snippet: "The Copper Room, a listening room in downtown Phoenix.",
}];

test("v4 resolution (c): html endpoint blocked -> lite endpoint resolves the site; DDG requests carry the honest Encore UA", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl, fetched, uas } = ddgDualFetch(store, redisFetch, {
    htmlDdg: DDG_ANOMALY_RES,
    liteDdg: (url) => {
      const q = new URL(url).searchParams.get("q") ?? "";
      return ddgOk(q.includes("official website")
        ? litePage(COPPER_LITE_DDG) : litePage([]));
    },
    pages: COPPER_PAGES,
  });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "The Copper Room", city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, true);
  assert.equal(out.outcome, "candidates");
  // Tier 1 fired on the lite-resolved site: a venue-site quote
  // from the venue's own domain, exactly as the html path
  // produces.
  assert.equal(out.info.doorPolicy, "All bags are subject to search upon entry.");
  assert.equal(out.sources.doorPolicy.sourceType, "venue-site");
  assert.ok(out.sources.doorPolicy.sourceUrl.startsWith(
    "https://copperroom.example"));
  assert.ok(fetched.some((u) => u.startsWith("https://lite.duckduckgo.com/")),
    "the lite fallback was used after the html anomaly");
  // Kim's legitimacy rule (fix #3 addendum): DDG requests
  // identify honestly — no browser-UA spoofing to evade the bot
  // check. The exported constant is pinned to its literal value
  // so a silent change of identity fails here.
  assert.equal(DDG_USER_AGENT, "Encore/1.0 (+https://encoreroo.com)");
  assert.ok(uas.length > 0 && uas.every((ua) => ua === DDG_USER_AGENT),
    "every DDG request carried the honest Encore user agent");
  const state = await getCrawlState(store, fetchImpl);
  assert.equal(state["ext-the-copper-room"].resolverVersion, 4);
  assert.equal(state["ext-the-copper-room"].search.site,
    "https://copperroom.example/");
});

test("v3 blocked: every DDG query refused -> the search record says the search was blocked", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl } = ddgDualFetch(store, redisFetch, {
    htmlDdg: DDG_ANOMALY_RES, liteDdg: DDG_ANOMALY_200_RES, pages: {},
  });
  _resetOverlayCacheForTest();
  // A venue with no registry site, no curated-map entry and no
  // seed: resolution falls to the DDG search, which is refused
  // on both endpoints. (Crescent Ballroom no longer exercises
  // this path — the v4 curated map resolves it at (a2).)
  const out = await ensureVenueInfoForView(store,
    { name: "The Copper Room", city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, true);
  assert.equal(out.info, null);
  assert.ok(out.search, "tier-3 search record returned");
  assert.equal(out.search.siteAttempted, false);
  assert.equal(out.search.webSearched, true);
  // The honesty flag: the note must say the search was blocked,
  // not imply a completed search that found nothing.
  assert.equal(out.search.webSearchBlocked, true);
  const state = await getCrawlState(store, fetchImpl);
  assert.equal(state["ext-the-copper-room"].search.webSearchBlocked, true);
  assert.equal(state["ext-the-copper-room"].resolverVersion, 4);
  // Client wording: the note renders the blocked variant.
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.ok(app.includes("webSearchBlocked?: boolean"));
  assert.ok(app.includes("tried a web search, but the search was blocked"));
});

test("v3 blocked: a clean empty search is NOT flagged blocked; one clean query clears the flag", async () => {
  // Clean-but-empty on both endpoints: the search ran, found
  // nothing — webSearchBlocked stays false.
  const a = fakeRedis();
  const emptyFetch = ddgDualFetch(a.store, a.fetchImpl, { pages: {} });
  _resetOverlayCacheForTest();
  // A venue with no deterministic site route, so the DDG search
  // is what runs (the v4 map resolves Crescent before DDG).
  const clean = await ensureVenueInfoForView(a.store,
    { name: "The Copper Room", city: "Phoenix" },
    { fetchImpl: emptyFetch.fetchImpl, nowMs: NOW });
  assert.equal(clean.info, null);
  assert.equal(clean.search.webSearched, true);
  assert.equal(clean.search.webSearchBlocked, false);
  // Mixed: the site-resolution query is refused on both
  // endpoints, but the tier-2 field queries answer cleanly — not
  // EVERY query was blocked, so the flag stays false.
  const b = fakeRedis();
  const byQuery = (url) => {
    const q = new URL(url).searchParams.get("q") ?? "";
    return q.includes("official website") ? DDG_ANOMALY_RES : null;
  };
  const mixedFetch = ddgDualFetch(b.store, b.fetchImpl, {
    htmlDdg: byQuery, liteDdg: byQuery, pages: {},
  });
  _resetOverlayCacheForTest();
  const mixed = await ensureVenueInfoForView(b.store,
    { name: "The Copper Room", city: "Phoenix" },
    { fetchImpl: mixedFetch.fetchImpl, nowMs: NOW });
  assert.equal(mixed.info, null);
  assert.equal(mixed.search.webSearchBlocked, false);
});

test("v3 seed override (unit): a no-site record is due when a site it never attempted is offered", () => {
  const at = new Date(NOW).toISOString();
  const noSite = (version) => ({
    lastAttemptedAt: at, outcome: "no-site", resolverVersion: version,
    search: { venue: "X", at, site: null, sitePages: [],
      tier1Outcome: "no-site", ddgQueries: ["q"], fields: {} },
  });
  // Fresh current-version no-site, no new inputs: NOT due (the
  // genuine negative from the v2 invalidation test still holds).
  assert.equal(venueDueForCrawl(noSite(VI_RESOLVER_VERSION), NOW), false);
  // The same record plus a site it never attempted: due, at any
  // version — resolution inputs changed.
  assert.equal(venueDueForCrawl(noSite(VI_RESOLVER_VERSION), NOW,
    { site: "https://www.crescentphx.com/" }), true);
  assert.equal(venueDueForCrawl(noSite(2), NOW,
    { site: "https://www.crescentphx.com/" }), true);
  // An unusable or rejected-host seed overrides nothing.
  assert.equal(venueDueForCrawl(noSite(VI_RESOLVER_VERSION), NOW,
    { site: "not a url" }), false);
  assert.equal(venueDueForCrawl(noSite(VI_RESOLVER_VERSION), NOW,
    { site: "https://www.ticketmaster.com/venue" }), false);
  // A true negative (a site WAS attempted) is not overridden,
  // even by a different site: the attempted negative stands.
  const attempted = {
    lastAttemptedAt: at, outcome: "no-policy-found",
    resolverVersion: VI_RESOLVER_VERSION,
    search: { venue: "X", at, site: "https://yuccatap.com",
      sitePages: ["https://yuccatap.com/"],
      tier1Outcome: "no-policy-found", ddgQueries: ["q"], fields: {} },
  };
  assert.equal(venueDueForCrawl(attempted, NOW,
    { site: "https://other.example/" }), false);
  assert.equal(venueDueForCrawl(attempted, NOW), false);
});

test("v3 seed override (end to end): a listing seed revives a fresh current-version no-site record", async () => {
  // The Copper Room has no registry site and no curated-map
  // entry, so only the seed can revive its record here. (Under
  // v3 this test ran on Crescent Ballroom; the v4 map now
  // revives Crescent on its own — see the map-override test.)
  const seedRecord = (hashes) => hashes.set(VI_STATE_KEY, {
    "ext-the-copper-room": JSON.stringify({
      lastAttemptedAt: new Date(NOW).toISOString(),
      lastSucceededAt: null, outcome: "no-site", pagesFetched: 0,
      candidatesFound: 0, resolverVersion: VI_RESOLVER_VERSION,
      search: { venue: "The Copper Room",
        at: new Date(NOW).toISOString(), site: null, sitePages: [],
        tier1Outcome: "no-site",
        ddgQueries: ["The Copper Room Phoenix official website"],
        fields: { doorPolicy: "not-found", agePolicy: "not-found",
          adaAccess: "not-found" }, webSearchBlocked: true },
    }) });
  // With the seed (what production refused to do under v2): the
  // record is due, the seeded site is crawled, the quote displays.
  const a = fakeRedis();
  seedRecord(a.hashes);
  const seeded = ddgDualFetch(a.store, a.fetchImpl, { pages: COPPER_PAGES });
  _resetOverlayCacheForTest();
  const withSeed = await ensureVenueInfoForView(a.store,
    { name: "The Copper Room", city: "Phoenix",
      siteHint: "https://copperroom.example/" },
    { fetchImpl: seeded.fetchImpl, nowMs: NOW });
  assert.equal(withSeed.crawled, true);
  assert.equal(withSeed.info.doorPolicy,
    "All bags are subject to search upon entry.");
  assert.equal(withSeed.sources.doorPolicy.sourceType, "venue-site");
  // Without the seed: the same fresh record is a genuine negative
  // and is served from cache — no fetch at all.
  const b = fakeRedis();
  seedRecord(b.hashes);
  const unseeded = ddgDualFetch(b.store, b.fetchImpl, { pages: COPPER_PAGES });
  _resetOverlayCacheForTest();
  const withoutSeed = await ensureVenueInfoForView(b.store,
    { name: "The Copper Room", city: "Phoenix" },
    { fetchImpl: unseeded.fetchImpl, nowMs: NOW });
  assert.equal(withoutSeed.crawled, false);
  assert.equal(withoutSeed.info, null);
  assert.equal(withoutSeed.search.webSearchBlocked, true);
  assert.equal(unseeded.fetched.length, 0);
});

test("v4 invalidation (unit): older-version no-site records are due; true negatives keep their cache", () => {
  const at = new Date(NOW).toISOString();
  const rec = (outcome, tier1Outcome, version) => ({
    lastAttemptedAt: at, outcome, resolverVersion: version,
    search: { venue: "X", at,
      site: tier1Outcome === "no-site" ? null : "https://venue.example",
      sitePages: [], tier1Outcome, ddgQueries: ["q"], fields: {} },
  });
  assert.equal(VI_RESOLVER_VERSION, 4);
  // The records production wrote for Crescent Ballroom and
  // Valley Bar under v2: fresh, no-site — due again under v4.
  assert.equal(venueDueForCrawl(rec("no-site", "no-site", 2), NOW), true);
  // v2 records that DID attempt a site keep the 45-day cache.
  assert.equal(venueDueForCrawl(rec("no-policy-found", "no-policy-found", 2), NOW), false);
  assert.equal(venueDueForCrawl(rec("unreachable", "unreachable", 2), NOW), false);
  assert.equal(venueDueForCrawl(rec("candidates", "candidates", 2), NOW), false);
  // The v3 records production wrote for Crescent Ballroom and
  // Valley Bar on 2026-12-29 (re-crawled, DDG blocked on both
  // endpoints, still no-site): the same resolution failure —
  // due again under v4, whose deterministic routes (curated
  // map, listing-pool seed) do not depend on DDG at all.
  assert.equal(venueDueForCrawl(rec("no-site", "no-site", 3), NOW), true);
  // v3 records that DID attempt a site keep the 45-day cache.
  assert.equal(venueDueForCrawl(rec("no-policy-found", "no-policy-found", 3), NOW), false);
  assert.equal(venueDueForCrawl(rec("unreachable", "unreachable", 3), NOW), false);
  assert.equal(venueDueForCrawl(rec("candidates", "candidates", 3), NOW), false);
  // And a stale v2 record of any outcome is due on age alone.
  assert.equal(venueDueForCrawl(
    { ...rec("no-policy-found", "no-policy-found", 2),
      lastAttemptedAt: new Date(NOW - VI_STALE_MS - 1000).toISOString() },
    NOW), true);
});

test("v4 invalidation (end to end): a fresh v2 no-site record does not block the v4 resolver", async () => {
  const { fetchImpl: redisFetch, hashes, store } = fakeRedis();
  const { fetchImpl } = clickFetch(store, redisFetch, {
    pages: CRESCENT_PAGES, ddg: CRESCENT_DDG,
  });
  // Exactly what production wrote for Crescent under v2: a fresh
  // no-site record stamped resolverVersion 2.
  hashes.set(VI_STATE_KEY, { "ext-crescent-ballroom": JSON.stringify({
    lastAttemptedAt: new Date(NOW).toISOString(),
    lastSucceededAt: null, outcome: "no-site", pagesFetched: 0,
    candidatesFound: 0, resolverVersion: 2,
    search: { venue: "Crescent Ballroom",
      at: new Date(NOW).toISOString(), site: null, sitePages: [],
      tier1Outcome: "no-site",
      ddgQueries: ["Crescent Ballroom Phoenix official website"],
      fields: { doorPolicy: "not-found", agePolicy: "not-found",
        adaAccess: "not-found" } },
  }) });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "Crescent Ballroom", city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, true);
  assert.equal(out.info.doorPolicy, "All bags are subject to search upon entry.");
  const state = await getCrawlState(store, fetchImpl);
  assert.equal(state["ext-crescent-ballroom"].resolverVersion, 4);
});

test("v3 invalidation (end to end): a fresh v2 true negative (Yucca) keeps its cache", async () => {
  const { fetchImpl: redisFetch, hashes, store } = fakeRedis();
  const { fetchImpl, fetched } = clickFetch(store, redisFetch, { pages: {} });
  hashes.set(VI_STATE_KEY, { "yucca-tap-room": JSON.stringify({
    lastAttemptedAt: new Date(NOW).toISOString(),
    lastSucceededAt: new Date(NOW).toISOString(),
    outcome: "no-policy-found", pagesFetched: 1, candidatesFound: 0,
    resolverVersion: 2,
    search: { venue: "Yucca Tap Room",
      at: new Date(NOW).toISOString(), site: "https://yuccatap.com",
      sitePages: ["https://yuccatap.com/"],
      tier1Outcome: "no-policy-found",
      ddgQueries: ["Yucca Tap Room Tempe door policy bag policy"],
      fields: { doorPolicy: "not-found", agePolicy: "not-found",
        adaAccess: "not-found" } },
  }) });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "Yucca Tap Room", city: "Tempe" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, false);
  assert.equal(out.settled, true);
  assert.equal(out.info, null);
  assert.equal(out.search.siteAttempted, true);
  assert.equal(fetched.length, 0, "no web fetch at all on a cached v2 negative");
});

// ------------------------------------------- resolver v4 (fix #3)
// DDG cannot be the transport for finding venue sites from the
// production network (it refuses datacenter callers on both
// endpoints, browser UA or not — and the browser UA is reverted
// on legitimacy grounds besides). Two deterministic routes carry
// resolution instead: the curated site map below (server, route
// a2) and the listing-pool seed (client, src/venue-pool-seed.js,
// tested in src/venue-pool-seed.test.mjs). Version 4 also makes
// the v3 no-site records due again (same resolution failure).

test("v4 curated map (unit): verified Phoenix-week venues resolve; unknown venues do not", () => {
  assert.equal(curatedVenueSite("Crescent Ballroom"),
    "https://www.crescentphx.com/");
  assert.equal(curatedVenueSite("Valley Bar"),
    "https://www.valleybarphx.com/");
  assert.equal(curatedVenueSite("Marquee Theatre"),
    "https://www.marqueetheatreaz.com/");
  assert.equal(curatedVenueSite("The Rebel Lounge"),
    "https://www.therebellounge.com/");
  assert.equal(curatedVenueSite("Rhythm Room"),
    "https://www.rhythmroom.com/");
  assert.equal(curatedVenueSite("Showroom at Casino Arizona"),
    "https://www.casinoarizona.com/entertainment/the-showroom/");
  // Not verified, not guessed: no entry, no site.
  assert.equal(curatedVenueSite("Sanderson Lincoln Pavilion"), null);
  assert.equal(curatedVenueSite("Roosevelt Row Marketplace"), null);
  assert.equal(curatedVenueSite("The Blooze Bar"), null);
  assert.equal(curatedVenueSite(""), null);
  assert.equal(curatedVenueSite(null), null);
  // Every map value is a clean https URL on a non-rejected host —
  // the map is a resolution input, held to the seed rules.
  for (const [slug, site] of Object.entries(CURATED_VENUE_SITES)) {
    assert.ok(site.startsWith("https://"), `${slug}: ${site}`);
  }
});

test("v4 curated map (end to end): Crescent resolves at (a2) with no seed and no DDG", async () => {
  const { fetchImpl: redisFetch, store } = fakeRedis();
  const { fetchImpl, fetched } = clickFetch(store, redisFetch, {
    pages: CRESCENT_PAGES, ddg: DDG_ANOMALY_RES,
  });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "Crescent Ballroom", city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, true);
  assert.equal(out.outcome, "candidates");
  assert.equal(out.info.doorPolicy,
    "All bags are subject to search upon entry.");
  assert.equal(out.sources.doorPolicy.sourceType, "venue-site");
  assert.ok(fetched.some((u) => u.startsWith("https://www.crescentphx.com")),
    "tier 1 crawled the map site");
  const state = await getCrawlState(store, fetchImpl);
  assert.equal(state["ext-crescent-ballroom"].search.site,
    "https://www.crescentphx.com/");
  assert.equal(state["ext-crescent-ballroom"].resolverVersion, 4);
});

test("v4 map override (end to end): a fresh CURRENT-version no-site record is due when the map offers a site it never attempted", async () => {
  const { fetchImpl: redisFetch, hashes, store } = fakeRedis();
  const { fetchImpl } = clickFetch(store, redisFetch, {
    pages: CRESCENT_PAGES, ddg: DDG_ANOMALY_RES,
  });
  // A v4-stamped no-site record (as if written before the map
  // entry existed): fresh, current version — the version rule
  // alone would serve it from cache. The map site it never
  // attempted makes it due, exactly like a listing seed.
  hashes.set(VI_STATE_KEY, { "ext-crescent-ballroom": JSON.stringify({
    lastAttemptedAt: new Date(NOW).toISOString(),
    lastSucceededAt: null, outcome: "no-site", pagesFetched: 0,
    candidatesFound: 0, resolverVersion: VI_RESOLVER_VERSION,
    search: { venue: "Crescent Ballroom",
      at: new Date(NOW).toISOString(), site: null, sitePages: [],
      tier1Outcome: "no-site", ddgQueries: [],
      fields: { doorPolicy: "not-found", agePolicy: "not-found",
        adaAccess: "not-found" }, webSearchBlocked: true },
  }) });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "Crescent Ballroom", city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, true);
  assert.equal(out.info.doorPolicy,
    "All bags are subject to search upon entry.");
});

test("v4 invalidation (end to end): the v3 no-site record production wrote for Crescent is due again", async () => {
  const { fetchImpl: redisFetch, hashes, store } = fakeRedis();
  const { fetchImpl } = clickFetch(store, redisFetch, {
    pages: CRESCENT_PAGES, ddg: DDG_ANOMALY_RES,
  });
  // Exactly what production holds after the v3 re-crawl on
  // 2026-12-29: fresh, no-site, DDG blocked, stamped version 3.
  hashes.set(VI_STATE_KEY, { "ext-crescent-ballroom": JSON.stringify({
    lastAttemptedAt: new Date(NOW).toISOString(),
    lastSucceededAt: null, outcome: "no-site", pagesFetched: 0,
    candidatesFound: 0, resolverVersion: 3,
    search: { venue: "Crescent Ballroom",
      at: new Date(NOW).toISOString(), site: null, sitePages: [],
      tier1Outcome: "no-site",
      ddgQueries: ["Crescent Ballroom Phoenix official website"],
      fields: { doorPolicy: "not-found", agePolicy: "not-found",
        adaAccess: "not-found" }, webSearchBlocked: true },
  }) });
  _resetOverlayCacheForTest();
  const out = await ensureVenueInfoForView(store,
    { name: "Crescent Ballroom", city: "Phoenix" },
    { fetchImpl, nowMs: NOW });
  assert.equal(out.crawled, true);
  assert.equal(out.info.doorPolicy,
    "All bags are subject to search upon entry.");
  const state = await getCrawlState(store, fetchImpl);
  assert.equal(state["ext-crescent-ballroom"].resolverVersion, 4);
  assert.equal(state["ext-crescent-ballroom"].search.site,
    "https://www.crescentphx.com/");
});

test("v4 curated map: every domain in the verification record is present in code (or the registry)", async (t) => {
  // The per-venue verification record lives with the build
  // notes, outside this repo; where it is absent (another
  // checkout) there is nothing to cross-check.
  const { existsSync } = await import("node:fs");
  const mapFile = new URL(
    "../../goals/concert-sampler-website-build/hidden_files/" +
    "venue-site-map-2026-12-29.md", import.meta.url);
  if (!existsSync(mapFile)) {
    t.skip("verification record not present in this checkout");
    return;
  }
  const md = readFileSync(mapFile, "utf8");
  const { VENUE_REGISTRY } = await import("./venue-calendars.js");
  const codeSites = [
    ...Object.values(CURATED_VENUE_SITES),
    ...VENUE_REGISTRY.map((v) => v.site).filter(Boolean),
  ];
  // Only the verified-sites TABLE rows count: the record's prose
  // also names domains that FAILED verification (dead domains,
  // directory stand-ins) — those must NOT be in code.
  const domains = new Set();
  for (const line of md.split("\n")) {
    if (!line.startsWith("|")) continue;
    const m = /`((?:[a-z0-9-]+\.)+[a-z]{2,})`/.exec(line);
    if (m) domains.add(m[1].replace(/^www\./, ""));
  }
  assert.ok(domains.size >= 15,
    `expected the record to name the verified domains, got ${domains.size}`);
  for (const d of domains) {
    assert.ok(
      codeSites.some((s) => s.replace(/^https?:\/\/(www\.)?/, "")
        .startsWith(d)),
      `domain ${d} is in the verification record but not in code`);
  }
});

// ------------------------------------------- boilerplate guards (fix #4)
// The v4 Phoenix sweep proved the crawl works (20/23 venues
// crawled on first call, 6 gained live info) — but the verbatim
// extractor misfiled website boilerplate as venue policy, and
// click-crawled rows display immediately, so the misfires were
// LIVE: privacy-policy sentences about children's data as the
// agePolicy of Valley Bar and Crescent Ballroom,
// website-accessibility statements as the adaAccess of Crescent
// and Maya, a privacy sentence about secure servers as the
// Showroom's only field, and a meta fragment ("the list of
// prohibited items is subject to change") as Marquee's door
// policy. The quotes below are the verbatim production rows.

const PRIVACY_AGE_1 =
  "We do not knowingly collect personally identifiable information from children under 18.";
const PRIVACY_AGE_2 =
  "If we discover that a child under 18 has provided us with Personal Information, we will delete such information from our servers immediately.";
const WEB_A11Y_CRESCENT =
  "We welcome your comments on how to improve our website’s accessibility.";
const WEB_A11Y_MAYA =
  "We welcome your feedback regarding the accessibility of the website.";
const PRIVACY_ADA_SHOWROOM =
  "Your Personal Information is stored on secure servers that are not accessible by third parties.";
const MIM_ADA =
  "The MIM Music Theater has a limited number of accessible and companion seats throughout the venue, and they are available on a first-come, first-served basis when purchasing tickets.";
const VALLEY_DOOR =
  "We also do not offer storage for guests and ALL bags are subject to search.";
const CRESCENT_DOOR =
  "We do not offer storage for items and all handbags will be searched.";

test("fix4 classification: data-collection sentences are not age policies; admission sentences are", () => {
  // The production misfires: "under 18" in a data sense.
  assert.equal(classifySentence(PRIVACY_AGE_1), null);
  assert.equal(classifySentence(PRIVACY_AGE_2), null);
  assert.equal(ageAdmissionContextOk(PRIVACY_AGE_1), false);
  assert.equal(ageAdmissionContextOk(PRIVACY_AGE_2), false);
  // Admission context still classifies (and the predicates pass).
  assert.equal(
    classifySentence("This is an all ages venue and everyone is welcome."),
    "agePolicy");
  assert.equal(
    classifySentence("Guests under 21 must be accompanied by an adult at all times."),
    "agePolicy");
  assert.equal(
    classifySentence("This show is 18 and over, and no outside drinks are permitted."),
    "agePolicy");
  assert.equal(ageAdmissionContextOk("All ages."), true);
});

test("fix4 classification: website/data accessibility is not venue accessibility; physical access is", () => {
  assert.equal(classifySentence(WEB_A11Y_CRESCENT), null);
  assert.equal(classifySentence(WEB_A11Y_MAYA), null);
  assert.equal(classifySentence(PRIVACY_ADA_SHOWROOM), null);
  assert.equal(adaVenueContextOk(WEB_A11Y_CRESCENT), false);
  assert.equal(adaVenueContextOk(WEB_A11Y_MAYA), false);
  assert.equal(adaVenueContextOk(PRIVACY_ADA_SHOWROOM), false);
  // The good rows keep passing: MIM's accessible-seating answer,
  // the registry venues' content, and plain physical-access lines.
  assert.equal(classifySentence(MIM_ADA), "adaAccess");
  assert.equal(adaVenueContextOk(MIM_ADA), true);
  assert.equal(
    adaVenueContextOk("The venue states it is handicap accessible."), true);
  assert.equal(adaVenueContextOk(
    "Accessible seating area for general admission events, first-come first-served; contact the box office ahead of the show to arrange accessible seating."),
    true);
  assert.equal(
    classifySentence("Wheelchair accessible seating is available on the main floor."),
    "adaAccess");
  assert.equal(
    classifySentence("Accessible seating is available, and no bags are allowed."),
    "adaAccess");
  // The solid door quotes are untouched by the new guards.
  assert.equal(classifySentence(VALLEY_DOOR), "doorPolicy");
  assert.equal(classifySentence(CRESCENT_DOOR), "doorPolicy");
});

test("fix4 classification: list lead-ins and meta list notes are fragments, not door policy", () => {
  // Marquee's FAQ, verbatim: the lead-in and the subject-to-change
  // note state no rule; the list items themselves do.
  assert.equal(classifySentence("The following items are prohibited:"), null);
  assert.equal(classifySentence(
    "** Please note that the list of prohibited items is subject to change."),
    null);
  assert.equal(classifySentence("No outside food or drinks"), "doorPolicy");
  assert.equal(classifySentence(
    "No guns, knives, weapons, pepper spray, projectiles of any kind, spikes of any kind, or any other item that could be used to inflict harm"),
    "doorPolicy");
  assert.equal(classifySentence(
    "All bags are subject to search prior to entry."), "doorPolicy");
  // A sentence that states a rule AND notes the list may change
  // keeps its real content.
  assert.equal(classifySentence(
    "No outside food or drinks are allowed, and the list of prohibited items is subject to change."),
    "doorPolicy");
});

const PRIVACY_PAGE_HTML = `<!doctype html><html><head>
<title>Privacy Policy</title></head><body>
<h1>Privacy Policy</h1>
<p>${PRIVACY_AGE_1}</p>
<p>${PRIVACY_AGE_2}</p>
<p>All bags will be searched before entry.</p>
</body></html>`;

const TERMS_PAGE_HTML = `<!doctype html><html><head>
<title>Terms of Use</title></head><body>
<p>This show is 18 and over, and no outside drinks are permitted.</p>
<p>Wheelchair accessible seating is available on the main floor.</p>
</body></html>`;

test("fix4 extraction: legal pages yield no candidates for any field", () => {
  // By URL path — even the genuine door sentence on the page is
  // suppressed: a privacy page is never a policy source.
  assert.deepEqual(
    extractPolicyCandidates(PRIVACY_PAGE_HTML,
      "https://venue.example/privacy-policy/"),
    []);
  assert.deepEqual(
    extractPolicyCandidates(TERMS_PAGE_HTML,
      "https://venue.example/terms-of-use/"),
    []);
  // By the page's own title, at a URL with no legal segment.
  assert.deepEqual(
    extractPolicyCandidates(PRIVACY_PAGE_HTML, "https://venue.example/policy"),
    []);
  assert.equal(pageKindOf(PRIVACY_PAGE_HTML,
    "https://venue.example/privacy-policy/"), "legal");
  assert.equal(isLegalPageUrl("https://www.valleybarphx.com/privacy-policy/"),
    true);
  assert.equal(isLegalPageUrl("https://venue.example/faq/"), false);
  // The same sentences on an ordinary FAQ page (neutral title)
  // classify normally — the suppression above is the page type,
  // not the sentences.
  const faqHtml = TERMS_PAGE_HTML.replace(
    "<title>Terms of Use</title>", "<title>FAQ</title>");
  const faq = extractPolicyCandidates(faqHtml, "https://venue.example/faq/");
  assert.deepEqual(faq.map((c) => c.field).sort(),
    ["adaAccess", "agePolicy"]);
});

const WEB_A11Y_PAGE_HTML = `<!doctype html><html><head>
<title>Accessibility</title></head><body>
<h1>Accessibility Statement</h1>
<p>We are committed to ensuring our website is accessible to everyone.
We follow the WCAG 2.1 guidelines and test with screen readers.</p>
<p>${WEB_A11Y_CRESCENT}</p>
<p>Wheelchair accessible seating is available on the main floor.</p>
<p>Please note prohibited attire includes, but is not limited to: athleisure wear, slides, cutoffs and sleeveless shirts.</p>
</body></html>`;

test("fix4 extraction: a website-accessibility page yields no adaAccess, whatever it says", () => {
  assert.equal(pageKindOf(WEB_A11Y_PAGE_HTML,
    "https://venue.example/accessibility/"), "web-accessibility");
  const found = extractPolicyCandidates(WEB_A11Y_PAGE_HTML,
    "https://venue.example/accessibility/");
  // Even the genuine wheelchair sentence is suppressed on this
  // page type (the brief's rule); the dress-code door sentence —
  // a real door policy that also lives on Maya's statement page —
  // still extracts.
  assert.equal(found.some((c) => c.field === "adaAccess"), false);
  assert.equal(found.length, 1);
  assert.equal(found[0].field, "doorPolicy");
  // An /accessibility path whose text is about the ROOM is not
  // the website kind, and its venue facts extract normally.
  const roomA11y = `<!doctype html><html><body>
<p>Wheelchair accessible seating is available on the main floor.</p>
</body></html>`;
  assert.equal(pageKindOf(roomA11y, "https://venue.example/accessibility/"),
    null);
  assert.equal(
    extractPolicyCandidates(roomA11y, "https://venue.example/accessibility/")
      .length, 1);
});

const MARQUEE_FAQ_HTML = `<!doctype html><html><head><title>FAQ</title></head>
<body>
<h1>Marquee Theatre FAQ</h1>
<p>All bags are subject to search prior to entry.</p>
<p>The following items are prohibited:</p>
<ul>
<li>No guns, knives, weapons, pepper spray, projectiles of any kind, spikes of any kind, or any other item that could be used to inflict harm</li>
<li>No outside food or drinks</li>
</ul>
<p>** Please note that the list of prohibited items is subject to change.</p>
</body></html>`;

test("fix4 extraction: Marquee-style FAQ list yields substantive door statements, fragments excluded", () => {
  const found = extractPolicyCandidates(MARQUEE_FAQ_HTML,
    "https://www.marqueetheatreaz.com/faq/");
  const quotes = found.map((c) => c.quote);
  assert.ok(quotes.includes("All bags are subject to search prior to entry."));
  assert.ok(quotes.includes("No outside food or drinks"));
  assert.ok(!quotes.some((q) => q.includes("subject to change")));
  assert.ok(!quotes.some((q) => q.endsWith(":")));
  // Display selection over the stored order (LPUSH reverses the
  // candidate array): the displayed door policy is a substantive
  // statement, not the meta fragment that won in production.
  const rows = [...found].reverse().map((c) => ({
    venueSlug: "ext-marquee-theatre", status: "live", ...c,
  }));
  const disp = resolveFromMaps(null,
    statementMapFromRows(rows, "live")["ext-marquee-theatre"] ?? null, null);
  assert.equal(disp.info.doorPolicy, "No outside food or drinks");
});

test("fix4 display guard: stored live misfires stop resolving; good rows still resolve", async () => {
  const liveRow = (slug, over) => ({
    venueSlug: slug, status: "live", sourceType: "venue-site", ...over,
  });
  // Valley Bar, as stored by the v4 crawl: the privacy age row is
  // suppressed at resolution, the FAQ door quote still resolves.
  const valley = resolveFromMaps(null, statementMapFromRows([
    liveRow("ext-valley-bar", { field: "agePolicy", quote: PRIVACY_AGE_2,
      sourceUrl: "https://www.valleybarphx.com/privacy-policy/" }),
    liveRow("ext-valley-bar", { field: "doorPolicy", quote: VALLEY_DOOR,
      sourceUrl: "https://www.valleybarphx.com/faq/" }),
  ], "live")["ext-valley-bar"] ?? null, null);
  assert.equal(valley.info.agePolicy, undefined);
  assert.equal(valley.info.doorPolicy, VALLEY_DOOR);
  // Crescent Ballroom: the website-accessibility ada row is
  // suppressed by the quote guard (its URL is not a legal page),
  // the handbag door quote still resolves.
  const crescent = resolveFromMaps(null, statementMapFromRows([
    liveRow("ext-crescent-ballroom", { field: "adaAccess",
      quote: WEB_A11Y_CRESCENT,
      sourceUrl: "https://www.crescentphx.com/accessibility/" }),
    liveRow("ext-crescent-ballroom", { field: "doorPolicy",
      quote: CRESCENT_DOOR, sourceUrl: "https://www.crescentphx.com/faq/" }),
  ], "live")["ext-crescent-ballroom"] ?? null, null);
  assert.equal(crescent.info.adaAccess, undefined);
  assert.equal(crescent.info.doorPolicy, CRESCENT_DOOR);
  // Showroom: its only field was the privacy/data sentence — the
  // venue resolves to nothing at all.
  const showroom = resolveFromMaps(null, statementMapFromRows([
    liveRow("ext-showroom-at-casino-arizona", { field: "adaAccess",
      quote: PRIVACY_ADA_SHOWROOM,
      sourceUrl: "https://www.casinoarizona.com/privacy-policy/" }),
  ], "live")["ext-showroom-at-casino-arizona"] ?? null, null);
  assert.equal(showroom, null);
  // Marquee, as stored by the v4 crawl: the meta fragment is the
  // newest door row, so it won display; the guard skips it (and
  // the colon lead-in) and the substantive list item behind it
  // resolves instead.
  const marquee = resolveFromMaps(null, statementMapFromRows([
    liveRow("ext-marquee-theatre", { field: "doorPolicy",
      quote: "** Please note that the list of prohibited items is subject to change.",
      sourceUrl: "https://www.marqueetheatreaz.com/faq/" }),
    liveRow("ext-marquee-theatre", { field: "doorPolicy",
      quote: "No outside food or drinks",
      sourceUrl: "https://www.marqueetheatreaz.com/faq/" }),
    liveRow("ext-marquee-theatre", { field: "doorPolicy",
      quote: "The following items are prohibited:",
      sourceUrl: "https://www.marqueetheatreaz.com/faq/" }),
    liveRow("ext-marquee-theatre", { field: "doorPolicy",
      quote: "All bags are subject to search prior to entry.",
      sourceUrl: "https://www.marqueetheatreaz.com/faq/" }),
  ], "live")["ext-marquee-theatre"] ?? null, null);
  assert.equal(marquee.info.doorPolicy, "No outside food or drinks");
  // The guard's edges, directly: a legal source URL suppresses
  // ANY field (even a real door quote); the same quote from an
  // FAQ page passes; an approved row is guarded the same way.
  assert.equal(statementPassesDisplayGuard({ field: "doorPolicy",
    quote: "All bags will be searched before entry.",
    sourceUrl: "https://venue.example/privacy-policy/" }), false);
  assert.equal(statementPassesDisplayGuard({ field: "doorPolicy",
    quote: "All bags will be searched before entry.",
    sourceUrl: "https://venue.example/faq/" }), true);
  assert.deepEqual(overlayMapFromRows([
    { venueSlug: "v", field: "agePolicy", quote: PRIVACY_AGE_1,
      sourceUrl: "https://venue.example/privacy-policy/",
      status: "approved" },
    { venueSlug: "v", field: "doorPolicy", quote: "Newer quote.",
      status: "approved" },
  ]), { v: { doorPolicy: "Newer quote." } });
  // End to end through the stored live list: the endpoint's
  // resolution for Valley Bar serves the door quote only.
  const { fetchImpl, lists, store } = fakeRedis();
  lists.set(VI_LIVE_KEY, [
    JSON.stringify(liveRow("ext-valley-bar", {
      id: "vi_fix4_age", field: "agePolicy", quote: PRIVACY_AGE_2,
      sourceUrl: "https://www.valleybarphx.com/privacy-policy/",
      fetchedAt: new Date(NOW).toISOString() })),
    JSON.stringify(liveRow("ext-valley-bar", {
      id: "vi_fix4_door", field: "doorPolicy", quote: VALLEY_DOOR,
      sourceUrl: "https://www.valleybarphx.com/faq/",
      fetchedAt: new Date(NOW).toISOString() })),
  ]);
  _resetOverlayCacheForTest();
  const resolved = await resolveVenueInfo(store, "Valley Bar", fetchImpl);
  assert.deepEqual(resolved, { doorPolicy: VALLEY_DOOR });
});

test("fix4 note date: the tier-3 note renders the search date in the viewer's timezone", () => {
  // The note used to slice the UTC calendar date out of the
  // search record's ISO timestamp (search.at.slice(0, 10)), so a
  // record stamped 2026-12-30T03:02Z — Dec 29 in Phoenix —
  // rendered as "Wed, Dec 30". The note now formats the full
  // timestamp with a viewer-local formatter.
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.ok(app.includes("function fmtTimestampDate"));
  assert.ok(app.includes("fmtTimestampDate(search.at)"));
  assert.ok(!app.includes("search.at.slice(0, 10)"));
});
