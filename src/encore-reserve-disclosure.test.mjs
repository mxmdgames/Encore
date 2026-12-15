// Reserve-disclosure builder + announcer decision tests.
// Fixtures are zz-reserve-ui-spec.md §8 verbatim where the spec pins
// numbers; partition/census fields the spec leaves open are filled
// with invariant-consistent values.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  reserveDisclosure,
  nextReserveAnnouncement,
} from "./encore-reserve-disclosure.js";

const tier = (picks, eligibleNew, exit, extra = {}) => ({
  picks,
  eligibleNew,
  remaining: eligibleNew - picks,
  exit,
  starved: exit === "cap" || exit === "no-progress",
  ...extra,
});

// Fixture 1 base: suburb cap-starved, cities absent.
function coverage(over = {}) {
  return {
    scope: "payload",
    poolSize: 340,
    returned: 120,
    cap: 120,
    quotas: { core: 80, festival: 20, suburb: 25, dice: 10 },
    core: 80,
    festivalReserve: 10,
    suburbReserve: 20,
    diceReserve: 0,
    fill: 10,
    festival: tier(10, 10, "exhausted"),
    suburb: tier(20, 34, "cap", { buckets: 9, bucketsPicked: 6, bucketsInPayload: 6 }),
    dice: tier(0, 0, "exhausted"),
    festivalCards: 12,
    suburbCards: 30,
    diceCards: 0,
    festivalStarved: false,
    suburbStarved: true,
    diceStarved: false,
    poolTruncated: false,
    ...over,
  };
}
const opts = (over = {}) => ({
  city: "Chicago",
  effectiveQuery: "",
  displayedCount: 120,
  rawCount: 120,
  isPlaceholderData: false,
  boundsPoolTruncated: false,
  ...over,
});
const SENTENCE = "Some nearby-city shows didn't fit this list.";

test("§8.1 suburb cap-starved, cities absent", () => {
  const d = reserveDisclosure(coverage(), opts());
  assert.equal(d.countSegment, "120 of 340 shows near Chicago");
  assert.equal(d.denominatorExact, true);
  assert.equal(d.sentence, SENTENCE);
  assert.deepEqual(d.sentenceParts, { suburb: SENTENCE, dice: null });
  assert.equal(d.truncated, true);
  assert.equal(d.reserveNote, "suburb");
});

test("§8.2 suburb no-progress, cities absent: same sentence", () => {
  const d = reserveDisclosure(coverage({
    suburbReserve: 0,
    fill: 30,
    suburb: tier(0, 10, "no-progress", { buckets: 4, bucketsPicked: 0, bucketsInPayload: 1 }),
    suburbCards: 5,
  }), opts());
  assert.equal(d.sentence, SENTENCE);
});

test("§8.3 starved but every city present: count only", () => {
  const d = reserveDisclosure(coverage({
    suburb: tier(20, 50, "cap", { buckets: 5, bucketsPicked: 5, bucketsInPayload: 5 }),
  }), opts());
  assert.equal(d.countSegment, "120 of 340 shows near Chicago");
  assert.equal(d.sentence, null);
  assert.deepEqual(d.sentenceParts, { suburb: null, dice: null });
  assert.equal(d.reserveNote, null);
});

test("§8.4 budget exit, cities absent: count only", () => {
  const d = reserveDisclosure(coverage({
    festivalReserve: 0, suburbReserve: 25, fill: 15,
    festival: tier(0, 0, "exhausted"),
    suburb: tier(25, 65, "budget", { buckets: 12, bucketsPicked: 8, bucketsInPayload: 8 }),
    suburbStarved: false,
  }), opts());
  assert.equal(d.sentence, null);
  assert.ok(d.countSegment.startsWith("120 of 340"));
});

test("§8.5 already covered: no sentence, no presence credit", () => {
  const d = reserveDisclosure(coverage({
    poolSize: 200, festivalReserve: 0, suburbReserve: 0, fill: 40,
    festival: tier(0, 0, "exhausted"),
    suburb: tier(0, 0, "exhausted", { buckets: 7, bucketsPicked: 0, bucketsInPayload: 7 }),
    suburbCards: 80, suburbStarved: false,
  }), opts());
  assert.equal(d.sentence, null);
});

