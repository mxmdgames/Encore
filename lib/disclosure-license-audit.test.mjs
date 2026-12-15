// Disclosure-copy licensing audit (zz-disclosure-license-audit.md):
// every shim/lib disclosure, coverage, count and empty line pinned to
// its exact string + guard predicates. A line may render only when
// its license predicate is proven; unknown bounds never upgrade to a
// completeness claim, and no line names Dice/festival/absence beyond
// its spec (1645 §6, 1622 §5, bounds-1755 §6, reserve-ui-spec).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  sourceDisclosureLines, sourceStateCopy,
} from "../src/encore-api-shim.js";
import { reserveDisclosure } from "../src/encore-reserve-disclosure.js";
import {
  emptySearchCopy, searchCountLine, searchCoverageNote,
} from "./search-bounds.js";
import { emptyStateCopy, headerCount } from "../src/header-count.js";

const entry = (over = {}) => ({
  slug: "songkick", label: "Songkick", source: "Songkick",
  state: "partial", count: 3, reason: null, notes: [],
  poolTruncated: null, placeCity: "Phoenix", placeState: "AZ",
  ...over,
});

// --- sourceStateCopy: not-covered footnotes (1645 §6.1/§6.5) --------
test("not-covered lines: exact copy, label-bound, count guard", () => {
  const nc = (over) => sourceStateCopy(entry({ state: "not-covered", count: 0, ...over }));
  assert.equal(nc({ label: "Ticketmaster", reason: "slug_state_mismatch" }),
    "Ticketmaster listings for Phoenix, AZ aren't available here yet.");
  assert.equal(nc({ label: "Ticketmaster", reason: "slug_state_mismatch", placeState: null }),
    "Ticketmaster listings for Phoenix aren't available here yet.");
  assert.equal(nc({ reason: "no_metro" }),
    "Songkick doesn't have a metro area for Phoenix yet.");
  assert.equal(nc({ label: "Dice", reason: "no_dice_city" }),
    "Dice doesn't have a listings area near Phoenix yet.");
  // A scope reason on the wrong lane must not name another source.
  assert.equal(nc({ label: "StubHub", reason: "no_metro" }),
    "StubHub doesn't have a metro area for Phoenix yet.");
  assert.equal(nc({ label: "JamBase", reason: "no_dice_city" }),
    "JamBase doesn't have a listings area near Phoenix yet.");
  // state_required: grouped (null) only with no known state.
  assert.equal(nc({ label: "Eventbrite", reason: "state_required", placeState: null }), null);
  assert.equal(nc({ label: "Eventbrite", reason: "state_required" }),
    "Eventbrite listings for Phoenix, AZ aren't available here yet.");
  // Rendered rows beside an "aren't available" claim would be false.
  assert.equal(nc({ reason: "no_metro", count: 2 }), null);
  assert.equal(nc({ label: "Ticketmaster", reason: "slug_state_mismatch", count: 1 }), null);
  // Invalid state never renders; fallback city only when place absent.
  assert.equal(sourceStateCopy(
    entry({ state: "not-covered", count: 0, reason: "slug_state_mismatch",
      label: "Ticketmaster", placeCity: null, placeState: "Arizona" }), "Tucson"),
    "Ticketmaster listings for Tucson aren't available here yet.");
});

