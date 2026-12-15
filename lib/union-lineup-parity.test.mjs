// Parity vectors for unionLineup core + unionInto wrapper
// (zz-unionlineup-helper-1800.md sections 3-5): one shared table executed
// against BOTH implementations (server lib/zz-source-adapters.js and
// client src/encore-merge.js) asserting deep equality with the expected
// lineup fields, plus festival-patch vectors, mergeEvents parity, lane
// wiring at the server discard points, and textual identity of the two
// helper copies. Run: node --test lib/union-lineup-parity.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  unionLineup as serverUnion, unionInto as serverInto, getSourceEvents,
} from "./zz-source-adapters.js";
import {
  unionLineup as clientUnion, unionInto as clientInto, mergeEvents,
} from "../src/encore-merge.js";

const ev = (over = {}) => ({
  name: "Show Name", artist: "Headliner", venue: "The Venue",
  artists: [], lineupCount: 0, lineupStatus: "headliner-only",
  lineupSources: [], isFestival: false, festivalBasis: "none",
  festivalSignals: [], editionYear: null, vlogEligible: false, ...over,
});
const acts = (n, p = "Act") =>
  Array.from({ length: n }, (_, i) => `${p} ${String(i + 1).padStart(3, "0")}`);
const LONG_HEADLINER = "A Very Long Headliner Name That Keeps Going On"; // 47 chars, junk-shaped

