// Centroid forwarding (zz-suburb-center-forward-0155 H1-H5, T1-T5):
// only a public 2dp place centroid, asserted coordSource:"centroid"
// at the call site, may ride a /source URL. Anything finer, mistyped,
// untagged, zero-axis, or half a pair is omitted (metro membership
// stands) — never rounded-and-forwarded, never logged.
// Run: node --test src/encore-center-forward.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createApi, canonicalCentroid, EVENT_SOURCES }
  from "./encore-api-shim.js";

const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});
const applied = { radiusApplied: true, radiusMiles: 50,
  festivalRadiusMiles: 100, centerBasis: "centroid" };
const metro = { radiusApplied: false, radiusMiles: null,
  festivalRadiusMiles: null, centerBasis: "none" };
const empty = (radius) => jsonRes({ status: "empty", events: [],
  degraded: false, notes: [], ...radius });
const SLUGS = ["songkick", "eventbrite", "stubhub", "jambase", "dice", "ticketweb", "venue"];

async function run(args, radius = applied) {
  const calls = [];
  const api = createApi({
    fetchImpl: async (url) => { calls.push(url); return empty(radius); },
  });
  const result = await api.getEvents(args);
  return { calls, result };
}

test("T1 canonical forwarding: exact URLs, EVENT_SOURCES order, applied aggregate", async () => {
  assert.deepEqual(EVENT_SOURCES.map(([slug]) => slug), SLUGS);
  const { calls, result } = await run({ city: "Denver", state: "CO",
    lat: 39.74, lng: -104.99, coordSource: "centroid" });
  assert.deepEqual(calls, SLUGS.map((slug) =>
    `/api/source/${slug}?city=Denver&state=CO&lat=39.74&lng=-104.99`));
  assert.deepEqual(
    [result.radiusApplied, result.radiusMiles,
     result.festivalRadiusMiles, result.centerBasis, result.radiusScope],
    [true, 50, 100, "centroid", "radius"]);
  // Full param order: city,state,start,end,q,lat,lng,force — force last.
  const full = await run({ city: "Denver", state: "CO",
    startDate: "2026-12-20", endDate: "2026-12-31",
    artistQuery: "Diplo", forceRefresh: true,
    lat: 39.74, lng: -104.99, coordSource: "centroid" });
  assert.deepEqual(full.calls, SLUGS.map((slug) =>
    `/api/source/${slug}?city=Denver&state=CO&start=2026-12-20` +
    `&end=2026-12-31&q=diplo&lat=39.74&lng=-104.99&force=1`));
});

test("T2 trailing-zero canonical form: 33.40 / -112.10, never 33.4", async () => {
  const { calls } = await run({ city: "Phoenix", state: "AZ",
    lat: 33.4, lng: -112.1, coordSource: "centroid" });
  assert.deepEqual(calls, SLUGS.map((slug) =>
    `/api/source/${slug}?city=Phoenix&state=AZ&lat=33.40&lng=-112.10`));
});

test("T3 tripwire table: omit both params, metro aggregate, gate null", async () => {
  const cases = [
    ["precise >2dp", { lat: 39.739236, lng: -104.990251, coordSource: "centroid" }],
    ["tag missing", { lat: 39.74, lng: -104.99 }],
    ["user tag", { lat: 39.74, lng: -104.99, coordSource: "user" }],
    ["string coords", { lat: "39.74", lng: "-104.99", coordSource: "centroid" }],
    ["NaN", { lat: NaN, lng: -104.99, coordSource: "centroid" }],
    ["out of range", { lat: 91, lng: -104.99, coordSource: "centroid" }],
    ["zero lat", { lat: 0, lng: -104.99, coordSource: "centroid" }],
    ["zero lng", { lat: 39.74, lng: 0, coordSource: "centroid" }],
    ["half-pair", { lat: 39.74, coordSource: "centroid" }],
  ];
  for (const [label, coords] of cases) {
    const { calls, result } = await run(
      { city: "Denver", state: "CO", ...coords }, metro);
    assert.equal(calls.length, SLUGS.length, label);
    for (const url of calls) {
      assert.ok(!url.includes("lat="), `${label}: ${url}`);
      assert.ok(!url.includes("lng="), `${label}: ${url}`);
    }
    assert.deepEqual(
      [result.radiusApplied, result.radiusMiles, result.centerBasis,
       result.radiusScope],
      [false, null, "none", "metro"], label);
    assert.equal(
      canonicalCentroid(coords.lat, coords.lng, coords.coordSource),
      null, label);
  }
  // Direct gate asserts: -0 rejects on either axis; valid pair returns
  // canonical 2dp strings.
  assert.equal(canonicalCentroid(-0, -104.99, "centroid"), null);
  assert.equal(canonicalCentroid(39.74, -0, "centroid"), null);
  assert.equal(canonicalCentroid(Infinity, -104.99, "centroid"), null);
  assert.deepEqual(canonicalCentroid(39.74, -104.99, "centroid"),
    { lat: "39.74", lng: "-104.99" });
  assert.deepEqual(canonicalCentroid(33.4, -112.1, "centroid"),
    { lat: "33.40", lng: "-112.10" });
});

test("T4 legacy no-coord call: URLs byte-identical to pre-forwarding shape", async () => {
  const { calls, result } = await run(
    { city: "Phoenix", state: "AZ" }, metro);
  assert.deepEqual(calls, SLUGS.map((slug) =>
    `/api/source/${slug}?city=Phoenix&state=AZ`));
  assert.deepEqual(
    [result.radiusApplied, result.radiusMiles, result.centerBasis,
     result.radiusScope],
    [false, null, "none", "metro"]);
});

test("T5 App static pins: one centroid literal, key carries centroid, no user cell", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.equal(app.match(/coordSource:\s*"centroid"/g)?.length, 1);
  const keyLine = app.split("\n")
    .find((line) => line.includes("const eventsKey ="));
  assert.ok(keyLine?.includes("place.lat, place.lng"), keyLine);
  const start = app.indexOf("return api.getEvents({");
  assert.ok(start >= 0);
  const block = app.slice(start, app.indexOf("});", start));
  assert.ok(block.includes("lat: place.lat"), block);
  assert.ok(block.includes("lng: place.lng"), block);
  assert.ok(!block.includes("coords"), block);
  // H5 grep gate over product src/ (test files excluded: a stale
  // phrase in a test comment is not product copy, and packet forbids
  // test edits outside this file). Phrases built dynamically so this
  // file never carries them literally.
  const stale = ["forwards no " + "coordinates",
    "no coords " + "forwarded",
    "forwards no caller " + "coordinates"];
  for (const name of readdirSync(new URL(".", import.meta.url))) {
    if (!/\.(js|ts|tsx)$/.test(name) || name.endsWith(".test.mjs"))
      continue;
    const text = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    for (const phrase of stale)
      assert.ok(!text.includes(phrase), `${name}: stale H5 phrase`);
  }
});