// --- sourceStateCopy: partial banner lines + precedence -------------
test("partial lines: exact copy and precedence order", () => {
  const p = (over) => sourceStateCopy(entry(over));
  assert.equal(p({ label: "Ticketmaster", notes: ["wrong_state_rows:OR:4"] }),
    "Some Ticketmaster listings near Phoenix are filed under another state and were left out — some nearby shows may be missing.");
  // Malformed/zero-count wrong-state notes prove no dropped rows.
  assert.equal(p({ label: "Ticketmaster", notes: ["wrong_state_rows:OR:0"] }),
    "Ticketmaster returned incomplete listings — some of its shows may be missing.");
  assert.equal(p({ label: "Ticketmaster", notes: ["wrong_state_rows:"] }),
    "Ticketmaster returned incomplete listings — some of its shows may be missing.");
  // Wrong-state with no survivors is not the mixed-survivors line.
  assert.equal(p({ label: "Ticketmaster", count: 0, notes: ["wrong_state_rows:OR:4"] }),
    "Ticketmaster returned incomplete listings — some of its shows may be missing.");
  assert.equal(p({ label: "Ticketmaster", count: 0, reason: "slug_state_mismatch" }),
    "Ticketmaster listings for Phoenix, AZ aren't available here yet, and part of its listings couldn't be checked — some shows may be missing.");
  // Impure slug with survivors: never "aren't available" beside rows.
  assert.equal(p({ label: "Ticketmaster", reason: "slug_state_mismatch" }),
    "Ticketmaster returned incomplete listings — some of its shows may be missing.");
  assert.equal(p({ label: "JamBase", notes: ["festival_lane_http_5xx"] }),
    "JamBase festival listings couldn't be loaded — some festivals may be missing.");
  assert.equal(p({ label: "JamBase", notes: ["browse_http_5xx"] }),
    "JamBase's main listings couldn't be loaded — some shows may be missing.");
  assert.equal(p({ label: "JamBase", notes: ["suburb_failed"] }),
    "Some nearby suburb listings on JamBase couldn't be loaded.");
  assert.equal(p({ notes: ["oversized_partial"] }),
    "Songkick returned more listings than we could read — some may be missing.");
  // Truncation keys on the resolved tri-state only, never the note.
  assert.equal(p({ poolTruncated: true }),
    "Songkick had more listings than we can show at once — narrow the date range to see later shows.");
  assert.equal(p({ notes: ["capped_200"], poolTruncated: false }),
    "Songkick returned incomplete listings — some of its shows may be missing.");
  assert.equal(p({ notes: ["capped_200"], poolTruncated: null }),
    "Songkick returned incomplete listings — some of its shows may be missing.");
  // Specific lanes outrank truncation (one line per source).
  assert.equal(p({ label: "JamBase", notes: ["suburb_failed"], poolTruncated: true }),
    "Some nearby suburb listings on JamBase couldn't be loaded.");
  assert.equal(p({}),
    "Songkick returned incomplete listings — some of its shows may be missing.");
  // ok/empty/down/timeout/unknown have no per-source copy here.
  for (const state of ["ok", "empty", "down", "timeout", "unknown"])
    assert.equal(sourceStateCopy(entry({ state, poolTruncated: true })), null);
  assert.equal(sourceStateCopy(null), null);
});

// --- sourceDisclosureLines: grouping, checked/searched --------------
test("disclosure lines: grouped banner, footnotes, checked, dedupe", () => {
  const d = sourceDisclosureLines([
    entry({ label: "Songkick", state: "down", count: null }),
    entry({ label: "Dice", state: "down", count: null }),
    entry({ label: "StubHub", state: "timeout", count: null }),
    entry({ label: "JamBase", state: "unknown", count: null }),
    entry({ label: "Ticketmaster", state: "empty", count: 0 }),
    entry({ label: "Eventbrite", state: "ok", count: 5 }),
  ], "Phoenix");
  assert.deepEqual(d.banner, [
    "Songkick and Dice didn't respond, so shows listed only there won't appear.",
    "StubHub took too long to respond, so shows listed only there won't appear.",
    "We couldn't check JamBase, so shows listed only there won't appear.",
  ]);
  assert.deepEqual(d.checked, ["Ticketmaster"]); // empty only
  assert.deepEqual(d.searched, ["Ticketmaster", "Eventbrite"]); // ok+empty
  assert.equal(d.hasBanner, true);
  // Unknown never says "didn't respond".
  assert.ok(!d.banner[2].includes("didn't respond"));
  // Pure not-covered stays a footnote even beside a banner; the
  // state_required group line names every affected source once.
  const d2 = sourceDisclosureLines([
    entry({ label: "JamBase", state: "down", count: null }),
    entry({ label: "Dice", state: "not-covered", count: 0, reason: "no_dice_city" }),
    entry({ label: "Eventbrite", state: "not-covered", count: 0,
      reason: "state_required", placeState: null }),
    entry({ label: "JamBase", state: "not-covered", count: 0,
      reason: "state_required", placeState: null }),
  ], "Phoenix");
  assert.deepEqual(d2.footnotes, [
    "Dice doesn't have a listings area near Phoenix yet.",
    "We couldn't check Eventbrite and JamBase without a state — add one to include them.",
  ]);
  // Stale duplicate entries never double-disclose a line or a name.
  const dup = entry({ label: "JamBase", notes: ["suburb_failed"] });
  const d3 = sourceDisclosureLines([dup, { ...dup },
    entry({ label: "Dice", state: "empty", count: 0 }),
    entry({ label: "Dice", state: "empty", count: 0 })], "Phoenix");
  assert.deepEqual(d3.banner,
    ["Some nearby suburb listings on JamBase couldn't be loaded."]);
  assert.deepEqual(d3.checked, ["Dice"]);
  assert.deepEqual(sourceDisclosureLines(null),
    { banner: [], footnotes: [], checked: [], searched: [], hasBanner: false });
});

