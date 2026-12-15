// Plain-node tests: node --test lib/search-bounds-synthetic.test.mjs
// Search-bounds slice-2 residual (zz-search-bounds-synthetic.md):
// synthetic route envelopes (kill-switch / global-budget) carry
// explicit all-null laneBounds. A lane that never ran must not claim
// complete (false/0) and must not invent a cap truncation (true);
// null = unknown (§2.1/D8) vetoes aggregate completeness and the
// untruncated through-date, while a proven truncation on a real lane
// still stands. Stale serves keep the recorded envelope's own bounds
// paired with its events.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  buildSearchBounds, emptySearchCopy, lanePoolTruncated,
  normalizeLaneBounds, searchCoverageNote, unknownLaneBounds,
} from "./search-bounds.js";
import { KEY_VERSION, canonicalizeSourceQuery }
  from "./source-canonical.js";
import {
  chargeGlobalFanout, recordAttempt, _resetRateLimitForTest,
} from "./rate-limit.js";
import { onRequestGet as sourceRoute }
  from "../functions/api/source/[name].js";
import { createApi, sourceDisclosureLines }
  from "../src/encore-api-shim.js";

const NOW = Date.parse("2026-12-14T18:00:00Z");
const ENV = { ENCORE_RATE_LIMIT_SECRET: "synthetic-test-secret" };
const ALL_NULL = {
  poolEligibleCount: null, poolDroppedCount: null, poolTruncated: null,
  poolThroughDate: null, diceTruncated: null, diceHorizon: null,
  dicePagesFetched: null,
};
beforeEach(() => _resetRateLimitForTest());

const call = (name, qs, env = ENV) => sourceRoute({
  request: new Request(`https://x/api/source/${name}?${qs}`),
  params: { name }, env, now: NOW,
});
const drainGlobal = () => {
  for (let i = 0; i < 30; i++)
    assert.equal(chargeGlobalFanout(NOW, "enforce").allowed, true);
  assert.equal(chargeGlobalFanout(NOW, "enforce").allowed, false);
};

test("unknownLaneBounds: fresh all-null, resolves unknown never false", () => {
  const a = unknownLaneBounds();
  assert.deepEqual(a, ALL_NULL);
  assert.notEqual(a, unknownLaneBounds()); // served by reference: no sharing
  assert.deepEqual(normalizeLaneBounds(a), ALL_NULL);
  assert.equal(lanePoolTruncated({ laneBounds: a }), null);
});

test("route kill-switch: down envelope, explicit all-null bounds, no-store", async () => {
  const r = await call("dice", "city=Phoenix&state=AZ&q=hall",
    { ...ENV, ENCORE_API_DEGRADED: "1" });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const body = await r.json();
  assert.equal(body.status, "down");
  assert.equal(body.reason, "api_degraded");
  assert.deepEqual(body.events, []);
  assert.equal(body.count, 0);
  // Dice fields null too: no first page ran, so no Dice truncation
  // mechanism (true) and no completeness (false/0) is claimed.
  assert.deepEqual(body.laneBounds, ALL_NULL);
});

test("route global-budget: empty-degraded envelope, all-null bounds, no-store", async () => {
  drainGlobal();
  for (const name of ["eventbrite", "dice"]) {
    const r = await call(name, "city=Phoenix&state=AZ&q=hall");
    assert.equal(r.status, 200, name);
    assert.equal(r.headers.get("cache-control"), "no-store", name);
    const body = await r.json();
    assert.equal(body.status, "empty", name);
    assert.equal(body.degraded, true, name);
    assert.equal(body.reason, "rate_limited", name);
    assert.deepEqual(body.notes, ["global_budget"], name);
    assert.deepEqual(body.events, [], name);
    assert.deepEqual(body.laneBounds, ALL_NULL, name);
    assert.ok(body.retryAfterSeconds >= 1, name);
  }
  // Synthetic bodies are no-store and never attempt-recorded, and
  // all-null is the existing v2 laneBounds vocabulary: cached-shape
  // semantics do not change, so KEY_VERSION stays 2.
  assert.equal(KEY_VERSION, 2);
});

test("route global-budget stale serve: recorded bounds stay paired with stale events", async () => {
  const laneBounds = {
    poolEligibleCount: 250, poolDroppedCount: 60, poolTruncated: true,
    poolThroughDate: "2027-01-15", diceTruncated: null,
    diceHorizon: null, dicePagesFetched: null,
  };
  const events = [{ id: "stale-1", artist: "Act", date: "2027-01-10" }];
  const { key } = canonicalizeSourceQuery("eventbrite",
    { city: "Phoenix", state: "AZ" });
  // Clean record 20m old: fresh window passed, no backoff, so the
  // gate fans out and the drained global budget serves stale.
  recordAttempt(key, {
    source: "Eventbrite", status: "ok", events, count: 1,
    degraded: false, notes: [], laneBounds,
    fetchedAt: new Date(NOW - 20 * 60_000).toISOString(),
    query: { city: "Phoenix", state: "AZ", start: null, end: null, q: null },
  }, NOW - 20 * 60_000);
  drainGlobal();
  const r = await call("eventbrite", "city=Phoenix&state=AZ");
  const body = await r.json();
  assert.equal(body.stale, true);
  assert.deepEqual(body.events, events);
  assert.deepEqual(body.laneBounds, laneBounds); // not overwritten unknown
});

