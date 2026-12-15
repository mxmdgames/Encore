// Plain-node tests: node --test lib/search-bounds-slice2.test.mjs
// Artist-search bounds slice 2 (encore/swarm100/
// zz-artist-search-bounds-1755.md §7.2): searchBounds contract +
// cache pairing + Dice nextCursor disclosure + §6.2 qualifiers c–d +
// §6.3, hosting surface. Fixture IDs cite §8 (adapted: per-lane 200
// cap instead of the artifact 600 pool; see lib/search-bounds.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  aggregateDiceBounds,
  buildSearchBounds,
  emptySearchCopy,
  normalizeSearchBounds,
  searchCountLine,
  searchCoverageNote,
} from "./search-bounds.js";
import { getSourceEvents, _resetStateForTest } from "./zz-source-adapters.js";
import { KEY_VERSION } from "./source-canonical.js";
import { createApi } from "../src/encore-api-shim.js";

const lane = (over = {}) => ({
  poolEligibleCount: 10, poolDroppedCount: 0, poolTruncated: false,
  poolThroughDate: "2027-03-01", diceTruncated: null,
  diceHorizon: null, dicePagesFetched: null, ...over,
});
const sixLanes = (over = {}) =>
  ["Songkick", "Ticketmaster", "Eventbrite", "StubHub", "JamBase", "Dice"]
    .map((label) => ({
      label, answered: true,
      laneBounds: lane(label === "Dice"
        ? { diceTruncated: false, diceHorizon: "2027-02-01", dicePagesFetched: 2 }
        : {}),
      ...(over[label] ?? {}),
    }));

// --- §2 contract aggregation -----------------------------------------
test("A2/A3: all lanes known+uncapped => poolTruncated false, sums claimable", () => {
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 42, matchCount: 3,
    venueOnlyMatchCount: 1, lanes: sixLanes(),
  });
  assert.equal(b.queryApplied, true);
  assert.equal(b.queryIgnoredReason, null);
  assert.equal(b.poolSize, 42);
  assert.equal(b.searchedCount, 42);
  assert.equal(b.poolEligibleCount, 60);
  assert.equal(b.poolDroppedCount, 0);
  assert.equal(b.poolTruncated, false);
  assert.equal(b.poolThroughDate, "2027-03-01");
  assert.equal(b.diceTruncated, false);
  assert.equal(b.diceHorizon, "2027-02-01");
  assert.equal(b.dicePagesFetched, 2);
  assert.equal(b.searchTruncated, false);
  assert.equal(b.resultLimit, 120);
});

test("A1: one capped lane proves truncation; through = earliest cap boundary", () => {
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 500, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({
      Songkick: { laneBounds: lane({
        poolEligibleCount: 260, poolDroppedCount: 70,
        poolTruncated: true, poolThroughDate: "2027-01-15" }) },
    }),
  });
  assert.equal(b.poolTruncated, true);
  assert.equal(b.poolThroughDate, "2027-01-15");
  assert.equal(b.poolEligibleCount, 310);
  assert.equal(b.poolDroppedCount, 70);
  // Qualifier c, never non-existence:
  const copy = emptySearchCopy(b, { query: "Hall", city: "Phoenix" });
  assert.match(copy, /We searched 500 listings through 2027-01-15; some later listings aren't included yet\./);
  assert.doesNotMatch(copy, /No upcoming shows/);
});

test("A4: legacy envelopes (no laneBounds) => bounds null, never false; qualifier e", () => {
  const lanes = sixLanes().map((l) => ({ ...l, laneBounds: undefined }));
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 120, matchCount: 0,
    venueOnlyMatchCount: 0, lanes,
  });
  assert.equal(b.poolEligibleCount, null);
  assert.equal(b.poolDroppedCount, null);
  assert.equal(b.poolTruncated, null);
  assert.equal(b.poolThroughDate, null);
  assert.equal(b.diceTruncated, null);
  assert.equal(b.diceHorizon, null);
  assert.equal(b.dicePagesFetched, null);
  const copy = emptySearchCopy(b, { query: "Hall", city: "Phoenix" });
  assert.match(copy, /We searched the listings we can see near Phoenix and didn't find Hall\./);
  assert.doesNotMatch(copy, /through/);
});

