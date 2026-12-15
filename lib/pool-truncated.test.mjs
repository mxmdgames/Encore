// Plain-node tests: node --test lib/pool-truncated.test.mjs
// poolTruncated single-source (zz-pooltruncated-fix.md): the envelope
// laneBounds flag is authoritative, capped_200/reason:"capped" are its
// legacy aliases, and coverage.poolTruncated is the tri-state
// searchBounds.poolTruncated verbatim — the two fields cannot diverge,
// and unknown never collapses to proven-clean false.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSearchBounds, lanePoolTruncated } from "./search-bounds.js";
import {
  createApi, sourceDisclosureLines, sourceStateCopy,
} from "../src/encore-api-shim.js";

const bounds = (poolTruncated, over = {}) => ({
  poolEligibleCount: 250, poolDroppedCount: 50, poolTruncated,
  poolThroughDate: "2026-12-20", diceTruncated: null,
  diceHorizon: null, dicePagesFetched: null, ...over,
});

test("lanePoolTruncated: bounds authoritative, legacy aliases, disclosure wins", () => {
  // Future lane that truncates and sets only laneBounds (the audit gap).
  assert.equal(lanePoolTruncated({ laneBounds: bounds(true) }), true);
  // Legacy envelope: note/reason only, no laneBounds (old CDN/rollback).
  assert.equal(lanePoolTruncated({ notes: ["capped_200"] }), true);
  assert.equal(lanePoolTruncated({ reason: "capped" }), true);
  // Contradiction: a proven truncation is never talked down to false.
  assert.equal(
    lanePoolTruncated({ laneBounds: bounds(false), notes: ["capped_200"] }),
    true);
  assert.equal(
    lanePoolTruncated({ laneBounds: bounds(false), reason: "capped" }), true);
  // Clean / unknown stay distinct: false only when bounds prove it.
  assert.equal(lanePoolTruncated({ laneBounds: bounds(false) }), false);
  assert.equal(lanePoolTruncated({ laneBounds: bounds(null) }), null);
  assert.equal(lanePoolTruncated({}), null);
  assert.equal(lanePoolTruncated({ notes: ["oversized_partial"] }), null);
  assert.equal(lanePoolTruncated(null), null);
  assert.equal(lanePoolTruncated({ laneBounds: { poolTruncated: "yes" } }), null);
});

test("buildSearchBounds: legacy-alias and bounds-only lanes both prove truncation", () => {
  const legacy = buildSearchBounds({ lanes: [
    { label: "Songkick", answered: true, notes: ["capped_200"] },
  ] });
  assert.equal(legacy.poolTruncated, true);
  const boundsOnly = buildSearchBounds({ lanes: [
    { label: "Songkick", answered: true, laneBounds: bounds(true) },
  ] });
  assert.equal(boundsOnly.poolTruncated, true);
  assert.equal(boundsOnly.poolThroughDate, "2026-12-20");
  // A lane that never answered/contributed proves nothing, even if a
  // stray envelope body carries the flag (down/timeout lanes).
  const down = buildSearchBounds({ lanes: [
    { label: "Songkick", answered: false, laneBounds: bounds(true),
      notes: ["capped_200"], reason: "capped" },
  ] });
  assert.equal(down.poolTruncated, null);
  // Contributed-but-unclassified (malformed 2xx) still proves it, as
  // coverage did before unification; completeness stays unclaimed.
  const malformed = buildSearchBounds({ lanes: [
    { label: "Songkick", answered: false, contributed: true,
      laneBounds: bounds(true) },
  ] });
  assert.equal(malformed.poolTruncated, true);
  const clean = buildSearchBounds({ lanes: [
    { label: "Songkick", answered: true, laneBounds: bounds(false) },
  ] });
  assert.equal(clean.poolTruncated, false);
});

// --- shim integration: coverage and searchBounds agree ------------------
const ev = (over = {}) => ({
  id: "e1", name: "Show", artist: "Act", venue: "Venue", city: "Phoenix",
  state: "AZ", date: "2026-12-20", time: "20:00", endDate: null,
  url: "https://example.com/t", source: "Songkick", artists: [],
  lineupStatus: "headliner-only", lineupSources: [], lat: null, lng: null,
  image: null, isFestival: false, festivalBasis: "none",
  festivalSignals: [], lineupCount: null, editionYear: null,
  vlogEligible: false, distanceMiles: null, price: null,
  priceSource: null, priceUrl: null, soldOut: false, priceFrom: true,
  ...over,
});
const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
const emptyLane = (source) => ({
  source, status: "empty", events: [], count: 0, degraded: false,
  notes: [], laneBounds: bounds(false, {
    poolEligibleCount: 0, poolDroppedCount: 0, poolThroughDate: null }),
});
const LABELS = {
  songkick: "Songkick", ticketmaster: "Ticketmaster",
  eventbrite: "Eventbrite", stubhub: "StubHub", jambase: "JamBase",
  dice: "Dice",
};
async function getEventsWithSongkick(songkickBody) {
  const api = createApi({
    fetchImpl: async (url) => {
      const slug = Object.keys(LABELS).find((s) => url.includes(`/source/${s}`));
      return jsonRes(slug === "songkick"
        ? songkickBody : emptyLane(LABELS[slug]));
    },
  });
  return api.getEvents({ city: "Phoenix", state: "AZ" });
}
const okLane = (over = {}) => ({
  source: "Songkick", status: "ok", events: [ev()], count: 1,
  degraded: false, notes: [], laneBounds: bounds(false), ...over,
});

