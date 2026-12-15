// Venue timezone resolver tests — zz-venue-tz-resolver-1930.md §10
// (RT-1..RT-22 module-level; RT-23/24 lane fixtures and RT-25 cross-tree
// diff land with lane wiring / the space-tree port).
// Run: node --test lib/venue-timezone.test.mjs
// RT-19: re-run under TZ=America/New_York, TZ=UTC, TZ=Pacific/Kiritimati —
// identical results; the host zone must never leak in.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveVenueTimezone, mergeVenueTimezone, canonicalZone, stateAbbr,
  STATE_TZ, STATE_ABBR, CITY_TZ_OVERRIDES,
} from "./venue-timezone.js";

const R = resolveVenueTimezone;

test("RT-1 stated zone beats state map", () => {
  assert.deepEqual(R({ sourceTimezone: "America/Phoenix", state: "CO" }),
    { venueTimezone: "America/Phoenix", tzSource: "source", warnings: [] });
});

test("RT-2 alias canonicalizes per runtime tzdb, whitespace trimmed", () => {
  const r = R({ sourceTimezone: " America/Nuuk " });
  assert.equal(r.tzSource, "source");
  assert.equal(r.venueTimezone, canonicalZone("America/Nuuk")); // e.g. America/Godthab
  assert.deepEqual(r.warnings, []);
});

test("RT-3 abbreviation rejected, falls through to state (Node ICU accepts MST — shape guard)", () => {
  assert.deepEqual(R({ sourceTimezone: "MST", state: "AZ" }),
    { venueTimezone: "America/Phoenix", tzSource: "state_map", warnings: ["tz_source_invalid"] });
  for (const abbr of ["EST", "PDT", "CDT", "EST5EDT", "CST6CDT", "GMT", "UTC", "+05:00", "-07:00"]) {
    assert.equal(canonicalZone(abbr), null, abbr);
  }
});

test("RT-4 Etc/GMT+n rejected as fixed offset, falls through", () => {
  assert.deepEqual(R({ sourceTimezone: "Etc/GMT+5", city: "Chicago", state: "IL" }),
    { venueTimezone: "America/Chicago", tzSource: "state_map", warnings: ["tz_source_invalid"] });
  assert.equal(canonicalZone("Etc/UTC"), null);
});

test("RT-5 invalid stated zone, nothing else -> unknown with both warnings", () => {
  assert.deepEqual(R({ sourceTimezone: "Not/AZone" }),
    { venueTimezone: null, tzSource: "unknown", warnings: ["tz_source_invalid", "tz_unknown"] });
});

test("RT-6 coords + injected lookup -> venue_coords, beats state", () => {
  const r = R({ lat: 39.7, lng: -105.0, state: "AZ" },
    { coordsToTimezone: () => "America/Denver" });
  assert.deepEqual(r, { venueTimezone: "America/Denver", tzSource: "venue_coords", warnings: [] });
});

test("RT-7 coords without injected lookup: rung 2 inert", () => {
  assert.deepEqual(R({ lat: 39.7, lng: -105.0, state: "AZ" }),
    { venueTimezone: "America/Phoenix", tzSource: "state_map", warnings: [] });
});

test("RT-8 (0,0)/NaN/out-of-range/string coords: lookup never consulted", () => {
  for (const [lat, lng] of [[0, 0], [NaN, -105], [91, 0], [33, -181], [Infinity, 0], ["33.4", -112]]) {
    let calls = 0;
    const r = R({ lat, lng, state: "AZ" },
      { coordsToTimezone: () => { calls++; return "America/Denver"; } });
    assert.equal(calls, 0, `${lat},${lng}`);
    assert.equal(r.venueTimezone, "America/Phoenix");
    assert.equal(r.tzSource, "state_map");
  }
});

