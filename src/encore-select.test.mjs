// Plain-node tests: node --test src/encore-select.test.mjs
// Reserve-visibility minimal slice (zz-reserve-visibility-1755.md §3):
// tier picks are NEW picks per tier (partition of returned), composition
// is the separate *Cards census, and every reserve tier carries
// eligibleNew/remaining/exit so starvation is derivable, never guessed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { selectWithCoverage, RESERVE_CAP, RESERVE_QUOTAS } from "./encore-select.js";
import { createApi } from "./encore-api-shim.js";

let n = 0;
const row = (over = {}) => ({
  id: `r${n++}`, city: "Phoenix", source: "Songkick", isFestival: false, ...over,
});
const rows = (count, over = {}) =>
  Array.from({ length: count }, () => row(typeof over === "function" ? over() : over));
const ids = (events) => events.map((e) => e.id);

function assertInvariants(pool, { events, coverage: c }) {
  assert.equal(c.scope, "payload");
  assert.equal(c.cap, 120);
  assert.deepEqual(c.quotas, { core: 80, festival: 20, suburb: 25, dice: 10 });
  assert.equal(c.poolSize, pool.length);
  assert.equal(c.returned, events.length);
  assert.equal(c.returned, Math.min(pool.length, RESERVE_CAP));
  // Partition: disjoint new picks, never a composition recount.
  assert.equal(
    c.core + c.festivalReserve + c.suburbReserve + c.diceReserve + c.fill,
    c.returned,
  );
  assert.ok(c.core <= RESERVE_QUOTAS.core);
  const tiers = [
    ["festival", c.festival, c.festivalReserve, c.festivalCards, c.festivalStarved],
    ["suburb", c.suburb, c.suburbReserve, c.suburbCards, c.suburbStarved],
    ["dice", c.dice, c.diceReserve, c.diceCards, c.diceStarved],
  ];
  for (const [name, t, flat, cards, flatStarved] of tiers) {
    const quota = RESERVE_QUOTAS[name];
    assert.equal(t.picks, flat, `${name} flat/nested picks`);
    assert.ok(t.picks <= Math.min(quota, t.eligibleNew), `${name} picks bound`);
    assert.equal(t.remaining, t.eligibleNew - t.picks, `${name} remaining`);
    assert.equal(t.exit === "budget", t.picks === quota, `${name} budget iff quota`);
    if (t.exit === "exhausted") assert.equal(t.remaining, 0, `${name} exhausted`);
    // §3.4 as written ("remaining>0 => cap/no-progress") conflicts with
    // budget exits that leave eligible rows behind; the starvation
    // signature is picks<quota && remaining>0.
    if (t.picks < quota && t.remaining > 0)
      assert.ok(["cap", "no-progress"].includes(t.exit), `${name} exit`);
    if (name !== "suburb") assert.notEqual(t.exit, "no-progress");
    assert.equal(t.starved, t.picks < quota && t.remaining > 0, `${name} starved`);
    assert.equal(flatStarved, t.starved, `${name} flat starved`);
    assert.ok(cards >= t.picks, `${name} cards >= picks`);
  }
  // Returned is a duplicate-free subsequence of the pool (pool order).
  const poolIds = ids(pool);
  let at = 0;
  for (const id of ids(events)) {
    const found = poolIds.indexOf(id, at);
    assert.ok(found >= at, "subsequence");
    at = found + 1;
  }
  assert.equal(new Set(ids(events)).size, events.length);
}

test("empty and small pools: everything returned, tiers exhausted", () => {
  const empty = selectWithCoverage([], "Phoenix");
  assertInvariants([], empty);
  assert.equal(empty.coverage.core, 0);
  for (const t of [empty.coverage.festival, empty.coverage.suburb, empty.coverage.dice]) {
    assert.deepEqual(
      { picks: t.picks, eligibleNew: t.eligibleNew, remaining: t.remaining, exit: t.exit, starved: t.starved },
      { picks: 0, eligibleNew: 0, remaining: 0, exit: "exhausted", starved: false },
    );
  }
  const pool = [
    ...rows(3),
    row({ city: "Tempe" }),
    row({ isFestival: true, city: "Avondale" }),
    row({ source: "Dice" }),
  ];
  const out = selectWithCoverage(pool, "Phoenix");
  assertInvariants(pool, out);
  assert.equal(out.coverage.returned, 6);
  assert.equal(out.coverage.core, 6); // core takes all; reserves add nothing new
  assert.equal(out.coverage.suburbReserve, 0);
  assert.equal(out.coverage.suburbCards, 2); // composition still sees them
  assert.equal(out.coverage.festivalCards, 1);
  assert.equal(out.coverage.diceCards, 1);
  assert.equal(out.coverage.suburb.buckets, 2);
  assert.equal(out.coverage.suburb.bucketsPicked, 0);
  assert.equal(out.coverage.suburb.bucketsInPayload, 2);
});

