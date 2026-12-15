// L1 membership harness: node --test lib/membership.test.mjs (no network).
// Generated-fixture invariance tests for lib/membership.js
// (zz-inv-l1-impl-1850 §5): baseline matrix + INV-RENAME + INV-ROTATE
// (180 cells, whole-decision asserted), targeted edge rows, unit
// floor, differential characterization. Fixtures are generated from
// distance+bearing targets; synthetic identities live only in this
// file and must never appear in product code (anti-hack grep, §6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideMembership, haversineMiles, membershipKey } from "./membership.js";
import { norm, _buildMembershipPolicyForTest as buildPolicy } from "./zz-source-adapters.js";

// Synthetic lexicons: baseline + two disjoint rename lexicons. No
// renamed string contains a baseline string as substring or vice
// versa; the equality graph (query city != event city, query state
// == event state) is preserved under each substitution.
const SYNTHETIC_LEXICONS = [
  { queryCity: "Zorvane", eventCity: "Kelprith", state: "QZ" },
  { queryCity: "Thalorune", eventCity: "Vesskarin", state: "XW" },
  { queryCity: "Ondrelith", eventCity: "Braxumel", state: "JK" },
];
const SYNTHETIC_OTHER_STATE = "VQ";

const CENTER = { lat: 40, lng: -100 };
const R = 3958.8;
// Destination point on a sphere from CENTER at distance+bearing.
const destination = (miles, bearingDeg) => {
  const d = miles / R, t = (bearingDeg * Math.PI) / 180;
  const p1 = (CENTER.lat * Math.PI) / 180, l1 = (CENTER.lng * Math.PI) / 180;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1),
    Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: (p2 * 180) / Math.PI, lng: (l2 * 180) / Math.PI };
};

const DISTANCES = [10, 49, 49.9, 50.1, 51, 75, 99.9, 100.1, 101];
// concert/rave duplicate club column kept deliberately (canonical
// INV inventory cell counts). Expected include sets are literal
// oracles, never recomputed from the policy.
const COLUMNS = [
  { name: "concert", isFestival: false, festivalRadiusMiles: 50, tier: 50,
    include: new Set([10, 49, 49.9]) },
  { name: "rave", isFestival: false, festivalRadiusMiles: 50, tier: 50,
    include: new Set([10, 49, 49.9]) },
  { name: "festival-dense", isFestival: true, festivalRadiusMiles: 50, tier: 50,
    include: new Set([10, 49, 49.9]) },
  { name: "festival-non-dense", isFestival: true, festivalRadiusMiles: 100, tier: 100,
    include: new Set([10, 49, 49.9, 50.1, 51, 75, 99.9]) },
];

const policyFor = (lex, col, over = {}) => ({
  clubRadiusMiles: 50,
  festivalRadiusMiles: col ? col.festivalRadiusMiles : 100,
  coordlessKeepSet: new Set([membershipKey(lex.queryCity, lex.state)]),
  allowedStates: new Set([lex.state]), // guard active at L1
  noCenter: "metro",
  ...over,
});

const decideAt = (lex, col, miles, bearingDeg) => {
  const at = destination(miles, bearingDeg);
  return decideMembership({
    center: CENTER,
    event: { lat: at.lat, lng: at.lng, city: lex.eventCity, state: lex.state,
             isFestival: col.isFestival },
    policy: policyFor(lex, col),
  });
};

// Whole-decision assertion: "absent for the wrong reason" is a FAIL.
const assertMeasuredCell = (decision, col, miles, label) => {
  const include = col.include.has(miles);
  assert.equal(decision.include, include, `${label} include`);
  assert.equal(decision.reason, include ? "in-radius" : "out-of-radius", `${label} reason`);
  assert.equal(decision.basis, "measured", `${label} basis`);
  assert.equal(decision.radiusApplied, true, `${label} radiusApplied`);
  assert.equal(decision.radiusMilesApplied, col.tier, `${label} radiusMilesApplied`);
  assert.ok(Math.abs(decision.distanceMilesRaw - miles) <= 0.05,
    `${label} raw ${decision.distanceMilesRaw} vs target ${miles}`);
  assert.equal(decision.distanceMiles, Math.round(decision.distanceMilesRaw),
    `${label} rounded`);
  assert.ok(Object.isFrozen(decision), `${label} frozen`);
};