test("failed lane vetoes completeness but not proven truncation; Dice nulls (D8)", () => {
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 10, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({ Dice: { answered: false, laneBounds: undefined } }),
  });
  assert.equal(b.poolTruncated, null); // cannot claim false
  assert.equal(b.poolEligibleCount, null);
  assert.equal(b.diceTruncated, null);
  assert.equal(b.dicePagesFetched, null);
  const capped = buildSearchBounds({
    artistQuery: "hall", searchedCount: 10, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({
      Dice: { answered: false, laneBounds: undefined },
      Songkick: { laneBounds: lane({ poolTruncated: true, poolThroughDate: null }) },
    }),
  });
  assert.equal(capped.poolTruncated, true);
  assert.equal(capped.poolThroughDate, null); // q-mode cap: no through claim
});

test("browse mode: match counts null, bounds still populated; too_short reason", () => {
  const browse = buildSearchBounds({
    artistQuery: "", searchedCount: 60, lanes: sixLanes(),
  });
  assert.equal(browse.queryApplied, false);
  assert.equal(browse.matchCount, null);
  assert.equal(browse.venueOnlyMatchCount, null);
  assert.equal(browse.searchTruncated, false);
  assert.equal(browse.poolTruncated, false);
  const short = buildSearchBounds({
    artistQuery: "z", searchedCount: 60, lanes: sixLanes(),
  });
  assert.equal(short.queryApplied, false);
  assert.equal(short.queryIgnoredReason, "too_short");
});

test("E5: exactly 120 matches not truncated; 150 is, with §6.3 count line", () => {
  const at = buildSearchBounds({
    artistQuery: "th", searchedCount: 300, matchCount: 120,
    venueOnlyMatchCount: 0, lanes: sixLanes(),
  });
  assert.equal(at.searchTruncated, false);
  assert.equal(searchCountLine(at, { query: "th", city: "Phoenix" }), null);
  const over = buildSearchBounds({
    artistQuery: "th", searchedCount: 300, matchCount: 150,
    venueOnlyMatchCount: 0, lanes: sixLanes(),
  });
  assert.equal(over.searchTruncated, true);
  assert.equal(
    searchCountLine(over, { query: "th", city: "Phoenix" }),
    "Showing the first 120 of 150 matches near Phoenix.");
});

test("§6.3 venue-only count line; E6 coverage note names proven bounds only", () => {
  const venueOnly = buildSearchBounds({
    artistQuery: "crescent", searchedCount: 90, matchCount: 4,
    venueOnlyMatchCount: 4, lanes: sixLanes(),
  });
  assert.equal(
    searchCountLine(venueOnly, { query: "crescent", city: "Phoenix" }),
    "Matches at venues named like “crescent”");
  assert.equal(searchCoverageNote(venueOnly), null);
  const bounded = buildSearchBounds({
    artistQuery: "hall", searchedCount: 500, matchCount: 2,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({
      Songkick: { laneBounds: lane({
        poolTruncated: true, poolThroughDate: "2027-01-15" }) },
      Dice: { laneBounds: lane({
        diceTruncated: true, diceHorizon: "2027-02-26", dicePagesFetched: 2 }) },
    }),
  });
  assert.equal(
    searchCoverageNote(bounded),
    "Search covers listings through 2027-01-15; some later listings " +
    "aren't included yet. Dice listings run through 2027-02-26.");
  // Unknown bounds add no claim; browse adds none either.
  assert.equal(searchCoverageNote(normalizeSearchBounds(null,
    { artistQuery: "hall" })), null);
  assert.equal(searchCoverageNote(buildSearchBounds({
    artistQuery: "", searchedCount: 5, lanes: sixLanes(),
  })), null);
});

