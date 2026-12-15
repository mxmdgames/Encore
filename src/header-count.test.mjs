// Header count honesty (zz-header-count-honesty-1730.md): exact strings
// and predicates. node --test src/header-count.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { headerCount, emptyStateCopy, viaSourcesFromEvents } from "./header-count.js";

const base = { city: "Phoenix", sourcesUsed: ["Songkick", "Dice"],
  sourcesFailed: [], sourcesDegraded: [], sourcesEmpty: [],
  sourcesSearched: ["Songkick", "Ticketmaster", "Dice"] };

test("unfiltered under cap: plain count, searched-vs-via line", () => {
  const h = headerCount({ ...base, n: 42, raw: 42 });
  assert.equal(h.segment, "42 shows near Phoenix");
  assert.equal(h.sourcesLine,
    " · Searched 3 sources; listings shown via Songkick, Dice");
  assert.equal(h.floorClause, "");
  assert.equal(h.filtered, false);
});

test("filtered: '{n} of {raw} match', artist suffix, reserve cannot mask cut", () => {
  const h = headerCount({ ...base, n: 12, raw: 120, clientNarrowing: true,
    reserveSegment: "120 of 340 shows near Phoenix" });
  assert.equal(h.segment, "12 of 120 shows near Phoenix match your filters");
  assert.equal(h.filtered, true);
  const a = headerCount({ ...base, n: 3, raw: 40, queryApplied: true,
    artistQuery: "Radiohead" });
  assert.equal(a.segment,
    '3 of 40 shows near Phoenix match your filters for "Radiohead"');
  // Query with no client cut keeps the proven reserve denominator.
  const r = headerCount({ ...base, n: 120, raw: 120, queryApplied: true,
    artistQuery: "Radiohead",
    reserveSegment: "120 of 340 shows for “Radiohead” near Phoenix" });
  assert.equal(r.segment, "120 of 340 shows for “Radiohead” near Phoenix");
  assert.equal(r.filtered, false);
});

test("at cap proven: First {n}; filtered+at-cap keeps both facts", () => {
  assert.equal(headerCount({ ...base, n: 120, raw: 120, atCap: true }).segment,
    "First 120 shows near Phoenix — more listings exist beyond these");
  assert.equal(headerCount({ ...base, n: 12, raw: 120, atCap: true,
    clientNarrowing: true }).segment,
    "12 of 120 shows near Phoenix match your filters — more listings exist beyond these");
  // Not at cap -> no First claim (exactly-cap-many is caller's predicate).
  assert.equal(headerCount({ ...base, n: 120, raw: 120 }).segment,
    "120 shows near Phoenix");
});

test("degraded: floor-not-total; partly-responded never 'couldn't reach'", () => {
  const h = headerCount({ ...base, n: 42, raw: 42, sourcesFailed: ["JamBase"] });
  assert.equal(h.floorClause,
    " · Couldn't reach JamBase — this list may be incomplete, and 42 is a floor, not a total");
  const partialInput = { ...base, n: 42, raw: 42, sourcesDegraded: ["Dice"] };
  const p = headerCount(partialInput);
  assert.equal(p.floorClause,
    " · Dice only partly responded — this list may be incomplete, and 42 is a floor, not a total");
  assert.ok(!p.floorClause.includes("Couldn't reach"));
  // used∩partial is real: via kept alongside partly wording; a stale
  // empty claim for that lane loses, a genuine empty lane still names.
  assert.equal(p.sourcesLine,
    " · Searched 3 sources; listings shown via Songkick, Dice");
  assert.equal(p.throughEligible, false);
  const pe = headerCount({ ...partialInput,
    sourcesEmpty: ["Dice", "Ticketmaster"] });
  assert.equal(pe.sourcesLine,
    " · Searched 3 sources; listings shown via Songkick, Dice; no listings from Ticketmaster");
  // empty∩partial without shown rows: absence unproven, never named.
  const pu = headerCount({ ...partialInput, sourcesUsed: ["Songkick"],
    sourcesEmpty: ["Dice"] });
  assert.equal(pu.sourcesLine,
    " · Searched 3 sources; listings shown via Songkick");
});