// ---- Matrix: 36 baseline + 72 rename + 72 rotate = 180 cells ----
const baseline = new Map(); // "col|miles" -> decision
const cells = [];
for (const col of COLUMNS)
  for (const miles of DISTANCES) {
    const decision = decideAt(SYNTHETIC_LEXICONS[0], col, miles, 0);
    baseline.set(`${col.name}|${miles}`, decision);
    cells.push({ section: "baseline", col, miles, decision });
  }
for (const lex of SYNTHETIC_LEXICONS.slice(1))
  for (const col of COLUMNS)
    for (const miles of DISTANCES)
      cells.push({ section: `rename:${lex.queryCity}`, col, miles,
                   decision: decideAt(lex, col, miles, 0) });
for (const col of COLUMNS)
  for (const miles of DISTANCES)
    cells.push({ section: "rotate:east", col, miles,
                 decision: decideAt(SYNTHETIC_LEXICONS[0], col, miles, 90) });
for (const [bearingName, bearing] of [["south", 180], ["west", 270], ["northeast", 45]])
  for (const col of COLUMNS)
    for (const miles of [10, 51, 101])
      cells.push({ section: `rotate:${bearingName}`, col, miles,
                   decision: decideAt(SYNTHETIC_LEXICONS[0], col, miles, bearing) });

test("matrix cell count is exactly 180", () => {
  assert.equal(cells.length, 180);
  assert.equal(cells.filter((c) => c.section === "baseline").length, 36);
  assert.equal(cells.filter((c) => c.section.startsWith("rename:")).length, 72);
  assert.equal(cells.filter((c) => c.section.startsWith("rotate:")).length, 72);
});

// Collect every cell failure before asserting, so a red run names
// all broken cells (mutant sanity, §6) instead of stopping at one.
const collect = (list, check) => {
  const failures = [];
  for (const c of list) {
    try { check(c); } catch (err) { failures.push(err.message); }
  }
  assert.deepEqual(failures, []);
};

test("baseline matrix: 36 cells, whole decision", () => {
  collect(cells.filter((x) => x.section === "baseline"), (c) =>
    assertMeasuredCell(c.decision, c.col, c.miles, `baseline ${c.col.name} ${c.miles}mi`));
});

test("INV-RENAME: 72 cells deep-equal baseline and match oracle", () => {
  collect(cells.filter((x) => x.section.startsWith("rename:")), (c) => {
    assertMeasuredCell(c.decision, c.col, c.miles, `${c.section} ${c.col.name} ${c.miles}mi`);
    assert.deepEqual(c.decision, baseline.get(`${c.col.name}|${c.miles}`),
      `${c.section} ${c.col.name} ${c.miles}mi vs baseline`);
  });
});

test("INV-ROTATE: 72 cells match baseline fields and raw", () => {
  collect(cells.filter((x) => x.section.startsWith("rotate:")), (c) => {
    assertMeasuredCell(c.decision, c.col, c.miles, `${c.section} ${c.col.name} ${c.miles}mi`);
    const base = baseline.get(`${c.col.name}|${c.miles}`);
    for (const f of ["include", "reason", "basis", "radiusApplied", "radiusMilesApplied"])
      assert.equal(c.decision[f], base[f], `${c.section} ${c.col.name} ${c.miles}mi ${f}`);
    assert.ok(Math.abs(c.decision.distanceMilesRaw - base.distanceMilesRaw) <= 0.1,
      `${c.section} ${c.col.name} ${c.miles}mi raw vs baseline`);
  });
});