test("§6.2 qualifier priority a>b>c>d, at most two sentences", () => {
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 500, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({
      Songkick: { laneBounds: lane({
        poolTruncated: true, poolThroughDate: "2027-01-15" }) },
      Dice: { laneBounds: lane({
        diceTruncated: true, diceHorizon: "2027-02-26", dicePagesFetched: 2 }) },
    }),
  });
  const all = emptySearchCopy(b, {
    query: "Hall", city: "Phoenix", windowLabel: "the next 7 days",
    sourcesFailed: ["StubHub"],
  });
  assert.match(all, /^We searched the next 7 days near Phoenix\. Shows further out aren't in this view\. StubHub didn't respond/);
  assert.doesNotMatch(all, /Dice listings/); // capped at two
  const cd = emptySearchCopy(b, { query: "Hall", city: "Phoenix" });
  assert.match(cd, /some later listings aren't included yet\. Dice listings we fetched run through 2027-02-26\./);
  const dOnly = emptySearchCopy(
    { ...b, poolTruncated: false },
    { query: "Hall", city: "Phoenix" });
  assert.equal(dOnly, "Dice listings we fetched run through 2027-02-26.");
  const dNoHorizon = emptySearchCopy(
    { ...b, poolTruncated: false, diceHorizon: null },
    { query: "Hall", city: "Phoenix" });
  assert.equal(dNoHorizon,
    "Some Dice listings beyond the first page aren't included yet.");
});

// --- §5.2 Dice aggregation -------------------------------------------
test("D1-D4: Dice cursor aggregation (more/complete/unknown/failed/none)", () => {
  assert.deepEqual(aggregateDiceBounds([
    { cursor: "more", horizon: "2027-02-26", pagesFetched: 1 },
    { cursor: "complete", horizon: "2026-12-20", pagesFetched: 1 },
  ]), { diceTruncated: true, diceHorizon: "2027-02-26", dicePagesFetched: 2 });
  assert.deepEqual(aggregateDiceBounds([
    { cursor: "complete", horizon: null, pagesFetched: 1 },
    { cursor: "complete", horizon: "2027-01-01", pagesFetched: 1 },
  ]), { diceTruncated: false, diceHorizon: "2027-01-01", dicePagesFetched: 2 });
  // Absent cursor field = unknown, never complete (D3):
  assert.equal(aggregateDiceBounds([
    { cursor: "unknown", horizon: "2027-01-01", pagesFetched: 1 },
  ]).diceTruncated, null);
  assert.equal(aggregateDiceBounds([
    { cursor: "unknown", horizon: null, pagesFetched: 1 },
    { cursor: "complete", horizon: null, pagesFetched: 1 },
  ]).diceTruncated, null);
  // Partial failure truncates (D7 shape at lane level):
  assert.equal(aggregateDiceBounds([
    { cursor: "failed", horizon: null, pagesFetched: 0 },
    { cursor: "complete", horizon: "2027-01-01", pagesFetched: 1 },
  ]).diceTruncated, true);
  // No Dice city (D4):
  assert.deepEqual(aggregateDiceBounds([]),
    { diceTruncated: false, diceHorizon: null, dicePagesFetched: 0 });
});

// --- adapter: Dice envelope bounds + pool bounds ----------------------
const NOW = Date.parse("2026-12-14T18:00:00Z");
const res = (status, text) => ({ status, ok: status === 200, text: async () => text, body: null });
const router = (routes) => async (url) => {
  for (const [needle, reply] of routes)
    if (String(url).includes(needle)) return reply;
  return res(404, "not mocked");
};
const diceCity = { id: "a".repeat(24), name: "Tempe", perm_name: "tempe",
  country_code: "US", location: { lat: 33.42, lng: -111.94 } };
const diceBoot = `<script id="__NEXT_DATA__">${JSON.stringify({
  props: { pageProps: {
    initialState: JSON.stringify({ browse: { cities: [diceCity] } }) } } })}</script>`;
const dicePage = (events, extra = {}) =>
  `<script id="__NEXT_DATA__">${JSON.stringify({
    props: { pageProps: { city: { id: diceCity.id }, events,
      initialState: JSON.stringify({ browse: { cities: [diceCity] } }),
      ...extra } } })}</script>`;
const diceRec = (id, date) => ({
  id, name: `Act ${id.slice(0, 4)}`, status: "on-sale",
  dates: { event_start_date: `${date}T21:00:00` },
  venues: [{ name: "Club", address: "1 Main St, Tempe, AZ 85281",
             city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }],
  price: { currency: "USD", amount: 2500 },
});
const PHX = { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 };