test("source in both used+failed: partly clause, removed from via", () => {
  const h = headerCount({ ...base, n: 9, raw: 9,
    sourcesUsed: ["Songkick", "JamBase"], sourcesFailed: ["JamBase"] });
  assert.equal(h.floorClause,
    " · JamBase only partly responded — this list may be incomplete, and 9 is a floor, not a total");
  assert.equal(h.sourcesLine,
    " · Searched 3 sources; listings shown via Songkick");
  assert.ok(!h.sourcesLine.includes("JamBase"));
});

test("sourcesEmpty appended; unknown searched -> via-only fallback", () => {
  // Fixture obeys searched ⊇ via∪empty (0100 defect 3: the old fixture
  // named Eventbrite empty outside searched and passed undetected).
  const h = headerCount({ ...base, n: 5, raw: 5,
    sourcesEmpty: ["Ticketmaster", "Eventbrite"],
    sourcesSearched: ["Songkick", "Ticketmaster", "Dice", "Eventbrite"] });
  assert.equal(h.sourcesLine,
    " · Searched 4 sources; listings shown via Songkick, Dice; no listings from Ticketmaster, Eventbrite");
  const stale = headerCount({ n: 5, raw: 5, city: "Phoenix",
    sourcesUsed: ["Songkick"] });
  assert.equal(stale.sourcesLine, " · via Songkick");
  assert.equal(headerCount({ ...base, n: 1, raw: 1,
    sourcesUsed: ["Songkick"],
    sourcesSearched: ["Songkick"] }).sourcesLine,
    " · Searched 1 source; listings shown via Songkick");
});

test("via derives from post-filter rendered pool, not shim used list (0100 d1)", () => {
  // Price filter removed every Dice row: zero Dice cards in events.
  const events = Array.from({ length: 8 }, () => ({ source: "Songkick" }));
  assert.deepEqual(viaSourcesFromEvents(events, ["Songkick", "Dice"]),
    ["Songkick"]);
  const h = headerCount({ ...base, n: 8, raw: 10, clientNarrowing: true,
    sourcesUsed: viaSourcesFromEvents(events, ["Songkick", "Dice"]),
    sourcesEmpty: ["Eventbrite"],
    sourcesSearched: ["Songkick", "Dice", "Eventbrite"] });
  assert.equal(h.segment, "8 of 10 shows near Phoenix match your filters");
  assert.equal(h.sourcesLine,
    " · Searched 3 sources; listings shown via Songkick; no listings from Eventbrite");
  assert.ok(!h.sourcesLine.includes("Dice"));
  // Shim lane order preserved; rendered lane missing from hint appended;
  // JamBase Festivals folds into JamBase, kept alone; junk dropped.
  assert.deepEqual(
    viaSourcesFromEvents(
      [{ source: "Dice" }, { source: "Songkick" }, { source: "StubHub" },
       { source: " " }, {}, null],
      ["Songkick", "Dice"]),
    ["Songkick", "Dice", "StubHub"]);
  assert.deepEqual(
    viaSourcesFromEvents(
      [{ source: "JamBase Festivals" }, { source: "JamBase" }],
      ["JamBase", "JamBase Festivals"]),
    ["JamBase"]);
  assert.deepEqual(
    viaSourcesFromEvents([{ source: "JamBase Festivals" }], []),
    ["JamBase Festivals"]);
  assert.deepEqual(viaSourcesFromEvents(null, ["Dice"]), []);
});

test("defensive disjointness: stale/skewed input never contradicts (0100 d3)", () => {
  // The reproduced stale render: via Dice + no listings from Dice.
  const stale = headerCount({ ...base, n: 5, raw: 5,
    sourcesUsed: ["Dice"], sourcesEmpty: ["Dice"],
    sourcesSearched: ["Dice"] });
  assert.equal(stale.sourcesLine,
    " · Searched 1 source; listings shown via Dice");
  // used∩unknown: shown rows prove it was checked.
  const unk = headerCount({ ...base, n: 5, raw: 5,
    sourcesUsed: ["Songkick"], sourcesUnknown: ["Songkick"],
    sourcesSearched: ["Songkick"] });
  assert.equal(unk.floorClause, "");
  assert.equal(unk.sourcesLine,
    " · Searched 1 source; listings shown via Songkick");
  // empty∩failed + searched∩failed: failed wins both.
  const fail = headerCount({ ...base, n: 5, raw: 5,
    sourcesUsed: ["Songkick"], sourcesFailed: ["JamBase"],
    sourcesEmpty: ["JamBase"], sourcesSearched: ["Songkick", "JamBase"] });
  assert.equal(fail.sourcesLine,
    " · Searched 1 source; listings shown via Songkick");
  assert.equal(fail.floorClause,
    " · Couldn't reach JamBase — this list may be incomplete, and 5 is a floor, not a total");
  // searched repaired to cover via∪empty.
  const union = headerCount({ ...base, n: 5, raw: 5,
    sourcesEmpty: ["Eventbrite"], sourcesSearched: ["Songkick"] });
  assert.equal(union.sourcesLine,
    " · Searched 3 sources; listings shown via Songkick, Dice; no listings from Eventbrite");
});

