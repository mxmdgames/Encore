// Two-tier placeholder predicate tests
// (zz-saved-healing-edge.md §5/§6, zz-placeholder-venue-1840.md §5,
// zz-placeholder-vectors.md §3).
// Run: node --test src/encore-placeholder-venue.test.mjs
//
// Fixtures live in the shared parity vectors file beside the module
// (encore-placeholder-venue.vectors.json), byte-identical in both
// trees; extend, never shrink silently, and mirror in the same
// change. Only what JSON cannot hold (exotic non-strings) stays
// inline here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PLACEHOLDER_VENUE_NAMES,
  STORAGE_PLACEHOLDER_PLACE_NAMES,
  normalizePlaceName,
  isPlaceholderVenue,
  isPlaceholderPlace,
  isPlaceholderCity,
  isUnambiguousPlaceholderPlace,
  displayVenueName,
} from "./encore-placeholder-venue.js";

const vectors = JSON.parse(
  readFileSync(
    new URL("./encore-placeholder-venue.vectors.json", import.meta.url),
    "utf8",
  ),
);

test("parity vectors: version + count floors (extend, never shrink)", () => {
  assert.equal(vectors.placeholderVersion, 1);
  assert.ok(vectors.predicate.length >= 90, "predicate vectors shrank");
  assert.ok(
    vectors.predicate.filter((v) => v.tierS && v.tierM).length >= 56,
    "both-true predicate vectors shrank",
  );
  assert.ok(
    vectors.predicate.filter((v) => !v.tierS && v.tierM).length >= 8,
    "split-tier predicate vectors shrank",
  );
  assert.ok(
    vectors.predicate.filter((v) => !v.tierS && !v.tierM).length >= 26,
    "real-name predicate vectors shrank",
  );
  assert.ok(vectors.normalize.length >= 10, "normalize vectors shrank");
  assert.ok(vectors.display.length >= 7, "display vectors shrank");
  assert.ok(vectors.nonStrings.length >= 7, "nonStrings vectors shrank");
  assert.ok(vectors.tierMNames.length >= 41, "tierMNames shrank");
  assert.ok(vectors.tierSNames.length >= 37, "tierSNames shrank");
  const inputs = vectors.predicate.map((v) => JSON.stringify(v.input));
  assert.equal(new Set(inputs).size, inputs.length, "predicate inputs unique");
  for (const v of vectors.predicate)
    assert.ok(!(v.tierS && !v.tierM), `S=>M ${JSON.stringify(v.input)}`);
});

// Tier S true => stored venue null; Tier M true => no maps link,
// display guard copy. Kept-but-suppressed rows (bare "Unknown" etc.)
// are the point of the split: preserve data, suppress the link.
test("predicate vectors: Tier S (storage) and Tier M (maps/display) columns", () => {
  for (const { input, tierS, tierM } of vectors.predicate) {
    assert.equal(
      isUnambiguousPlaceholderPlace(input),
      tierS,
      `Tier S ${JSON.stringify(input)}`,
    );
    assert.equal(isPlaceholderVenue(input), tierM, `Tier M ${JSON.stringify(input)}`);
    assert.equal(isPlaceholderPlace(input), tierM, `place alias ${JSON.stringify(input)}`);
    assert.equal(isPlaceholderCity(input), tierM, `city alias ${JSON.stringify(input)}`);
  }
});

test("sets: snapshots deep-equal exports; Tier S drops only ambiguous bare words", () => {
  assert.deepEqual([...PLACEHOLDER_VENUE_NAMES], vectors.tierMNames);
  assert.deepEqual([...STORAGE_PLACEHOLDER_PLACE_NAMES], vectors.tierSNames);
  assert.ok(Object.isFrozen(PLACEHOLDER_VENUE_NAMES));
  assert.ok(Object.isFrozen(STORAGE_PLACEHOLDER_PLACE_NAMES));
  const dropped = PLACEHOLDER_VENUE_NAMES.filter(
    (n) => !STORAGE_PLACEHOLDER_PLACE_NAMES.includes(n),
  );
  assert.deepEqual(dropped.sort(), ["na", "none", "null", "unknown"]);
  // Every exact set member matches its tier; ambiguous words only Tier M.
  for (const name of STORAGE_PLACEHOLDER_PLACE_NAMES) {
    assert.equal(isUnambiguousPlaceholderPlace(name), true, `S exact ${name}`);
    assert.equal(isPlaceholderVenue(name), true, `M exact ${name}`);
  }
  for (const name of ["unknown", "none", "null", "na"]) {
    assert.equal(isUnambiguousPlaceholderPlace(name), false, `S keeps ${name}`);
    assert.equal(isPlaceholderVenue(name), true, `M suppresses ${name}`);
  }
});

test("non-string vectors: both tiers true, normalize null, display guard", () => {
  for (const v of vectors.nonStrings) {
    assert.equal(isPlaceholderVenue(v), true, JSON.stringify(v));
    assert.equal(isUnambiguousPlaceholderPlace(v), true, JSON.stringify(v));
    assert.equal(normalizePlaceName(v), null, JSON.stringify(v));
    assert.equal(displayVenueName(v), "Venue to be announced", JSON.stringify(v));
  }
});

// Hosting-only coverage: values JSON cannot represent.
test("exotic non-strings are placeholders in both tiers, never throw", () => {
  const inputs = [
    undefined, NaN, new String("TBA"), Symbol("tba"), 10n, () => "TBA",
    { toString() { throw new Error("must not be called"); } },
  ];
  for (const v of inputs) {
    assert.equal(isPlaceholderVenue(v), true, String(typeof v));
    assert.equal(isUnambiguousPlaceholderPlace(v), true, String(typeof v));
    assert.equal(normalizePlaceName(v), null, String(typeof v));
  }
});

test("normalize vectors: exact form, suffixes not stripped", () => {
  for (const { input, expected } of vectors.normalize) {
    assert.equal(
      normalizePlaceName(input),
      expected,
      `normalize ${JSON.stringify(input)}`,
    );
  }
});

test("display vectors: Tier M guard copy, original form preserved", () => {
  for (const { input, expected } of vectors.display) {
    assert.equal(
      displayVenueName(input),
      expected,
      `display ${JSON.stringify(input)}`,
    );
  }
});
