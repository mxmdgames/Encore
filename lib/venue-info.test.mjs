// Dynamic venue info (2026-12-29): layer 1 per-show parsing from
// listing text + layer 2 venue-site crawl with a human review gate.
// Run: node --test lib/venue-info.test.mjs (also in test:core).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  backfillDoorNote, parseAgeRestriction, parseDoorNote,
} from "./zz-source-adapters.js";
import { mergeEvents } from "../src/encore-merge.js";
import {
  VI_APPROVED_KEY, VI_AUDIT_KEY, VI_PENDING_KEY, VI_STATE_KEY,
  VI_STALE_MS, classifySentence, crawlVenueSite, extractPolicyCandidates,
  findPolicyLinks, getCrawlState, htmlToText, loadVenueInfoOverlay,
  mergeVenueInfo, overlayMapFromRows, resolveVenueInfo,
  reviewVenueInfoCandidate, runVenueInfoCrawl, venueDueForCrawl,
  _resetOverlayCacheForTest,
} from "./venue-info.js";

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