test("rung 2 lookup returning invalid/null or throwing falls through silently", () => {
  for (const lookup of [() => "MST", () => null, () => 42, () => { throw new Error("x"); }]) {
    assert.deepEqual(R({ lat: 33.4, lng: -112.1, state: "AZ" }, { coordsToTimezone: lookup }),
      { venueTimezone: "America/Phoenix", tzSource: "state_map", warnings: [] });
  }
});

test("RT-9 city override hits, both spellings", () => {
  for (const input of [{ city: "Pensacola", state: "FL" }, { city: " pensacola ", state: "florida" }]) {
    assert.deepEqual(R(input),
      { venueTimezone: "America/Chicago", tzSource: "city_map", warnings: [] });
  }
  assert.equal(R({ city: "Coeur d'Alene.", state: "ID" }).venueTimezone, "America/Los_Angeles");
  assert.equal(R({ city: "Window Rock", state: "AZ" }).venueTimezone, "America/Denver");
});

test("RT-10 no dead city entry: Miami resolves via state", () => {
  assert.deepEqual(R({ city: "Miami", state: "FL" }),
    { venueTimezone: "America/New_York", tzSource: "state_map", warnings: [] });
});

test("RT-11 city alone never hits rung 3a", () => {
  const r = R({ city: "Pensacola" });
  assert.notEqual(r.tzSource, "city_map");
  assert.deepEqual(r, { venueTimezone: null, tzSource: "unknown", warnings: ["tz_unknown"] });
});

test("RT-12 same city name, different states resolve independently", () => {
  assert.equal(R({ city: "Kansas City", state: "KS" }).venueTimezone, "America/Chicago");
  assert.equal(R({ city: "Kansas City", state: "MO" }).venueTimezone, "America/Chicago");
  assert.equal(R({ city: "Kansas City", state: "KS" }).tzSource, "state_map");
  // Portland: no cross-state city hit either.
  assert.equal(R({ city: "Portland", state: "OR" }).venueTimezone, "America/Los_Angeles");
  assert.equal(R({ city: "Portland", state: "ME" }).venueTimezone, "America/New_York");
});

test("RT-13 state code/full-name/case normalization incl. RI + territories", () => {
  for (const state of ["ny", " New York ", "RI"]) {
    assert.deepEqual(R({ state }),
      { venueTimezone: "America/New_York", tzSource: "state_map", warnings: [] }, state);
  }
  assert.equal(R({ state: "PR" }).venueTimezone, "America/Puerto_Rico");
  assert.equal(R({ state: "GU" }).venueTimezone, "Pacific/Guam");
  assert.equal(R({ state: "Puerto Rico" }).tzSource, "state_map");
});

test("state_map output is Intl-canonical (IN/KY table spellings canonicalize)", () => {
  assert.equal(R({ state: "IN" }).venueTimezone, "America/Indianapolis");
  assert.equal(R({ state: "KY" }).venueTimezone, "America/Louisville");
});

test("RT-14 unknown state / null / empty -> unknown, never Denver/UTC", () => {
  for (const input of [{ state: "XX" }, { state: null }, {}, null, undefined, 42, "AZ"]) {
    assert.deepEqual(R(input),
      { venueTimezone: null, tzSource: "unknown", warnings: ["tz_unknown"] }, JSON.stringify(input));
  }
});

test("RT-15 search metro last resort, flagged tz_inferred", () => {
  assert.deepEqual(R({ searchPlace: { city: "Phoenix", state: "AZ" } }),
    { venueTimezone: "America/Phoenix", tzSource: "search_metro", warnings: ["tz_inferred"] });
  // Search place itself goes through 3a/3b (Pensacola correction applies).
  assert.equal(R({ searchPlace: { city: "Pensacola", state: "FL" } }).venueTimezone, "America/Chicago");
});

test("RT-16 venue state beats search metro, no tz_inferred", () => {
  assert.deepEqual(R({ state: "CO", searchPlace: { state: "AZ" } }),
    { venueTimezone: "America/Denver", tzSource: "state_map", warnings: [] });
});