// --- shim aggregation over mixed real + synthetic lanes --------------
const realLane = (over = {}) => ({
  poolEligibleCount: 10, poolDroppedCount: 0, poolTruncated: false,
  poolThroughDate: "2027-03-01", diceTruncated: null,
  diceHorizon: null, dicePagesFetched: null, ...over,
});
const LABELS = ["Songkick", "Ticketmaster", "Eventbrite", "StubHub",
  "JamBase", "Dice"];
const sixLanes = (over = {}) => LABELS.map((label) => ({
  label, answered: true,
  laneBounds: realLane(label === "Dice"
    ? { diceTruncated: false, diceHorizon: "2027-02-01", dicePagesFetched: 2 }
    : {}),
  ...(over[label] ?? {}),
}));
const capped = {
  laneBounds: realLane({
    poolEligibleCount: 260, poolDroppedCount: 70, poolTruncated: true,
    poolThroughDate: "2027-01-15" }),
  notes: ["capped_200"], reason: "capped",
};

test("aggregate: answered global-budget lane vetoes completeness AND through-date", () => {
  // The shim classifies empty+degraded as partial = answered, so the
  // all-null object is present among answering lanes; presence must
  // not read as knowledge (through-date leak regression).
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 50, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({ Eventbrite: { laneBounds: unknownLaneBounds() } }),
  });
  assert.equal(b.poolTruncated, null); // never false
  assert.equal(b.poolThroughDate, null); // no untruncated through claim
  assert.equal(b.poolEligibleCount, null);
  assert.equal(b.poolDroppedCount, null);
  assert.equal(b.diceTruncated, false); // real Dice lane still speaks
  assert.equal(searchCoverageNote(b), null);
  const copy = emptySearchCopy(b, { query: "Hall", city: "Phoenix" });
  assert.match(copy, /We searched the listings we can see near Phoenix/);
  assert.doesNotMatch(copy, /through|later listings|Dice/);
});

test("aggregate: synthetic Dice lane yields Dice nulls, no qualifier d", () => {
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 50, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({ Dice: { laneBounds: unknownLaneBounds() } }),
  });
  assert.equal(b.poolTruncated, null);
  assert.equal(b.poolThroughDate, null);
  assert.equal(b.diceTruncated, null);
  assert.equal(b.diceHorizon, null);
  assert.equal(b.dicePagesFetched, null);
  const copy = emptySearchCopy(b, { query: "Hall", city: "Phoenix" });
  assert.doesNotMatch(copy, /Dice/);
});

test("aggregate: kill-switch lane before a capped lane keeps cap boundary exact", () => {
  // Unanswered first lane must not shift the capped lane's
  // through-date onto a neighbour (lane-alignment regression).
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 190, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({
      Songkick: { answered: false, laneBounds: unknownLaneBounds() },
      Ticketmaster: capped,
    }),
  });
  assert.equal(b.poolTruncated, true); // proven truncation stands
  assert.equal(b.poolThroughDate, "2027-01-15");
  assert.equal(b.poolEligibleCount, null); // sums still vetoed
  const copy = emptySearchCopy(b, { query: "Hall", city: "Phoenix" });
  assert.match(copy,
    /We searched 190 listings through 2027-01-15; some later listings aren't included yet\./);
});

test("aggregate: global-budget lane beside a capped lane: qualifier c, sums null", () => {
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 190, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({
      Eventbrite: { laneBounds: unknownLaneBounds() },
      Songkick: capped,
    }),
  });
  assert.equal(b.poolTruncated, true);
  assert.equal(b.poolThroughDate, "2027-01-15");
  assert.equal(b.poolEligibleCount, null);
  assert.equal(b.poolDroppedCount, null);
});

test("aggregate: all lanes synthetic => every bound unknown, copy qualifier e", () => {
  const lanes = LABELS.map((label, i) => ({
    label, answered: i % 2 === 0, // kill (down) / budget (partial) mix
    laneBounds: unknownLaneBounds(),
  }));
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 0, matchCount: 0,
    venueOnlyMatchCount: 0, lanes,
  });
  for (const f of ["poolEligibleCount", "poolDroppedCount", "poolTruncated",
    "poolThroughDate", "diceTruncated", "diceHorizon", "dicePagesFetched"])
    assert.equal(b[f], null, f);
  assert.match(emptySearchCopy(b, { query: "Hall", city: "Phoenix" }),
    /listings we can see/);
});