// --- reserve disclosure: count frame + suburb sentence --------------
const tier = (picks, eligibleNew, exit, extra = {}) => ({
  picks, eligibleNew, remaining: eligibleNew - picks, exit,
  starved: exit === "cap" || exit === "no-progress", ...extra,
});
const coverage = (over = {}) => ({
  scope: "payload", poolSize: 340, returned: 120, cap: 120,
  quotas: { core: 80, festival: 20, suburb: 25, dice: 10 },
  core: 80, festivalReserve: 10, suburbReserve: 20, diceReserve: 0,
  fill: 10,
  festival: tier(10, 10, "exhausted"),
  suburb: tier(20, 34, "cap", { buckets: 9, bucketsPicked: 6, bucketsInPayload: 6 }),
  dice: tier(0, 15, "cap"),
  festivalCards: 12, suburbCards: 30, diceCards: 0,
  festivalStarved: false, suburbStarved: true, diceStarved: true,
  poolTruncated: false, ...over,
});
const ropts = (over = {}) => ({
  city: "Chicago", effectiveQuery: "", displayedCount: 120,
  rawCount: 120, isPlaceholderData: false,
  boundsPoolTruncated: false, ...over,
});

test("reserve: exact denominator only when truncation proven false", () => {
  assert.equal(reserveDisclosure(coverage(), ropts()).countSegment,
    "120 of 340 shows near Chicago");
  assert.equal(reserveDisclosure(coverage({ poolTruncated: true }), ropts()).countSegment,
    "120 of at least 340 shows near Chicago");
  // Unknown upstream bounds: poolSize is a floor, never an exact total.
  const unknown = reserveDisclosure(coverage({ poolTruncated: null }), ropts());
  assert.equal(unknown.countSegment, "120 of at least 340 shows near Chicago");
  assert.equal(unknown.sentence, "Some nearby-city shows didn't fit this list.");
  // Missing/malformed poolTruncated still fails silent (G1).
  const missing = coverage(); delete missing.poolTruncated;
  assert.equal(reserveDisclosure(missing, ropts()), null);
  assert.equal(reserveDisclosure(coverage({ poolTruncated: "no" }), ropts()), null);
});