test("§8.6 scarcity, pool === returned: silent (plain count)", () => {
  const d = reserveDisclosure(coverage({
    poolSize: 74, returned: 74, core: 60, festivalReserve: 0,
    suburbReserve: 3, fill: 11,
    festival: tier(0, 0, "exhausted"),
    suburb: tier(3, 3, "exhausted", { buckets: 2, bucketsPicked: 2, bucketsInPayload: 2 }),
    suburbCards: 3, suburbStarved: false,
  }), opts({ displayedCount: 74, rawCount: 74 }));
  assert.equal(d, null);
});

// §8.7/§8.8 fixtures carry no credited counts (legacy payload shape):
// the §5 Dice gate cannot be proven, so Dice stays unnamed. Licensed
// fixtures with credited fields are pinned separately below.
test("§8.7 Dice starved, no credited fields: count only, Dice unnamed", () => {
  const d = reserveDisclosure(coverage({
    suburb: tier(20, 20, "exhausted", { buckets: 6, bucketsPicked: 6, bucketsInPayload: 6 }),
    dice: tier(0, 15, "cap"),
    suburbStarved: false, diceStarved: true, diceCards: 0,
  }), opts());
  assert.equal(d.sentence, null);
  assert.ok(!`${d.countSegment} ${d.sentence ?? ""}`.includes("Dice"));
});

test("§8.8 both starved: suburb sentence only, verbatim fixture 1", () => {
  const d = reserveDisclosure(coverage({
    dice: tier(0, 15, "cap"), diceStarved: true,
  }), opts());
  assert.equal(d.sentence, SENTENCE);
  assert.ok(!d.sentence.includes("Dice"));
});

// --- Dice §5 gate (zz-coverage-persource-spec.md §5) ---
const DICE_SENTENCE = "Some Dice club shows near Chicago didn't fit this list.";
const diceLicensed = (over = {}) => coverage({
  suburb: tier(20, 20, "exhausted", { buckets: 6, bucketsPicked: 6, bucketsInPayload: 6 }),
  dice: tier(0, 15, "cap", { eligibleCredited: 15 }),
  suburbStarved: false, diceStarved: true, diceCards: 0,
  diceCreditedCards: 0,
  perSource: { dice: { returned: 20, postFilter: 15, surviving: 0, status: "ok" } },
  ...over,
});

test("Dice §5 licensed (ok and partial lane): exact sentence", () => {
  for (const status of ["ok", "partial"]) {
    const d = reserveDisclosure(diceLicensed({
      perSource: { dice: { returned: 20, postFilter: 15, surviving: 0, status } },
    }), opts());
    assert.equal(d.sentence, DICE_SENTENCE);
    assert.deepEqual(d.sentenceParts, { suburb: null, dice: DICE_SENTENCE });
    assert.equal(d.reserveNote, "dice");
    assert.equal(d.countSegment, "120 of 340 shows near Chicago");
  }
});

test("Dice §5 + suburb both licensed: both sentences, no combined form", () => {
  const d = reserveDisclosure(diceLicensed({
    suburb: tier(20, 34, "cap", { buckets: 9, bucketsPicked: 6, bucketsInPayload: 6 }),
    suburbStarved: true,
  }), opts());
  assert.equal(d.sentence, `${SENTENCE} ${DICE_SENTENCE}`);
  assert.deepEqual(d.sentenceParts, { suburb: SENTENCE, dice: DICE_SENTENCE });
  assert.equal(d.reserveNote, "suburb+dice");
});