// ---- §5.3 targeted edge rows (whole decision) ----
const LEX = SYNTHETIC_LEXICONS[0];
const edge = (over = {}, policyOver = {}, center = CENTER) => decideMembership({
  center,
  event: { lat: null, lng: null, city: LEX.queryCity, state: LEX.state,
           isFestival: false, ...over },
  policy: policyFor(LEX, null, policyOver),
});
const at = (miles, bearing = 0) => destination(miles, bearing);
const assertDecision = (d, want, label) => {
  assert.equal(d.include, want.include, `${label} include`);
  assert.equal(d.reason, want.reason, `${label} reason`);
  assert.equal(d.basis, want.basis, `${label} basis`);
  assert.equal(d.radiusApplied, want.radiusApplied, `${label} radiusApplied`);
  assert.equal(d.radiusMilesApplied, want.radiusMilesApplied, `${label} radiusMilesApplied`);
  if (want.raw === null) {
    assert.equal(d.distanceMilesRaw, null, `${label} raw null`);
    assert.equal(d.distanceMiles, null, `${label} distanceMiles null`);
  } else {
    assert.ok(Math.abs(d.distanceMilesRaw - want.raw) <= 0.05,
      `${label} raw ${d.distanceMilesRaw} vs ${want.raw}`);
    assert.equal(d.distanceMiles, Math.round(d.distanceMilesRaw), `${label} rounded`);
  }
  assert.ok(Object.isFrozen(d), `${label} frozen`);
};
const keepWant = { include: true, reason: "coordless-keep", basis: "keep-set",
  radiusApplied: true, radiusMilesApplied: null, raw: null };
const dropWant = { include: false, reason: "coordless-drop", basis: "keep-set",
  radiusApplied: true, radiusMilesApplied: null, raw: null };

test("coord-less rows: keep, suburb drop, partials, festival, null/lowercase state, CL1", () => {
  assertDecision(edge(), keepWant, "exact core keep");
  assertDecision(edge({ city: LEX.eventCity }), dropWant, "suburb drop");
  assertDecision(edge({ lat: at(10).lat }), keepWant, "lat-only partial is coord-less");
  assertDecision(edge({ lng: at(10).lng, city: LEX.eventCity }), dropWant,
    "lng-only partial is coord-less");
  assertDecision(edge({ city: LEX.eventCity, isFestival: true }), dropWant,
    "coord-less festival outside keep set drops at 100mi tier");
  assertDecision(edge({ state: null }), dropWant, "null-state coord-less drops");
  assertDecision(edge({ state: LEX.state.toLowerCase() }, { allowedStates: null }),
    dropWant, "lowercase event state misses uppercase keep key");
  // CL1: null query state => empty keep set => same-named coord-less
  // row in any state drops (old loophole kept it).
  assertDecision(edge({ state: SYNTHETIC_OTHER_STATE },
    { allowedStates: null, coordlessKeepSet: new Set() }),
    dropWant, "CL1 empty keep set drops same-named coord-less row");
});

test("no-center rows: metro keeps all, exact-only keeps exact core", () => {
  const metroWant = { include: true, reason: "no-center-metro",
    basis: "metro-membership", radiusApplied: false, radiusMilesApplied: null, raw: null };
  assertDecision(edge({ ...at(101), city: LEX.eventCity }, {}, null), metroWant,
    "metro coorded far");
  assertDecision(edge({ city: LEX.eventCity }, {}, null), metroWant, "metro coord-less");
  assertDecision(edge({ lat: NaN, lng: CENTER.lng }, {}, null), metroWant,
    "metro invalid coords");
  assertDecision(edge({}, { noCenter: "exact-only" }, null),
    { include: true, reason: "no-center-exact-keep", basis: "exact-local",
      radiusApplied: false, radiusMilesApplied: null, raw: null }, "exact-only core");
  assertDecision(edge({ city: LEX.eventCity }, { noCenter: "exact-only" }, null),
    { include: false, reason: "no-center-exact-drop", basis: "exact-local",
      radiusApplied: false, radiusMilesApplied: null, raw: null }, "exact-only suburb");
});