test("anti-composition: core-heavy suburb pool reports suburbReserve 0, suburbCards 80", () => {
  const pool = [...rows(80, { city: "Tempe" }), ...rows(60)];
  const out = selectWithCoverage(pool, "Phoenix");
  assertInvariants(pool, out);
  assert.equal(out.coverage.core, 80);
  assert.equal(out.coverage.suburbReserve, 0);
  assert.equal(out.coverage.suburbCards, 80);
  assert.equal(out.coverage.suburb.eligibleNew, 0); // already covered by core
  assert.equal(out.coverage.suburb.exit, "exhausted");
  assert.equal(out.coverage.suburbStarved, false);
  assert.equal(out.coverage.fill, 40);
});

test("festival+suburb-dense pool starves Dice at the cap, visibly", () => {
  // 80 core + 20 festival + 20/25 suburb = 120: Dice tier runs at a
  // full cap and adds nothing despite 15 eligible rows.
  const pool = [
    ...rows(80),
    ...rows(20, { isFestival: true }),
    ...Array.from({ length: 25 }, (_, i) => row({ city: `Suburb ${i}` })),
    ...rows(15, { source: "Dice" }),
  ];
  const out = selectWithCoverage(pool, "Phoenix");
  assertInvariants(pool, out);
  assert.equal(out.coverage.festivalReserve, 20);
  assert.equal(out.coverage.festival.exit, "budget");
  assert.equal(out.coverage.diceReserve, 0);
  assert.deepEqual(
    (({ picks, eligibleNew, remaining, exit, starved }) =>
      ({ picks, eligibleNew, remaining, exit, starved }))(out.coverage.dice),
    { picks: 0, eligibleNew: 15, remaining: 15, exit: "cap", starved: true },
  );
  assert.equal(out.coverage.diceCards, 0);
  assert.equal(out.coverage.fill, 0);
});

test("suburb truncation at festival=20: 20/25 picks, exit cap, breadth counted", () => {
  const suburbs = Array.from({ length: 25 }, (_, i) => row({ city: `Suburb ${i}` }));
  const pool = [...rows(80), ...rows(20, { isFestival: true }), ...suburbs];
  const out = selectWithCoverage(pool, "Phoenix");
  assertInvariants(pool, out);
  assert.equal(out.coverage.suburbReserve, 20);
  assert.equal(out.coverage.suburb.eligibleNew, 25);
  assert.equal(out.coverage.suburb.remaining, 5);
  assert.equal(out.coverage.suburb.exit, "cap");
  assert.equal(out.coverage.suburbStarved, true);
  assert.equal(out.coverage.suburb.buckets, 25);
  assert.equal(out.coverage.suburb.bucketsPicked, 20);
  assert.equal(out.coverage.suburb.bucketsInPayload, 20);
});

test("suburb round-robin no-progress strands bucket tails despite free slots", () => {
  // Core picks every bucket's round-0 row; the cursor then finds no
  // progress at round 0 and breaks, stranding unpicked tails. Fill
  // rescues them chronologically — picks stay 0, exit names the trap.
  const core = [];
  for (let i = 0; i < 40; i++) core.push(row({ city: "Tempe" }), row({ city: "Mesa" }));
  const pool = [...core, ...rows(5, { city: "Tempe" }), ...rows(5, { city: "Mesa" }), ...rows(50)];
  const out = selectWithCoverage(pool, "Phoenix");
  assertInvariants(pool, out);
  assert.equal(out.coverage.suburbReserve, 0);
  assert.equal(out.coverage.suburb.eligibleNew, 10);
  assert.equal(out.coverage.suburb.remaining, 10);
  assert.equal(out.coverage.suburb.exit, "no-progress");
  assert.equal(out.coverage.suburbStarved, true);
  assert.equal(out.coverage.suburb.bucketsInPayload, 2); // fill + core cover both cities
  assert.equal(out.coverage.returned, 120);
});