test("Dice §5 unlicensed: every predicate break stays silent", () => {
  const breaks = [
    // Dice present under other cards (credited) / winner-source cards.
    diceLicensed({ diceCreditedCards: 1,
      perSource: { dice: { returned: 20, postFilter: 15, surviving: 1, status: "ok" } } }),
    diceLicensed({ diceCards: 1 }),
    // No credited Dice rows proven in the pool.
    diceLicensed({ perSource: { dice: { returned: 0, postFilter: 0, surviving: 0, status: "ok" } } }),
    // Lane never proved attempted-and-answered.
    ...["not-covered", "empty", "down", "timeout", "unknown"].map((status) =>
      diceLicensed({ perSource: { dice: { returned: 20, postFilter: 15, surviving: 0, status } } })),
    // Tier not starved (budget spent / exhausted).
    diceLicensed({ dice: tier(10, 25, "budget", { eligibleCredited: 25 }),
      diceReserve: 10, fill: 0, diceStarved: false, diceCards: 10,
      diceCreditedCards: 10,
      perSource: { dice: { returned: 30, postFilter: 25, surviving: 10, status: "ok" } } }),
    // Absent / malformed / self-contradicting credited fields.
    diceLicensed({ diceCreditedCards: undefined }),
    diceLicensed({ perSource: undefined }),
    diceLicensed({ dice: tier(0, 15, "cap", { eligibleCredited: "15" }) }),
    diceLicensed({ dice: tier(0, 15, "cap", { eligibleCredited: 3 }) }),
    diceLicensed({ perSource: { dice: { returned: 20, postFilter: 15, surviving: 2, status: "ok" } } }),
    diceLicensed({ perSource: { dice: { returned: 5, postFilter: 15, surviving: 0, status: "ok" } } }),
  ];
  for (const cov of breaks) {
    const d = reserveDisclosure(cov, opts());
    assert.ok(d, "count frame still renders");
    assert.ok(!(d.sentence ?? "").includes("Dice"), JSON.stringify(cov.perSource));
    assert.notEqual(d.reserveNote, "dice");
  }
  // Artist mode: starvation copy forbidden even when fully licensed;
  // the suburb sentence (with qualifier) is unaffected.
  const artist = reserveDisclosure(diceLicensed(), opts({ effectiveQuery: "Radiohead" }));
  assert.equal(artist.sentence, null);
  assert.equal(artist.reserveNote, null);
});

test("announcer: background Dice appearance / second sentence speaks delta", () => {
  const diceDisc = disc({
    sentence: DICE_SENTENCE,
    sentenceParts: { suburb: null, dice: DICE_SENTENCE },
    reserveNote: "dice",
  });
  const both = disc({
    sentence: `${SENTENCE} ${DICE_SENTENCE}`,
    sentenceParts: { suburb: SENTENCE, dice: DICE_SENTENCE },
    reserveNote: "suburb+dice",
  });
  const first = settle(null, { disclosure: noSentence });
  const delta = settle(first.state, { disclosure: diceDisc, now: 1000 });
  assert.equal(delta.kind, "delta");
  assert.equal(delta.text, DICE_SENTENCE);
  // Suburb already spoken; Dice joining later speaks the Dice
  // sentence alone — exact text, suburb not repeated
  // (zz-reserve-announcer-verify-0106) — and Dice disappearing
  // again stays silent.
  const suburbFirst = settle(null);
  const suburbToBoth = settle(suburbFirst.state, { disclosure: both, now: 1000 });
  assert.equal(suburbToBoth.kind, "delta");
  assert.equal(suburbToBoth.text, DICE_SENTENCE);
  assert.equal(settle(suburbToBoth.state, { now: 2000 }).kind, null);
  // Mirror: Dice already spoken; suburb joining speaks suburb alone.
  const diceFirst = settle(null, { disclosure: diceDisc });
  const diceToBoth = settle(diceFirst.state, { disclosure: both, now: 1000 });
  assert.equal(diceToBoth.kind, "delta");
  assert.equal(diceToBoth.text, SENTENCE);
  // Both newly appearing at once speaks both sentences, in order.
  const noneToBoth = settle(first.state, { disclosure: both, now: 1000 });
  assert.equal(noneToBoth.kind, "delta");
  assert.equal(noneToBoth.text, `${SENTENCE} ${DICE_SENTENCE}`);
  // Swaps speak only the arriving sentence.
  assert.equal(settle(suburbFirst.state, { disclosure: diceDisc, now: 1000 }).text,
    DICE_SENTENCE);
  assert.equal(settle(diceFirst.state, { now: 1000 }).text, SENTENCE);
  // User-triggered settle still speaks the full joined line verbatim.
  const full = settle(null, { disclosure: both });
  assert.equal(full.kind, "full");
  assert.equal(full.text,
    `120 of 340 shows near Chicago. ${SENTENCE} ${DICE_SENTENCE}`);
});