test("state guard active: precedence, cross-state, null state; inert: no effect", () => {
  const wrong = (radiusApplied, radiusMilesApplied, raw) => ({
    include: false, reason: "wrong-state", basis: "state-guard",
    radiusApplied, radiusMilesApplied, raw });
  assertDecision(edge({ ...at(10), city: LEX.eventCity, state: SYNTHETIC_OTHER_STATE }),
    wrong(true, 50, 10), "wrong-state coorded near, distance computed");
  assertDecision(edge({ state: SYNTHETIC_OTHER_STATE }),
    wrong(true, null, null), "wrong-state coord-less");
  assertDecision(edge({ state: SYNTHETIC_OTHER_STATE }, {}, null),
    wrong(false, null, null), "wrong-state no-center metro");
  assertDecision(edge({ state: SYNTHETIC_OTHER_STATE }, { noCenter: "exact-only" }, null),
    wrong(false, null, null), "wrong-state no-center exact-only");
  assertDecision(edge({ ...at(101), city: LEX.eventCity, state: SYNTHETIC_OTHER_STATE }),
    wrong(true, 50, 101), "wrong-state beats out-of-radius");
  assertDecision(edge({ lat: NaN, lng: CENTER.lng, state: SYNTHETIC_OTHER_STATE }),
    wrong(true, null, null), "wrong-state beats invalid-coords");
  const cross = { allowedStates: new Set([LEX.state, SYNTHETIC_OTHER_STATE]) };
  assertDecision(edge({ ...at(10), city: LEX.eventCity, state: SYNTHETIC_OTHER_STATE }, cross),
    { include: true, reason: "in-radius", basis: "measured", radiusApplied: true,
      radiusMilesApplied: 50, raw: 10 }, "allowed cross-state in-radius");
  assertDecision(edge({ ...at(75), city: LEX.eventCity, state: SYNTHETIC_OTHER_STATE }, cross),
    { include: false, reason: "out-of-radius", basis: "measured", radiusApplied: true,
      radiusMilesApplied: 50, raw: 75 }, "allowed cross-state out-of-radius");
  assertDecision(edge({ ...at(10), city: LEX.eventCity, state: null }),
    { include: true, reason: "in-radius", basis: "measured", radiusApplied: true,
      radiusMilesApplied: 50, raw: 10 }, "null event state judged by distance");
  // Guard inert (production this slice): wrong-state rows decide as
  // if the guard did not exist.
  assertDecision(edge({ ...at(10), city: LEX.eventCity, state: SYNTHETIC_OTHER_STATE },
    { allowedStates: null }),
    { include: true, reason: "in-radius", basis: "measured", radiusApplied: true,
      radiusMilesApplied: 50, raw: 10 }, "inert guard coorded near");
  assertDecision(edge({ state: SYNTHETIC_OTHER_STATE }, { allowedStates: null }),
    dropWant, "inert guard coord-less exact city wrong state");
  assertDecision(edge({ state: SYNTHETIC_OTHER_STATE }, { allowedStates: null }, null),
    { include: true, reason: "no-center-metro", basis: "metro-membership",
      radiusApplied: false, radiusMilesApplied: null, raw: null },
    "inert guard no-center metro");
});

test("invalid coords (CL2) exclude by reason, never throw; rounding trap", () => {
  const invalidWant = { include: false, reason: "invalid-coords", basis: "invalid",
    radiusApplied: true, radiusMilesApplied: 50, raw: null };
  assertDecision(edge({ lat: NaN, lng: CENTER.lng }), invalidWant, "NaN lat");
  assertDecision(edge({ lat: CENTER.lat, lng: Infinity }), invalidWant, "Infinity lng");
  assertDecision(edge({ lat: String(CENTER.lat), lng: CENTER.lng }), invalidWant,
    "string latitude");
  // Finite out-of-range latitude that would have measured ~0mi under
  // the old inline filter (mirror point) is now excluded.
  assert.ok(haversineMiles(CENTER.lat, CENTER.lng, 140, 80) < 0.01,
    "mirror point would have measured in-radius");
  assertDecision(edge({ lat: 140, lng: 80 }), invalidWant,
    "CL2 out-of-range would-have-been-in-radius");
  const trap = edge({ ...at(50.4), city: LEX.eventCity });
  assertDecision(trap, { include: false, reason: "out-of-radius", basis: "measured",
    radiusApplied: true, radiusMilesApplied: 50, raw: 50.4 }, "50.4mi rounding trap");
  assert.equal(trap.distanceMiles, 50, "rounded distance is 50 yet excluded");
});

