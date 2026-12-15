// Disclosure co-rendering gates (0114 F1-F4; hunks 0133 H1-H4).
// Builders mint both sides of each former stack; App gates decide
// the single owner. The gate pins below land with H1-H4: until those
// hunks are applied to App.tsx the gate test is expected red, while
// the builder/template tests pass on the pre-hunk tree.
// Run: node --test src/disclosure-corendering.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { headerCount } from "./header-count.js";
import { sourceDisclosureLines, sourceStateCopy }
  from "./encore-api-shim.js";

const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
const occ = (text, needle) => text.split(needle).length - 1;

test("H1 inputs co-occur: partial/unknown mint floor AND banner", () => {
  const h = headerCount({ n: 12, raw: 12, city: "Phoenix",
    sourcesUsed: ["Songkick", "Dice"], sourcesDegraded: ["Dice"],
    sourcesSearched: ["Songkick", "Dice"] });
  const d = sourceDisclosureLines(
    [{ label: "Dice", state: "partial", count: 3 }], "Phoenix");
  assert.ok(h.floorClause.includes("Dice only partly responded"));
  assert.equal(d.hasBanner, true);
  assert.deepEqual(d.banner,
    ["Dice returned incomplete listings — some of its shows may be missing."]);
  const hu = headerCount({ n: 12, raw: 12, city: "Phoenix",
    sourcesUsed: ["Songkick"], sourcesUnknown: ["JamBase"],
    sourcesSearched: ["Songkick"] });
  const du = sourceDisclosureLines(
    [{ label: "JamBase", state: "unknown", count: 0 }], "Phoenix");
  assert.ok(hu.floorClause.includes("We couldn't check JamBase"));
  assert.deepEqual(du.banner,
    ["We couldn't check JamBase, so shows listed only there won't appear."]);
});

test("H1/H2/H3/H4 App gates pinned", () => {
  // H1: both floor sites yield to hasBanner; old gate gone.
  assert.equal(occ(app,
    "!disclosure.hasBanner ? header.floorClause"), 2);
  assert.equal(occ(app, "!partialBanner ? header.floorClause"), 0);
  // H2A: sr-only + footer gated on !provisionalCount; md alignment.
  assert.equal(occ(app, "{isMobile && !provisionalCount && ("), 1);
  assert.equal(occ(app,
    "{isMobile && !provisionalCount && events.length > 0 && ("), 1);
  assert.equal(occ(app, '"hidden md:block"'), 1);
  assert.equal(occ(app, '"hidden sm:block"'), 0);
  // H3: reserve suppression arms + heading/box on rendered lines.
  assert.ok(app.includes("reserve?.sentenceParts.suburb"));
  assert.ok(app.includes("reserve?.sentenceParts.dice"));
  assert.equal(occ(app, "(partialBanner || disclosureLines.length > 0)"), 2);
  // H4 wiring: not-covered projected from sourceStates into header.
  assert.ok(app.includes(
    'sourcesNotCovered: sourceStates\n      .filter((s) => s.state === "not-covered")'));
});

test("H3 regex targets are exact shim templates; kept variants differ", () => {
  const suburb = sourceStateCopy({ label: "JamBase", state: "partial",
    count: 2, notes: ["suburb_lane_down"] }, "Phoenix");
  assert.equal(suburb,
    "Some nearby suburb listings on JamBase couldn't be loaded.");
  assert.match(suburb,
    /^Some nearby suburb listings on .+ couldn't be loaded\.$/);
  const diceRe = /^(?:Dice returned (?:incomplete listings|more listings than we could read)|Dice had more listings than we can show at once|Some nearby suburb listings on Dice couldn't be loaded)/;
  for (const entry of [
    { label: "Dice", state: "partial", count: 1 },
    { label: "Dice", state: "partial", count: 1,
      notes: ["oversized_partial"] },
    { label: "Dice", state: "partial", count: 1, poolTruncated: true },
    { label: "Dice", state: "partial", count: 1,
      notes: ["suburb_lane_down"] },
  ]) assert.match(sourceStateCopy(entry, "Phoenix"), diceRe);
  // Distinct facts H3 must NOT suppress:
  for (const entry of [
    { label: "Dice", state: "partial", count: 1,
      notes: ["festival_lane_down"] },
    { label: "Dice", state: "partial", count: 1,
      notes: ["browse_down"] },
    { label: "Dice", state: "partial", count: 1,
      notes: ["wrong_state_rows:OR:4"] },
  ]) assert.doesNotMatch(sourceStateCopy(entry, "Phoenix"), diceRe);
});