test("§8.9 synthetic festivalStarved: no festival sentence", () => {
  const d = reserveDisclosure(coverage({
    festivalReserve: 5, suburbReserve: 25, fill: 10,
    festival: tier(5, 15, "cap"),
    suburb: tier(25, 25, "budget", { buckets: 8, bucketsPicked: 8, bucketsInPayload: 8 }),
    festivalStarved: true, suburbStarved: false,
  }), opts());
  assert.equal(d.sentence, null);
  assert.ok(d.countSegment.startsWith("120 of 340"));
});

test("§8.10 upstream truncation: 'of at least', sentence unchanged", () => {
  const d = reserveDisclosure(coverage({ poolTruncated: true }), opts());
  assert.equal(d.countSegment, "120 of at least 340 shows near Chicago");
  assert.equal(d.denominatorExact, false);
  assert.equal(d.sentence, SENTENCE);
  // Unknown bounds render the same weaker claim, never exact.
  const unknown = reserveDisclosure(coverage({ poolTruncated: null }), opts());
  assert.equal(unknown.countSegment, "120 of at least 340 shows near Chicago");
  assert.equal(unknown.denominatorExact, false);
});

test("§8.10b poolTruncated alone (no selection cut): silent", () => {
  const d = reserveDisclosure(coverage({
    poolSize: 74, returned: 74, core: 60, festivalReserve: 0,
    suburbReserve: 3, fill: 11, poolTruncated: true,
    festival: tier(0, 0, "exhausted"),
    suburb: tier(3, 3, "exhausted", { buckets: 2, bucketsPicked: 2, bucketsInPayload: 2 }),
    suburbCards: 3, suburbStarved: false,
  }), opts({ displayedCount: 74, rawCount: 74 }));
  assert.equal(d, null);
});

test("§8.11 artist mode: query named in both statements", () => {
  const d = reserveDisclosure(coverage({ poolSize: 160 }),
    opts({ effectiveQuery: "Radiohead" }));
  assert.equal(d.countSegment, "120 of 160 shows for \u201CRadiohead\u201D near Chicago");
  assert.equal(d.sentence,
    "Some nearby-city shows for \u201CRadiohead\u201D didn't fit this list.");
});

test("§8.12 client narrowing / re-filter loss: both suppressed", () => {
  assert.equal(reserveDisclosure(coverage(), opts({ displayedCount: 40 })), null);
  assert.equal(reserveDisclosure(coverage(), opts({ rawCount: 119 })), null);
});

// §8.12 flag form: festivalsOnly/maxPrice removed zero rows, so counts
// still match (returned === rawCount === displayedCount === 120) and
// only the explicit flag can suppress. Dropping it would misattribute
// a filter view to the list limit.
test("§8.12b clientNarrowing true, counts matching: both suppressed", () => {
  const matching = { displayedCount: 120, rawCount: 120 };
  assert.equal(reserveDisclosure(coverage(), opts(matching)).sentence, SENTENCE);
  assert.equal(
    reserveDisclosure(coverage(), opts({ ...matching, clientNarrowing: true })),
    null);
});