test("emptySearchCopy priority unchanged: a > b > c > d > e, at most two", () => {
  const b = buildSearchBounds({
    artistQuery: "hall", searchedCount: 190, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({
      Songkick: capped,
      Dice: { laneBounds: realLane({
        diceTruncated: true, diceHorizon: "2027-02-01",
        dicePagesFetched: 2 }) },
    }),
  });
  const ab = emptySearchCopy(b, {
    query: "Hall", city: "Phoenix", windowLabel: "the next 30 days",
    sourcesFailed: ["StubHub"],
  });
  assert.match(ab, /^We searched the next 30 days near Phoenix\./);
  assert.match(ab, /StubHub didn't respond/);
  assert.doesNotMatch(ab, /later listings|Dice listings/); // c/d capped out
  const ac = emptySearchCopy(b, {
    query: "Hall", city: "Phoenix", windowLabel: "the next 30 days",
  });
  assert.match(ac, /some later listings aren't included yet\.$/);
  // Synthetic-unknown bounds + failed source: b alone, never e beside it.
  const unknown = buildSearchBounds({
    artistQuery: "hall", searchedCount: 0, matchCount: 0,
    venueOnlyMatchCount: 0,
    lanes: sixLanes({
      Songkick: { answered: false, laneBounds: unknownLaneBounds() } }),
  });
  const bOnly = emptySearchCopy(unknown, {
    query: "Hall", city: "Phoenix", sourcesFailed: ["Songkick"],
  });
  assert.match(bOnly, /^Songkick didn't respond/);
  assert.doesNotMatch(bOnly, /listings we can see/);
});

// --- shim end-to-end ---------------------------------------------------
const ev = (over = {}) => ({
  id: "e1", name: "Show", artist: "Act", venue: "Venue", city: "Phoenix",
  state: "AZ", date: "2027-01-10", time: "20:00", endDate: null,
  url: "https://example.com/t", source: "Ticketmaster", artists: [],
  lineupStatus: "headliner-only", lineupSources: [], lat: null, lng: null,
  image: null, isFestival: false, festivalBasis: "none",
  festivalSignals: [], lineupCount: null, editionYear: null,
  vlogEligible: false, distanceMiles: null, price: null,
  priceSource: null, priceUrl: null, soldOut: false, priceFrom: true,
  ...over,
});
const SLUGS = {
  songkick: "Songkick", ticketmaster: "Ticketmaster",
  eventbrite: "Eventbrite", stubhub: "StubHub", jambase: "JamBase",
  dice: "Dice",
};
const emptyReal = (label) => ({
  source: label, status: "empty", events: [], count: 0, degraded: false,
  notes: [], radiusApplied: false,
  laneBounds: realLane({
    poolEligibleCount: 0, poolThroughDate: null,
    ...(label === "Dice"
      ? { diceTruncated: false, dicePagesFetched: 0 } : {}) }),
});
const getEventsWith = (bySlug) => createApi({
  fetchImpl: async (url) => {
    const slug = Object.keys(SLUGS).find((s) => url.includes(`/source/${s}`));
    const body = bySlug[slug] ?? emptyReal(SLUGS[slug]);
    return { ok: true, status: 200, json: async () => body };
  },
}).getEvents({ city: "Phoenix", state: "AZ", artistQuery: "hall" });

test("shim: kill-switch Songkick + capped Ticketmaster, bounds stay honest", async () => {
  const r = await getEventsWith({
    songkick: {
      source: "Songkick", status: "down", events: [], count: 0,
      degraded: true, reason: "api_degraded", notes: [],
      laneBounds: unknownLaneBounds(), radiusApplied: false,
    },
    ticketmaster: {
      source: "Ticketmaster", status: "ok", events: [ev()], count: 1,
      degraded: true, reason: "capped", notes: ["capped_200"],
      laneBounds: capped.laneBounds, radiusApplied: false,
    },
  });
  assert.deepEqual(r.sourcesFailed, ["Songkick"]);
  assert.equal(r.searchBounds.poolTruncated, true);
  assert.equal(r.searchBounds.poolThroughDate, "2027-01-15");
  assert.equal(r.searchBounds.poolEligibleCount, null);
  assert.equal(r.coverage.poolTruncated, true);
});

test("shim: global-budget Dice is partial, bounds unknown, generic banner", async () => {
  const r = await getEventsWith({
    dice: {
      source: "Dice", status: "empty", events: [], count: 0,
      degraded: true, reason: "rate_limited", notes: ["global_budget"],
      laneBounds: unknownLaneBounds(), radiusApplied: false,
      retryAfterSeconds: 30,
    },
  });
  const dice = r.sourceStates.find((e) => e.label === "Dice");
  assert.equal(dice.state, "partial");
  assert.deepEqual(r.sourcesDegraded, ["Dice"]);
  assert.equal(r.searchBounds.poolTruncated, null); // never false
  assert.equal(r.searchBounds.poolThroughDate, null);
  assert.equal(r.searchBounds.poolEligibleCount, null);
  assert.equal(r.searchBounds.diceTruncated, null);
  assert.equal(r.searchBounds.dicePagesFetched, null);
  assert.equal(r.coverage.poolTruncated, null); // tri-state verbatim
  assert.deepEqual(sourceDisclosureLines(r.sourceStates, "Phoenix").banner,
    ["Dice returned incomplete listings — some of its shows may be missing."]);
  const copy = emptySearchCopy(r.searchBounds,
    { query: "Hall", city: "Phoenix" });
  assert.match(copy, /listings we can see/);
  assert.doesNotMatch(copy, /Dice|through/);
});