// ---- §5.4 unit floor ----
test("membershipKey normalization and adapter norm cross-check", () => {
  assert.equal(membershipKey("Café Ümlaut", "QZ"), "cafe umlaut|QZ");
  assert.equal(membershipKey("  naïve--test  Town ", "QZ"), "naive test town|QZ");
  assert.equal(membershipKey("", "QZ"), "|QZ");
  assert.equal(membershipKey(LEX.queryCity, null), `${norm(LEX.queryCity)}|`);
  assert.equal(membershipKey(LEX.queryCity, "qz"), `${norm(LEX.queryCity)}|qz`,
    "state verbatim, lowercase stays lowercase");
  const fragments = ["Café", "naïve", "Ümlaut", "St.", "O'Neil", "A  B", "x-1", "123",
    "Ｔｅｓｔ", "ﬁle", "  ", "ÉÉ", "a/b", "München!"];
  for (const a of fragments)
    for (const b of fragments)
      for (const s of ["QZ", "qz", null])
        assert.equal(membershipKey(`${a} ${b}`, s), `${norm(`${a} ${b}`)}|${s ?? ""}`,
          `norm cross-check ${JSON.stringify(a)} ${JSON.stringify(b)} ${s}`);
});

test("validation: programmer errors throw TypeError naming the field", () => {
  const good = () => ({
    center: { ...CENTER },
    event: { lat: null, lng: null, city: LEX.queryCity, state: LEX.state, isFestival: false },
    policy: policyFor(LEX, null),
  });
  const bad = (mutate, pattern, label) => {
    const input = good(); mutate(input);
    assert.throws(() => decideMembership(input), { name: "TypeError", message: pattern }, label);
  };
  bad((i) => { i.extra = 1; }, /unknown input field: extra/, "unknown input field");
  bad((i) => { i.event.extra = 1; }, /unknown event field: extra/, "unknown event field");
  bad((i) => { i.policy.extra = 1; }, /unknown policy field: extra/, "unknown policy field");
  bad((i) => { i.center = { lat: NaN, lng: 0 }; }, /center/, "non-finite center");
  bad((i) => { i.center = { lat: 91, lng: 0 }; }, /center/, "out-of-range center lat");
  bad((i) => { i.center = { lat: 0, lng: -181 }; }, /center/, "out-of-range center lng");
  bad((i) => { i.center = { lat: "40", lng: 0 }; }, /center/, "string center coord");
  for (const v of [0, -1, NaN, Infinity, "50"])
    bad((i) => { i.policy.clubRadiusMiles = v; }, /clubRadiusMiles/, `bad club radius ${v}`);
  bad((i) => { i.policy.festivalRadiusMiles = 0; }, /festivalRadiusMiles/, "bad festival radius");
  bad((i) => { i.policy.noCenter = "sometimes"; }, /noCenter/, "bad noCenter");
  bad((i) => { i.policy.coordlessKeepSet = []; }, /coordlessKeepSet/, "non-Set keep set");
  bad((i) => { i.policy.allowedStates = [LEX.state]; }, /allowedStates/, "allowedStates not Set/null");
  bad((i) => { i.event.isFestival = "yes"; }, /isFestival/, "non-boolean isFestival");
  bad((i) => { i.event.city = null; }, /event\.city/, "non-string event.city");
});