test("budget exits: suburb and Dice stop at quota, not starved", () => {
  const suburbPool = [
    ...rows(80),
    ...Array.from({ length: 30 }, (_, i) => row({ city: `Town ${i}` })),
  ];
  const s = selectWithCoverage(suburbPool, "Phoenix");
  assertInvariants(suburbPool, s);
  assert.equal(s.coverage.suburbReserve, 25);
  assert.equal(s.coverage.suburb.remaining, 5);
  assert.equal(s.coverage.suburb.exit, "budget");
  assert.equal(s.coverage.suburbStarved, false);
  assert.equal(s.coverage.suburb.bucketsPicked, 25);

  const dicePool = [...rows(80), ...rows(15, { source: "Dice" }), ...rows(30)];
  const d = selectWithCoverage(dicePool, "Phoenix");
  assertInvariants(dicePool, d);
  assert.equal(d.coverage.diceReserve, 10);
  assert.equal(d.coverage.dice.remaining, 5);
  assert.equal(d.coverage.dice.exit, "budget");
  assert.equal(d.coverage.diceStarved, false);
  assert.equal(d.coverage.fill, 30);
});

test("scarcity and already-covered are not starvation", () => {
  // Scarcity: 5 Dice rows exist past core, tier takes all 5.
  const scarce = [...rows(80), ...rows(5, { source: "Dice" }), ...rows(5)];
  const a = selectWithCoverage(scarce, "Phoenix");
  assertInvariants(scarce, a);
  assert.equal(a.coverage.diceReserve, 5);
  assert.equal(a.coverage.dice.exit, "exhausted");
  assert.equal(a.coverage.diceStarved, false);

  // Already covered: Dice rows sit inside core; tier has nothing new.
  const covered = [...rows(10, { source: "Dice" }), ...rows(110)];
  const b = selectWithCoverage(covered, "Phoenix");
  assertInvariants(covered, b);
  assert.equal(b.coverage.diceReserve, 0);
  assert.equal(b.coverage.dice.eligibleNew, 0);
  assert.equal(b.coverage.dice.exit, "exhausted");
  assert.equal(b.coverage.diceCards, 10);
  assert.equal(b.coverage.diceStarved, false);
});

test("null-city rows are never suburb-eligible or a bucket", () => {
  const pool = [...rows(80), ...rows(10, { city: null }), ...rows(10, { city: "Tempe" })];
  const out = selectWithCoverage(pool, "Phoenix");
  assertInvariants(pool, out);
  assert.equal(out.coverage.suburb.eligibleNew, 10);
  assert.equal(out.coverage.suburb.buckets, 1);
  assert.equal(out.coverage.suburbCards, 10);
});

test("input pool and rows are not mutated; repeat calls agree", () => {
  const pool = Object.freeze([
    ...rows(90),
    ...rows(10, { city: "Tempe", isFestival: true }),
    ...rows(10, { source: "Dice" }),
  ].map((e) => Object.freeze(e)));
  const a = selectWithCoverage(pool, "Phoenix");
  const b = selectWithCoverage(pool, "Phoenix");
  assertInvariants(pool, a);
  assert.deepEqual(ids(a.events), ids(b.events));
  assert.deepEqual(a.coverage, b.coverage);
});

test("seeded fuzz: invariants hold across pool shapes", () => {
  let seed = 20261214;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const cities = ["Phoenix", "Tempe", "Mesa", "Avondale", "Glendale", null];
  const sources = ["Songkick", "Dice", "JamBase", "Ticketmaster"];
  for (let iter = 0; iter < 300; iter++) {
    const size = Math.floor(rand() * 301);
    const pool = Array.from({ length: size }, () =>
      row({
        city: cities[Math.floor(rand() * cities.length)],
        source: sources[Math.floor(rand() * sources.length)],
        isFestival: rand() < 0.2,
      }),
    );
    assertInvariants(pool, selectWithCoverage(pool, "Phoenix"));
  }
});