test("RT-17 every STATE_ABBR code + DC + territories resolves via rung 3b; STATE_TZ covers key set", () => {
  const codes = new Set(Object.values(STATE_ABBR));
  assert.equal(Object.keys(STATE_TZ).length, 57);
  for (const code of codes) assert.ok(code in STATE_TZ, code);
  for (const code of Object.keys(STATE_TZ)) {
    const r = R({ state: code });
    assert.ok(r.venueTimezone, code);
    assert.equal(r.tzSource, "state_map", code);
    assert.equal(r.venueTimezone, canonicalZone(STATE_TZ[code]), code);
  }
});

test("RT-18 city table: no dead entries, canonical zones, real state codes, all resolve city_map", () => {
  for (const [key, zone] of Object.entries(CITY_TZ_OVERRIDES)) {
    const [city, st] = key.split("|");
    assert.ok(st in STATE_TZ, key);
    assert.notEqual(canonicalZone(zone), canonicalZone(STATE_TZ[st]), `dead entry ${key}`);
    assert.equal(canonicalZone(zone), zone, `non-canonical ${key}`);
    const r = R({ city, state: st });
    assert.equal(r.tzSource, "city_map", key);
    assert.equal(r.venueTimezone, zone, key);
  }
});

test("RT-20 non-string garbage: no throw, no coercion", () => {
  assert.deepEqual(R({ sourceTimezone: 42, state: {}, city: [], lat: "33.4", lng: {} }),
    { venueTimezone: null, tzSource: "unknown", warnings: ["tz_unknown"] });
  assert.equal(stateAbbr(42), null);
  assert.equal(canonicalZone(42), null);
  assert.equal(canonicalZone(""), null);
  assert.equal(canonicalZone("  "), null);
});

test("RT-21 merge: rung-1 copy beats rung-3b copy, no re-resolution", () => {
  const a = R({ sourceTimezone: "America/Phoenix" });
  const b = R({ state: "CO" });
  assert.deepEqual(mergeVenueTimezone([b, a]),
    { venueTimezone: "America/Phoenix", tzSource: "source", warnings: [] });
  // tz_unknown/tz_inferred dropped when winner makes them false.
  const c = R({});
  const d = R({ searchPlace: { state: "AZ" } });
  assert.deepEqual(mergeVenueTimezone([c, d]),
    { venueTimezone: "America/Phoenix", tzSource: "search_metro", warnings: ["tz_inferred"] });
  assert.deepEqual(mergeVenueTimezone([c, a]).warnings, []);
});

test("RT-22 merge: two rung-1 copies, different zones -> preferIndex winner + conflict", () => {
  const a = R({ sourceTimezone: "America/Phoenix" });
  const b = R({ sourceTimezone: "America/Denver" });
  assert.deepEqual(mergeVenueTimezone([a, b], { preferIndex: 1 }),
    { venueTimezone: "America/Denver", tzSource: "source", warnings: ["tz_source_conflict"] });
  assert.equal(mergeVenueTimezone([a, b]).venueTimezone, "America/Phoenix");
  // Same zone same rung: no conflict.
  assert.deepEqual(mergeVenueTimezone([a, a]).warnings, []);
  assert.deepEqual(mergeVenueTimezone([]),
    { venueTimezone: null, tzSource: "unknown", warnings: ["tz_unknown"] });
});

test("warnings deduped / vocabulary closed", () => {
  const allowed = new Set(["tz_source_invalid", "tz_source_conflict", "tz_inferred", "tz_unknown"]);
  const inputs = [
    { sourceTimezone: "MST" }, { sourceTimezone: "Etc/UTC", searchPlace: { state: "AZ" } },
    {}, { state: "AZ" }, { city: "Pensacola", state: "FL" },
  ];
  for (const i of inputs) {
    const { warnings } = R(i);
    assert.equal(new Set(warnings).size, warnings.length);
    for (const w of warnings) assert.ok(allowed.has(w), w);
  }
});