test("D1 adapter: gig nextCursor unfollowed => truncated + horizon in envelope", async () => {
  _resetStateForTest();
  const r = await getSourceEvents("dice", PHX, { now: NOW, fetchImpl: router([
    ["dice.fm/browse/austin", res(200, diceBoot)],
    ["/music/gig", res(200, dicePage(
      [diceRec("111111111111111111111111", "2027-02-26")],
      { nextCursor: "opaque-cursor-value" }))],
    ["/music/dj", res(200, dicePage([], { nextCursor: null }))],
  ]) });
  assert.equal(r.status, "ok");
  assert.equal(r.laneBounds.diceTruncated, true);
  assert.equal(r.laneBounds.diceHorizon, "2027-02-26");
  assert.equal(r.laneBounds.dicePagesFetched, 2);
  assert.equal(r.laneBounds.poolTruncated, false);
  // Cursor value never leaves the lane:
  assert.doesNotMatch(JSON.stringify(r), /opaque-cursor-value/);
});

test("D2/D3 adapter: null cursors complete; absent cursors unknown", async () => {
  _resetStateForTest();
  const complete = await getSourceEvents("dice", PHX, { now: NOW, fetchImpl: router([
    ["dice.fm/browse/austin", res(200, diceBoot)],
    ["/music/gig", res(200, dicePage([], { nextCursor: null }))],
    ["/music/dj", res(200, dicePage([], { nextCursor: null }))],
  ]) });
  assert.equal(complete.laneBounds.diceTruncated, false);
  assert.equal(complete.laneBounds.diceHorizon, null);
  _resetStateForTest();
  const absent = await getSourceEvents("dice", PHX, { now: NOW, fetchImpl: router([
    ["dice.fm/browse/austin", res(200, diceBoot)],
    ["/music/gig", res(200, dicePage([]))],
    ["/music/dj", res(200, dicePage([]))],
  ]) });
  assert.equal(absent.laneBounds.diceTruncated, null);
});

test("D4 adapter: no Dice city => false/null/0; D8 all-fail claims no bounds", async () => {
  _resetStateForTest();
  const none = await getSourceEvents("dice",
    { city: "Flagstaff", state: "AZ", lat: 35.2, lng: -111.65 },
    { now: NOW, fetchImpl: router([
      ["dice.fm/browse/austin", res(200, diceBoot)]]) });
  assert.equal(none.reason, "no_dice_city");
  assert.deepEqual(
    [none.laneBounds.diceTruncated, none.laneBounds.diceHorizon,
     none.laneBounds.dicePagesFetched],
    [false, null, 0]);
  _resetStateForTest();
  const down = await getSourceEvents("dice", PHX, { now: NOW, fetchImpl: router([
    ["dice.fm/browse/austin", res(200, diceBoot)],
    ["/music/gig", res(500, "err")],
    ["/music/dj", res(500, "err")],
  ]) });
  assert.equal(down.status, "down");
  assert.equal(down.laneBounds.diceTruncated, null);
  assert.equal(down.laneBounds.poolTruncated, null);
});

// --- shim: searchBounds end to end ------------------------------------
const shimEv = (over = {}) => ({
  id: "e1", name: "Hall Act", artist: "Hall Act", venue: "The Van Buren",
  city: "Phoenix", state: "AZ", date: "2026-12-20", time: "20:00",
  endDate: null, url: "https://example.com/t", source: "Songkick",
  artists: ["Hall Act"], lineupStatus: "headliner-only", lineupSources: [],
  lat: null, lng: null, image: null, isFestival: false,
  festivalBasis: "none", festivalSignals: [], lineupCount: 1,
  editionYear: null, vlogEligible: false, distanceMiles: null,
  price: null, priceSource: null, priceUrl: null, soldOut: false,
  priceFrom: true, ...over,
});
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});
const envelope = (label, events, laneBounds) => ({
  source: label, status: events.length ? "ok" : "empty", events,
  count: events.length, degraded: false, notes: [], radiusApplied: false,
  fetchedAt: "2026-12-14T18:00:00.000Z",
  query: { city: "Phoenix", state: "AZ", start: null, end: null, q: null },
  ...(laneBounds ? { laneBounds } : {}),
});
const LABELS = { songkick: "Songkick", ticketmaster: "Ticketmaster",
  eventbrite: "Eventbrite", stubhub: "StubHub", jambase: "JamBase",
  dice: "Dice" };