test("getEvents: laneBounds-only truncation reaches coverage AND searchBounds", async () => {
  const r = await getEventsWithSongkick(okLane({ laneBounds: bounds(true) }));
  assert.equal(r.searchBounds.poolTruncated, true);
  assert.equal(r.coverage.poolTruncated, true);
});

test("getEvents: legacy capped_200 note (no laneBounds) reaches both", async () => {
  const { laneBounds, ...legacy } = okLane({
    degraded: true, notes: ["capped_200"] });
  const r = await getEventsWithSongkick(legacy);
  assert.equal(r.searchBounds.poolTruncated, true);
  assert.equal(r.coverage.poolTruncated, true);
});

test("getEvents: contradictory bounds-false + capped note discloses in both", async () => {
  const r = await getEventsWithSongkick(okLane({
    degraded: true, notes: ["capped_200"], laneBounds: bounds(false) }));
  assert.equal(r.searchBounds.poolTruncated, true);
  assert.equal(r.coverage.poolTruncated, true);
});

test("getEvents: clean lanes prove false; unknown lanes claim neither", async () => {
  const clean = await getEventsWithSongkick(okLane());
  assert.equal(clean.searchBounds.poolTruncated, false);
  assert.equal(clean.coverage.poolTruncated, false);
  const { laneBounds, ...unknown } = okLane();
  const r = await getEventsWithSongkick(unknown);
  assert.equal(r.searchBounds.poolTruncated, null); // unknown, never false
  assert.equal(r.coverage.poolTruncated, null); // tri-state verbatim
});

test("getEvents: down lane's stray truncation flag counts for neither", async () => {
  const r = await getEventsWithSongkick({
    source: "Songkick", status: "down", events: [], count: 0,
    degraded: true, reason: "capped", notes: ["capped_200"],
    laneBounds: bounds(true),
  });
  assert.notEqual(r.searchBounds.poolTruncated, true);
  assert.equal(r.coverage.poolTruncated, r.searchBounds.poolTruncated);
});

// --- banner copy selection keys off the resolved value ------------------
// zz-pooltruncated-copy.md: sourceStateCopy must not key on the
// capped_200 note. The shim stamps each answered lane's resolved
// tri-state (lanePoolTruncated) on its sourceStates entry; copy reads
// that, so bounds-only, note-only, and reason-only lanes all select
// the same licensed truncation line, and stray flags on lanes that
// never answered select nothing.
const TRUNC_COPY =
  "Songkick had more listings than we can show at once — narrow the date range to see later shows.";
const songkickEntry = (r) => r.sourceStates.find((e) => e.label === "Songkick");
const bannerOf = (r) => sourceDisclosureLines(r.sourceStates, "Phoenix").banner;

test("copy: bounds-only truncation (no note) selects truncation copy", async () => {
  // Future lane: laneBounds is the only truncation signal. Degraded
  // omitted too — resolved truncation is material on its own, exactly
  // as the capped_200 note already was.
  const r = await getEventsWithSongkick(okLane({ laneBounds: bounds(true) }));
  assert.equal(songkickEntry(r).state, "partial");
  assert.equal(songkickEntry(r).poolTruncated, true);
  assert.equal(sourceStateCopy(songkickEntry(r), "Phoenix"), TRUNC_COPY);
  assert.ok(bannerOf(r).includes(TRUNC_COPY));
  assert.equal(r.searchBounds.poolTruncated, true);
  assert.equal(r.coverage.poolTruncated, true);
});

test("copy: note-only and reason-only legacy lanes select the same copy", async () => {
  const { laneBounds, ...noteOnly } = okLane({
    degraded: true, notes: ["capped_200"] });
  let r = await getEventsWithSongkick(noteOnly);
  assert.equal(songkickEntry(r).poolTruncated, true);
  assert.equal(sourceStateCopy(songkickEntry(r), "Phoenix"), TRUNC_COPY);
  const { laneBounds: _b, ...reasonOnly } = okLane({ reason: "capped" });
  r = await getEventsWithSongkick(reasonOnly);
  assert.equal(songkickEntry(r).state, "partial");
  assert.equal(songkickEntry(r).poolTruncated, true);
  assert.equal(sourceStateCopy(songkickEntry(r), "Phoenix"), TRUNC_COPY);
  // Contradiction (bounds false + capped note): disclosure wins in
  // copy exactly as in the aggregate.
  r = await getEventsWithSongkick(okLane({
    degraded: true, notes: ["capped_200"], laneBounds: bounds(false) }));
  assert.equal(songkickEntry(r).poolTruncated, true);
  assert.equal(sourceStateCopy(songkickEntry(r), "Phoenix"), TRUNC_COPY);
});