test("purity: frozen inputs decide, nothing mutated, policy reusable", () => {
  const policy = policyFor(LEX, null);
  const input = {
    center: Object.freeze({ ...CENTER }),
    event: Object.freeze({ ...at(10), city: LEX.eventCity, state: LEX.state, isFestival: false }),
    policy: Object.freeze(policy),
  };
  Object.freeze(input);
  const keepBefore = [...policy.coordlessKeepSet];
  const allowedBefore = [...policy.allowedStates];
  const d1 = decideMembership(input);
  const d2 = decideMembership(input);
  assert.deepEqual(d1, d2, "repeated calls deep-equal");
  assert.ok(Object.isFrozen(d1), "decision frozen");
  assert.deepEqual([...policy.coordlessKeepSet], keepBefore, "keep set unmutated");
  assert.deepEqual([...policy.allowedStates], allowedBefore, "allowed set unmutated");
  const d3 = decideMembership({ center: CENTER,
    event: { lat: null, lng: null, city: LEX.queryCity, state: LEX.state, isFestival: false },
    policy });
  assert.equal(d3.reason, "coordless-keep", "one policy reused across rows");
});

// ---- §5.5 differential characterization ----
// oldInclude encodes the pre-extraction inline filter's outcome as
// expected values (not a replica function). Rows identical except
// closure-tagged ones; CL1/CL2/CL4 each pinned.
test("differential: old inline filter vs seam, closures tagged", () => {
  const rows = [
    // [label, event over, policy over, center, oldInclude, newInclude, closure]
    ["coorded in club", { ...at(10), city: LEX.eventCity }, {}, CENTER, true, true, null],
    ["coorded out club", { ...at(75), city: LEX.eventCity }, {}, CENTER, false, false, null],
    ["coorded festival non-dense in", { ...at(75), city: LEX.eventCity, isFestival: true },
      {}, CENTER, true, true, null],
    ["coorded festival dense out", { ...at(75), city: LEX.eventCity, isFestival: true },
      { festivalRadiusMiles: 50 }, CENTER, false, false, null],
    ["coord-less core", {}, {}, CENTER, true, true, null],
    ["coord-less suburb", { city: LEX.eventCity }, {}, CENTER, false, false, null],
    ["no-center coorded far", { ...at(101), city: LEX.eventCity }, {}, null, true, true, null],
    ["no-center coord-less suburb", { city: LEX.eventCity }, {}, null, true, true, null],
    ["CL1 null query state same-named coord-less any state",
      { state: SYNTHETIC_OTHER_STATE },
      { allowedStates: null, coordlessKeepSet: new Set() }, CENTER, true, false, "CL1"],
    ["CL2 out-of-range would-have-been-in-radius", { lat: 140, lng: 80 },
      {}, CENTER, true, false, "CL2"],
    ["CL2 NaN coords", { lat: NaN, lng: CENTER.lng }, {}, CENTER, false, false, "CL2"],
    ["CL4 kept coord-less distance null", {}, {}, CENTER, true, true, "CL4"],
    ["CL4 kept no-center distance null", { city: LEX.eventCity }, {}, null, true, true, "CL4"],
  ];
  const closures = new Set();
  for (const [label, over, policyOver, center, oldInclude, newInclude, closure] of rows) {
    if (closure) closures.add(closure);
    else assert.equal(oldInclude, newInclude, `${label}: untagged row must be identical`);
    const d = edge(over, policyOver, center);
    assert.equal(d.include, newInclude, `${label} newInclude`);
    if (closure === "CL4")
      assert.equal(d.distanceMiles, null, `${label}: distanceMiles explicitly null`);
  }
  assert.deepEqual([...closures].sort(), ["CL1", "CL2", "CL4"],
    "each closure has at least one pinning row");
});