// [label, winner, loser, opts, expected {artists, lineupCount, lineupStatus, lineupSources}]
const VECTORS = [
  ["empty+empty", ev(), ev(), {},
    { artists: [], lineupCount: 0, lineupStatus: "headliner-only", lineupSources: [] }],
  ["empty+rich", ev(), ev({ artist: "A Act", artists: ["A Act", "B Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: ["Songkick"] }), {},
    { artists: ["A Act", "B Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: ["Songkick"] }],
  ["rich+empty", ev({ artists: ["A Act", "B Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: ["JamBase"] }), ev(), {},
    { artists: ["A Act", "B Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: ["JamBase"] }],
  ["headliner-only pair unions to listed, no fabricated source",
    ev({ artists: ["Headliner"], lineupCount: 1 }),
    ev({ artist: "X Act", artists: ["X Act"], lineupCount: 1 }), {},
    { artists: ["Headliner", "X Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: [] }],
  ["title-as-artist loser: title dropped, count decremented (G-FESTNAME-1)",
    ev({ name: "Big Fest", artist: "Big Fest", isFestival: true, festivalBasis: "source-type" }),
    ev({ name: "Big Fest", artist: "Big Fest", isFestival: true, artists: ["Big Fest", "X Act"], lineupCount: 2 }),
    { includeLoserArtist: true },
    { artists: ["X Act"], lineupCount: 1, lineupStatus: "headliner-only", lineupSources: [] }],
  ["detected festival: real headliner kept, title entry dropped (G-FESTNAME-2)",
    ev({ name: "Big Fest", artist: "Real Headliner", isFestival: true, festivalBasis: "detected",
      artists: ["Real Headliner", "Big Fest", "Opener"], lineupCount: 3, lineupStatus: "listed" }),
    ev({ artist: "Second", artists: ["Second"], lineupCount: 1 }), {},
    { artists: ["Real Headliner", "Opener", "Second"], lineupCount: 3, lineupStatus: "listed", lineupSources: [] }],
  ["junk-shaped headliner kept (exemption), junk non-headliner dropped (G-JUNK-1)",
    ev({ artist: LONG_HEADLINER, artists: [LONG_HEADLINER, "Opener"], lineupCount: 2, lineupStatus: "listed" }),
    ev({ artist: "Other", artists: ["Someone Tour", "Other"], lineupCount: 2 }), {},
    { artists: [LONG_HEADLINER, "Opener", "Other"], lineupCount: 3, lineupStatus: "listed", lineupSources: [] }],
  ["loser junk-shaped headliner in bill kept via its own exemption",
    ev({ artists: ["Headliner"], lineupCount: 1 }),
    ev({ artist: "Loser Presents Live", artists: ["Loser Presents Live"], lineupCount: 1 }), {},
    { artists: ["Headliner", "Loser Presents Live"], lineupCount: 2, lineupStatus: "listed", lineupSources: [] }],
  ["junk synthesized candidate dropped, clean bill entry kept",
    ev({ artists: ["Headliner"], lineupCount: 1 }),
    ev({ artist: "Junky Presents", artists: ["Clean Act"], lineupCount: 1 }),
    { includeLoserArtist: true },
    { artists: ["Headliner", "Clean Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: [] }],
  ["clean synthesized candidate appends after loser bill",
    ev({ artists: ["Headliner"], lineupCount: 1 }),
    ev({ artist: "Synth Act", artists: ["Clean Act"], lineupCount: 1 }),
    { includeLoserArtist: true },
    { artists: ["Headliner", "Clean Act", "Synth Act"], lineupCount: 3, lineupStatus: "listed", lineupSources: [] }],
  ["synthesized candidate equal to winner name dropped",
    ev({ artists: ["Headliner"], lineupCount: 1 }),
    ev({ artist: "Show Name", artists: [], lineupCount: 0 }),
    { includeLoserArtist: true },
    { artists: ["Headliner"], lineupCount: 1, lineupStatus: "headliner-only", lineupSources: [] }],
  ["synthesized candidate equal to winner venue dropped",
    ev({ artists: ["Headliner"], lineupCount: 1 }),
    ev({ artist: "The Venue", artists: [], lineupCount: 0 }),
    { includeLoserArtist: true },
    { artists: ["Headliner"], lineupCount: 1, lineupStatus: "headliner-only", lineupSources: [] }],
  ["no synthesized candidate without the opt",
    ev({ artists: ["Headliner"], lineupCount: 1 }),
    ev({ artist: "Synth Act", artists: ["Clean Act"], lineupCount: 1 }), {},
    { artists: ["Headliner", "Clean Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: [] }],
  ["venue-named entry dropped winner-relative",
    ev({ venue: "Red Rocks", artists: ["Headliner", "Red Rocks"], lineupCount: 2 }),
    ev({ artist: "X Act", artists: ["Red Rocks", "X Act"], lineupCount: 2 }), {},
    { artists: ["Headliner", "X Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: [] }],
  ["venue-named entry kept when it is the winner artist",
    ev({ venue: "Red Rocks", artist: "Red Rocks", artists: ["Red Rocks"], lineupCount: 1 }),
    ev({ artist: "Y Act", artists: ["Y Act"], lineupCount: 1 }), {},
    { artists: ["Red Rocks", "Y Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: [] }],
  ["The/case/diacritic collapse, first display form wins (G-DEDUP-1)",
    ev({ artist: "The Björk", artists: ["The Björk", "AC/DC"], lineupCount: 2, lineupStatus: "listed" }),
    ev({ artist: "bjork", artists: ["bjork"], lineupCount: 1 }), {},
    { artists: ["The Björk", "AC/DC"], lineupCount: 2, lineupStatus: "listed", lineupSources: [] }],
  ["duplicate-collapsed entries do not decrement count (partial honesty)",
    ev({ artists: ["A Act", "B Act"], lineupCount: 2, lineupStatus: "listed" }),
    ev({ artist: "a act", artists: ["a act", "b act", "A Act"], lineupCount: 3 }), {},
    { artists: ["A Act", "B Act"], lineupCount: 3, lineupStatus: "partial", lineupSources: [] }],
  ["119+5 cap overflow: shown 120, count 124, partial (G-CAP-1)",
    ev({ artists: acts(119), lineupCount: 119, lineupStatus: "listed", lineupSources: ["Songkick"] }),
    ev({ artist: "New 1", artists: acts(5, "New"), lineupCount: 5, lineupStatus: "listed" }), {},
    { artists: [...acts(119), "New 001"], lineupCount: 124, lineupStatus: "partial", lineupSources: ["Songkick"] }],
  ["partial side count 150 stays partial (G-CAP-2)",
    ev({ artists: acts(120), lineupCount: 150, lineupStatus: "partial" }),
    ev({ artist: "New Act", artists: ["New Act"], lineupCount: 1 }), {},
    { artists: acts(120), lineupCount: 150, lineupStatus: "partial", lineupSources: [] }],
  ["sources []+label", ev({ artists: ["Headliner"], lineupCount: 1 }),
    ev({ artist: "X Act", artists: ["X Act"], lineupCount: 1, lineupSources: ["JamBase"] }), {},
    { artists: ["Headliner", "X Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: ["JamBase"] }],
  ["sources label+label order-preserving, junk entries skipped (G-SOURCES-1)",
    ev({ artists: ["Headliner"], lineupCount: 1, lineupSources: ["Songkick"] }),
    ev({ artist: "X Act", artists: ["X Act"], lineupCount: 1, lineupSources: ["JamBase", "Songkick", "", 42] }), {},
    { artists: ["Headliner", "X Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: ["Songkick", "JamBase"] }],
  ["winner-first order, roles swapped (order/set determinism)",
    ev({ artists: ["Headliner", "X Act"], lineupCount: 2, lineupStatus: "listed" }),
    ev({ artist: "Y Act", artists: ["Headliner", "Y Act"], lineupCount: 2 }), {},
    { artists: ["Headliner", "X Act", "Y Act"], lineupCount: 3, lineupStatus: "listed", lineupSources: [] }],
  ["winner-first order, mirror grouping",
    ev({ artist: "Y Act", artists: ["Headliner", "Y Act"], lineupCount: 2, lineupStatus: "listed" }),
    ev({ artists: ["Headliner", "X Act"], lineupCount: 2 }), {},
    { artists: ["Headliner", "Y Act", "X Act"], lineupCount: 3, lineupStatus: "listed", lineupSources: [] }],
  ["sparse records never throw; missing count reads as bill length",
    {}, { artists: ["A Act", "B Act"], lineupSources: "nope" }, {},
    { artists: ["A Act", "B Act"], lineupCount: 2, lineupStatus: "listed", lineupSources: [] }],
  ["non-string/empty/punctuation candidates skipped, display trimmed",
    ev({ artists: [42, " Real Act "], lineupCount: 2 }),
    ev({ artist: "The", artists: ["The", "!!!", "  "], lineupCount: 0 }), {},
    { artists: ["Real Act"], lineupCount: 3, lineupStatus: "partial", lineupSources: [] }],
  ["dropped candidate does not claim its key",
    ev({ artists: ["A w/ B"], lineupCount: 1 }),
    ev({ artist: "A W B", artists: ["A W B"], lineupCount: 1 }), {},
    { artists: ["A W B"], lineupCount: 1, lineupStatus: "headliner-only", lineupSources: [] }],
  ["single-artist lane no-op: artists [name] passes through (Q-SINGLE-1)",
    ev({ name: "Solo", artist: "Solo", artists: ["Solo"], lineupCount: 1 }),
    ev({ name: "Solo", artist: "Solo", artists: ["Solo"], lineupCount: 1 }), {},
    { artists: ["Solo"], lineupCount: 1, lineupStatus: "headliner-only", lineupSources: [] }],
  ["either-side partial stays partial even when shown reaches count",
    ev({ artists: ["A Act", "B Act"], lineupCount: 2, lineupStatus: "partial" }),
    ev({ artist: "C Act", artists: ["C Act"], lineupCount: 1 }), {},
    { artists: ["A Act", "B Act", "C Act"], lineupCount: 3, lineupStatus: "partial", lineupSources: [] }],
];

for (const [label, winner, loser, opts, expected] of VECTORS) {
  test(`parity vector: ${label}`, () => {
    const wSnap = structuredClone(winner), lSnap = structuredClone(loser);
    assert.deepEqual(serverUnion(winner, loser, opts), expected, "server core");
    assert.deepEqual(clientUnion(winner, loser, opts), expected, "client core");
    assert.deepEqual(winner, wSnap, "winner unmutated");
    assert.deepEqual(loser, lSnap, "loser unmutated");
  });
}

test("parity: unionInto monotonic festival patch, both implementations", () => {
  const winner = ev({ name: "Winner Show", venue: "Winner Venue", url: "https://w.example",
    artists: ["Headliner"], lineupCount: 1, festivalSignals: ["a"] });
  const loser = ev({ name: "Loser Show", venue: "Loser Venue", url: "https://l.example",
    artist: "X Act", artists: ["X Act"], lineupCount: 1,
    isFestival: true, festivalBasis: "detected", festivalSignals: ["b", "a"],
    vlogEligible: true, editionYear: 2026 });
  for (const into of [serverInto, clientInto]) {
    const m = into(winner, loser);
    assert.deepEqual(m.artists, ["Headliner", "X Act"]);
    assert.equal(m.isFestival, true);
    assert.equal(m.festivalBasis, "detected");
    assert.deepEqual(m.festivalSignals, ["a", "b"]);
    assert.equal(m.vlogEligible, true);
    assert.equal(m.editionYear, 2026);
    // Winner labels never transplanted over.
    assert.equal(m.name, "Winner Show");
    assert.equal(m.venue, "Winner Venue");
    assert.equal(m.url, "https://w.example");
    assert.notEqual(m, winner);
    assert.notEqual(m.artists, winner.artists);
  }
  // Basis resolution: source-type either side wins; isFestival with
  // basis "none" resolves to "detected", never propagates "none".
  for (const into of [serverInto, clientInto]) {
    assert.equal(into(ev({ festivalBasis: "detected" }),
      ev({ festivalBasis: "source-type" })).festivalBasis, "source-type");
    assert.equal(into(ev({ isFestival: true }), ev()).festivalBasis, "detected");
    assert.equal(into(ev(), ev()).festivalBasis, "none");
    assert.equal(into(ev(), ev()).isFestival, false);
  }
});

test("parity: unionInto vlog-only patch leaves host classification standing", () => {
  const host = ev({ name: "Big Fest", artist: "Big Fest", isFestival: true,
    festivalBasis: "source-type", festivalSignals: ["host"], editionYear: 2026,
    artists: ["Headliner B"], lineupCount: 1 });
  const club = ev({ artist: "Club Act", artists: ["Club Act"], lineupCount: 1,
    festivalBasis: "detected", festivalSignals: ["club"], editionYear: 2025,
    vlogEligible: true });
  for (const into of [serverInto, clientInto]) {
    const m = into(host, club, { includeLoserArtist: true, festivalMerge: "vlog-only" });
    assert.equal(m.vlogEligible, true);
    assert.equal(m.isFestival, true);
    assert.equal(m.festivalBasis, "source-type");
    assert.deepEqual(m.festivalSignals, ["host"]);
    assert.equal(m.editionYear, 2026);
    assert.deepEqual(m.artists, ["Headliner B", "Club Act"]);
  }
});

test("mergeEvents parity: detected headliner kept, title dropped, junk headliner kept", () => {
  const fest = ev({ name: "Big Fest", artist: "Real Headliner", isFestival: true,
    festivalBasis: "detected", artists: ["Real Headliner", "Big Fest"],
    lineupCount: 2, lineupStatus: "listed", source: "Songkick",
    date: "2026-12-20", url: "https://example.com/fest", price: null });
  const other = ev({ artist: "Opener", artists: ["Opener"], lineupCount: 1,
    source: "JamBase", date: "2026-12-20", url: "https://example.com/other", price: null });
  const m = mergeEvents(fest, other);
  assert.deepEqual(m.artists, ["Real Headliner", "Opener"]);
  assert.equal(m.festivalBasis, "detected");
  const junk = mergeEvents(
    ev({ artist: LONG_HEADLINER, artists: [LONG_HEADLINER], lineupCount: 1,
      source: "Songkick", date: "2026-12-20", url: "https://example.com/a", price: null }),
    ev({ artist: "Opener", artists: ["Opener"], lineupCount: 1,
      source: "JamBase", date: "2026-12-20", url: "https://example.com/b", price: null }));
  assert.deepEqual(junk.artists, [LONG_HEADLINER, "Opener"]);
});

test("textual identity: helper block, norm/stripThe, junk, cap in both modules", () => {
  const s = readFileSync(new URL("./zz-source-adapters.js", import.meta.url), "utf8");
  const c = readFileSync(new URL("../src/encore-merge.js", import.meta.url), "utf8");
  const helper = (t) => t.slice(t.indexOf("// unionLineup core"),
    t.indexOf("\n}\n", t.indexOf("return { ...w,")) + 3);
  assert.equal(helper(s), helper(c));
  const seg = (t, a, b) => t.slice(t.indexOf(a), t.indexOf(b, t.indexOf(a)));
  assert.equal(seg(s, "export const norm", "export const slugify"),
    seg(c, "export const norm", "\nconst LINEUP_CAP"));
  assert.equal(seg(s, "const isJunkPerformer", "function performersFrom").trim(),
    seg(c, "const isJunkPerformer", "// unionLineup").trim());
  assert.ok(s.includes("const LINEUP_CAP = 120;") && c.includes("const LINEUP_CAP = 120;"));
});

// ---- Lane wiring at the server discard points (mock fetch, no network) --
const NOW = Date.parse("2026-12-14T18:00:00Z");
const res = (status, text) => ({ status, ok: status === 200, text: async () => text, body: null });
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const router = (routes) => async (url) => {
  for (const [needle, reply] of routes)
    if (String(url).includes(needle)) return reply;
  return res(404, "not mocked");
};
const skEvent = ({ city = "Tempe", opener = "Opener One", image = null } = {}) => ({
  "@type": "MusicEvent", name: "Test Artist @ The Venue",
  startDate: "2026-12-20T20:00:00", endDate: "2026-12-20T23:00:00",
  url: "https://www.songkick.com/concerts/1-test",
  performer: [{ name: "Test Artist" }, { name: opener }],
  location: { name: "The Venue", address: { addressLocality: city, addressRegion: "AZ" },
    geo: { latitude: 33.45, longitude: -112.07 } },
  image,
});
const skRouter = (events) => router([
  ["songkick.com/search", res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`)],
  ["metro-areas/23068", res(200, ld(events))],
]);
const PHX = { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 };

test("lane by-id union: discarded copy's opener survives, q-independent (Q-BYID-1/Q-IND-1)", async () => {
  const events = [skEvent(), skEvent({ opener: "Opener Two" })];
  for (const q of [undefined, "Opener Two", "Opener One", "Test Artist"]) {
    const r = await getSourceEvents("songkick", { ...PHX, q },
      { fetchImpl: skRouter(events), now: NOW });
    assert.equal(r.count, 1, `q=${q}`);
    assert.deepEqual(r.events[0].artists, ["Test Artist", "Opener One", "Opener Two"]);
    assert.equal(r.events[0].lineupCount, 3);
    assert.equal(r.events[0].lineupStatus, "listed");
  }
});

test("lane by-show union: prev retained keeps labels, gains bill (Q-BYSHOW-3)", async () => {
  const r = await getSourceEvents("songkick", PHX, { now: NOW,
    fetchImpl: skRouter([skEvent(), skEvent({ city: "Mesa", opener: "Opener Two" })]) });
  assert.equal(r.count, 1);
  assert.equal(r.events[0].city, "Tempe");
  assert.deepEqual(r.events[0].artists, ["Test Artist", "Opener One", "Opener Two"]);
});

test("lane by-show image eviction: winner-first bill, accumulated loser kept (Q-BYSHOW-1)", async () => {
  const r = await getSourceEvents("songkick", PHX, { now: NOW,
    fetchImpl: skRouter([skEvent(),
      skEvent({ city: "Mesa", opener: "Opener Two", image: "https://assets.sk-static.com/a.jpg" })]) });
  assert.equal(r.count, 1);
  assert.equal(r.events[0].city, "Mesa");
  assert.equal(r.events[0].image, "https://assets.sk-static.com/a.jpg");
  assert.deepEqual(r.events[0].artists, ["Test Artist", "Opener Two", "Opener One"]);
});

test("lane absorption union: browse-only act joins host bill, title not stuffed (Q-ABS-1)", async () => {
  const browse = ld([{
    "@type": "MusicEvent", name: "Winter Lights Festival",
    startDate: "2026-12-30", endDate: "2026-12-31",
    url: "https://www.jambase.com/show/wl",
    performer: [{ name: "Headliner B" }, { name: "Browse Only Act" }],
    location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" },
      geo: { latitude: 33.37, longitude: -112.31 } },
  }]) + `<a href="https://www.jambase.com/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`;
  const fest = ld([{ "@type": "Festival", name: "Winter Lights Festival",
    startDate: "2026-12-30", endDate: "2026-12-31",
    url: "https://www.jambase.com/festival/winter-lights-2026",
    performer: [{ name: "Headliner B" }, { name: "Undercard A" }],
    location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" } },
    image: "https://www.jambase.com/f-1480x832.jpg" }]);
  const fetchImpl = router([
    ["concerts/finder", res(200, fest)],
    ["concerts-in-phoenix", res(200, browse)],
    ["concerts-in-", res(200, ld([]))],
  ]);
  const r = await getSourceEvents("jambase", PHX, { fetchImpl, now: NOW });
  assert.equal(r.count, 1);
  const host = r.events[0];
  assert.equal(host.festivalBasis, "source-type");
  assert.deepEqual(host.artists, ["Headliner B", "Undercard A", "Browse Only Act"]);
  assert.equal(host.lineupCount, 3);
  assert.equal(host.lineupStatus, "listed");
  assert.deepEqual([host.lat, host.lng], [33.37, -112.31]); // geo backfill still applies
});