// Persource spec §4.5/§5: suburbLanes (JamBase allowlist fan-out) and
// coverage.suburb.buckets* (selection reserve, all sources) are
// different sets and must never be reconciled. The sentence is proven
// by pool rows in hand, so lane evidence — failed, timeout, or the
// key absent (not attempted/legacy/malformed) — cannot change it.
test("suburb sentence invariant under suburbLanes failed/timeout/absent", () => {
  const baseline = reserveDisclosure(coverage(), opts());
  assert.equal(baseline.sentence, SENTENCE);
  const jambaseDown = (status) => ({
    perSource: { jambase: { returned: 0, postFilter: 0, surviving: 0, status } },
  });
  const variants = [
    ["absent", {}],
    ["all failed", {
      suburbLanes: { "Evanston|IL": "failed", "Rosemont|IL": "failed" },
      ...jambaseDown("down"),
    }],
    ["all timeout", {
      suburbLanes: { "Evanston|IL": "timeout", "Rosemont|IL": "timeout" },
      ...jambaseDown("timeout"),
    }],
  ];
  for (const [label, over] of variants) {
    const cov = coverage(over);
    if (label === "absent") assert.ok(!("suburbLanes" in cov), label);
    assert.deepEqual(reserveDisclosure(cov, opts()), baseline, label);
  }
});

test("§8.13 placeholder, absent, skew, broken invariant: silent", () => {
  assert.equal(reserveDisclosure(coverage(), opts({ isPlaceholderData: true })), null);
  assert.equal(reserveDisclosure(null, opts()), null);
  assert.equal(reserveDisclosure(undefined, opts()), null);
  assert.equal(reserveDisclosure(coverage({ scope: "pool" }), opts()), null);
  assert.equal(reserveDisclosure(coverage({ poolSize: 340.5 }), opts()), null);
  assert.equal(reserveDisclosure(coverage({ poolSize: -1 }), opts()), null);
  assert.equal(reserveDisclosure(coverage({ returned: 119 }), opts()), null);
  // remaining contradicts eligibleNew - picks
  assert.equal(reserveDisclosure(coverage({
    suburb: { ...tier(20, 34, "cap", { buckets: 9, bucketsPicked: 6, bucketsInPayload: 6 }), remaining: 99 },
  }), opts()), null);
  // flat flag contradicts nested
  assert.equal(reserveDisclosure(coverage({ suburbStarved: false }), opts()), null);
  // partition does not sum to returned
  assert.equal(reserveDisclosure(coverage({ fill: 9 }), opts()), null);
  // bucketsInPayload > buckets
  assert.equal(reserveDisclosure(coverage({
    suburb: tier(20, 34, "cap", { buckets: 5, bucketsPicked: 5, bucketsInPayload: 6 }),
  }), opts()), null);
  // census below picks
  assert.equal(reserveDisclosure(coverage({ suburbCards: 10 }), opts()), null);
  // exit contradicts counts (budget claimed, quota unspent, rows remain)
  assert.equal(reserveDisclosure(coverage({
    suburb: tier(20, 34, "budget", { buckets: 9, bucketsPicked: 6, bucketsInPayload: 6 }),
    suburbStarved: false,
  }), opts()), null);
  // no-progress is suburb-only
  assert.equal(reserveDisclosure(coverage({
    dice: tier(0, 15, "no-progress"), diceStarved: true,
  }), opts()), null);
  // cap exit but payload below cap
  assert.equal(reserveDisclosure(coverage({
    poolSize: 200, returned: 100, core: 60, fill: 10,
  }), opts({ displayedCount: 100, rawCount: 100 })), null);
  // missing nested tier / quotas / poolTruncated
  const noSuburb = coverage(); delete noSuburb.suburb;
  assert.equal(reserveDisclosure(noSuburb, opts()), null);
  const noQuotas = coverage(); delete noQuotas.quotas;
  assert.equal(reserveDisclosure(noQuotas, opts()), null);
  const noTrunc = coverage(); delete noTrunc.poolTruncated;
  assert.equal(reserveDisclosure(noTrunc, opts()), null);
});

test("§8.14 degraded + starved: sentence borrows no banner wording", () => {
  const d = reserveDisclosure(coverage(), opts());
  assert.ok(!d.sentence.includes("partial"));
  assert.ok(!d.sentence.includes("may be missing"));
});