test("copy: clean bounds never select truncation copy", async () => {
  // Partial for another reason, bounds prove no cap: generic line.
  let r = await getEventsWithSongkick(okLane({
    degraded: true, notes: ["http_5xx"], laneBounds: bounds(false) }));
  assert.equal(songkickEntry(r).state, "partial");
  assert.equal(songkickEntry(r).poolTruncated, false);
  assert.equal(sourceStateCopy(songkickEntry(r), "Phoenix"),
    "Songkick returned incomplete listings — some of its shows may be missing.");
  assert.ok(!bannerOf(r).join(" ").includes("more listings than we can show"));
  // Clean ok lane: no copy at all.
  r = await getEventsWithSongkick(okLane());
  assert.equal(songkickEntry(r).state, "ok");
  assert.equal(songkickEntry(r).poolTruncated, false);
  assert.equal(sourceStateCopy(songkickEntry(r), "Phoenix"), null);
  assert.deepEqual(bannerOf(r), []);
});

test("copy: down/malformed-unknown stray flags make no truncation claim", async () => {
  // Down lane body carrying every truncation signal: down line only,
  // entry claims nothing (lane never answered).
  let r = await getEventsWithSongkick({
    source: "Songkick", status: "down", events: [], count: 0,
    degraded: true, reason: "capped", notes: ["capped_200"],
    laneBounds: bounds(true),
  });
  assert.equal(songkickEntry(r).state, "down");
  assert.equal(songkickEntry(r).poolTruncated, null);
  assert.deepEqual(bannerOf(r),
    ["Songkick didn't respond, so shows listed only there won't appear."]);
  // Malformed 2xx with no usable rows (ok + zero events): unknown
  // line only. Aggregate poolTruncated may still stand via the
  // contributed lane (prior slice), but the banner makes no
  // per-source truncation claim for a lane it couldn't check.
  r = await getEventsWithSongkick(okLane({
    events: [], count: 0, degraded: true, notes: ["capped_200"],
    laneBounds: bounds(true) }));
  assert.equal(songkickEntry(r).state, "unknown");
  assert.equal(songkickEntry(r).poolTruncated, null);
  assert.deepEqual(bannerOf(r),
    ["We couldn't check Songkick, so shows listed only there won't appear."]);
  // Malformed but usable rows merged (count mismatch): partial, and
  // its proven truncation is the same fact the aggregate reports.
  r = await getEventsWithSongkick(okLane({
    count: 7, degraded: true, laneBounds: bounds(true) }));
  assert.equal(songkickEntry(r).state, "partial");
  assert.equal(songkickEntry(r).poolTruncated, true);
  assert.equal(sourceStateCopy(songkickEntry(r), "Phoenix"), TRUNC_COPY);
});

test("copy: truncation keeps its precedence below suburb/festival lines", async () => {
  // Guards unchanged: a more specific partial cause still outranks
  // truncation, whichever signal proved the truncation.
  let r = await getEventsWithSongkick(okLane({
    degraded: true, notes: ["suburb_lane_failed"],
    laneBounds: bounds(true) }));
  assert.equal(songkickEntry(r).poolTruncated, true);
  assert.equal(sourceStateCopy(songkickEntry(r), "Phoenix"),
    "Some nearby suburb listings on Songkick couldn't be loaded.");
  r = await getEventsWithSongkick(okLane({
    degraded: true, notes: ["festival_lane_failed"],
    laneBounds: bounds(true) }));
  assert.equal(sourceStateCopy(songkickEntry(r), "Phoenix"),
    "Songkick festival listings couldn't be loaded — some festivals may be missing.");
});

test("copy: sourceStateCopy keys on the resolved field, not the note", () => {
  const partial = {
    label: "Songkick", source: "Songkick", state: "partial", count: 1,
    reason: null, placeCity: "Phoenix", placeState: "AZ",
  };
  assert.equal(
    sourceStateCopy({ ...partial, notes: [], poolTruncated: true }, "Phoenix"),
    TRUNC_COPY);
  // Stale entry shape (note but no resolved field) degrades to the
  // weaker generic partial line, never upgrades on the raw note.
  assert.equal(
    sourceStateCopy({ ...partial, notes: ["capped_200"] }, "Phoenix"),
    "Songkick returned incomplete listings — some of its shows may be missing.");
  assert.equal(
    sourceStateCopy(
      { ...partial, notes: ["capped_200"], poolTruncated: false }, "Phoenix"),
    "Songkick returned incomplete listings — some of its shows may be missing.");
});