test("getEvents payload carries coverage and caps at 120, not 140", async () => {
  const ev = (i, over = {}) => ({
    id: `e${i}`, name: `Show ${i}`, artist: `Act ${i}`, venue: `Venue ${i}`,
    city: "Phoenix", state: "AZ", date: "2026-12-20", time: "20:00",
    endDate: null, url: "https://example.com/t", source: "Songkick",
    artists: [], lineupStatus: "headliner-only", lineupSources: [],
    lat: null, lng: null, image: null, isFestival: false,
    festivalBasis: "none", festivalSignals: [], lineupCount: null,
    editionYear: null, vlogEligible: false, distanceMiles: null,
    price: null, priceSource: null, priceUrl: null, soldOut: false,
    priceFrom: true, ...over,
  });
  const many = [
    ...Array.from({ length: 100 }, (_, i) => ev(i)),
    ...Array.from({ length: 30 }, (_, i) => ev(100 + i, { isFestival: true, city: "Avondale" })),
    ...Array.from({ length: 20 }, (_, i) => ev(200 + i, { source: "Dice" })),
  ];
  const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
  const api = createApi({
    fetchImpl: async (url) =>
      url.includes("/source/songkick")
        ? jsonRes({ events: many, notes: ["capped_200"], degraded: true })
        : jsonRes({ events: [] }),
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(r.events.length, 120);
  assert.ok(r.coverage, "coverage present");
  assert.equal(r.coverage.poolSize, 150);
  assert.equal(r.coverage.returned, 120);
  assert.equal(
    r.coverage.core + r.coverage.festivalReserve + r.coverage.suburbReserve +
      r.coverage.diceReserve + r.coverage.fill,
    120,
  );
  assert.equal(r.coverage.poolTruncated, true); // upstream capped_200 disclosed
  // Same fact in searchBounds (legacy note alias, no laneBounds in
  // this fixture): the two fields are one aggregate, not two derivations.
  assert.equal(r.searchBounds.poolTruncated, true);
});

// ---- Dice credited counts (zz-coverage-persource-spec §1/§3/§6) ----
test("credited Dice: eligibleCredited at tier start, diceCreditedCards beside diceCards", () => {
  // Festival+suburb-dense starvation, Dice rows tagged at admission:
  // credited eligibility equals winner eligibility, nothing survives.
  const starvedPool = [
    ...rows(80),
    ...rows(20, { isFestival: true }),
    ...Array.from({ length: 25 }, (_, i) => row({ city: `Suburb ${i}` })),
    ...rows(15, { source: "Dice", _srcs: ["dice"] }),
  ];
  const starved = selectWithCoverage(starvedPool, "Phoenix");
  assertInvariants(starvedPool, starved);
  assert.equal(starved.coverage.diceStarved, true);
  assert.equal(starved.coverage.dice.eligibleNew, 15);
  assert.equal(starved.coverage.dice.eligibleCredited, 15);
  assert.ok(starved.coverage.dice.eligibleCredited >=
    starved.coverage.dice.eligibleNew);
  assert.equal(starved.coverage.diceCards, 0);
  assert.equal(starved.coverage.diceCreditedCards, 0);

  // Merged-away Dice: winner is Songkick, credit includes Dice.
  // eligibleCredited counts it at tier start; the tier itself picks
  // nothing new (winner-source eligibility is 0, exhausted, not
  // starved) and the card survives credited but not as a Dice card.
  const mergedPool = [
    ...rows(80),
    row({ source: "Songkick", _srcs: ["songkick", "dice"] }),
  ];
  const merged = selectWithCoverage(mergedPool, "Phoenix");
  assertInvariants(mergedPool, merged);
  assert.equal(merged.coverage.dice.eligibleNew, 0);
  assert.equal(merged.coverage.dice.eligibleCredited, 1);
  assert.equal(merged.coverage.diceStarved, false);
  assert.equal(merged.coverage.diceCards, 0);
  assert.equal(merged.coverage.diceCreditedCards, 1);

  // Untagged rows earn no credit, even source:"Dice" (never inferred).
  const untagged = selectWithCoverage(
    [...rows(80), ...rows(5, { source: "Dice" })], "Phoenix");
  assert.equal(untagged.coverage.dice.eligibleNew, 5);
  assert.equal(untagged.coverage.dice.eligibleCredited, 0);
  assert.equal(untagged.coverage.diceCards, 5);
  assert.equal(untagged.coverage.diceCreditedCards, 0);
});