test("§8.15 zero results: silent regardless of flags", () => {
  const d = reserveDisclosure(coverage({
    poolSize: 0, returned: 0, core: 0, festivalReserve: 0,
    suburbReserve: 0, fill: 0,
    festival: tier(0, 0, "exhausted"),
    suburb: tier(0, 0, "exhausted", { buckets: 0, bucketsPicked: 0, bucketsInPayload: 0 }),
    festivalCards: 0, suburbCards: 0, suburbStarved: false,
  }), opts({ displayedCount: 0, rawCount: 0 }));
  assert.equal(d, null);
});

test("§8.16 not truncated: silent, no 'of' frame", () => {
  const d = reserveDisclosure(coverage({
    poolSize: 74, returned: 74, core: 60, festivalReserve: 0,
    suburbReserve: 3, fill: 11,
    festival: tier(0, 0, "exhausted"),
    suburb: tier(3, 3, "exhausted", { buckets: 2, bucketsPicked: 2, bucketsInPayload: 2 }),
    suburbCards: 3, suburbStarved: false,
  }), opts({ displayedCount: 74, rawCount: 74 }));
  assert.equal(d, null);
});

test("remaining === 1 still renders the category sentence", () => {
  const d = reserveDisclosure(coverage({
    suburb: tier(20, 21, "cap", { buckets: 9, bucketsPicked: 6, bucketsInPayload: 6 }),
  }), opts());
  assert.equal(d.sentence, SENTENCE);
});

test("negative assertions across rendered copy", () => {
  const variants = [
    reserveDisclosure(coverage(), opts()),
    reserveDisclosure(coverage({ poolTruncated: true }), opts({ effectiveQuery: "Radiohead" })),
    reserveDisclosure(coverage({ dice: tier(0, 15, "cap"), diceStarved: true }), opts()),
  ];
  for (const d of variants) {
    const text = `${d.countSegment} ${d.sentence ?? ""}`;
    for (const banned of ["Dice", "reserve", "quota", "tier", "slot", "cap",
      "partial results", "more shows available", "found"]) {
      assert.ok(!text.includes(banned), `${banned} in: ${text}`);
    }
    // No omitted-row/city numbers: only returned + poolSize appear.
    assert.deepEqual(text.match(/\d+/g), ["120", "340"]);
  }
});

// --- Announcer fingerprint / transitions (spec §7) ---

const disc = (over = {}) => ({
  countSegment: "120 of 340 shows near Chicago",
  denominatorExact: true,
  sentence: SENTENCE,
  sentenceParts: { suburb: SENTENCE, dice: null },
  truncated: true,
  reserveNote: "suburb",
  ...over,
});
const noSentence = disc({
  sentence: null,
  sentenceParts: { suburb: null, dice: null },
  reserveNote: null,
});
const settle = (prev, over = {}) => nextReserveAnnouncement(prev, {
  identity: "Chicago|all|", scope: "open", refreshGen: 0,
  disclosure: disc(), now: 0, ...over,
});

test("announcer: first settle speaks count + sentence once, atomic", () => {
  const r = settle(null);
  assert.equal(r.kind, "full");
  assert.equal(r.text, `120 of 340 shows near Chicago. ${SENTENCE}`);
});

test("announcer: unchanged fingerprint / pool drift background-silent", () => {
  const first = settle(null);
  assert.equal(settle(first.state).kind, null);
  // poolSize drift changes the count text but not the fingerprint.
  const drift = settle(first.state, {
    disclosure: disc({ countSegment: "120 of 355 shows near Chicago" }),
  });
  assert.equal(drift.kind, null);
});

test("announcer: background sentence appearance speaks delta alone", () => {
  const first = settle(null, { disclosure: noSentence });
  assert.equal(first.kind, "full");
  assert.equal(first.text, "120 of 340 shows near Chicago.");
  const delta = settle(first.state, { now: 1000 });
  assert.equal(delta.kind, "delta");
  assert.equal(delta.text, SENTENCE);
});

test("announcer: disappearance and truncated-only change stay silent", () => {
  const first = settle(null);
  assert.equal(settle(first.state, { disclosure: noSentence }).kind, null);
  const plain = settle(null, { disclosure: null });
  assert.equal(plain.kind, null);
  assert.equal(settle(plain.state, { disclosure: noSentence }).kind, null);
});

