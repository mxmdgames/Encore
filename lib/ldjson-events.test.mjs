// LD-JSON drift fixtures (zz-ldjson-parser-1810.md §5,
// zz-ldjson-fixtures.md). Shared vectors are the artifact-mirror
// contract: same file, same cases, against either parser copy.
// node --test lib/ldjson-events.test.mjs (mock fetch, no network)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  getSourceEvents, _resetStateForTest,
  ldJsonEvents, ldJsonEmptyShapeValid,
} from "./zz-source-adapters.js";

const vectors = JSON.parse(readFileSync(
  new URL("./ldjson-events.vectors.json", import.meta.url), "utf8"));

test("ldjson vectors: ids unique, groups sized, B/C/D currently empty", () => {
  assert.equal(vectors.version, 1);
  const ids = vectors.cases.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate case id");
  const byGroup = (g) => vectors.cases.filter((c) => c.group === g);
  assert.ok(byGroup("A").length >= 19, "group A shrank");
  for (const g of ["B", "C", "D"]) {
    assert.ok(byGroup(g).length >= 10, `group ${g} shrank`);
    // Flip condition (1810 §5): a B/C/D case may stop expecting []
    // only with an upstream capture observing that shape, and this
    // guard must be edited in the same diff so loosening is reviewed.
    for (const c of byGroup(g))
      assert.deepEqual(c.expectNames, [], `${c.id} flipped without guard edit`);
  }
});

for (const c of vectors.cases) {
  test(`ldjson ${c.id} [${c.group}] ${c.name}`, () => {
    assert.deepEqual(ldJsonEvents(c.html).map((e) => e.name), c.expectNames);
  });
}

const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;

test("ldJsonEmptyShapeValid: only parseable, untyped LD proves empty", () => {
  for (const html of [ld([]), ld({}), ld({ "@graph": [] }),
                      ld([]) + ld({}), "<html>festival</html>" + ld([])])
    assert.equal(ldJsonEmptyShapeValid(html), true, html);
  for (const html of [
    "", "<html>only festivals</html>",               // chrome word, no LD
    ld([{ "@type": "MusicEvent", name: "Club" }]),  // concerts only
    ld([{ "@type": "WebPage", name: "Chrome" }]),   // typed chrome
    ld({ "@type": "ItemList", itemListElement: [] }),
    ld({ "@type": ["Festival"], name: "Drift" }),   // array @type
    ld([[{ "@type": "Festival", name: "Nested" }]]),
    ld([]) + `<script type="application/ld+json">{"@type":</script>`,
    `<script type="application/ld+json">not json</script>`,
    `<script type='application/ld+json'>[]</script>`, // loose spelling
  ]) assert.equal(ldJsonEmptyShapeValid(html), false, html);
});

test("ldJsonEvents: raw control char in a string does not zero the block", () => {
  // TicketWeb Phoenix 2026-12-18: performer "DJ POOTIECAT\t" (literal
  // tab) invalidated the whole JSON-LD array; lane reported parse/down.
  const html = `<script type="application/ld+json">[{"@type":"Event",` +
    `"name":"130 Club","performer":[{"name":"DJ POOTIECAT\t"}]},` +
    `{"@type":"MusicEvent","name":"Second Show"}]</script>`;
  assert.deepEqual(ldJsonEvents(html).map((e) => e.name),
    ["130 Club", "Second Show"]);
  // Genuinely malformed blocks are still skipped, not salvaged.
  assert.deepEqual(ldJsonEvents(
    `<script type="application/ld+json">[{"@type":"Event",</script>`), []);
});