const shimApi = (bySlug) => createApi({
  fetchImpl: async (url) => {
    const slug = Object.keys(LABELS).find((s) => String(url).includes(`/source/${s}`));
    const spec = bySlug[slug] ?? { events: [], laneBounds: lane(
      slug === "dice" ? { diceTruncated: false, dicePagesFetched: 0 } : {}) };
    return jsonRes(envelope(LABELS[slug], spec.events, spec.laneBounds));
  },
});

test("shim: match/venue-only counts pre-cap, Dice + pool bounds aggregated", async () => {
  const matches = Array.from({ length: 130 }, (_, i) => shimEv({
    id: `m${i}`, artist: `Hall Act ${i}`, name: `Hall Act ${i}`,
    artists: [`Hall Act ${i}`],
    date: `2027-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`,
  }));
  const venueOnly = shimEv({
    id: "v1", artist: "Other", name: "Other", artists: ["Other"],
    venue: "Grand Hall", date: "2027-07-01",
  });
  const api = shimApi({
    songkick: { events: [...matches, venueOnly], laneBounds: lane({
      poolEligibleCount: 260, poolDroppedCount: 70, poolTruncated: true,
      poolThroughDate: null }) },
    dice: { events: [], laneBounds: lane({
      diceTruncated: true, diceHorizon: "2027-02-26", dicePagesFetched: 2 }) },
  });
  const r = await api.getEvents({
    city: "Phoenix", state: "AZ", artistQuery: "hall" });
  assert.equal(r.searchBounds.queryApplied, true);
  assert.equal(r.searchBounds.searchedCount, 131);
  assert.equal(r.searchBounds.matchCount, 131);
  assert.equal(r.searchBounds.venueOnlyMatchCount, 1);
  assert.equal(r.searchBounds.searchTruncated, true);
  assert.equal(r.events.length, 120); // reserve cap
  assert.equal(r.searchBounds.poolTruncated, true);
  assert.equal(r.searchBounds.diceTruncated, true);
  assert.equal(r.searchBounds.diceHorizon, "2027-02-26");
});

test("shim: legacy envelopes => unknown bounds; browse + too_short shapes", async () => {
  const legacy = shimApi({
    songkick: { events: [shimEv()], laneBounds: undefined },
    ticketmaster: { events: [], laneBounds: undefined },
    eventbrite: { events: [], laneBounds: undefined },
    stubhub: { events: [], laneBounds: undefined },
    jambase: { events: [], laneBounds: undefined },
    dice: { events: [], laneBounds: undefined },
  });
  const r = await legacy.getEvents({
    city: "Phoenix", state: "AZ", artistQuery: "hall" });
  assert.equal(r.searchBounds.poolTruncated, null);
  assert.equal(r.searchBounds.diceTruncated, null);
  assert.equal(r.searchBounds.matchCount, 1);
  const browse = await shimApi({}).getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(browse.searchBounds.queryApplied, false);
  assert.equal(browse.searchBounds.matchCount, null);
  assert.equal(browse.searchBounds.poolTruncated, false);
  const short = await shimApi({}).getEvents({
    city: "Phoenix", state: "AZ", artistQuery: "z" });
  assert.equal(short.searchBounds.queryIgnoredReason, "too_short");
});

// --- cache pairing + client wiring (static) ---------------------------
test("§2.3 cache: KEY_VERSION bumped; bounds ride the envelope body", () => {
  assert.equal(KEY_VERSION, 2);
  const adapters = readFileSync(
    new URL("./zz-source-adapters.js", import.meta.url), "utf8");
  assert.match(adapters, /laneBounds: extra\.laneBounds/);
  const route = readFileSync(
    new URL("../functions/api/source/[name].js", import.meta.url), "utf8");
  // Stale serve returns the stored body whole — bounds paired:
  assert.match(route, /respond\(gate\.record\.body/);
});

test("client wiring: qualifiers + §6.3 lines rendered from shared copy", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /emptySearchCopy\(searchBounds/);
  assert.match(app, /searchCountLine\(searchBounds/);
  assert.match(app, /searchCoverageNote\(searchBounds/);
  assert.match(app, /\{searchCount &&/);
  assert.match(app, /\{searchCoverage &&/);
  assert.doesNotMatch(app, /No upcoming shows for/);
});