test("reserve: suburb sentence guards; Dice/festival always silent", () => {
  const d = reserveDisclosure(coverage(), ropts());
  assert.equal(d.sentence, "Some nearby-city shows didn't fit this list.");
  assert.ok(!`${d.countSegment} ${d.sentence}`.includes("Dice"));
  // All buckets present, budget exit, scarcity: no sentence.
  assert.equal(reserveDisclosure(coverage({
    suburb: tier(20, 50, "cap", { buckets: 5, bucketsPicked: 5, bucketsInPayload: 5 }),
  }), ropts()).sentence, null);
  // Client narrowing suppresses both statements even when it removed
  // no rows (counts equal): the sentence must not misattribute a
  // filter view to the list limit (spec §8.12).
  assert.equal(reserveDisclosure(coverage(), ropts({ clientNarrowing: true })), null);
  // Placeholder, count mismatch, sub-threshold query: silent.
  assert.equal(reserveDisclosure(coverage(), ropts({ isPlaceholderData: true })), null);
  assert.equal(reserveDisclosure(coverage(), ropts({ displayedCount: 119 })), null);
  assert.equal(reserveDisclosure(coverage(), ropts({ effectiveQuery: "x" })), null);
  const artist = reserveDisclosure(coverage(), ropts({ effectiveQuery: "Radiohead" }));
  assert.equal(artist.countSegment,
    "120 of 340 shows for \u201CRadiohead\u201D near Chicago");
  assert.equal(artist.sentence,
    "Some nearby-city shows for \u201CRadiohead\u201D didn't fit this list.");
});

// --- emptySearchCopy qualifiers a-e (bounds-1755 §6.2) --------------
const bounds = (over = {}) => ({
  queryApplied: true, queryIgnoredReason: null, poolSize: 500,
  poolEligibleCount: null, poolDroppedCount: null,
  poolTruncated: false, poolThroughDate: "2027-03-01",
  diceTruncated: false, diceHorizon: "2027-02-01", dicePagesFetched: 2,
  searchedCount: 500, matchCount: 0, venueOnlyMatchCount: 0,
  searchTruncated: false, resultLimit: 120, ...over,
});
const eopts = (over = {}) => ({ query: "Radiohead", city: "Phoenix", ...over });

test("empty qualifiers: priority, at most two, exact copy", () => {
  assert.equal(emptySearchCopy(bounds(), eopts({ windowLabel: "tonight" })),
    "We searched tonight near Phoenix. Shows further out aren't in this view.");
  assert.equal(emptySearchCopy(bounds(), eopts({
    windowLabel: "tonight", radiusMiles: 50 })),
    "We searched tonight within about 50 miles. Shows further out aren't in this view.");
  // No disclosed mileage => no invented mileage.
  assert.ok(!emptySearchCopy(bounds(), eopts({ windowLabel: "tonight", radiusMiles: null }))
    .includes("miles"));
  assert.equal(emptySearchCopy(bounds(), eopts({ sourcesFailed: ["Dice", "JamBase"] })),
    "Dice, JamBase didn't respond, so this search is partial — Radiohead may still be playing near Phoenix.");
  assert.equal(emptySearchCopy(bounds({ poolTruncated: true }), eopts()),
    "We searched 500 listings through 2027-03-01; some later listings aren't included yet.");
  assert.equal(emptySearchCopy(bounds({ poolTruncated: true, poolThroughDate: null }), eopts()),
    "We searched 500 listings; some later listings aren't included yet.");
  // Unknown searchedCount is never rendered as an invented 0.
  const noCount = bounds({ poolTruncated: true }); delete noCount.searchedCount;
  assert.equal(emptySearchCopy(noCount, eopts()),
    "Some later listings aren't included yet.");
  assert.equal(emptySearchCopy(bounds({ diceTruncated: true }), eopts()),
    "Dice listings we fetched run through 2027-02-01.");
  assert.equal(emptySearchCopy(bounds({ diceTruncated: true, diceHorizon: null }), eopts()),
    "Some Dice listings beyond the first page aren't included yet.");
  // Unknown bounds (null) claim neither truncation nor completeness.
  assert.equal(emptySearchCopy(bounds({ poolTruncated: null, diceTruncated: null }), eopts()),
    "We searched the listings we can see near Phoenix and didn't find Radiohead. They may not have announced a show here, or it may be listed under a slightly different name.");
  // At most two, in a>b>c>d priority.
  const all = emptySearchCopy(
    bounds({ poolTruncated: true, diceTruncated: true }),
    eopts({ windowLabel: "tonight", sourcesFailed: ["Dice"] }));
  assert.equal(all,
    "We searched tonight near Phoenix. Shows further out aren't in this view. " +
    "Dice didn't respond, so this search is partial — Radiohead may still be playing near Phoenix.");
});