// ---- JamBase finder silent-empty classification (1810 §4/§6.4) ----
const NOW = Date.parse("2026-12-14T18:00:00Z");
const res = (status, text) => ({ status, ok: status === 200, text: async () => text, body: null });
const club = {
  "@type": "MusicEvent", name: "Club Act", startDate: "2026-12-20T20:00:00",
  endDate: "2026-12-20T23:00:00", url: "https://www.jambase.com/show/1",
  performer: [{ name: "Club Act" }],
  location: { name: "The Venue",
    address: { addressLocality: "Phoenix", addressRegion: "AZ" },
    geo: { latitude: 33.45, longitude: -112.07 } },
};
const fest = (over = {}) => ({
  "@type": "Festival", name: "Winter Lights Festival",
  startDate: "2026-12-30", endDate: "2026-12-31",
  url: "https://www.jambase.com/festival/winter-lights-2026",
  performer: [{ name: "Headliner B" }],
  location: { name: "Big Raceway",
    address: { addressLocality: "Avondale", addressRegion: "AZ" },
    geo: { latitude: 33.37, longitude: -112.31 } }, ...over,
});
const browsePage = ld([club]) +
  `<a href="https://www.jambase.com/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`;
async function runFinder(finderBody) {
  _resetStateForTest();
  const fetchImpl = async (url) => String(url).includes("concerts/finder")
    ? res(200, finderBody) : res(200, browsePage);
  return getSourceEvents("jambase", { city: "Phoenix", state: "AZ" },
    { fetchImpl, now: NOW });
}
beforeEach(() => _resetStateForTest());

test("finder: word-only / concerts-only / drift shapes = festival_lane_parse, browse survives", async () => {
  for (const [label, body] of [
    ["chrome word, no LD", "<html>only festivals</html>"],
    ["challenge chrome", "<html>Verify you are human — festival</html>"],
    ["MusicEvent only", ld([club])],
    ["ItemList Festival", ld({ "@type": "ItemList", itemListElement: [fest()] })],
    ["array @type Festival", ld([{ ...fest(), "@type": ["Festival"] }])],
    ["malformed only", `<html>festival<script type="application/ld+json">{"@type":"Festival",}</script></html>`],
    ["loose spelling", `<script type='application/ld+json'>${JSON.stringify([fest()])}</script>`],
    ["typed chrome only", ld([{ "@type": "WebPage", name: "Finder" }])],
  ]) {
    const r = await runFinder(body);
    assert.equal(r.status, "ok", label);
    assert.equal(r.degraded, true, label);
    assert.ok(r.notes.includes("festival_lane_parse"), `${label}: ${r.notes}`);
    assert.ok(r.events.some((e) => e.artist === "Club Act"), label);
    assert.ok(!r.events.some((e) => e.isFestival), label);
  }
});

test("finder: shape-valid empty and all-filtered Festival stay clean", async () => {
  for (const [label, body] of [
    ["empty array", ld([])],
    ["empty graph", ld({ "@graph": [] })],
    ["past Festival only", ld([fest({ startDate: "2026-12-01", endDate: "2026-12-02" })])],
  ]) {
    const r = await runFinder(body);
    assert.equal(r.status, "ok", label);
    assert.equal(r.degraded, false, `${label}: ${r.notes}`);
    assert.deepEqual(r.notes, [], label);
  }
  const ok = await runFinder(ld([fest()]));
  assert.ok(ok.events.some((e) => e.name === "Winter Lights Festival" && e.isFestival));
  assert.equal(ok.degraded, false);
});

test("finder: truncation voids empty proof (oversized), Festival row still succeeds", async () => {
  const PAD = `<!--${"x".repeat(2_100_000)}-->`;
  const empty = await runFinder(ld([]) + PAD);
  assert.ok(empty.notes.includes("festival_lane_oversized"), `${empty.notes}`);
  assert.equal(empty.degraded, true);
  // Partial-drift pin, unchanged: a Festival row in the retained
  // prefix succeeds with no truncation note (1810 §4).
  const partial = await runFinder(ld([fest()]) + PAD);
  assert.ok(partial.events.some((e) => e.isFestival));
  assert.equal(partial.degraded, false);
});