// Audit 0118 G4: exact -> "at least" on a background refetch is a
// claim-strength weakening, not pool drift. Builder outputs are fed
// through the announcer so the denominatorExact wiring is pinned
// end to end, for both poolTruncated true and unknown (null).
test("announcer: background exact -> at-least weakening speaks count delta", () => {
  const exact = reserveDisclosure(coverage(), opts());
  const first = settle(null, { disclosure: exact });
  assert.equal(first.kind, "full");
  assert.equal(first.state.denominatorExact, true);
  for (const poolTruncated of [true, null]) {
    const weaker = reserveDisclosure(coverage({ poolTruncated }), opts());
    const delta = settle(first.state, { disclosure: weaker, now: 1000 });
    assert.equal(delta.kind, "delta", String(poolTruncated));
    // Corrected frame alone; the already-spoken sentence is not repeated.
    assert.equal(delta.text, "120 of at least 340 shows near Chicago.");
    assert.equal(delta.state.denominatorExact, false);
    // At-least -> at-least pool drift stays silent (D9 unchanged).
    const drift = settle(delta.state, {
      disclosure: disc({
        countSegment: "120 of at least 999 shows near Chicago",
        denominatorExact: false,
      }),
      now: 2000,
    });
    assert.equal(drift.kind, null);
    // Strengthening back to exact is silent (caveat removal), but
    // re-arms: a later weakening speaks again.
    const strengthened = settle(delta.state, { disclosure: exact, now: 3000 });
    assert.equal(strengthened.kind, null);
    assert.equal(strengthened.state.denominatorExact, true);
    const again = settle(strengthened.state, { disclosure: weaker, now: 4000 });
    assert.equal(again.kind, "delta");
    assert.equal(again.text, "120 of at least 340 shows near Chicago.");
  }
  // Weakening with simultaneous pool drift speaks the new frame.
  const driftWeak = settle(settle(null, { disclosure: noSentence }).state, {
    disclosure: disc({
      countSegment: "120 of at least 355 shows near Chicago",
      denominatorExact: false,
      sentence: null,
      sentenceParts: { suburb: null, dice: null },
      reserveNote: null,
    }),
    now: 1000,
  });
  assert.equal(driftWeak.kind, "delta");
  assert.equal(driftWeak.text, "120 of at least 355 shows near Chicago.");
  // No frame -> at-least is a truncated appearance (D9), not a
  // weakening; exact -> no frame is a disappearance. Both silent.
  const plain = settle(null, { disclosure: null });
  assert.equal(plain.state.denominatorExact, null);
  const atLeastCountOnly = disc({
    countSegment: "120 of at least 340 shows near Chicago",
    denominatorExact: false,
    sentence: null,
    sentenceParts: { suburb: null, dice: null },
    reserveNote: null,
  });
  assert.equal(settle(plain.state, { disclosure: atLeastCountOnly }).kind, null);
  assert.equal(settle(first.state, { disclosure: null }).kind, null);
  // Weakening + newly appearing sentence: one delta, count then
  // sentence, neither repeated nor split across announcements.
  const both = settle(settle(null, { disclosure: noSentence }).state, {
    disclosure: disc({
      countSegment: "120 of at least 340 shows near Chicago",
      denominatorExact: false,
    }),
    now: 1000,
  });
  assert.equal(both.kind, "delta");
  assert.equal(both.text, `120 of at least 340 shows near Chicago. ${SENTENCE}`);
  assert.deepEqual(both.state.flapTimes, [1000]);
});