// --- §6.3 count line + coverage note --------------------------------
test("search count/coverage: proven bounds only, consistent payload", () => {
  assert.equal(searchCountLine(
    bounds({ searchTruncated: true, matchCount: 150 }), eopts()),
    "Showing the first 120 of 150 matches near Phoenix.");
  // Inconsistent payloads never print an impossible frame.
  assert.equal(searchCountLine(
    bounds({ searchTruncated: true, matchCount: 50 }), eopts()), null);
  assert.equal(searchCountLine(
    bounds({ searchTruncated: true, matchCount: 150, resultLimit: 10 }), eopts()), null);
  assert.equal(searchCountLine(bounds({ matchCount: 120 }), eopts()), null);
  assert.equal(searchCountLine(
    bounds({ matchCount: 3, venueOnlyMatchCount: 3 }), eopts()),
    "Matches at venues named like \u201CRadiohead\u201D");
  assert.equal(searchCountLine(
    bounds({ queryApplied: false, searchTruncated: true, matchCount: 150 }), eopts()), null);
  assert.equal(searchCoverageNote(bounds({ poolTruncated: true })),
    "Search covers listings through 2027-03-01; some later listings aren't included yet.");
  assert.equal(searchCoverageNote(
    bounds({ poolTruncated: true, poolThroughDate: null, diceTruncated: true })),
    "Some later listings aren't included in search yet. Dice listings run through 2027-02-01.");
  assert.equal(searchCoverageNote(
    bounds({ diceTruncated: true, diceHorizon: null })),
    "Some Dice listings beyond the first page aren't included yet.");
  // Unknown/false bounds add no claim in either direction.
  assert.equal(searchCoverageNote(bounds({ poolTruncated: null, diceTruncated: null })), null);
  assert.equal(searchCoverageNote(bounds()), null);
  assert.equal(searchCoverageNote(bounds({ queryApplied: false, poolTruncated: true })), null);
});

// --- header count / empty state (concurrent slice, same licenses) ---
test("header/empty: unknown is couldn't-check, never didn't-respond", () => {
  const h = headerCount({
    n: 42, raw: 42, city: "Phoenix", sourcesUsed: ["Songkick"],
    sourcesFailed: [], sourcesUnknown: ["JamBase"], sourcesDegraded: [],
    sourcesEmpty: [], sourcesSearched: ["Songkick"],
  });
  assert.ok(h.floorClause.includes("We couldn't check JamBase"));
  assert.ok(!h.floorClause.includes("Couldn't reach JamBase"));
  const e = emptyStateCopy({
    raw: 0, city: "Phoenix", filtersActive: true, queryApplied: true,
    artistQuery: "Radiohead", sourcesFailed: [],
    sourcesUnknown: ["JamBase"], sourcesDegraded: [],
  });
  // Tier-1 headline only: the §6.4 forbidden absence string never renders.
  assert.equal(e.headline,
    "No matches for \u201CRadiohead\u201D near Phoenix yet in the listings we could reach — We couldn't check JamBase, so this may be incomplete.");
  assert.ok(!e.headline.includes("No upcoming shows"));
  const down = emptyStateCopy({
    raw: 0, city: "Phoenix", filtersActive: true, queryApplied: true,
    artistQuery: "Radiohead", sourcesFailed: ["JamBase"],
    sourcesUnknown: [], sourcesDegraded: [],
  });
  assert.equal(down.headline,
    "No matches for \u201CRadiohead\u201D near Phoenix yet in the listings we could reach — JamBase didn't respond, so this may be incomplete.");
});