test("policy builder: searched+parent keep set, inert guard, capped/uncapped festival radius", () => {
  // Real place strings live in the test only. Capped-set presence
  // verified by source grep at build time (FESTIVAL_RADIUS_CAPPED
  // contains the first, not the second); no synthetic name is ever
  // added to the capped table to make this pass.
  const capped = buildPolicy({ city: "Los Angeles", state: "CA" });
  assert.equal(capped.clubRadiusMiles, 50);
  assert.equal(capped.festivalRadiusMiles, 50, "capped metro festival radius");
  assert.deepEqual([...capped.coordlessKeepSet], [membershipKey("Los Angeles", "CA")],
    "parent metro: searched key only, no sibling widening");
  assert.equal(capped.allowedStates, null, "guard inert in production");
  assert.equal(capped.noCenter, "metro");
  const uncapped = buildPolicy({ city: "Phoenix", state: "AZ" });
  assert.equal(uncapped.festivalRadiusMiles, 100, "uncapped festival radius");
  assert.deepEqual([...uncapped.coordlessKeepSet].sort(), ["phoenix|AZ"],
    "Phoenix search still drops coord-less Tempe (symmetry)");
  // G4b: allowlisted suburb adds exactly the parent key.
  const tempe = buildPolicy({ city: "Tempe", state: "AZ" });
  assert.deepEqual([...tempe.coordlessKeepSet].sort(),
    ["phoenix|AZ", "tempe|AZ"]);
  // Cross-state parent key carries the parent state verbatim.
  const jc = buildPolicy({ city: "Jersey City", state: "NJ" });
  assert.deepEqual([...jc.coordlessKeepSet].sort(),
    ["jersey city|NJ", "new york|NY"]);
  // Co-principal parents resolve through the allowlist both ways.
  assert.deepEqual(
    [...buildPolicy({ city: "Minneapolis", state: "MN" }).coordlessKeepSet].sort(),
    ["minneapolis|MN", "st paul|MN"]);
  assert.deepEqual(
    [...buildPolicy({ city: "St Paul", state: "MN" }).coordlessKeepSet].sort(),
    ["minneapolis|MN", "st paul|MN"]);
  // First-match parent: Bloomington is listed under both Twin Cities
  // keys; minneapolis|MN precedes st paul|MN in the allowlist.
  assert.deepEqual(
    [...buildPolicy({ city: "Bloomington", state: "MN" }).coordlessKeepSet].sort(),
    ["bloomington|MN", "minneapolis|MN"]);
  // Festival tier stays searched-place: Arlington is not capped even
  // though its parent Washington DC is.
  const arl = buildPolicy({ city: "Arlington", state: "VA" });
  assert.deepEqual([...arl.coordlessKeepSet].sort(),
    ["arlington|VA", "washington|DC"]);
  assert.equal(arl.festivalRadiusMiles, 100,
    "festival radius is searched-place, never parent");
  // Unlisted suburb: no parent key (allowlist-only; G1 dynamic
  // acceptance does not feed the builder).
  assert.deepEqual(
    [...buildPolicy({ city: "Chandler", state: "AZ" }).coordlessKeepSet],
    ["chandler|AZ"]);
  const stateless = buildPolicy({ city: "Phoenix", state: null });
  assert.equal(stateless.coordlessKeepSet.size, 0, "null state => empty keep set");
  assert.ok(!stateless.coordlessKeepSet.has(membershipKey("Phoenix", null)),
    "no null-state key inserted");
  const a = buildPolicy({ city: "Tempe", state: "AZ" });
  a.coordlessKeepSet.add("mutated");
  const b = buildPolicy({ city: "Tempe", state: "AZ" });
  assert.ok(!b.coordlessKeepSet.has("mutated"), "fresh Set per call");
});