test("throughEligible: proven horizon only (0100 d2)", () => {
  assert.equal(headerCount({ ...base, n: 42, raw: 42 }).throughEligible, true);
  // Cap/reserve frames: unshown pool can exceed max shown date.
  assert.equal(headerCount({ ...base, n: 120, raw: 120, atCap: true })
    .throughEligible, false);
  assert.equal(headerCount({ ...base, n: 120, raw: 120,
    reserveSegment: "120 of 340 shows near Phoenix" }).throughEligible, false);
  // Client cut, query scope (even no-cut), date-window scope.
  assert.equal(headerCount({ ...base, n: 12, raw: 120, clientNarrowing: true })
    .throughEligible, false);
  assert.equal(headerCount({ ...base, n: 40, raw: 40, queryApplied: true,
    artistQuery: "Radiohead" }).throughEligible, false);
  assert.equal(headerCount({ ...base, n: 42, raw: 42, dateScoped: true })
    .throughEligible, false);
  // Degraded lane could hold later listings.
  assert.equal(headerCount({ ...base, n: 42, raw: 42,
    sourcesFailed: ["JamBase"] }).throughEligible, false);
  assert.equal(headerCount({ ...base, n: 42, raw: 42,
    sourcesUnknown: ["JamBase"] }).throughEligible, false);
  // Not-covered lane (footnote-owned) revokes the horizon without
  // entering floor/sources lines (0114 F4).
  const nc = headerCount({ ...base, n: 42, raw: 42,
    sourcesNotCovered: ["Dice"] });
  assert.equal(nc.throughEligible, false);
  assert.equal(nc.floorClause, "");
  assert.ok(!nc.sourcesLine.includes("Dice doesn't"));
  // Absent/empty/malformed not-covered: horizon unchanged.
  assert.equal(headerCount({ ...base, n: 42, raw: 42,
    sourcesNotCovered: [] }).throughEligible, true);
  assert.equal(headerCount({ ...base, n: 42, raw: 42,
    sourcesNotCovered: [null, ""] }).throughEligible, true);
  // Stale used∩not-covered overlap: weakest claim wins.
  assert.equal(headerCount({ ...base, n: 42, raw: 42,
    sourcesNotCovered: ["Songkick"] }).throughEligible, false);
});

test("empty filtered+degraded: exact headline/sub, clear+retry (some-down never definitive)", () => {
  const e = emptyStateCopy({ raw: 87, city: "Phoenix", filtersActive: true,
    clientNarrowing: true, sourcesFailed: ["JamBase"] });
  assert.equal(e.headline,
    "No shows match those filters in the listings we could reach.");
  assert.equal(e.sub,
    "JamBase didn't respond, so matching shows may be missing. 87 shows near Phoenix are hidden by your filters.");
  assert.equal(e.clearLabel, "Clear filters");
  assert.equal(e.showRetry, true);
  // Partial-only: partly wording, hidden count still shown.
  const p = emptyStateCopy({ raw: 87, city: "Phoenix", filtersActive: true,
    sourcesDegraded: ["Dice"] });
  assert.equal(p.sub,
    "Dice only partly responded, so matching shows may be missing. 87 shows near Phoenix are hidden by your filters.");
  // Degraded with raw 0 (date filter): disclosure, no zero hidden claim.
  const z = emptyStateCopy({ raw: 0, city: "Phoenix", filtersActive: true,
    sourcesFailed: ["JamBase"] });
  assert.equal(z.headline,
    "No shows match those filters in the listings we could reach.");
  assert.equal(z.sub, "JamBase didn't respond, so matching shows may be missing.");
});