// --- App wiring: qualifier b delegated, no double disclosure --------
test("App wiring: qualifier b not passed; reserve narrowing passed", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const emptyCall = app.slice(app.indexOf("emptySearchCopy(searchBounds"),
    app.indexOf("emptySearchCopy(searchBounds") + 400);
  assert.ok(!emptyCall.includes("sourcesFailed"),
    "qualifier b would double-disclose beside the banner");
  assert.ok(app.includes("clientNarrowing: clientNarrowingActive"));
  // SF-02: provisional count already names the down/timeout sources,
  // so the banner title falls back instead of restating partialBanner.
  assert.equal(app.split(
    '{provisionalCount ? "Some shows may be missing" : ' +
    '(partialBanner ?? "Some shows may be missing")}').length - 1, 1);
  assert.ok(!app.includes('{partialBanner ?? "Some shows may be missing"}'));
  // Forbidden absence copy never renders (bounds-1755 §6.4).
  assert.ok(!app.includes("No upcoming shows for"));
});

// --- G7 skew: coverage vs searchBounds, weakest claim wins ---------
test("G7 skew: exact denominator requires both witnesses false",
  { todo: "G7 cross-check pending parent pick" }, () => {
  const artist = { effectiveQuery: "Radiohead" };
  const note = (v) => searchCoverageNote(bounds({
    poolTruncated: v, poolThroughDate: null }));
  const frame = (cov, wit) => reserveDisclosure(
    coverage({ poolTruncated: cov }),
    ropts({ ...artist, boundsPoolTruncated: wit }));

  // Both proven false: the only exact cell; note silent.
  const exact = frame(false, false);
  assert.equal(exact.countSegment,
    "120 of 340 shows for \u201CRadiohead\u201D near Chicago");
  assert.equal(exact.denominatorExact, true);
  assert.equal(note(false), null);

  // Forbidden pairing: coverage false + bounds true must weaken,
  // never exact beside the truncation note.
  const skew = frame(false, true);
  assert.equal(skew.countSegment,
    "120 of at least 340 shows for \u201CRadiohead\u201D near Chicago");
  assert.equal(skew.denominatorExact, false);
  assert.equal(note(true),
    "Some later listings aren't included in search yet.");
  assert.ok(!skew.countSegment.includes("of 340"));

  // Either witness true/null/malformed/omitted weakens; sentence
  // (suburb) is untouched by denominator wording.
  for (const [cov, wit] of [
    [false, null], [false, "yes"], [false, undefined],
    [true, false], [true, true], [null, false], [null, true],
  ]) {
    const d = frame(cov, wit);
    assert.equal(d.countSegment,
      "120 of at least 340 shows for \u201CRadiohead\u201D near Chicago",
      `${cov}/${wit}`);
    assert.equal(d.denominatorExact, false, `${cov}/${wit}`);
    assert.equal(d.sentence,
      "Some nearby-city shows for \u201CRadiohead\u201D didn't fit this list.");
  }

  // Malformed/missing coverage field + proven bounds-true: weakened
  // frame, not silence. Without proven truncation, G1 silence stays.
  for (const bad of ["no", 0, undefined]) {
    const cov = coverage(); cov.poolTruncated = bad;
    if (bad === undefined) delete cov.poolTruncated;
    const rescued = reserveDisclosure(cov,
      ropts({ ...artist, boundsPoolTruncated: true }));
    assert.equal(rescued.countSegment,
      "120 of at least 340 shows for \u201CRadiohead\u201D near Chicago");
    assert.equal(rescued.denominatorExact, false);
    for (const wit of [false, null, "yes", undefined])
      assert.equal(reserveDisclosure(cov,
        ropts({ ...artist, boundsPoolTruncated: wit })), null);
  }

  // Rescue is field-only: broken counts/scope stay silent even with
  // bounds true; no selection cut never mints a frame under skew.
  assert.equal(reserveDisclosure(coverage({ poolSize: 340.5 }),
    ropts({ boundsPoolTruncated: true })), null);
  assert.equal(reserveDisclosure(
    coverage({ scope: "pool", poolTruncated: "no" }),
    ropts({ boundsPoolTruncated: true })), null);
  assert.equal(reserveDisclosure(
    coverage({ poolSize: 120, poolTruncated: false }),
    ropts({ boundsPoolTruncated: true })), null);

  // App wiring: witness passed from normalized searchBounds, once.
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.equal(app.split("boundsPoolTruncated: searchBounds.poolTruncated")
    .length - 1, 1);
});