test("membershipKey saint/st + own-state suffix merges (G4b amendment, 0203)", () => {
  // Evidenced StubHub assertions vs allowlist-parent keep keys.
  assert.equal(membershipKey("Saint Paul", "MN"), "st paul|MN");
  assert.equal(membershipKey("St. Paul", "MN"), "st paul|MN");
  assert.equal(membershipKey("Saint Louis", "MO"), "st louis|MO");
  assert.equal(membershipKey("Washington DC", "DC"), "washington|DC");
  assert.equal(membershipKey("Washington D.C.", "DC"), "washington|DC");
  assert.equal(membershipKey("Washington", "DC"), "washington|DC");
  // Searched-side spelling canonicalizes to the same key.
  assert.equal(membershipKey("Saint Petersburg", "FL"), "st petersburg|FL");
  assert.equal(membershipKey("Port Saint Lucie", "FL"),
    membershipKey("Port St. Lucie", "FL"));
  // False-keep guards: verbatim state suffix + own-state-only strip.
  assert.equal(membershipKey("Saint Paul", "OR"), "st paul|OR");
  assert.equal(membershipKey("Washington DC", "VA"), "washington dc|VA");
  assert.equal(membershipKey("Washington", "VA"), "washington|VA");
  assert.equal(membershipKey("Kansas City MO", "KS"), "kansas city mo|KS");
  assert.equal(membershipKey("Kansas City KS", "KS"), "kansas city|KS");
  assert.equal(membershipKey("East St Louis", "IL"), "east st louis|IL");
  assert.equal(membershipKey("Main St", "MN"), "main st|MN");
  assert.equal(membershipKey("Stanton", "MN"), "stanton|MN");
  assert.equal(membershipKey("DC", "DC"), "dc|DC"); // never strips to empty
  assert.equal(membershipKey("Saint", "MN"), "st|MN"); // never strips to empty
  assert.equal(membershipKey("Washington DC", null), "washington dc|");
  assert.equal(membershipKey("Washington DC", "dc"), "washington|dc",
    "lowercase state still misses uppercase keep key");
});

test("G4b keep set: saint/DC parent rows keep, siblings and twins drop", () => {
  // Real builder output (G4b): keep set is {searched, parent}
  // through membershipKey, so saint/DC asserted spellings match
  // the parent key; siblings/twins stay excluded.
  const coordless = (policy, city, state) => decideMembership({
    center: CENTER,
    event: { lat: null, lng: null, city, state, isFestival: false },
    policy,
  }).include;
  const mpls = buildPolicy({ city: "Minneapolis", state: "MN" });
  assert.deepEqual([...mpls.coordlessKeepSet].sort(),
    ["minneapolis|MN", "st paul|MN"]);
  assert.equal(coordless(mpls, "Saint Paul", "MN"), true);
  assert.equal(coordless(mpls, "Bloomington", "MN"), false); // sibling
  assert.equal(coordless(mpls, "Saint Paul", "OR"), false); // rodeo junk
  const arl = buildPolicy({ city: "Arlington", state: "VA" });
  assert.deepEqual([...arl.coordlessKeepSet].sort(),
    ["arlington|VA", "washington|DC"]);
  assert.equal(coordless(arl, "Washington DC", "DC"), true);
  assert.equal(coordless(arl, "Washington D.C.", "DC"), true);
  assert.equal(coordless(arl, "Alexandria", "VA"), false); // sibling
  assert.equal(coordless(arl, "Washington", "VA"), false); // WA-town namesake
  assert.equal(coordless(arl, "Washington DC", "VA"), false,
    "own-state-only strip: dc suffix does not strip under VA");
  const mh = buildPolicy({ city: "Maryland Heights", state: "MO" });
  assert.equal(coordless(mh, "Saint Louis", "MO"), true);
  assert.equal(coordless(mh, "East St Louis", "IL"), false);
  const tampa = buildPolicy({ city: "Tampa", state: "FL" });
  assert.equal(coordless(tampa, "Saint Petersburg", "FL"), false,
    "saint merge must not widen sibling exclusion");
  const op = buildPolicy({ city: "Overland Park", state: "KS" });
  assert.equal(coordless(op, "Kansas City MO", "MO"), true);
  assert.equal(coordless(op, "Kansas City KS", "KS"), false,
    "twin city preserved");
  assert.equal(coordless(op, "Kansas City MO", "KS"), false,
    "contradictory assertion, no strip");
  const stp = buildPolicy({ city: "St Paul", state: "MN" });
  assert.equal(coordless(stp, "Main St", "MN"), false,
    "token-exact, no substring merge");
  assert.equal(coordless(stp, "Stanton", "MN"), false,
    "token-exact, no substring merge");
  assert.equal(coordless(stp, "Saint", "MN"), false,
    "never strips to empty");
  const dc = buildPolicy({ city: "Washington", state: "DC" });
  assert.equal(coordless(dc, "DC", "DC"), false,
    "never strips to empty");
});