test("empty filtered healthy: hidden count, no return promise", () => {
  const e = emptyStateCopy({ raw: 87, city: "Phoenix", filtersActive: true,
    clientNarrowing: true });
  assert.equal(e.headline, "No shows match those filters.");
  assert.equal(e.sub, "87 shows near Phoenix are hidden by your filters.");
  assert.equal(e.showRetry, false);
});

test("empty artist degraded exact; healthy artist/unfiltered fall through", () => {
  const e = emptyStateCopy({ raw: 0, city: "Phoenix", filtersActive: true,
    queryApplied: true, artistQuery: "Radiohead", sourcesFailed: ["JamBase"] });
  assert.equal(e.headline,
    "No matches for \u201CRadiohead\u201D near Phoenix yet in the listings we could reach — JamBase didn't respond, so this may be incomplete.");
  assert.equal(e.showRetry, true);
  assert.equal(emptyStateCopy({ raw: 0, city: "Phoenix", filtersActive: true,
    queryApplied: true, artistQuery: "Radiohead" }), null);
  assert.equal(emptyStateCopy({ raw: 0, city: "Phoenix" }), null);
  // Query + client narrowing emptying matches blames filters, not artist.
  const f = emptyStateCopy({ raw: 4, city: "Phoenix", filtersActive: true,
    clientNarrowing: true, queryApplied: true, artistQuery: "Radiohead",
    sourcesFailed: ["Dice"] });
  assert.equal(f.headline,
    "No shows match those filters in the listings we could reach.");
  assert.ok(f.sub.includes("4 shows near Phoenix are hidden by your filters."));
});

test("App wiring acceptance greps (1730)", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.ok(!/partial results/i.test(app), "partial results must be 0");
  assert.ok(app.includes("sourcesEmpty"), "sourcesEmpty rendered");
  assert.ok(app.includes("raw: rawEvents.length"), "header refs rawEvents");
  assert.ok(app.includes("headerCount(") && app.includes("emptyStateCopy("));
  assert.ok(!app.includes("they'll come back"), "no return promise");
  // 0100: via from post-filter events; through-date on proven horizon
  // at both render sites, never the old !filtered gate.
  assert.ok(app.includes("viaSourcesFromEvents(\n    events,"),
    "via derives from rendered events");
  assert.ok(app.includes('dateScoped: datePreset !== "all"'));
  assert.equal(app.split("header.throughEligible").length - 1, 2);
  assert.ok(!app.includes("!header.filtered"), "old through gate gone");
});

test("shim emits sourcesSearched/sourcesEmpty (answered vs searched-empty)", async () => {
  const { createApi } = await import("./encore-api-shim.js");
  const ev = { id: "e1", name: "Show", artist: "The Band", venue: "V",
    city: "Phoenix", state: "AZ", date: "2026-12-20", source: "Songkick",
    artists: [], isFestival: false, price: null };
  const api = createApi({ fetchImpl: async (url) => {
    const body = url.includes("/source/songkick")
      ? { status: "ok", events: [ev], count: 1, degraded: false, notes: [], source: "Songkick" }
      : url.includes("/source/dice")
        ? { status: "empty", events: [], count: 0, degraded: false, notes: [], source: "Dice" }
        : { error: { code: "not_implemented" } };
    const status = body.error ? 501 : 200;
    return { ok: status === 200, status, json: async () => body };
  } });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.deepEqual(r.sourcesSearched, ["Songkick", "Dice"]);
  assert.deepEqual(r.sourcesEmpty, ["Dice"]);
  assert.equal(r.sourcesFailed.length, 4);
  // Producer invariants the consumer now also defends (0100 d3):
  // searched ⊇ used∪empty; empty disjoint from used/failed.
  for (const lane of [...r.sourcesUsed, ...r.sourcesEmpty])
    assert.ok(r.sourcesSearched.includes(lane), `searched covers ${lane}`);
  for (const lane of r.sourcesEmpty) {
    assert.ok(!r.sourcesUsed.includes(lane), `empty∩used ${lane}`);
    assert.ok(!r.sourcesFailed.includes(lane), `empty∩failed ${lane}`);
  }
});