test("announcer: weakening deltas count toward flap suppression", () => {
  const atLeast = disc({
    countSegment: "120 of at least 340 shows near Chicago",
    denominatorExact: false,
  });
  let s = settle(null).state; // exact, full
  for (const now of [1000, 2000]) {
    const delta = settle(s, { disclosure: atLeast, now });
    assert.equal(delta.kind, "delta");
    // Silent strengthening re-arms the next weakening.
    s = settle(delta.state, { now: now + 100 }).state;
  }
  const third = settle(s, { disclosure: atLeast, now: 3000 });
  assert.equal(third.kind, null);
  // Suppressed weakening still records state: no late speech, and a
  // user-triggered settle speaks the current full line and resets.
  assert.equal(third.state.denominatorExact, false);
  assert.equal(settle(third.state, { disclosure: atLeast, now: 4000 }).kind, null);
  const user = settle(third.state, { disclosure: atLeast, refreshGen: 1, now: 5000 });
  assert.equal(user.kind, "full");
  assert.equal(user.text, `120 of at least 340 shows near Chicago. ${SENTENCE}`);
  assert.deepEqual(user.state.flapTimes, []);
});

test("announcer: explicit refresh re-speaks identical fingerprint", () => {
  const first = settle(null);
  const again = settle(first.state, { refreshGen: 1 });
  assert.equal(again.kind, "full");
  assert.equal(again.text, first.text);
});

test("announcer: new city/query identity speaks even if sentence same", () => {
  const first = settle(null);
  const moved = settle(first.state, { identity: "Austin|all|" });
  assert.equal(moved.kind, "full");
});

test("announcer: clearing client narrowing speaks the full line", () => {
  const narrowed = settle(null, { scope: "festivals", disclosure: null });
  assert.equal(narrowed.kind, null);
  const cleared = settle(narrowed.state, { scope: "open" });
  assert.equal(cleared.kind, "full");
  assert.equal(cleared.text, `120 of 340 shows near Chicago. ${SENTENCE}`);
});

test("announcer: flap suppression after 2 background deltas / 60s", () => {
  let s = settle(null, { disclosure: noSentence }).state;
  for (const now of [1000, 2000]) {
    const delta = settle(s, { now });
    assert.equal(delta.kind, "delta");
    s = settle(delta.state, { disclosure: noSentence, now: now + 100 }).state;
  }
  const third = settle(s, { now: 3000 });
  assert.equal(third.kind, null);
  // A user-triggered settle resets suppression and speaks in full.
  const user = settle(third.state, { refreshGen: 1, now: 4000 });
  assert.equal(user.kind, "full");
  assert.deepEqual(user.state.flapTimes, []);
});

test("announcer: no disclosure on user settle stays silent", () => {
  const first = settle(null);
  const r = settle(first.state, { identity: "Austin|all|", disclosure: null });
  assert.equal(r.kind, null);
  assert.equal(r.state.truncated, false);
  assert.equal(r.state.reserveNote, null);
  assert.equal(r.state.denominatorExact, null);
});

// --- L3: real selection coverage -> builder (no hand-built payload) ---
import { selectWithCoverage } from "./encore-select.js";

test("L3 selectWithCoverage pool starves suburb with absent cities", () => {
  const ev = (city, isFestival = false) => ({ city, isFestival, source: "Songkick" });
  const pool = [
    ...Array.from({ length: 80 }, () => ev("Chicago")),
    ...Array.from({ length: 20 }, () => ev("Chicago", true)),
    // 30 suburb cities x2: round-robin reaches only the first 20
    // before the 120 cap binds, so 10 cities are provably absent.
    ...Array.from({ length: 30 }, (_, i) => ev(`Suburb${i}`)),
    ...Array.from({ length: 30 }, (_, i) => ev(`Suburb${i}`)),
    ...Array.from({ length: 180 }, () => ev("Chicago")),
  ];
  const { events, coverage: cov } = selectWithCoverage(pool, "Chicago");
  assert.equal(events.length, 120);
  assert.equal(cov.suburbStarved, true);
  assert.ok(cov.suburb.bucketsInPayload < cov.suburb.buckets);
  const d = reserveDisclosure(
    { ...cov, poolTruncated: false },
    opts({ displayedCount: events.length, rawCount: events.length }),
  );
  assert.equal(d.countSegment, "120 of 340 shows near Chicago");
  assert.equal(d.sentence, SENTENCE);
  // Client narrowing of the same real payload suppresses both.
  assert.equal(reserveDisclosure(
    { ...cov, poolTruncated: false },
    opts({ displayedCount: 12, rawCount: events.length }),
  ), null);
});
