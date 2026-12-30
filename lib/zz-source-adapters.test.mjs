// Mock-fetch tests: node --test lib/zz-source-adapters.test.mjs (no network).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getSourceEvents, getEventLineup, _resetStateForTest, _breakerKeyForTest, festivalFields, usableImage, eventUrl, isPlaceholderImage, hasGeoPair, backfillGeoPair, backfillImage, parseAgeRestriction, ticketmasterAgeRestriction, backfillAgeRestriction, acceptEventImage, isSongkickAvatarSuspect, gateEventImages, parseDateTime, sanitizedEndDate, cityWithSource, stateWithSource } from "./zz-source-adapters.js";
import { dedupeEvents, mergeEvents } from "../src/encore-merge.js";
import { validateEvent, safeImageSrc } from "../src/encore-saved-local.js";
import { readFileSync } from "node:fs";
import { onRequestGet as sourceRoute } from "../functions/api/source/[name].js";
import { onRequestGet as lineupRoute } from "../functions/api/lineup.js";
import lineupVercel from "../api/lineup.js";
import { geocode, reverseGeocode } from "./geo.js";

const NOW = Date.parse("2026-12-14T18:00:00Z");
const res = (status, text) => ({ status, ok: status === 200, text: async () => text, body: null });
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const musicEvent = (over = {}) => ({
  "@type": "MusicEvent", name: "Test Artist @ The Venue",
  startDate: "2026-12-20T20:00:00", endDate: "2026-12-20T23:00:00",
  url: "https://www.songkick.com/concerts/1-test?utm=x",
  performer: [{ name: "Test Artist" }, { name: "Opener One" }],
  location: { name: "The Venue", address: { addressLocality: "Phoenix", addressRegion: "AZ" },
              geo: { latitude: 33.45, longitude: -112.07 } },
  image: "https://assets.sk-static.com/images/media/profile_images/artists/1/huge_avatar", ...over,
});
const router = (routes) => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    for (const [needle, reply] of routes)
      if (String(url).includes(needle)) return typeof reply === "function" ? reply(url) : reply;
    return res(404, "not mocked");
  };
  fetchImpl.calls = calls;
  return fetchImpl;
};
beforeEach(() => _resetStateForTest());

test("songkick: search->metro, past dropped, lineup, query stripped, price null", async () => {
  const fetchImpl = router([
    ["songkick.com/search", res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`)],
    ["metro-areas/23068", res(200, ld([musicEvent(),
      musicEvent({ name: "Old Act @ The Venue", startDate: "2026-12-01T20:00:00", endDate: "2026-12-01T23:00:00" })]))],
  ]);
  const r = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  const e = r.events[0];
  assert.equal(e.artist, "Test Artist"); assert.deepEqual(e.artists, ["Test Artist", "Opener One"]);
  assert.equal(e.url, "https://www.songkick.com/concerts/1-test");
  assert.equal(e.price, null); assert.equal(e.source, "Songkick"); assert.equal(e.time, "20:00");
});

test("songkick: alias metro skips search; challenge page = down/parse, never empty", async () => {
  const fetchImpl = router([["metro-areas/35130", res(200, "<html>Client Challenge</html>")]]);
  const r = await getSourceEvents("songkick", { city: "Minneapolis", state: "MN" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "parse"); assert.deepEqual(r.events, []);
  assert.ok(!fetchImpl.calls.some((u) => u.includes("/search")));
});

test("songkick: no metro = genuine empty/no_metro", async () => {
  const fetchImpl = router([["songkick.com/search", res(200, "<a href=\"/metro-areas/1-us-elsewhere\">Elsewhere, TX, US</a>")]]);
  const r = await getSourceEvents("songkick", { city: "Nowhereville", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.reason, "no_metro"); assert.equal(r.degraded, false);
});

test("jambase: browse + finder festival (artist=name, true suburb city) + suburbs deduped", async () => {
  const browse = ld([musicEvent({ name: "Club Act", url: "https://www.jambase.com/show/1",
    performer: [{ name: "Club Act" }] })]) +
    `<a href="https://www.jambase.com/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`;
  const fest = ld([{ "@type": "Festival", name: "Winter Lights Festival",
    startDate: "2026-12-30", endDate: "2026-12-31",
    url: "https://www.jambase.com/festival/winter-lights-2026",
    performer: [{ name: "Undercard A" }, { name: "Headliner B" }],
    location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" },
                geo: { latitude: 33.37, longitude: -112.31 } },
    image: "https://www.jambase.com/wp-content/uploads/f-1480x832.jpg" }]);
  const fetchImpl = router([
    ["concerts/finder", res(200, fest)],
    ["jambase.com/concerts/us/", res(200, browse)],
  ]);
  const r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  const f = r.events.find((e) => e.isFestival);
  assert.ok(f); assert.equal(f.artist, "Winter Lights Festival");
  assert.equal(f.city, "Avondale"); assert.equal(f.festivalBasis, "source-type");
  assert.equal(f.price, null); assert.match(f.image, /-480x270/);
  assert.deepEqual(f.artists, ["Undercard A", "Headliner B"]);
  assert.equal(r.events.filter((e) => e.artist === "Club Act").length, 1); // suburb dupes collapsed
});

test("jambase: finder 500 with browse ok = ok + degraded + named note", async () => {
  const fetchImpl = router([
    ["concerts/finder", res(500, "err")],
    ["jambase.com/concerts/us/", res(200, ld([musicEvent({ name: "Club Act", url: "https://www.jambase.com/show/1", performer: [{ name: "Club Act" }] })]) +
      `<a href="/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`)],
  ]);
  const r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.degraded, true);
  assert.ok(r.notes.some((n) => n.startsWith("festival_lane_")));
});

test("jambase stateless: geocode resolves state instead of silent empty", async () => {
  const fetchImpl = router([
    ["nominatim", { status: 200, ok: true, body: null, text: async () => "",
      json: async () => [{ lat: "33.4484", lon: "-112.0740", address: { city: "Phoenix", state: "Arizona" } }] }],
    ["concerts/finder", res(200, ld([]))],
    ["jambase.com/concerts/us/arizona/", res(200, ld([musicEvent({ name: "Club Act", url: "https://www.jambase.com/show/1", performer: [{ name: "Club Act" }] })]))],
  ]);
  const r = await getSourceEvents("jambase", { city: "Phoenix" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.query.state, "AZ");
  assert.ok(r.notes.includes("state_resolved_by_geocode"));
  // Internal resolveCenter lane-centering never flips the radius
  // claim: no caller center, no applied radius, null tiers.
  assert.deepEqual([r.radiusApplied, r.radiusMiles,
    r.festivalRadiusMiles, r.centerBasis], [false, null, null, "none"]);
});

test("ticketmaster: 403 = down/http_403, breaker short-circuits next call", async () => {
  const fetchImpl = router([["ticketmaster.com", res(403, "blocked")]]);
  const r1 = await getSourceEvents("ticketmaster", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r1.status, "down"); assert.equal(r1.reason, "http_403");
  const before = fetchImpl.calls.length;
  const r2 = await getSourceEvents("ticketmaster", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r2.status, "down"); assert.equal(r2.reason, "circuit_open");
  assert.equal(fetchImpl.calls.length, before);
});

// --- TM slug-state / regionless guard (zz-tm-slug-tests-1645 T1-T18,
// zz-tm-regionless-guard-1645 §5). Page-aware routing mandatory:
// "&page=2" needle before "ticketmaster.com", page 2 defaults empty so
// sighting counts are not silently doubled (T6b pins doubling).
let tmSeq = 0;
const tmRow = (name, region, over = {}) => musicEvent({
  name, performer: [{ name }],
  url: `https://www.ticketmaster.com/event/tm${++tmSeq}`,
  location: { name: `${name} Venue`,
    address: { addressLocality: "Portland", addressRegion: region } },
  ...over,
});
const tmPast = { startDate: "2026-12-01T20:00:00", endDate: "2026-12-01T23:00:00" };
const tmPage = (p) => Array.isArray(p) ? res(200, ld(p))
  : typeof p === "string" ? res(200, p) : p;
const tmFetch = (p1, p2 = [], extra = []) => router([
  ...extra,
  ["&page=2", tmPage(p2)],
  ["ticketmaster.com", tmPage(p1)],
]);
const tmGet = (fetchImpl, query = { city: "Portland", state: "ME" }) =>
  getSourceEvents("ticketmaster", query, { fetchImpl, now: NOW });
const tmExpect = (r, { status, reason, degraded, notes, count }) => {
  assert.equal(r.status, status);
  assert.equal(r.reason, reason);
  assert.equal(r.degraded, degraded);
  assert.deepEqual(r.notes, notes);
  assert.equal(r.count, count);
};

test("ticketmaster T6: wrong-state slug rows dropped, seating image nulled, mixed partial", async () => {
  const fetchImpl = tmFetch([
    musicEvent({ name: "BIG ACT - WORLD TOUR", url: "https://www.ticketmaster.com/event/1" }),
    musicEvent({ name: "Far Act", url: "https://www.ticketmaster.com/event/2",
      location: { name: "Arena", address: { addressLocality: "Portland", addressRegion: "OR" } } }),
  ]);
  const r = await getSourceEvents("ticketmaster", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  tmExpect(r, { status: "ok", reason: undefined, degraded: true,
    notes: ["wrong_state_rows:OR:1"], count: 1 });
  assert.equal(r.events[0].artist, "Big Act");
  assert.equal(r.events[0].image, null);
});

test("ticketmaster T1/T2: pure slug mismatch, sorted raw notes, sightings counted", async () => {
  const r = await tmGet(tmFetch(
    [tmRow("Wa Act", "WA"), tmRow("Or Act A", "OR"), tmRow("Or Act B", "OR")],
    [tmRow("Or Act C", "OR")]));
  tmExpect(r, { status: "empty", reason: "slug_state_mismatch", degraded: false,
    notes: ["wrong_state_rows:OR:3", "wrong_state_rows:WA:1"], count: 0 });
  const dup = tmRow("Dup Or Act", "OR");
  const r2 = await tmGet(tmFetch([dup], [dup]));
  tmExpect(r2, { status: "empty", reason: "slug_state_mismatch", degraded: false,
    notes: ["wrong_state_rows:OR:2"], count: 0 });
});

test("ticketmaster T3: unusable wrong-state rows still prove mismatch (pre-filter histogram)", async () => {
  const r = await tmGet(tmFetch([
    tmRow("Past Or", "OR", tmPast),
    tmRow("Hotel Package Wa", "WA"),
    tmRow("Travel Or", "OR", { url: "https://travel.ticketmaster.com/event/x" }),
    tmRow("Bad Date Ca", "CA", { startDate: "not-a-date" }),
    tmRow("Http Nv", "NV", { url: "http://www.ticketmaster.com/event/x" }),
    tmRow("", "OR"),
  ]));
  tmExpect(r, { status: "empty", reason: "slug_state_mismatch", degraded: false,
    notes: ["wrong_state_rows:CA:1", "wrong_state_rows:NV:1",
      "wrong_state_rows:OR:3", "wrong_state_rows:WA:1"], count: 0 });
});

test("ticketmaster T4: unusable requested-state row blocks mismatch, per filter", async () => {
  const variants = [
    tmRow("Past Me", "ME", tmPast),
    tmRow("Hotel Package Me", "ME"),
    tmRow("No Url Me", "ME", { url: undefined }),
    tmRow("Bad Date Me", "ME", { startDate: "2026-13-40T20:00:00" }),
  ];
  for (const me of variants) {
    _resetStateForTest();
    const r = await tmGet(tmFetch([me, tmRow("Usable Or", "OR")]));
    tmExpect(r, { status: "empty", reason: undefined, degraded: true,
      notes: ["wrong_state_rows:OR:1"], count: 0 });
  }
});

test("ticketmaster T5/T6b: unusable wrong row does not degrade; legacy routing doubles sightings", async () => {
  const r = await tmGet(tmFetch([tmRow("Me Survivor", "ME"), tmRow("Past Or", "OR", tmPast)]));
  tmExpect(r, { status: "ok", reason: undefined, degraded: false,
    notes: ["wrong_state_rows:OR:1"], count: 1 });
  const legacy = router([["ticketmaster.com", res(200, ld([
    musicEvent({ name: "BIG ACT - WORLD TOUR", url: "https://www.ticketmaster.com/event/1" }),
    musicEvent({ name: "Far Act", url: "https://www.ticketmaster.com/event/2",
      location: { name: "Arena", address: { addressLocality: "Portland", addressRegion: "OR" } } }),
  ]))]]);
  const r2 = await getSourceEvents("ticketmaster", { city: "Phoenix", state: "AZ" },
    { fetchImpl: legacy, now: NOW });
  tmExpect(r2, { status: "ok", reason: undefined, degraded: true,
    notes: ["wrong_state_rows:OR:2"], count: 1 });
});

test("ticketmaster T7: unknown-region variants dropped+counted, never labeled requested state", async () => {
  const loc = (address) => ({ location: { name: "Unknown Venue", address } });
  const variants = [
    tmRow("No Region", undefined, loc({ addressLocality: "Portland" })),
    tmRow("No Address", undefined, { location: { name: "Unknown Venue" } }),
    tmRow("No Location", undefined, { location: undefined }),
    tmRow("Empty Region", ""),
    tmRow("Junk Region", "XX"),
    tmRow("Prefixed Region", "US-OR"),
    tmRow("Unparseable Region", "Oregon, US"),
    tmRow("Foreign Region", "BC"),
    tmRow("Numeric Region", 42),
    tmRow("String Address", undefined, loc("Portland, ME")),
    tmRow("Array Location", undefined, { location: [
      { name: "Unknown Venue", address: { addressLocality: "Portland", addressRegion: "ME" } }] }),
    tmRow("Ongoing Unknown", undefined, {
      ...loc({ addressLocality: "Portland" }),
      startDate: "2026-12-10T20:00:00", endDate: "2026-12-20T23:00:00" }),
  ];
  for (const row of variants) {
    _resetStateForTest();
    const r = await tmGet(tmFetch([tmRow("Me Survivor", "ME"), row]));
    tmExpect(r, { status: "ok", reason: undefined, degraded: true,
      notes: ["unknown_state_dropped:1"], count: 1 });
    assert.equal(r.events[0].state, "ME", row.name);
  }
});

test("ticketmaster T8/T9/T10: unknown-only empty; unknown-raw pure; impure mismatch", async () => {
  const unknown = (name, over = {}) => tmRow(name, undefined, {
    location: { name: `${name} Venue`, address: { addressLocality: "Portland" } }, ...over });
  const r8 = await tmGet(tmFetch(
    [unknown("Unknown A"), unknown("Unknown B"), tmRow("Past Me", "ME", tmPast)]));
  tmExpect(r8, { status: "empty", reason: undefined, degraded: true,
    notes: ["unknown_state_dropped:2"], count: 0 });
  const r9 = await tmGet(tmFetch([
    tmRow("Usable Or", "OR"),
    unknown("Past Unknown", tmPast),
    unknown("Hotel Package Unknown"),
  ]));
  tmExpect(r9, { status: "empty", reason: "slug_state_mismatch", degraded: false,
    notes: ["wrong_state_rows:OR:1"], count: 0 });
  const r10 = await tmGet(tmFetch([tmRow("Usable Or", "OR"), unknown("Usable Unknown")]));
  tmExpect(r10, { status: "empty", reason: "slug_state_mismatch", degraded: true,
    notes: ["wrong_state_rows:OR:1", "unknown_state_dropped:1"], count: 0 });
  // Guard §5.3/§5.6: same unknown row both pages = 2 sightings;
  // explicit + unknown drops pinned side by side in one envelope.
  const dupU = unknown("Dup Unknown");
  const rDup = await tmGet(tmFetch([dupU], [dupU]));
  tmExpect(rDup, { status: "empty", reason: undefined, degraded: true,
    notes: ["unknown_state_dropped:2"], count: 0 });
  const rSide = await tmGet(tmFetch(
    [tmRow("Me Survivor", "ME"), tmRow("Usable Or", "OR"), unknown("Usable Unknown")]));
  tmExpect(rSide, { status: "ok", reason: undefined, degraded: true,
    notes: ["wrong_state_rows:OR:1", "unknown_state_dropped:1"], count: 1 });
});

test("ticketmaster T11/T12: page failure impurifies mismatch; canonical note order", async () => {
  for (const [p1, p2] of [[[tmRow("Usable Or", "OR")], res(500, "err")],
                           [res(500, "err"), [tmRow("Usable Or", "OR")]]]) {
    _resetStateForTest();
    const r = await tmGet(tmFetch(p1, p2));
    tmExpect(r, { status: "empty", reason: "slug_state_mismatch", degraded: true,
      notes: ["http_5xx", "wrong_state_rows:OR:1"], count: 0 });
  }
  const r12 = await tmGet(tmFetch(
    [tmRow("Me Survivor", "ME"), tmRow("Past Or", "OR", tmPast)], res(500, "err")));
  tmExpect(r12, { status: "ok", reason: undefined, degraded: true,
    notes: ["http_5xx", "wrong_state_rows:OR:1"], count: 1 });
});

test("ticketmaster T13/T14: region normalization aggregates; city/coords never rescue", async () => {
  const r = await tmGet(tmFetch([
    tmRow("Or Full", "Oregon"), tmRow("Or Lower", "or"), tmRow("Or Spaced", " OR "),
    tmRow("Me Full", "Maine"), tmRow("Me Lower", "me"),
  ]));
  tmExpect(r, { status: "ok", reason: undefined, degraded: true,
    notes: ["wrong_state_rows:OR:3"], count: 2 });
  assert.ok(r.events.every((e) => e.state === "ME"));
  const geo = { geo: { latitude: 43.66, longitude: -70.26 } };
  const drops = () => [
    tmRow("Portland Or Geo", "OR", { location: { name: "Geo Venue", ...geo,
      address: { addressLocality: "Portland", addressRegion: "OR" } } }),
    tmRow("Portland Unknown Geo", undefined, { location: { name: "Geo Venue 2", ...geo,
      address: { addressLocality: "Portland" } } }),
  ];
  // No center: elsewhere-locality in-state row survives (locality is
  // the label, state is the guard); city/coords rescue neither drop.
  const r14 = await tmGet(tmFetch([...drops(),
    tmRow("Elsewhere Me", "ME", { location: { name: "Elsewhere Venue",
      address: { addressLocality: "Bangor", addressRegion: "ME" } } })]));
  tmExpect(r14, { status: "ok", reason: undefined, degraded: true,
    notes: ["wrong_state_rows:OR:1", "unknown_state_dropped:1"], count: 1 });
  assert.equal(r14.events[0].city, "Bangor");
  assert.equal(r14.events[0].state, "ME");
  // With caller center: same lane drops (query-shape invariance);
  // survivor carries venue coords so radius membership keeps it.
  _resetStateForTest();
  const r14c = await tmGet(tmFetch([...drops(),
    tmRow("Portland Me Geo", "ME", { location: { name: "Geo Venue 3", ...geo,
      address: { addressLocality: "Portland", addressRegion: "ME" } } })]),
    { city: "Portland", state: "ME", lat: 43.66, lng: -70.26 });
  tmExpect(r14c, { status: "ok", reason: undefined, degraded: true,
    notes: ["wrong_state_rows:OR:1", "unknown_state_dropped:1"], count: 1 });
  assert.equal(r14c.events[0].state, "ME");
});

test("ticketmaster T15: stateless search keeps explicit + regionless rows, no notes", async () => {
  const nominatim = ["nominatim", { status: 200, ok: true, body: null,
    text: async () => "", json: async () => [] }];
  const r = await tmGet(tmFetch([
    tmRow("Or Row", "OR"),
    tmRow("Unknown Row", undefined, { location: { name: "Unknown Venue",
      address: { addressLocality: "Portland" } } }),
  ], [], [nominatim]), { city: "Portland" });
  tmExpect(r, { status: "ok", reason: undefined, degraded: false, notes: [], count: 2 });
  assert.equal(r.query.state, null);
  assert.deepEqual(r.events.map((e) => e.state).sort(), ["OR", null].sort());
  // City is the listing's own (§5.2 cityWithSource), never fabricated.
  assert.equal(r.events.find((e) => e.state === null).city, "Portland");
});

test("ticketmaster T16: down precedence; non-events/malformed never enter histogram", async () => {
  const cases = [
    [res(500, "err"), res(500, "err"), "http_5xx"],
    [[], res(500, "err"), "parse"],
    [[], [], "parse"],
    [ld([{ "@type": "Place", name: "Somewhere",
      address: { addressLocality: "Portland", addressRegion: "OR" } }]),
     ld([{ "@type": "Place", name: "Elsewhere",
      address: { addressLocality: "Portland", addressRegion: "OR" } }]), "parse"],
  ];
  for (const [p1, p2, reason] of cases) {
    _resetStateForTest();
    const r = await tmGet(tmFetch(p1, p2));
    assert.equal(r.status, "down"); assert.equal(r.reason, reason);
    assert.deepEqual(r.notes, []); assert.equal(r.count, 0);
  }
  const malformed = `<script type="application/ld+json">{oops</script>` +
    ld([tmRow("Usable Or", "OR")]);
  const rE = await tmGet(tmFetch(malformed));
  tmExpect(rE, { status: "empty", reason: "slug_state_mismatch", degraded: false,
    notes: ["wrong_state_rows:OR:1"], count: 0 });
  const graph = ld({ "@graph": [tmRow("Graph Or", "OR")] });
  const rG = await tmGet(tmFetch(graph));
  tmExpect(rG, { status: "empty", reason: "slug_state_mismatch", degraded: false,
    notes: ["wrong_state_rows:OR:1"], count: 0 });
});

test("ticketmaster T17/T18: post-lane q empties without minting/clearing; clean controls", async () => {
  const r17 = await tmGet(tmFetch([tmRow("Me Survivor", "ME"), tmRow("Usable Or", "OR")]),
    { city: "Portland", state: "ME", q: "zzz-no-match" });
  tmExpect(r17, { status: "empty", reason: undefined, degraded: true,
    notes: ["wrong_state_rows:OR:1"], count: 0 });
  const clean = [
    [[tmRow("Me Only", "ME")], { status: "ok", degraded: false, notes: [], count: 1 }],
    [[tmRow("Past Me", "ME", tmPast)], { status: "empty", degraded: false, notes: [], count: 0 }],
    [[tmRow("Past Me", "ME", tmPast),
      tmRow("Past Unknown", undefined, { ...tmPast, location: { name: "U Venue",
        address: { addressLocality: "Portland" } } })],
     { status: "empty", degraded: false, notes: [], count: 0 }],
  ];
  for (const [rows, exp] of clean) {
    _resetStateForTest();
    const r = await tmGet(tmFetch(rows));
    tmExpect(r, { reason: undefined, ...exp });
  }
});

test("eventbrite: valid empty results = empty; missing server data = down/parse", async () => {
  const empty = router([["eventbrite.com", res(200,
    `<script>window.__SERVER_DATA__ = ${JSON.stringify({ search_data: { events: { results: [] } } })};</script>`)]]);
  const r1 = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" }, { fetchImpl: empty, now: NOW });
  assert.equal(r1.status, "empty"); assert.equal(r1.degraded, false);
  const broken = router([["eventbrite.com", res(200, "<html>new markup</html>")]]);
  const r2 = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" }, { fetchImpl: broken, now: NOW });
  assert.equal(r2.status, "down"); assert.equal(r2.reason, "parse");
});

test("trip dates: eventbrite window goes upstream; ticketweb fetches per day", async () => {
  const eb = router([["eventbrite.com", res(200,
    `<script>window.__SERVER_DATA__ = ${JSON.stringify({ search_data: { events: { results: [] } } })};</script>`)]]);
  await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ", start: "2027-03-12", end: "2027-03-14" },
    { fetchImpl: eb, now: NOW });
  assert.ok(eb.calls.some((u) =>
    u.includes("start_date=2027-03-12") && u.includes("end_date=2027-03-14")));

  const twEvent = (date) => ({
    "@type": "MusicEvent", name: "Far Act",
    startDate: `${date}T20:00:00`, endDate: `${date}T23:00:00`,
    url: `https://www.ticketweb.com/event/far-${date}`,
    performer: [{ name: "Far Act" }],
    location: { name: "The Venue", address: "Phoenix, AZ" },
  });
  const tw = router([["ticketweb.com", (url) => {
    const d = new URL(url).searchParams.get("date");
    return res(200, ld(d ? [twEvent(d)] : []));
  }]]);
  const r = await getSourceEvents("ticketweb",
    { city: "Phoenix", state: "AZ", start: "2027-03-12", end: "2027-03-14" },
    { fetchImpl: tw, now: NOW });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.events.map((e) => e.date),
    ["2027-03-12", "2027-03-13", "2027-03-14"]);
  assert.equal(tw.calls.filter((u) => u.includes("&date=")).length, 3);

  // Dated empty is genuine empty, never down/parse.
  const twEmpty = router([["ticketweb.com", res(200, "<html>no shows</html>")]]);
  const r2 = await getSourceEvents("ticketweb",
    { city: "Phoenix", state: "AZ", start: "2027-03-12", end: "2027-03-12" },
    { fetchImpl: twEmpty, now: NOW });
  assert.equal(r2.status, "empty");
});

test("eventbrite: market parity + junk classes + stadium branch dropped, lookalikes kept", async () => {
  // zz-eventbrite-state-1725 section 2: hosting NON_CONCERT lacked the
  // artifact's six market terms, DICE_JUNK never ran on Eventbrite, and
  // isSportsFixture got venue=null so the team-at-stadium branch was dead.
  const drop = [
    // market vocab parity (artifact-only before this fix)
    "Downtown Farmers Market", "Flea Market Finds", "Spring Craft Fair",
    "Vintage Swap Meet", "Record Exchange Night", "White Elephant Sale",
    // DICE_JUNK classes, incl. probe leaks (bingo/dance/pool parties, comedy)
    "Karaoke Night", "Trivia Night", "Bingo Party", "Downtown Bar Crawl",
    "Music Networking Mixer", "Speed Dating Social", "Line Dancing Lessons",
    "Burlesque Revue", "Dance Class Social", "Open Mic Night",
    "Stand-Up Comedy Show", "Comedy Night Live", "Live Comedy Special",
    "80s Dance Party", "Rooftop Dance Parties", "Miami Pool Party",
    "Toy Drive Benefit", "Season Pass Holder Night",
  ];
  const keep = [
    ["Bloc Party", "The Van Buren"],        // bare "party" is an act name
    ["Dance Gavin Dance", "The Van Buren"], // bare "dance" likewise
    ["The Farmers", "Crescent Ballroom"],   // compound-only market terms
    ["Pool House", "Crescent Ballroom"],    // bare "pool" likewise
    ["Big Act", "State Farm Stadium"],      // stadium concert, no team name
    ["Desert Suns", "The Club"],            // team word, non-stadium venue
  ];
  const rec = (name, venue, i) => ({ name, start_date: "2026-12-20",
    start_time: "20:00:00", url: `https://www.eventbrite.com/e/${i}`,
    primary_venue: { name: venue, address: { city: "Phoenix", region: "AZ" } } });
  const results = [
    ...drop.map((name, i) => rec(name, "The Club", i)),
    // Team name alone at an arena: only the stadium branch catches this
    // (no matchup, no sport word for NON_CONCERT_RE).
    rec("Phoenix Suns", "Footprint Arena", 100),
    ...keep.map(([name, venue], i) => rec(name, venue, 200 + i)),
  ];
  const fetchImpl = router([["eventbrite.com", res(200,
    `<script>window.__SERVER_DATA__ = ${JSON.stringify(
      { search_data: { events: { results } } })};</script>`)]]);
  const r = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.events.map((e) => e.name).sort(),
    keep.map(([name]) => name).sort());
});

test("stubhub: sports filtered, concert kept link-only price null; empty grid = down", async () => {
  const grid = { eventGrids: { 0: { items: [
    { name: "Suns at Lakers", url: "https://www.stubhub.com/e/1", venueCity: "Phoenix", venueStateProvince: "AZ",
      venueName: "Arena", eventMetadata: { common: { eventStartDateTime: Date.parse("2026-12-21T03:00:00Z") } } },
    { name: "Indie Act", url: "https://www.stubhub.com/e/2", venueCity: "Phoenix", venueStateProvince: "AZ",
      venueName: "Club", eventMetadata: { common: { eventStartDateTime: Date.parse("2026-12-21T03:00:00Z") } } },
  ] } } };
  const fetchImpl = router([["stubhub.com", res(200, `<script id="index-data">${JSON.stringify(grid)}</script>`)]]);
  const r = await getSourceEvents("stubhub", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.count, 1); assert.equal(r.events[0].artist, "Indie Act");
  assert.equal(r.events[0].price, null); assert.equal(r.events[0].date, "2026-12-20"); // venue-local
  // Ticket URL owner emitted at ingest so resale labelling needs no merge.
  assert.deepEqual([r.events[0].source, r.events[0].ticketSource], ["StubHub", "StubHub"]);
  const empty = router([["stubhub.com", res(200, `<script id="index-data">${JSON.stringify({ eventGrids: { 0: { items: [] } } })}</script>`)]]);
  const r2 = await getSourceEvents("stubhub", { city: "Phoenix", state: "AZ" }, { fetchImpl: empty, now: NOW });
  assert.equal(r2.status, "down");
});

const diceBoot = (cities) => `<script id="__NEXT_DATA__">${JSON.stringify({
  props: { pageProps: { initialState: JSON.stringify({ browse: { cities } }) } } })}</script>`;
const diceCity = { id: "a".repeat(24), name: "Tempe", perm_name: "tempe", country_code: "US",
  location: { lat: 33.42, lng: -111.94 } };
const dicePage = (events, city = diceCity, cities = [diceCity]) => `<script id="__NEXT_DATA__">${JSON.stringify({
  props: { pageProps: { city: { id: city.id }, events,
    initialState: JSON.stringify({ browse: { cities } }) } } })}</script>`;

test("dice: nearest city, USD price, $0 unknown, sold-out kept", async () => {
  const ev = (over = {}) => ({ id: "111111111111111111111111", name: "DJ Night", status: "on-sale",
    dates: { event_start_date: "2026-12-20T21:00:00" },
    venues: [{ name: "Club", address: "1 Main St, Tempe, AZ 85281",
               city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }],
    price: { currency: "USD", amount: 2500, amount_from: 2000 },
    images: { square: "https://dice-media.imgix.net/d.jpg" }, ...over });
  const fetchImpl = router([
    ["dice.fm/browse/austin", res(200, diceBoot([diceCity]))],
    ["/music/gig", res(200, dicePage([ev(), ev({ id: "222222222222222222222222", name: "Free-ish", status: "sold-out",
      price: { currency: "USD", amount_from: 0 } })]))],
    ["/music/dj", res(200, dicePage([]))],
  ]);
  const r = await getSourceEvents("dice", { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 2);
  assert.equal(r.events[0].price, 20); assert.equal(r.events[0].city, "Tempe");
  assert.equal(r.events[1].price, null); assert.equal(r.events[1].soldOut, true);
});

test("dice: no city within 50mi = genuine empty/no_dice_city", async () => {
  const fetchImpl = router([["dice.fm/browse/austin", res(200, diceBoot([diceCity]))]]);
  const r = await getSourceEvents("dice", { city: "Flagstaff", state: "AZ", lat: 35.2, lng: -111.65 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.reason, "no_dice_city");
});

test("timeout classifies as timeout, not down/empty", async () => {
  const fetchImpl = async () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; };
  const r = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "timeout"); assert.equal(r.degraded, true);
});

test("radius with caller coords: far club dropped, distance disclosed; q+date filters", async () => {
  const fetchImpl = router([
    ["songkick.com/search", res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`)],
    ["metro-areas/23068", res(200, ld([
      musicEvent(),
      musicEvent({ name: "Far Act @ Far Venue", performer: [{ name: "Far Act" }],
        location: { name: "Far Venue", address: { addressLocality: "Tucson", addressRegion: "AZ" },
                    geo: { latitude: 32.22, longitude: -110.97 } } }),
    ]))],
  ]);
  const r = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 }, { fetchImpl, now: NOW });
  assert.equal(r.count, 1); assert.equal(r.radiusApplied, true);
  // Measured envelope tiers (zz-radius-copy-1735): uncapped Phoenix
  // club 50 / festival 100 on a centroid basis; query echo has no
  // lat/lng keys.
  assert.deepEqual([r.radiusMiles, r.festivalRadiusMiles, r.centerBasis],
    [50, 100, "centroid"]);
  assert.ok(!("lat" in r.query) && !("lng" in r.query));
  assert.ok(r.events[0].distanceMiles <= 1);
  const r2 = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ", q: "opener" }, { fetchImpl, now: NOW });
  assert.equal(r2.count, 1); // undercard search via artists[]
  // No caller coords: metro membership, mileages null, basis none —
  // never a fabricated tier.
  assert.deepEqual([r2.radiusApplied, r2.radiusMiles,
    r2.festivalRadiusMiles, r2.centerBasis], [false, null, null, "none"]);
  // Capped metro: festival tier is the measured 50, not 100.
  const capped = await getSourceEvents("songkick",
    { city: "Los Angeles", state: "CA", lat: 34.05, lng: -118.24 },
    { fetchImpl, now: NOW });
  assert.deepEqual([capped.radiusApplied, capped.radiusMiles,
    capped.festivalRadiusMiles, capped.centerBasis],
    [true, 50, 50, "centroid"]);
  const r3 = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ", start: "2027-01-01" }, { fetchImpl, now: NOW });
  assert.equal(r3.status, "empty");
});

test("festivalFields vetoes parking/afterparty, source-type keeps badge", () => {
  assert.equal(festivalFields({ name: "Decadence Parking", date: "2026-12-30", endDate: null, lineupSize: 40, sourceType: true }).isFestival, false);
  const f = festivalFields({ name: "Small Fest", date: "2026-12-30", endDate: "2026-12-31", lineupSize: 6, sourceType: true, venue: "Park" });
  assert.equal(f.isFestival, true); assert.equal(f.festivalBasis, "source-type");
});

test("route: unknown source 404, bad date/lat 400, missing city 400", async () => {
  const call = (name, qs) => sourceRoute({ request: new Request(`https://x/api/source/${name}?${qs}`), params: { name } });
  assert.equal((await call("nope", "city=Phoenix")).status, 404);
  assert.equal((await call("songkick", "")).status, 400);
  assert.equal((await call("songkick", "city=Phoenix&start=12-01-2026")).status, 400);
  assert.equal((await call("songkick", "city=Phoenix&lat=33.45")).status, 400);
  assert.equal((await call("songkick", "city=Phoenix&lat=999&lng=0")).status, 400);
});

test("route: upstream down = 200 envelope, 60s negative cache (shim marks failed from body status)", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => res(403, "blocked");
  try {
    const r = await sourceRoute({
      request: new Request("https://x/api/source/ticketmaster?city=Phoenix&state=AZ"),
      params: { name: "ticketmaster" } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "public, max-age=0, s-maxage=60");
    const body = await r.json();
    assert.equal(body.status, "down"); assert.deepEqual(body.events, []);
  } finally { globalThis.fetch = orig; }
});

test("jambase: finder festival absorbs browse duplicate; cap preserves far festivals", async () => {
  const club = Array.from({ length: 210 }, (_, i) => musicEvent({
    name: `Club Act ${i}`, performer: [{ name: `Club Act ${i}` }],
    url: `https://www.jambase.com/show/${i}`,
    location: { name: `Venue ${i}`, address: { addressLocality: "Phoenix", addressRegion: "AZ" } },
  }));
  const browse = ld([...club,
    musicEvent({ name: "Winter Lights Festival", performer: [{ name: "Headliner B" }],
      startDate: "2027-04-08", endDate: "2027-04-11",
      url: "https://www.jambase.com/show/wl",
      location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" } } }),
  ]) + `<a href="/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`;
  const fest = ld([{ "@type": "Festival", name: "Winter Lights Festival",
    startDate: "2027-04-08", endDate: "2027-04-11",
    url: "https://www.jambase.com/festival/winter-lights-2027",
    performer: [{ name: "Headliner B" }, { name: "Undercard A" }],
    location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" } } }]);
  const fetchImpl = router([
    ["concerts/finder", res(200, fest)],
    ["jambase.com/concerts/us/", res(200, browse)],
  ]);
  const r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  const fests = r.events.filter((e) => e.name === "Winter Lights Festival");
  assert.equal(fests.length, 1);
  assert.equal(fests[0].festivalBasis, "source-type");
  assert.ok(r.count <= 200 && r.notes.includes("capped_200"));
  // F4: the cap itself degrades (was ok+degraded:false, clean cache tier).
  assert.equal(r.degraded, true); assert.equal(r.reason, "capped");
});

// ---- JamBase suburb survival (browse+finder fail, suburbs in hand) ----
// Fixture rules per zz-jambase-survival-state-1700.md: all five Phoenix
// suburbs mocked explicitly; "empty success" = past-only JSON-LD, never
// ld([]) (that is a parse failure, not empty success).
const jbSuburbEvent = (city, lat, lng, over = {}) => musicEvent({
  name: `${city} Act`, performer: [{ name: `${city} Act` }],
  url: `https://www.jambase.com/show/${city.toLowerCase()}-act`,
  location: { name: `${city} Venue`,
    address: { addressLocality: city, addressRegion: "AZ" },
    geo: { latitude: lat, longitude: lng } },
  ...over,
});
const jbPast = (city, lat, lng) => jbSuburbEvent(city, lat, lng,
  { startDate: "2026-12-01T20:00:00", endDate: "2026-12-01T23:00:00" });
const PHX_SUBURBS = [["Tempe", 33.42, -111.94], ["Mesa", 33.42, -111.83],
  ["Scottsdale", 33.49, -111.93], ["Glendale", 33.54, -112.19], ["Avondale", 33.37, -112.31]];
// Default: Tempe + Avondale survive future-dated; the other three past-only.
const survivalRouter = ({ browse = res(500, "err"), finder = res(500, "err"), suburbs = {} } = {}) => {
  const suburbReply = ([city, lat, lng]) => suburbs[city] ??
    res(200, ld([city === "Tempe" || city === "Avondale"
      ? jbSuburbEvent(city, lat, lng) : jbPast(city, lat, lng)]));
  return router([
    ["concerts/finder", finder],
    ["concerts-in-phoenix", browse],
    ...PHX_SUBURBS.map(([city, lat, lng]) =>
      [`concerts-in-${city.toLowerCase()}`, suburbReply([city, lat, lng])]),
  ]);
};
const notesEq = (r, expected) =>
  assert.deepEqual([...r.notes].sort(), [...expected].sort());
const citiesEq = (r, expected) =>
  assert.deepEqual(new Set(r.events.map((e) => e.city)), new Set(expected));

test("jambase survival T1: no coords, browse 500, suburbs survive = ok+degraded", async () => {
  const fetchImpl = survivalRouter();
  const r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.degraded, true);
  assert.equal(r.count, 2); assert.equal(r.count, r.events.length);
  citiesEq(r, ["Tempe", "Avondale"]);
  notesEq(r, ["browse_http_5xx", "festival_lane_no_coordinates"]);
  assert.ok(r.events.every((e) => e.price === null));
  assert.equal(fetchImpl.calls.filter((u) => u.includes("concerts/finder")).length, 0);
  assert.equal(fetchImpl.calls.filter((u) => u.includes("concerts-in-phoenix")).length, 2);
  assert.equal(fetchImpl.calls.filter((u) => /concerts-in-(tempe|mesa|scottsdale|glendale|avondale)/.test(u)).length, 5);
});

test("jambase survival T2: caller coords, browse+finder 500, suburbs survive in radius", async () => {
  const fetchImpl = survivalRouter();
  const r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.degraded, true); assert.equal(r.count, 2);
  citiesEq(r, ["Tempe", "Avondale"]);
  notesEq(r, ["browse_http_5xx", "festival_lane_http_5xx"]);
  assert.equal(r.radiusApplied, true);
  assert.ok(r.events.every((e) => e.distanceMiles <= 50));
  const finderCalls = fetchImpl.calls.filter((u) => u.includes("concerts/finder"));
  assert.equal(finderCalls.length, 1);
  assert.ok(finderCalls[0].includes("lat=33.450") && finderCalls[0].includes("lng=-112.070")
    && finderCalls[0].includes("radius=100"));
});

test("jambase survival T3: browse parse + finder timeout still ok, notes track kind", async () => {
  const fetchImpl = survivalRouter({
    browse: res(200, "<html>Client Challenge</html>"),
    finder: () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; },
  });
  const r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.degraded, true); assert.equal(r.count, 2);
  notesEq(r, ["browse_parse", "festival_lane_upstream_timeout"]);
});

test("jambase survival T4: one suburb 500 among survivors adds exactly one suburb note", async () => {
  const fetchImpl = survivalRouter({ suburbs: { Mesa: res(500, "err") } });
  const r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.degraded, true); assert.equal(r.count, 2);
  citiesEq(r, ["Tempe", "Avondale"]);
  notesEq(r, ["browse_http_5xx", "festival_lane_http_5xx", "suburb_http_5xx"]);
});

test("jambase over-survival G1: suburbs past-only (zero usable) stays down, never empty", async () => {
  const pastOnly = Object.fromEntries(PHX_SUBURBS.map(([city, lat, lng]) =>
    [city, res(200, ld([jbPast(city, lat, lng)]))]));
  const fetchImpl = survivalRouter({ suburbs: pastOnly });
  for (const q of [{ city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
                   { city: "Phoenix", state: "AZ" }]) {
    const r = await getSourceEvents("jambase", q, { fetchImpl, now: NOW });
    assert.equal(r.status, "down"); assert.equal(r.reason, "http_5xx");
    assert.deepEqual(r.events, []); assert.equal(r.count, 0);
  }
});

test("jambase over-survival G2/G3: all lanes fail / mixed zero-event suburbs stay down", async () => {
  const all500 = Object.fromEntries(PHX_SUBURBS.map(([city]) => [city, res(500, "err")]));
  const r1 = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl: survivalRouter({ suburbs: all500 }), now: NOW });
  assert.equal(r1.status, "down"); assert.equal(r1.reason, "http_5xx");
  assert.deepEqual(r1.events, []); assert.equal(r1.count, 0);
  const mixed = { Tempe: res(200, ld([jbPast("Tempe", 33.42, -111.94)])),
    Mesa: res(500, "err"), Scottsdale: res(500, "err"),
    Glendale: res(200, ld([jbPast("Glendale", 33.54, -112.19)])), Avondale: res(500, "err") };
  const r2 = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl: survivalRouter({ suburbs: mixed }), now: NOW });
  assert.equal(r2.status, "down"); assert.equal(r2.reason, "http_5xx");
  assert.deepEqual(r2.events, []); assert.equal(r2.count, 0);
});

test("jambase survival B1: caller date filter zeroing survivors = empty+degraded, notes kept", async () => {
  const r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07, start: "2027-01-01" },
    { fetchImpl: survivalRouter(), now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.degraded, true); assert.equal(r.count, 0);
  notesEq(r, ["browse_http_5xx", "festival_lane_http_5xx"]);
});

// ---- usableImage placeholder regex (P1-P6 + Songkick huge_avatar) ----
// Synced to the artifact regex per zz-photo-regex-state-1700.md: the
// 000000-80-0-0 size suffix is on real Deezer photos too (never a
// placeholder signal); the silhouette discriminators are the empty-hash
// /artist// segment and the empty-MD5 d41 segment. /artist/\d+/ dropped
// with the sync (numeric segment alone is not a placeholder signal).
test("placeholder regex: real Deezer photos pass, silhouette forms rejected (P1-P6)", () => {
  const dz = (seg, file) => `https://e-cdns-images.dzcdn.net/images/artist/${seg}/${file}`;
  const real = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
  const d41 = "d41d8cd98f00b204e9800998ecf8427e";
  assert.equal(isPlaceholderImage(dz(real, "1000x1000-000000-80-0-0.jpg")), false); // P1
  assert.equal(isPlaceholderImage(dz(real, "500x500-000000-80-0-0.jpg")), false); // P6
  assert.equal(isPlaceholderImage(dz("", "1000x1000-000000-80-0-0.jpg")), true); // P2 empty-hash
  assert.equal(isPlaceholderImage(dz(d41, "1000x1000-000000-80-0-0.jpg")), true); // P3 d41 xl
  assert.equal(isPlaceholderImage(dz(d41, "500x500.jpg")), true); // P4 d41 canary (leaked pre-fix)
  assert.equal(isPlaceholderImage(dz("", "500x500-000000-80-0-0.jpg")), true); // P5 empty-hash 500
  assert.equal(isPlaceholderImage("https://img.example/artist/123/photo.jpg"), false);
  // numeric segment alone is no placeholder signal — but no lane emits
  // Deezer/example image hosts, so the F2 host gate rejects them anyway.
  assert.equal(usableImage(dz(real, "1000x1000-000000-80-0-0.jpg"), "songkick"), null);
  assert.equal(usableImage("https://img.example/artist/123/photo.jpg", "songkick"), null);
});

test("usableImage: Songkick huge_avatar white variant rejected; plain form passes Layer 1 to byte gate", () => {
  const sk = (tail) =>
    `https://images.sk-static.com/images/media/profile_images/artists/111111/${tail}`;
  assert.equal(usableImage(sk("huge_avatar_white"), "songkick"), null);
  // Layer 1 alone still passes the plain form (real photos share the
  // shape); acceptEventImage byte-gates it — see P1/P2 below. The client
  // Cover dimension check does NOT rescue the 300x300 white PNG.
  assert.equal(usableImage(sk("huge_avatar"), "songkick"), sk("huge_avatar"));
  assert.equal(isSongkickAvatarSuspect(sk("huge_avatar")), true);
  assert.equal(isSongkickAvatarSuspect("https://img.example/a.jpg"), false);
});

// Anchored placeholder predicate (zz-saved-validation2.md §2 residual):
// server mirrors saved safeImageSrc — pathname segments only, never
// host/query/fragment substring — so live and Saved agree per URL.
test("server image anchor: slug/query/fragment kept, seating/artist/d41/avatar/host-union pinned", async () => {
  const kept = [
    "https://img.evbuc.com/blank-canvas.jpg",
    "https://img.evbuc.com/default-punk.jpg",
    "https://img.evbuc.com/defaults/x.jpg",
    "https://img.evbuc.com/x-default.jpg",
    "https://img.evbuc.com/x.jpg?artist=blank", // query not tested
  ];
  for (const u of kept) {
    assert.equal(isPlaceholderImage(u), false, u);
    assert.equal(usableImage(u, "eventbrite"), u, u);
    assert.equal(safeImageSrc(u), u, u); // live/saved parity
  }
  // Fragment not tested; parseHttpsUrl strips it from the served href.
  assert.equal(isPlaceholderImage("https://img.evbuc.com/x.jpg#default"), false);
  assert.equal(usableImage("https://img.evbuc.com/x.jpg#default", "eventbrite"),
    "https://img.evbuc.com/x.jpg");
  assert.equal(isPlaceholderImage("https://blank.example.com/x.jpg"), false); // host not tested
  const nulled = [
    "https://img.evbuc.com/placeholder.jpg",
    "https://img.evbuc.com/placeholder-300x300.jpg",
    "https://img.evbuc.com/default_480.jpg",
    "https://img.evbuc.com/blank.png",
    "https://img.evbuc.com/blank-1x1.png",
    "https://img.evbuc.com/no-image.jpg",
    "https://img.evbuc.com/white-placeholder.png",
    "https://img.evbuc.com/jambase-default.jpg",
    "https://img.evbuc.com/seating-chart.jpg",
    "https://img.evbuc.com/seatingmap.jpg",
    "https://img.evbuc.com/artist//x.jpg",
    "https://img.evbuc.com/d41d8cd98f00b204e9800998ecf8427e/500x500.jpg",
  ];
  for (const u of nulled) {
    assert.equal(isPlaceholderImage(u), true, u);
    assert.equal(usableImage(u, "eventbrite"), null, u);
    assert.equal(safeImageSrc(u), undefined, u); // live/saved parity
  }
  // Songkick avatar: white-marked forms reject at Layer 1 (they are
  // not byte-gate suspect-shape, so this rule is load-bearing);
  // plain form passes Layer 1 and stays suspect for byte verify,
  // even with a query mention of white.
  const sk = (tail) =>
    `https://images.sk-static.com/images/media/profile_images/artists/111111/${tail}`;
  for (const tail of ["huge_avatar_white", "large_avatar-white.png"]) {
    assert.equal(isPlaceholderImage(sk(tail)), true, tail);
    assert.equal(usableImage(sk(tail), "songkick"), null, tail);
    assert.equal(isSongkickAvatarSuspect(sk(tail)), false, tail);
  }
  assert.equal(usableImage(sk("huge_avatar"), "songkick"), sk("huge_avatar"));
  assert.equal(isSongkickAvatarSuspect(sk("huge_avatar")), true);
  assert.equal(usableImage(sk("huge_avatar?x=white"), "songkick"),
    sk("huge_avatar?x=white"));
  assert.equal(isSongkickAvatarSuspect(sk("huge_avatar?x=white")), true);
  // Redirect-to-default-artist shape still rejects (default-artist head).
  assert.equal(usableImage(
    "https://images.sk-static.com/images/media/default_images/large_avatar/default-artist.png",
    "songkick"), null);
  // Host union via revalidateImage (acceptEventImage, non-suspect =>
  // zero fetches): all 7 IMAGE_HOSTS union hosts kept, off-union null;
  // per-source gate still rejects a union host under the wrong lane.
  let fetches = 0;
  const noFetch = async () => { fetches++; throw new Error("must not fetch"); };
  for (const host of ["images.sk-static.com", "assets.sk-static.com",
    "img.evbuc.com", "www.jambase.com", "jambase.com",
    "images.jambase.com", "dice-media.imgix.net"]) {
    const u = `https://${host}/real.jpg`;
    assert.equal(await acceptEventImage(u, noFetch), u, u);
  }
  for (const u of ["https://evil.example/real.jpg",
    "https://img.example/real.jpg",
    "https://img.evbuc.com/blank-canvas.jpg?x=1#frag"]) {
    assert.equal(await acceptEventImage(u, noFetch),
      u.includes("evbuc") ? "https://img.evbuc.com/blank-canvas.jpg?x=1" : null, u);
  }
  assert.equal(fetches, 0);
  assert.equal(usableImage("https://dice-media.imgix.net/x.jpg", "eventbrite"), null);
  assert.equal(isPlaceholderImage(null), false);
  assert.equal(isPlaceholderImage("not a url"), false);
});

// ---- Songkick white gate P1-P8 (zz-songkick-white-fix-1805.md) ----
// Stubbed fetch only, no live network. ACCEPT = URL served unchanged;
// NULL = image:null, event kept.
const skUrl = (id, tail = "huge_avatar") =>
  `https://images.sk-static.com/images/media/profile_images/artists/${id}/${tail}`;
const jpegBytes = (n) => { const b = new Uint8Array(n); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const pngBytes = (n) => { const b = new Uint8Array(n); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
const imgRes = (bytes, { status = 200, type = "image/jpeg", url = "", headers = {} } = {}) => ({
  status, ok: status >= 200 && status < 300, url,
  headers: new Headers({ "content-type": type, ...headers }),
  body: null,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
});
// Songkick lane with per-URL image stubs; counts verification fetches.
const skLane = (events, imageStub) => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    if (u.includes("sk-static.com")) { calls.push(u); return imageStub(u, opts); }
    if (u.includes("songkick.com/search"))
      return res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`);
    if (u.includes("metro-areas/23068")) return res(200, ld(events));
    return res(404, "not mocked");
  };
  fetchImpl.imageCalls = calls;
  return fetchImpl;
};
const skEvent = (image, over = {}) => musicEvent({ image, ...over });

test("P1: 135B white PNG huge_avatar => NULL at byte floor, event kept", async () => {
  const url = skUrl(111111);
  const fetchImpl = skLane([skEvent(url)],
    () => imgRes(pngBytes(135), { type: "image/png", url }));
  const r = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.equal(r.events[0].image, null);
  assert.equal(fetchImpl.imageCalls.length, 1);
});

test("P2: real JPEG >3000B same shape => ACCEPT unchanged (no blanket reject)", async () => {
  const url = skUrl(222222);
  const fetchImpl = skLane([skEvent(url)], () => imgRes(jpegBytes(20000), { url }));
  const r = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.count, 1); assert.equal(r.events[0].image, url);
});

test("P3: different ID 135B => NULL; huge_avatar_white tail => NULL with zero fetches", async () => {
  const url = skUrl(333333);
  assert.equal(await acceptEventImage(url,
    async () => imgRes(pngBytes(135), { type: "image/png", url })), null);
  let fetches = 0;
  assert.equal(await acceptEventImage(skUrl(333333, "huge_avatar_white"),
    async () => { fetches++; return imgRes(jpegBytes(20000)); }), null);
  assert.equal(fetches, 0); // Layer 1 catches the white tail, no fetch
});

test("P4: octet-stream + JPEG magic => ACCEPT; text/html body => NULL", async () => {
  const url = skUrl(222222);
  assert.equal(await acceptEventImage(url,
    async () => imgRes(jpegBytes(20000), { type: "application/octet-stream", url })), url);
  assert.equal(await acceptEventImage(url,
    async () => imgRes(new TextEncoder().encode("<html>nope</html>".padEnd(5000, " ")),
      { type: "text/html", url })), null);
});

test("P5: redirect to default-artist art => NULL; redirect loop => NULL", async () => {
  const url = skUrl(222222);
  assert.equal(await acceptEventImage(url, async () => imgRes(pngBytes(20000), {
    type: "image/png",
    url: "https://images.sk-static.com/images/media/default_images/large_avatar/default-artist.png",
  })), null);
  assert.equal(await acceptEventImage(url,
    async () => { throw new TypeError("redirect count exceeded"); }), null);
});

test("P6: 403/429/timeout => NULL image, event kept, lane ok, re-verifies next request", async () => {
  const url = skUrl(222222);
  for (const stub of [
    () => imgRes(jpegBytes(20000), { status: 403, url }),
    () => imgRes(jpegBytes(20000), { status: 429, url }),
    () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; },
  ]) assert.equal(await acceptEventImage(url, async () => stub()), null);
  let n = 0;
  const fetchImpl = skLane([skEvent(url)],
    () => imgRes(jpegBytes(20000), { status: ++n === 1 ? 403 : 200, url }));
  const q = { city: "Phoenix", state: "AZ" };
  const r1 = await getSourceEvents("songkick", q, { fetchImpl, now: NOW });
  assert.equal(r1.status, "ok"); assert.equal(r1.count, 1);
  assert.equal(r1.events[0].image, null); // unverifiable: kept, nulled
  const r2 = await getSourceEvents("songkick", q, { fetchImpl, now: NOW });
  assert.equal(r2.events[0].image, url); // no negative cache: re-verified
  assert.equal(fetchImpl.imageCalls.length, 2);
});

test("P7: merge/dedupe inherits only post-gate images; white never beats real", async () => {
  const white = skUrl(111111), realAvatar = skUrl(222222);
  const realPhoto = "https://assets.sk-static.com/real.jpg";
  const stub = (u) => u === white
    ? imgRes(pngBytes(135), { type: "image/png", url: u })
    : imgRes(jpegBytes(20000), { url: u });
  const q = { city: "Phoenix", state: "AZ" };
  // Same show twice (white first): nulled white must not beat real photo.
  let r = await getSourceEvents("songkick", q,
    { fetchImpl: skLane([skEvent(white), skEvent(realPhoto)], stub), now: NOW });
  assert.equal(r.count, 1); assert.equal(r.events[0].image, realPhoto);
  // Winner null + loser white => NULL (white not inherited).
  r = await getSourceEvents("songkick", q,
    { fetchImpl: skLane([skEvent(null), skEvent(white)], stub), now: NOW });
  assert.equal(r.count, 1); assert.equal(r.events[0].image, null);
  // Winner null + loser verified real avatar => ACCEPT inherited.
  r = await getSourceEvents("songkick", q,
    { fetchImpl: skLane([skEvent(null), skEvent(realAvatar)], stub), now: NOW });
  assert.equal(r.count, 1); assert.equal(r.events[0].image, realAvatar);
  // Client dedupe variant: suspect record must not beat real-photo record.
  const base = { artist: "Test Artist", name: "Test Artist", date: "2026-12-20",
    venue: "The Venue", city: "Phoenix", state: "AZ", time: "20:00",
    isFestival: false, festivalBasis: "none", festivalSignals: [],
    artists: ["Test Artist"], lineupCount: 1, lineupSources: [], price: null };
  for (const order of [[white, realPhoto], [realPhoto, white]]) {
    const merged = dedupeEvents(order.map((image, i) =>
      ({ ...base, id: `x${i}`, source: i ? "JamBase" : "Songkick", image, url: "https://example.com" })));
    assert.equal(merged.length, 1); assert.equal(merged[0].image, realPhoto);
  }
  // Post-gate contract: verified real avatar is inherited by merge.
  assert.equal(mergeEvents({ ...base, image: null }, { ...base, image: realAvatar }).image,
    realAvatar);
});

test("P8: saved/pre-fix suspect URL nulled on read; 1x1 client guard retained", () => {
  const white = skUrl(111111);
  assert.equal(safeImageSrc(white), undefined);
  const saved = validateEvent({
    id: "sk:test|2026-12-20|the venue|20:00|phoenix|AZ", name: "Test Artist",
    artist: "Test Artist", date: "2026-12-20", venue: "The Venue",
    city: "Phoenix", state: "AZ", source: "Songkick",
    url: "https://www.songkick.com/concerts/1-test", image: white,
  });
  assert.ok(saved); assert.equal(saved.image, null); // item kept, image nulled
  // Host union enforced (zz-saved-validation2 §2): allowlisted real
  // image kept, off-list host nulled (was kept pre-allowlist).
  assert.equal(safeImageSrc("https://img.evbuc.com/real.jpg"), "https://img.evbuc.com/real.jpg");
  assert.equal(safeImageSrc("https://img.example/real.jpg"), undefined);
  // Removal-criteria guard: Cover + ArtistAvatar dimension clauses stay.
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.ok((app.match(/naturalWidth <= 2/g) ?? []).length >= 2);
  assert.ok(!app.includes("135B, 1x1")); // misleading comment corrected
});

test("gate invariants: dedupe fetches, non-suspect zero fetches, cap + concurrency", async () => {
  const url = skUrl(222222);
  let fetches = 0;
  const events = [{ image: url }, { image: url }, { image: "https://assets.sk-static.com/a.jpg" }, { image: null }];
  await gateEventImages(events, async () => { fetches++; return imgRes(jpegBytes(20000), { url }); });
  assert.equal(fetches, 1); // <=1 per distinct suspect URL; non-suspect unfetched
  assert.deepEqual(events.map((e) => e.image), [url, url, "https://assets.sk-static.com/a.jpg", null]);
  // Cap: 50 distinct suspects => 40 verifications, rest NULL unverified.
  let inFlight = 0, maxInFlight = 0, capFetches = 0;
  const many = Array.from({ length: 50 }, (_, i) => ({ image: skUrl(100000 + i) }));
  await gateEventImages(many, async (u) => {
    capFetches++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return imgRes(jpegBytes(20000), { url: u });
  });
  assert.equal(capFetches, 40);
  assert.ok(maxInFlight <= 6);
  assert.ok(many.slice(0, 40).every((e) => e.image));
  assert.ok(many.slice(40).every((e) => e.image === null));
});

// ---- Geo-pair backfill (zz-five-discard-shapes-1659 / zz-hasgeopair-helper-1659 /
// zz-distance-decides-1659): atomic pair only, distance decides, no exemption. ----
test("hasGeoPair: complete only; invalid classes and nullish rejected without throw", () => {
  assert.equal(hasGeoPair({ lat: 1, lng: 2 }), true);
  assert.equal(hasGeoPair({ lat: -1, lng: -2 }), true);
  assert.equal(hasGeoPair({ lat: 999, lng: -999 }), false); // range check (§3.5)
  for (const v of [0, -0, null, undefined, NaN, Infinity, -Infinity, "1", true, {}, []]) {
    assert.equal(hasGeoPair({ lat: v, lng: 2 }), false);
    assert.equal(hasGeoPair({ lat: 1, lng: v }), false);
  }
  assert.equal(hasGeoPair({ lng: 2 }), false);
  assert.equal(hasGeoPair(null), false);
  assert.equal(hasGeoPair(undefined), false);
  assert.equal(hasGeoPair("x"), false);
  assert.equal(hasGeoPair(42), false);
});

test("backfillGeoPair: 4x4 atomic table, no splice, guards, preservation, sequencing", () => {
  const A = () => ({ lat: 1, lng: 2 }), B = () => ({ lat: 3, lng: 4 });
  const pLat = () => ({ lat: 1, lng: null }), pLng = () => ({ lat: null, lng: 2 });
  const N = () => ({ lat: null, lng: null });
  const cases = [
    [A, B, [1, 2]], [A, pLat, [1, 2]], [A, pLng, [1, 2]], [A, N, [1, 2]],
    [pLat, B, [3, 4]], [pLat, pLat, [1, null]], [pLat, pLng, [1, null]], [pLat, N, [1, null]],
    [pLng, B, [3, 4]], [pLng, pLat, [null, 2]], [pLng, pLng, [null, 2]], [pLng, N, [null, 2]],
    [N, B, [3, 4]], [N, pLat, [null, null]], [N, pLng, [null, null]], [N, N, [null, null]],
  ];
  for (const [mkR, mkD, expected] of cases) {
    const retained = { ...mkR(), city: "Tempe", distanceMiles: null };
    const donor = Object.freeze({ ...mkD(), city: "Mesa", distanceMiles: 7 });
    assert.equal(backfillGeoPair(retained, donor), retained);
    assert.deepEqual([retained.lat, retained.lng], expected);
    assert.equal(retained.city, "Tempe"); // only lat/lng move
    assert.equal(retained.distanceMiles, null); // distance never travels
  }
  // Invalid subtypes preserved verbatim when no donation; discarded whole when donating.
  const zero = { lat: 0, lng: -0 };
  backfillGeoPair(zero, N());
  assert.ok(Object.is(zero.lat, 0) && Object.is(zero.lng, -0));
  const nan = { lat: 1, lng: NaN };
  backfillGeoPair(nan, pLng());
  assert.ok(nan.lat === 1 && Number.isNaN(nan.lng));
  const str = { lat: "1", lng: null };
  backfillGeoPair(str, B());
  assert.deepEqual([str.lat, str.lng], [3, 4]);
  for (const donor of [{ lat: 0, lng: 2 }, { lat: 3, lng: NaN }, { lat: "3", lng: "4" }]) {
    const r = N(); backfillGeoPair(r, donor);
    assert.deepEqual([r.lat, r.lng], [null, null]);
  }
  assert.equal(backfillGeoPair(null, B()), null);
  const r0 = N(); assert.equal(backfillGeoPair(r0, null), r0);
  assert.deepEqual([r0.lat, r0.lng], [null, null]);
  for (const mk of [A, pLat, pLng, N]) {
    const r = mk(), before = { ...r };
    assert.equal(backfillGeoPair(r, r), r); assert.deepEqual(r, before);
  }
  // First complete donor wins; idempotent.
  const seq = N();
  backfillGeoPair(seq, pLat()); backfillGeoPair(seq, A()); backfillGeoPair(seq, B());
  assert.deepEqual([seq.lat, seq.lng], [1, 2]);
  backfillGeoPair(seq, A());
  assert.deepEqual([seq.lat, seq.lng], [1, 2]);
});

const skGeoRouter = (events) => router([
  ["songkick.com/search", res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`)],
  ["metro-areas/23068", (url) => String(url).includes("page=2") ? res(200, ld([])) : res(200, ld(events))],
]);
const skCopy = ({ city = "Tempe", geo = null, image = null } = {}) => musicEvent({
  image,
  location: { name: "The Venue", address: { addressLocality: city, addressRegion: "AZ" },
    ...(geo ? { geo } : {}) },
});
const PHX_Q = { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 };
const TEMPE_GEO = { latitude: 33.42, longitude: -111.94 };

test("geo backfill 1 by-id: coord-less suburb first, geo duplicate second survives once", async () => {
  const r = await getSourceEvents("songkick", PHX_Q,
    { fetchImpl: skGeoRouter([skCopy(), skCopy({ geo: TEMPE_GEO })]), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.equal(r.events[0].city, "Tempe");
  assert.equal(r.events[0].lat, 33.42); assert.equal(r.events[0].lng, -111.94);
  assert.equal(typeof r.events[0].distanceMiles, "number");
});

test("geo backfill 2 by-show: different city labels, incumbent absorbs challenger pair", async () => {
  for (const firstImage of [null, "https://assets.sk-static.com/a.jpg"]) {
    const r = await getSourceEvents("songkick", PHX_Q, { fetchImpl: skGeoRouter([
      skCopy({ image: firstImage }),
      skCopy({ city: "Mesa", geo: TEMPE_GEO }),
    ]), now: NOW });
    assert.equal(r.status, "ok"); assert.equal(r.count, 1);
    assert.equal(r.events[0].city, "Tempe"); // winner identity unchanged
    assert.equal(r.events[0].image, firstImage);
    assert.deepEqual([r.events[0].lat, r.events[0].lng], [33.42, -111.94]);
    assert.equal(typeof r.events[0].distanceMiles, "number");
  }
});

test("geo backfill 3 image eviction: challenger keeps image and absorbs incumbent pair", async () => {
  const r = await getSourceEvents("songkick", PHX_Q, { fetchImpl: skGeoRouter([
    skCopy({ geo: TEMPE_GEO }),
    skCopy({ city: "Mesa", image: "https://assets.sk-static.com/a.jpg" }),
  ]), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.equal(r.events[0].city, "Mesa");
  assert.equal(r.events[0].image, "https://assets.sk-static.com/a.jpg");
  assert.deepEqual([r.events[0].lat, r.events[0].lng], [33.42, -111.94]);
});

test("geo backfill 4 absorption: coord-less host gains pair; aftershow not absorbed", async () => {
  const browse = ld([
    musicEvent({ name: "Winter Lights Festival", performer: [{ name: "Headliner B" }],
      startDate: "2026-12-30", endDate: "2026-12-31",
      url: "https://www.jambase.com/show/wl",
      location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" },
        geo: { latitude: 33.37, longitude: -112.31 } } }),
    musicEvent({ name: "Winter Lights Festival Afterparty", performer: [{ name: "After Act" }],
      startDate: "2026-12-30T23:00:00", endDate: "2026-12-31T02:00:00",
      url: "https://www.jambase.com/show/wl-after",
      location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" },
        geo: { latitude: 33.37, longitude: -112.31 } } }),
  ]) + `<a href="https://www.jambase.com/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`;
  const fest = ld([{ "@type": "Festival", name: "Winter Lights Festival",
    startDate: "2026-12-30", endDate: "2026-12-31",
    url: "https://www.jambase.com/festival/winter-lights-2026",
    performer: [{ name: "Headliner B" }, { name: "Undercard A" }],
    location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" } },
    image: "https://www.jambase.com/wp-content/uploads/f-1480x832.jpg" }]);
  const fetchImpl = router([
    ["concerts/finder", res(200, fest)],
    ["concerts-in-phoenix", res(200, browse)],
    ["concerts-in-", res(200, ld([]))],
  ]);
  const r = await getSourceEvents("jambase", PHX_Q, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 2);
  const host = r.events.find((e) => e.festivalBasis === "source-type");
  assert.ok(host); assert.equal(host.city, "Avondale");
  assert.deepEqual([host.lat, host.lng], [33.37, -112.31]);
  assert.equal(typeof host.distanceMiles, "number");
  assert.ok(r.events.some((e) => e.artist === "After Act")); // aftershow parity kept separate
});

test("geo backfill 5 dice: duplicate pair survives either order; ineligible donor cannot donate", async () => {
  const ev = (over = {}) => ({ id: "333333333333333333333333", name: "DJ Night", status: "on-sale",
    dates: { event_start_date: "2026-12-20T21:00:00" },
    venues: [{ name: "Club", address: "1 Main St, Tempe, AZ 85281",
      city: { name: "Tempe" } }],
    price: { currency: "USD", amount: 2500, amount_from: 2000 },
    images: { square: "https://dice-media.imgix.net/d.jpg" }, ...over });
  const geoEv = (over = {}) => ev({ venues: [{ name: "Club",
    address: "1 Main St, Tempe, AZ 85281",
    city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }], ...over });
  const delayed = (reply) => async () => {
    await new Promise((resolve) => setTimeout(resolve, 15)); return reply;
  };
  for (const gigFirst of [true, false]) {
    _resetStateForTest();
    const gig = res(200, dicePage([ev()])), dj = res(200, dicePage([geoEv()]));
    const fetchImpl = router([
      ["dice.fm/browse/austin", res(200, diceBoot([diceCity]))],
      ["/music/gig", gigFirst ? gig : delayed(gig)],
      ["/music/dj", gigFirst ? delayed(dj) : dj],
    ]);
    const r = await getSourceEvents("dice", PHX_Q, { fetchImpl, now: NOW });
    assert.equal(r.status, "ok"); assert.equal(r.count, 1);
    assert.deepEqual([r.events[0].lat, r.events[0].centroidLat, r.events[0].centroidLng], [null, 33.42, -111.94]);
    assert.equal(r.events[0].distanceMiles, null); // centroid: no distance claim
  }
  for (const donor of [geoEv({ status: "cancelled" }),
                       geoEv({ dates: { event_start_date: "2026-12-01T21:00:00" } })]) {
    _resetStateForTest();
    const fetchImpl = router([
      ["dice.fm/browse/austin", res(200, diceBoot([diceCity]))],
      ["/music/gig", res(200, dicePage([ev()]))],
      ["/music/dj", delayed(res(200, dicePage([donor])))],
    ]);
    const r = await getSourceEvents("dice", PHX_Q, { fetchImpl, now: NOW });
    assert.equal(r.status, "empty"); assert.equal(r.count, 0);
  }
});

test("geo backfill 7 controls: geo-first, no coords, far donor, partials, exact-city far pair", async () => {
  // Geo first already ok, pair unchanged.
  let r = await getSourceEvents("songkick", PHX_Q,
    { fetchImpl: skGeoRouter([skCopy({ geo: TEMPE_GEO }), skCopy()]), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.deepEqual([r.events[0].lat, r.events[0].lng], [33.42, -111.94]);
  // No caller coords: pair still backfilled, distance never fabricated.
  r = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl: skGeoRouter([skCopy(), skCopy({ geo: TEMPE_GEO })]), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.radiusApplied, false);
  assert.deepEqual([r.events[0].lat, r.events[0].lng], [33.42, -111.94]);
  assert.equal(r.events[0].distanceMiles, null);
  // Donor pair out of radius: backfill must not manufacture survival.
  r = await getSourceEvents("songkick", PHX_Q, { fetchImpl: skGeoRouter([
    skCopy(), skCopy({ geo: { latitude: 32.22, longitude: -110.97 } })]), now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0);
  // Lat-only + lng-only: no splice server-side.
  const partials = [skCopy({ geo: { latitude: 33.42 } }), skCopy({ geo: { longitude: -111.94 } })];
  r = await getSourceEvents("songkick", PHX_Q, { fetchImpl: skGeoRouter(partials), now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0);
  r = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl: skGeoRouter(partials), now: NOW });
  assert.equal(r.count, 1);
  // Pair-atomic producers (zz-zero-rounding-1900): partials emit null,null, no half-pair.
  assert.deepEqual([r.events[0].lat, r.events[0].lng], [null, null]);
  // Deliberate consequence: exact-city retained + far donor pair drops (distance decides).
  r = await getSourceEvents("songkick", PHX_Q, { fetchImpl: skGeoRouter([
    skCopy({ city: "Phoenix" }),
    skCopy({ city: "Phoenix", geo: { latitude: 32.22, longitude: -110.97 } })]), now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0);
});

test("geo backfill 8 multi-copy: first complete donor wins verbatim, never a mix", async () => {
  const r = await getSourceEvents("songkick", PHX_Q, { fetchImpl: skGeoRouter([
    skCopy(),
    skCopy({ geo: TEMPE_GEO }),
    skCopy({ geo: { latitude: 33.42, longitude: -111.83 } }),
  ]), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.deepEqual([r.events[0].lat, r.events[0].lng], [33.42, -111.94]);
});

// ---- Dice null-image fill (zz-dice-eviction-order-1900.md I1-I17) ----
// Deferred router: page resolution order is explicit, never timer-based.
const mesaCity = { id: "b".repeat(24), name: "Mesa", perm_name: "mesa", country_code: "US",
  location: { lat: 33.415, lng: -111.83 } };
const dicePageFor = (city, events, cities) => `<script id="__NEXT_DATA__">${JSON.stringify({
  props: { pageProps: { city: { id: city.id }, events,
    initialState: JSON.stringify({ browse: { cities } }) } } })}</script>`;
const flushTurns = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
async function runDiceImg({ cities = [diceCity], pages = {}, order = [] } = {}) {
  _resetStateForTest();
  const byKey = {};
  for (const c of cities) for (const cat of ["gig", "dj"])
    byKey[`${c.perm_name}/${cat}`] = res(200, dicePageFor(c, [], cities));
  Object.assign(byKey, pages);
  const deferreds = new Map();
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("dice.fm/browse/austin")) return res(200, diceBoot(cities));
    for (const c of cities) for (const cat of ["gig", "dj"]) {
      if (u.includes(`${c.perm_name}-${c.id}/music/${cat}`)) {
        const key = `${c.perm_name}/${cat}`;
        if (!deferreds.has(key)) {
          let resolve; const promise = new Promise((r) => { resolve = r; });
          deferreds.set(key, { promise, resolve, reply: byKey[key] });
        }
        return deferreds.get(key).promise;
      }
    }
    return res(404, "not mocked");
  };
  const pending = getSourceEvents("dice", PHX_Q, { fetchImpl, now: NOW });
  try {
    for (let i = 0; i < 200 && deferreds.size < cities.length * 2; i++) await flushTurns(1);
    assert.equal(deferreds.size, cities.length * 2, "all dice pages requested");
    for (const key of order) { const d = deferreds.get(key); d.resolve(d.reply); await flushTurns(); }
  } finally {
    for (const d of deferreds.values()) d.resolve(d.reply);
  }
  return pending;
}
const diceRec = (over = {}) => ({ id: "111111111111111111111111", name: "DJ Night", status: "on-sale",
  dates: { event_start_date: "2026-12-20T21:00:00" },
  venues: [{ name: "Club", address: "1 Main St, Tempe, AZ 85281",
    city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }],
  price: { currency: "USD", amount: 1000 }, ...over });
const recA = (over = {}) => diceRec(over); // imageless, $10, on-sale
const recB = (over = {}) => diceRec({ status: "sold-out",
  price: { currency: "USD", amount: 9900 },
  images: { square: "https://dice-media.imgix.net/b.jpg" }, ...over }); // imaged, $99
const pg = (events, city = diceCity, cities = [diceCity]) => res(200, dicePageFor(city, events, cities));
const B_IMG = "https://dice-media.imgix.net/b.jpg";
const assertClean1 = (r, image) => {
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.equal(r.events[0].image, image);
  assert.equal(r.degraded, false); assert.deepEqual(r.notes, []);
};

test("dice image fill I1/I2: imageless vs imaged copy, both orders, mirror", async () => {
  // I1: A gig, B dj.
  let r = await runDiceImg({ pages: { "tempe/gig": pg([recA()]), "tempe/dj": pg([recB()]) },
    order: ["tempe/gig", "tempe/dj"] });
  assertClean1(r, B_IMG);
  assert.equal(r.events[0].price, 10); assert.equal(r.events[0].soldOut, false); // no smuggled fields
  r = await runDiceImg({ pages: { "tempe/gig": pg([recA()]), "tempe/dj": pg([recB()]) },
    order: ["tempe/dj", "tempe/gig"] });
  assertClean1(r, B_IMG);
  // I2 mirror: B gig, A dj.
  for (const order of [["tempe/gig", "tempe/dj"], ["tempe/dj", "tempe/gig"]]) {
    r = await runDiceImg({ pages: { "tempe/gig": pg([recB()]), "tempe/dj": pg([recA()]) }, order });
    assertClean1(r, B_IMG);
  }
});

test("dice image fill I3/I4/I5: same-page, twin-city, three copies donor last", async () => {
  for (const events of [[recA(), recB()], [recB(), recA()]]) { // I3
    const r = await runDiceImg({ pages: { "tempe/gig": pg(events) }, order: ["tempe/gig", "tempe/dj"] });
    assertClean1(r, B_IMG);
  }
  const cities = [diceCity, mesaCity]; // I4
  for (const order of [["tempe/gig", "mesa/gig"], ["mesa/gig", "tempe/gig"]]) {
    const r = await runDiceImg({ cities, order, pages: {
      "tempe/gig": pg([recA()], diceCity, cities),
      "mesa/gig": pg([recB()], mesaCity, cities) } });
    assertClean1(r, B_IMG);
  }
  const r5 = await runDiceImg({ cities, // I5: B resolved last
    order: ["tempe/gig", "tempe/dj", "mesa/gig"], pages: {
      "tempe/gig": pg([recA()], diceCity, cities),
      "tempe/dj": pg([recA({ price: { currency: "USD", amount: 2000 } })], diceCity, cities),
      "mesa/gig": pg([recB()], mesaCity, cities) } });
  assertClean1(r5, B_IMG); assert.equal(r5.events[0].price, 10);
});

test("dice image fill I6: null shapes fill from donor; imageless twin stays null", async () => {
  const shapes = [undefined, {}, { square: null }, { square: 42 },
    { square: "http://dice-media.imgix.net/a.jpg" },
    { square: "https://dice-media.imgix.net/default.jpg" },
    { square: "https://dice-media.imgix.net/blank.png" },
    { square: "https://dice-media.imgix.net/no-image.jpg" },
    { landscape: "https://dice-media.imgix.net/land.jpg", portrait: "https://dice-media.imgix.net/port.jpg" }]; // I6e square-only pin
  for (const images of shapes) {
    const a = images === undefined ? recA() : recA({ images });
    let r = await runDiceImg({ pages: { "tempe/gig": pg([a]), "tempe/dj": pg([recB()]) },
      order: ["tempe/gig", "tempe/dj"] });
    assertClean1(r, B_IMG);
    r = await runDiceImg({ pages: { "tempe/gig": pg([a]), "tempe/dj": pg([recA()]) },
      order: ["tempe/gig", "tempe/dj"] });
    assertClean1(r, null); // twin: fill came from B, not shape parsing
  }
});

test("dice image fill I7-I10: never overwrite, both-null, poisoned donor", async () => {
  const aImg = recA({ images: { square: "https://dice-media.imgix.net/a.jpg" } });
  let r = await runDiceImg({ pages: { "tempe/gig": pg([aImg]), "tempe/dj": pg([recB()]) },
    order: ["tempe/gig", "tempe/dj"] }); // I7 gig-first (E10)
  assertClean1(r, "https://dice-media.imgix.net/a.jpg");
  r = await runDiceImg({ pages: { "tempe/gig": pg([aImg]), "tempe/dj": pg([recB()]) },
    order: ["tempe/dj", "tempe/gig"] }); // declared-first (gig) wins, not first-completed
  assertClean1(r, "https://dice-media.imgix.net/a.jpg");
  for (const images of [undefined, {}, { square: "http://dice-media.imgix.net/x.jpg" },
                        { square: "https://dice-media.imgix.net/default.jpg" }]) { // I8
    const donor = images === undefined ? recB({ images: undefined }) : recB({ images });
    if (images === undefined) delete donor.images;
    r = await runDiceImg({ pages: { "tempe/gig": pg([aImg]), "tempe/dj": pg([donor]) },
      order: ["tempe/gig", "tempe/dj"] });
    assertClean1(r, "https://dice-media.imgix.net/a.jpg");
  }
  for (const order of [["tempe/gig", "tempe/dj"], ["tempe/dj", "tempe/gig"]]) { // I9
    r = await runDiceImg({ pages: { "tempe/gig": pg([recA()]), "tempe/dj": pg([recA()]) }, order });
    assertClean1(r, null);
  }
  for (const images of [{ square: "https://dice-media.imgix.net/default.jpg" },
                        { square: "http://dice-media.imgix.net/b.jpg" }, { square: 42 }]) { // I10
    r = await runDiceImg({ pages: { "tempe/gig": pg([recA()]), "tempe/dj": pg([recB({ images })]) },
      order: ["tempe/gig", "tempe/dj"] });
    assertClean1(r, null);
  }
});

test("dice image fill I11: ineligible donor neither claims nor donates", async () => {
  const donors = [recB({ status: "off-sale" }),
    recB({ name: "Postponed - DJ Night" }),
    recB({ dates: { event_start_date: "2026-12-01T21:00:00" } })];
  for (const donor of donors) for (const order of [["tempe/gig", "tempe/dj"], ["tempe/dj", "tempe/gig"]]) {
    const r = await runDiceImg({ pages: { "tempe/gig": pg([recA()]), "tempe/dj": pg([donor]) }, order });
    assertClean1(r, null); assert.equal(r.events[0].price, 10);
  }
});

test("dice image fill I12-I14: image and geo donation are orthogonal", async () => {
  const coordless = { venues: [{ name: "Club", address: "1 Main St, Tempe, AZ 85281",
    city: { name: "Tempe" } }] };
  let r = await runDiceImg({ pages: { "tempe/gig": pg([recA(coordless)]), "tempe/dj": pg([recB()]) },
    order: ["tempe/gig", "tempe/dj"] }); // I12 both donations
  assertClean1(r, B_IMG);
  assert.deepEqual([r.events[0].lat, r.events[0].centroidLat, r.events[0].centroidLng], [null, 33.42, -111.94]);
  assert.equal(r.events[0].price, 10);
  r = await runDiceImg({ pages: { "tempe/gig": pg([recA()]), "tempe/dj": pg([recB(coordless)]) },
    order: ["tempe/gig", "tempe/dj"] }); // I13 fill without geo donation
  assertClean1(r, B_IMG);
  assert.deepEqual([r.events[0].lat, r.events[0].centroidLat, r.events[0].centroidLng], [null, 33.42, -111.94]);
  r = await runDiceImg({ pages: {
      "tempe/gig": pg([recA({ ...coordless, images: { square: "https://dice-media.imgix.net/a.jpg" } })]),
      "tempe/dj": pg([recB({ images: undefined })]) },
    order: ["tempe/gig", "tempe/dj"] }); // I14 geo only, image untouched
  assertClean1(r, "https://dice-media.imgix.net/a.jpg");
  assert.deepEqual([r.events[0].lat, r.events[0].centroidLat, r.events[0].centroidLng], [null, 33.42, -111.94]);
});

test("dice image fill I16/I17: festival fields untouched; bad donor page cannot fill", async () => {
  const festA = recA({ name: "Winter Lights Festival",
    dates: { event_start_date: "2026-12-20T21:00:00",
             event_end_date: "2026-12-21T23:00:00", is_multi_days_event: true },
    venues: [{ name: "Big Raceway", address: "1 Main St, Tempe, AZ 85281",
      city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }] });
  let r = await runDiceImg({ pages: {
      "tempe/gig": pg([festA]), "tempe/dj": pg([recB({ name: "Winter Lights Festival" })]) },
    order: ["tempe/gig", "tempe/dj"] }); // I16
  assertClean1(r, B_IMG);
  // Dice lineupSize is always 1, so detected (score>=5) is unreachable
  // in-lane (name 2 + multi-day 2 = 4); pin incumbent festival fields
  // verbatim instead: fill must not re-merge donor's single-day shape.
  assert.equal(r.events[0].isFestival, false);
  assert.equal(r.events[0].festivalBasis, "none");
  assert.deepEqual(r.events[0].festivalSignals, ["multi-day:2", "name"]);
  assert.equal(r.events[0].endDate, "2026-12-21");
  assert.equal(r.events[0].price, 10);
  for (const [dj, note] of [[res(500, "err"), "http_5xx"],
                            [pg([recB()], mesaCity), "wrong_city_redirect"]]) { // I17
    r = await runDiceImg({ pages: { "tempe/gig": pg([recA()]), "tempe/dj": dj },
      order: ["tempe/gig", "tempe/dj"] });
    assert.equal(r.status, "ok"); assert.equal(r.count, 1);
    assert.equal(r.events[0].image, null);
    assert.equal(r.degraded, true); assert.ok(r.notes.includes(note), r.notes.join(","));
  }
});

test("backfillImage unit: null-only, donor re-gated, guards, no other field moves", () => {
  const r = { image: null, price: 10 };
  assert.equal(backfillImage(r, { image: B_IMG, price: 99 }), r);
  assert.deepEqual(r, { image: B_IMG, price: 10 });
  backfillImage(r, { image: "https://dice-media.imgix.net/a.jpg" }); // never overwrite
  assert.equal(r.image, B_IMG);
  for (const bad of [null, undefined, 42, "http://dice-media.imgix.net/b.jpg",
                     "https://dice-media.imgix.net/default.jpg"]) {
    const n = { image: null }; backfillImage(n, { image: bad });
    assert.equal(n.image, null);
  }
  assert.equal(backfillImage(null, { image: B_IMG }), null);
  const s = { image: null }; assert.equal(backfillImage(s, null), s);
  assert.equal(backfillImage(s, s), s); assert.equal(s.image, null);
});


// ---- Dice collect-then-process + merge (zz-dice-merge-impl-1658,
// corrections zz-dice-merge-ready-1800 §3) ----
// Declared order (nearest gig, nearest dj, second gig, second dj) must
// decide winner/notes/cache/reason, never download completion order.
// Copy A: coord-less, $10, on-sale, a.jpg, Tempe label. Copy B: complete
// pair, $99, sold-out, b.jpg, Mesa label (donor must not donate label).
// Venue overrides are built directly (1800 §3.4: a coordless() spread
// cannot express exact-city/partial labels).
const diceVenue = (cityName, location) => [{ name: "Club",
  address: "1 Main St, Tempe, AZ 85281",
  city: location ? { name: cityName, location } : { name: cityName } }];
const DICE_EVT = "e".repeat(24); // F3: event ids are 24-hex
const copyA = (over = {}) => diceRec({ id: DICE_EVT, venues: diceVenue("Tempe"),
  images: { square: "https://dice-media.imgix.net/a.jpg" }, ...over });
const copyB = (over = {}) => recB({ id: DICE_EVT, venues: diceVenue("Mesa", { lat: 33.42, lng: -111.94 }),
  images: { square: "https://dice-media.imgix.net/b.jpg" }, ...over });
const FAR_PAIR = { lat: 32.22, lng: -110.97 }; // ~106mi from fixture center
async function runDiceMerge({ cities = [diceCity], pages = {}, order = [], query = PHX_Q } = {}) {
  _resetStateForTest(); // every sub-run (1800 §3.9)
  const byKey = {};
  for (const c of cities) for (const cat of ["gig", "dj"])
    byKey[`${c.perm_name}/${cat}`] = pg([], c, cities); // full list (1800 §3.8)
  Object.assign(byKey, pages);
  const deferreds = new Map(), calls = [];
  const fetchImpl = async (url) => {
    const u = String(url); calls.push(u);
    if (u.includes("nominatim")) return { status: 200, ok: true, body: null,
      text: async () => "", json: async () => [{ lat: "33.4484", lon: "-112.0740",
        address: { city: "Phoenix", state: "Arizona" } }] };
    if (u.includes("dice.fm/browse/austin")) return res(200, diceBoot(cities));
    for (const c of cities) for (const cat of ["gig", "dj"]) {
      if (u.includes(`${c.perm_name}-${c.id}/music/${cat}`)) {
        const key = `${c.perm_name}/${cat}`;
        if (!deferreds.has(key)) {
          let resolve; const promise = new Promise((r) => { resolve = r; });
          deferreds.set(key, { promise, resolve, reply: byKey[key] });
        }
        return deferreds.get(key).promise;
      }
    }
    return res(404, "not mocked");
  };
  fetchImpl.calls = calls;
  const pending = getSourceEvents("dice", query, { fetchImpl, now: NOW });
  try {
    for (let i = 0; i < 200 && deferreds.size < cities.length * 2; i++) await flushTurns(1);
    // Parallelism pin: every browse fetch started before any resolves.
    assert.equal(deferreds.size, cities.length * 2, `browse fetches never started: ${calls.join(", ")}`);
    for (const key of order) { const d = deferreds.get(key); d.resolve(d.reply); await flushTurns(); }
  } finally {
    for (const d of deferreds.values()) d.resolve(d.reply); // never hang on assertion paths
  }
  return { r: await pending, calls };
}
const assertWinnerA = (r) => {
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  const e = r.events[0];
  assert.deepEqual([e.lat, e.centroidLat, e.centroidLng], [null, 33.42, -111.94]); // B's centroid pair, wholesale
  assert.equal(e.price, 10); assert.equal(e.soldOut, false);
  assert.equal(e.image, "https://dice-media.imgix.net/a.jpg"); assert.equal(e.city, "Tempe");
  assert.equal(e.distanceMiles, null); // centroid inclusion, no distance claim
};

test("dice merge T1: coord-less gig + geo dj, both resolution orders", async () => {
  for (const order of [["tempe/dj", "tempe/gig"], ["tempe/gig", "tempe/dj"]]) {
    const { r } = await runDiceMerge({ order,
      pages: { "tempe/gig": pg([copyA()]), "tempe/dj": pg([copyB()]) } });
    assertWinnerA(r); assert.equal(r.degraded, false); assert.deepEqual(r.notes, []);
  }
});

test("dice merge T2 control: geo gig wins whole (gig-first resolution)", async () => {
  const { r } = await runDiceMerge({ order: ["tempe/gig", "tempe/dj"],
    pages: { "tempe/gig": pg([copyB()]), "tempe/dj": pg([copyA()]) } });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.deepEqual([r.events[0].lat, r.events[0].centroidLat, r.events[0].centroidLng], [null, 33.42, -111.94]);
  assert.equal(r.events[0].price, 99); assert.equal(r.events[0].soldOut, true);
  assert.equal(r.events[0].image, "https://dice-media.imgix.net/b.jpg"); assert.equal(r.events[0].city, "Mesa");
});

test("dice merge T3 twin-city: mesa donor resolved first, tempe winner stands", async () => {
  const cities = [diceCity, mesaCity];
  const { r } = await runDiceMerge({ cities,
    order: ["mesa/gig", "mesa/dj", "tempe/dj", "tempe/gig"],
    pages: { "tempe/gig": pg([copyA()], diceCity, cities),
             "mesa/gig": pg([copyB()], mesaCity, cities) } });
  assertWinnerA(r);
});

test("dice merge T4/T5/T6: same-page, partial winner wholesale, no splice", async () => {
  let { r } = await runDiceMerge({ order: ["tempe/gig", "tempe/dj"],
    pages: { "tempe/gig": pg([copyA(), copyB()]) } }); // T4
  assertWinnerA(r);
  // T5: lat-only winner lat 33.99 differs from donor lat (splice-detectable).
  ({ r } = await runDiceMerge({ order: ["tempe/gig", "tempe/dj"], pages: {
    "tempe/gig": pg([copyA({ venues: diceVenue("Tempe", { lat: 33.99 }) })]),
    "tempe/dj": pg([copyB()]) } }));
  assertWinnerA(r);
  // T6: complementary partials would splice in-radius; must stay coord-less.
  // The coordless drop is now counted + material (coordless_dropped:1).
  ({ r } = await runDiceMerge({ order: ["tempe/gig", "tempe/dj"], pages: {
    "tempe/gig": pg([copyA({ venues: diceVenue("Tempe", { lat: 33.42 }) })]),
    "tempe/dj": pg([copyB({ venues: diceVenue("Mesa", { lng: -111.94 }) })]) } }));
  assert.equal(r.status, "empty"); assert.equal(r.count, 0); assert.equal(r.degraded, true);
  assert.deepEqual(r.notes, ["coordless_dropped:1"]);
});

test("dice merge T7: filtered copy neither claims nor donates, either order", async () => {
  let { r } = await runDiceMerge({ order: ["tempe/gig", "tempe/dj"], pages: { // T7a
    "tempe/gig": pg([copyA()]), "tempe/dj": pg([copyB({ status: "off-sale" })]) } });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0);
  ({ r } = await runDiceMerge({ order: ["tempe/gig", "tempe/dj"], pages: { // T7b
    "tempe/gig": pg([copyB({ status: "off-sale" })]), "tempe/dj": pg([copyA()]) } }));
  assert.equal(r.status, "empty"); assert.equal(r.count, 0); // A kept, still coord-less
  ({ r } = await runDiceMerge({ order: ["tempe/gig", "tempe/dj"], pages: { // T7b mirror
    "tempe/gig": pg([copyB({ status: "off-sale" })]),
    "tempe/dj": pg([copyA({ venues: diceVenue("Tempe", { lat: 33.42, lng: -111.94 }) })]) } }));
  assertWinnerA(r);
});

test("dice merge T8: masking — no caller coords, exact-city, far donor", async () => {
  // T8a: no caller coords; fetchDice geocodes via Nominatim mock (1800 §3.3).
  let { r } = await runDiceMerge({ order: ["tempe/dj", "tempe/gig"],
    query: { city: "Phoenix", state: "AZ" },
    pages: { "tempe/gig": pg([copyA()]), "tempe/dj": pg([copyB()]) } });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.equal(r.radiusApplied, false); assert.equal(r.events[0].distanceMiles, null);
  assert.deepEqual([r.events[0].lat, r.events[0].centroidLat, r.events[0].centroidLng], [null, 33.42, -111.94]);
  assert.equal(r.events[0].price, 10); assert.equal(r.events[0].city, "Tempe");
  // T8b: exact-city coord-less winner + in-radius donor pair.
  ({ r } = await runDiceMerge({ order: ["tempe/dj", "tempe/gig"], pages: {
    "tempe/gig": pg([copyA({ venues: diceVenue("Phoenix") })]),
    "tempe/dj": pg([copyB()]) } }));
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.deepEqual([r.events[0].lat, r.events[0].centroidLat, r.events[0].centroidLng], [null, 33.42, -111.94]);
  assert.equal(r.events[0].distanceMiles, null);
  assert.equal(r.events[0].price, 10); assert.equal(r.events[0].city, "Phoenix");
  // T8c: far donor pair backfills, radius drops; no manufactured survival.
  ({ r } = await runDiceMerge({ order: ["tempe/gig", "tempe/dj"], pages: {
    "tempe/gig": pg([copyA()]),
    "tempe/dj": pg([copyB({ venues: diceVenue("Mesa", FAR_PAIR) })]) } }));
  assert.equal(r.status, "empty"); assert.equal(r.count, 0); assert.equal(r.degraded, false);
});

test("dice merge T9 D5 pin: exact-city winner + far donated pair = empty", async () => {
  const { r } = await runDiceMerge({ order: ["tempe/dj", "tempe/gig"], pages: {
    "tempe/gig": pg([copyA({ venues: diceVenue("Phoenix") })]),
    "tempe/dj": pg([copyB({ venues: diceVenue("Mesa", FAR_PAIR) })]) } });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0); assert.equal(r.degraded, false);
});

test("dice merge T10 determinism: twin-city envelopes identical, opposite orders", async () => {
  const cities = [diceCity, mesaCity];
  const evt2 = diceRec({ id: "f".repeat(24), name: "Other Act",
    venues: [{ name: "Other Club", address: "2 Main St, Tempe, AZ 85281",
      city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }] });
  const pages = {
    "tempe/gig": pg([copyA(), evt2], diceCity, cities),
    "tempe/dj": res(500, "err"),
    "mesa/gig": pg([copyB()], mesaCity, cities),
    "mesa/dj": pg([], diceCity, cities), // wrong-city redirect page
  };
  const declared = ["tempe/gig", "tempe/dj", "mesa/gig", "mesa/dj"];
  const runs = [];
  for (const order of [declared, [...declared].reverse()]) {
    const { r } = await runDiceMerge({ cities, pages, order });
    const env = { ...r }; delete env.latencyMs; runs.push(env);
  }
  assert.deepEqual(runs[1], runs[0]);
  assert.deepEqual(runs[0].notes, ["http_5xx", "wrong_city_redirect"]);
  assert.equal(runs[0].degraded, true); assert.equal(runs[0].count, 2);
  assert.deepEqual(runs[0].events.map((e) => e.id), [`dice:${DICE_EVT}`, `dice:${"f".repeat(24)}`]);
  assert.equal(runs[0].events[0].price, 10);
  assert.deepEqual([runs[0].events[0].lat, runs[0].events[0].centroidLat], [null, 33.42]);
});

test("dice merge T11 residual pin: conflicting pairs, declared winner pair decides", async () => {
  const { r } = await runDiceMerge({ order: ["tempe/dj", "tempe/gig"], pages: {
    "tempe/gig": pg([copyA({ venues: diceVenue("Tempe", FAR_PAIR) })]),
    "tempe/dj": pg([copyB()]) } });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0); assert.equal(r.degraded, false);
});

test("dice merge T12 notes/reason in declared order (twin-city + all-fail)", async () => {
  const cities = [diceCity, mesaCity];
  let { r } = await runDiceMerge({ cities,
    order: ["mesa/dj", "mesa/gig", "tempe/dj", "tempe/gig"],
    pages: { "tempe/gig": res(500, "err"),
             "tempe/dj": pg([], mesaCity, cities) } }); // wrong-city; mesa valid-empty
  assert.equal(r.status, "empty"); assert.equal(r.degraded, true);
  assert.deepEqual(r.notes, ["http_5xx", "wrong_city_redirect"]);
  ({ r } = await runDiceMerge({ order: ["tempe/dj", "tempe/gig"],
    pages: { "tempe/gig": res(500, "err"), "tempe/dj": res(404, "gone") } }));
  assert.equal(r.status, "down"); assert.equal(r.reason, "http_5xx");
  assert.deepEqual(r.notes, []); assert.equal(r.degraded, true);
});

test("dice merge T13 chain: partial copy before complete donor, dj resolved first", async () => {
  const partial = copyB({ price: { currency: "USD", amount: 5000 },
    venues: diceVenue("Mesa", { lat: 33.99 }) }); // distinct lat (1800 §3.5)
  const { r } = await runDiceMerge({ order: ["tempe/dj", "tempe/gig"], pages: {
    "tempe/gig": pg([copyA()]), "tempe/dj": pg([partial, copyB()]) } });
  assertWinnerA(r);
});

test("dice merge D6: cache refresh from last declared page, not last completer", async () => {
  const cities = [diceCity, mesaCity];
  const { r } = await runDiceMerge({ cities,
    order: ["mesa/dj", "mesa/gig", "tempe/dj", "tempe/gig"],
    pages: { "tempe/gig": pg([], diceCity, cities),
             "tempe/dj": pg([], diceCity, cities),
             "mesa/gig": pg([], mesaCity, cities),
             "mesa/dj": pg([], mesaCity, [mesaCity]) } }); // last declared: mesa-only
  assert.equal(r.status, "empty");
  // Follow-up without reset: cache is mesa-only, so boot is skipped and
  // only mesa pages are fetched.
  const follow = router([
    ["dice.fm/browse/austin", res(200, diceBoot(cities))],
    [`tempe-${diceCity.id}/music/gig`, pg([], diceCity, cities)],
    [`tempe-${diceCity.id}/music/dj`, pg([], diceCity, cities)],
    [`mesa-${mesaCity.id}/music/gig`, pg([], mesaCity, [mesaCity])],
    [`mesa-${mesaCity.id}/music/dj`, pg([], mesaCity, [mesaCity])],
  ]);
  const r2 = await getSourceEvents("dice", PHX_Q, { fetchImpl: follow, now: NOW });
  assert.equal(r2.status, "empty");
  assert.equal(follow.calls.length, 2, follow.calls.join(", "));
  assert.ok(follow.calls.every((u) => u.includes(`mesa-${mesaCity.id}/music/`)), follow.calls.join(", "));
});

// ---- Strict any-zero post-rounding (zz-zero-rounding-1900 §6) ----
// Boundary asymmetry is Math.round's: +0.0005 -> 0.001 (complete),
// -0.0005 -> -0 (absent). Pinned explicitly; never an epsilon on raw.
test("zero-rounding producers: geoOf lane vectors pair-atomic", async () => {
  const rows = [
    [[0.0004, -75], [null, null]], [[-0.0004, -75], [null, null]],
    [[33, -0.0004], [null, null]], [[0.0004, -0.0004], [null, null]],
    [[-0.0005, -75], [null, null]], [[0.0005, -75], [0.001, -75]],
    [[0, -75], [null, null]], [[33, 0], [null, null]],
    [[0.001, -0.001], [0.001, -0.001]],
    [[33.45, -112.07], [33.45, -112.07]],
  ];
  for (const [[lat, lng], expected] of rows) {
    _resetStateForTest();
    const ev = musicEvent({ location: { name: "The Venue",
      address: { addressLocality: "Phoenix", addressRegion: "AZ" },
      geo: { latitude: lat, longitude: lng } } });
    const r = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
      { fetchImpl: skGeoRouter([ev]), now: NOW });
    assert.equal(r.count, 1, `${lat},${lng}`);
    assert.deepEqual([r.events[0].lat, r.events[0].lng], expected, `${lat},${lng}`);
    assert.equal(hasGeoPair(r.events[0]), expected[0] !== null);
  }
});

test("zero-rounding producers: Eventbrite lane same rule", async () => {
  const eb = (lat, lng) => router([["eventbrite.com", res(200,
    `<script>window.__SERVER_DATA__ = ${JSON.stringify({ search_data: { events: { results: [{
      name: "EB Act", start_date: "2026-12-20", start_time: "20:00:00",
      url: "https://www.eventbrite.com/e/1",
      primary_venue: { name: "Club", latitude: lat, longitude: lng,
        address: { city: "Phoenix", region: "AZ" } },
    }] } } })};</script>`)]]);
  for (const [[lat, lng], expected] of [
    [[0.0004, -75], [null, null]], [[-0.0005, -75], [null, null]],
    [[0.0005, -75], [0.001, -75]], [[33.45, -112.07], [33.45, -112.07]],
  ]) {
    _resetStateForTest();
    const r = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" },
      { fetchImpl: eb(lat, lng), now: NOW });
    assert.equal(r.count, 1, `${lat},${lng} ${r.status}/${r.reason}`);
    assert.deepEqual([r.events[0].lat, r.events[0].lng], expected);
  }
});

test("zero-rounding radius: rounds-to-zero record takes city fallback, no distance stamp", async () => {
  const mk = (city) => musicEvent({ location: { name: "The Venue",
    address: { addressLocality: city, addressRegion: "AZ" },
    geo: { latitude: 0.0004, longitude: -112.07 } } });
  // Matching label: kept via exact city+state fallback, distanceMiles null.
  let r = await getSourceEvents("songkick", PHX_Q,
    { fetchImpl: skGeoRouter([mk("Phoenix")]), now: NOW });
  assert.equal(r.count, 1); assert.equal(r.radiusApplied, true);
  assert.deepEqual([r.events[0].lat, r.events[0].lng], [null, null]);
  assert.equal(r.events[0].distanceMiles, null);
  // Suburb label: kept via keep-set seeding (2026-12-22), still no
  // distance stamp — never haversine-kept/dropped on a zero axis.
  _resetStateForTest();
  r = await getSourceEvents("songkick", PHX_Q,
    { fetchImpl: skGeoRouter([mk("Tempe")]), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.equal(r.events[0].distanceMiles, null);
  // Non-metro label: dropped as coord-less.
  _resetStateForTest();
  r = await getSourceEvents("songkick", PHX_Q,
    { fetchImpl: skGeoRouter([mk("Flagstaff")]), now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0);
});

test("zero-rounding center 2dp: rounded-zero axis is no center (asymmetric boundary)", async () => {
  const ev = () => skGeoRouter([musicEvent()]);
  for (const [lat, lng] of [[0.004, -75], [-0.005, -75], [33.45, -0.004], [0, -75]]) {
    _resetStateForTest();
    const r = await getSourceEvents("songkick",
      { city: "Phoenix", state: "AZ", lat, lng }, { fetchImpl: ev(), now: NOW });
    assert.equal(r.radiusApplied, false, `${lat},${lng}`);
    assert.equal(r.count, 1);
    assert.equal(r.events[0].distanceMiles, null);
  }
  // +0.005 -> 0.01 center exists; Phoenix event is far from (0.01,-75).
  _resetStateForTest();
  const r = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ", lat: 0.005, lng: -75 }, { fetchImpl: ev(), now: NOW });
  assert.equal(r.radiusApplied, true);
  assert.equal(r.count, 0);
});

// ---- Material-note degraded invariant (F3/F4/F13, zz-material-note-gap-1930) ----
// Truncation fixture: valid payload first, then padding past fetchText's
// 2MB cap (res() body:null -> text path slices, truncated:true, parse ok).
const PAD = `<!--${"x".repeat(2_100_000)}-->`;
const assertMaterialInvariant = (r) => {
  assert.ok(r.status === "ok" || r.status === "empty", r.status);
  assert.equal(r.degraded,
    r.notes.some((n) => n !== "state_resolved_by_geocode"),
    `degraded=${r.degraded} notes=${r.notes.join(",")}`);
};

const ebFilteredPage = (pad) => res(200,
  `<script>window.__SERVER_DATA__ = ${JSON.stringify({ search_data: { events: { results: [
    { name: "Past Act", start_date: "2026-12-01", url: "https://www.eventbrite.com/e/1",
      primary_venue: { name: "Club", address: { city: "Phoenix", region: "AZ" } } },
    { name: "Online Act", start_date: "2026-12-20", url: "https://www.eventbrite.com/e/2",
      is_online_event: true,
      primary_venue: { name: "Club", address: { city: "Phoenix", region: "AZ" } } },
  ] } } })};</script>${pad ? PAD : ""}`);

test("F3 eventbrite: truncated + 0 survivors = empty+degraded+oversized_partial", async () => {
  const r = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" },
    { fetchImpl: router([["eventbrite.com", ebFilteredPage(true)]]), now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0);
  assert.equal(r.degraded, true); assert.deepEqual(r.notes, ["oversized_partial"]);
  assertMaterialInvariant(r);
  const clean = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" },
    { fetchImpl: router([["eventbrite.com", ebFilteredPage(false)]]), now: NOW });
  assert.equal(clean.status, "empty"); assert.equal(clean.degraded, false);
  assert.deepEqual(clean.notes, []); assertMaterialInvariant(clean);
});

const skRouter = (page) => router([
  ["songkick.com/search", res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`)],
  ["metro-areas/23068", page],
]);
const skPast = musicEvent({ name: "Old Act @ The Venue",
  startDate: "2026-12-01T20:00:00", endDate: "2026-12-01T23:00:00" });

test("F13 songkick: truncated + 0 survivors = empty+degraded+note; survivor keeps note", async () => {
  const r = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl: skRouter(res(200, ld([skPast]) + PAD)), now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0);
  assert.equal(r.degraded, true); assert.deepEqual(r.notes, ["oversized_partial"]);
  assertMaterialInvariant(r);
  const ok = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl: skRouter(res(200, ld([musicEvent(), skPast]) + PAD)), now: NOW });
  assert.equal(ok.status, "ok"); assert.equal(ok.count, 1);
  assert.equal(ok.degraded, true); assert.ok(ok.notes.includes("oversized_partial"));
  assertMaterialInvariant(ok);
  const clean = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl: skRouter(res(200, ld([skPast]))), now: NOW });
  assert.equal(clean.status, "empty"); assert.equal(clean.degraded, false);
  assert.deepEqual(clean.notes, []); assertMaterialInvariant(clean);
  // Zero raw rows + truncated stays loud down/oversized, never empty.
  const downR = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl: skRouter(res(200, `<html>${PAD}</html>`)), now: NOW });
  assert.equal(downR.status, "down"); assert.equal(downR.reason, "oversized");
});

const jbClub = (n, date = "2026-12-20") => Array.from({ length: n }, (_, i) => musicEvent({
  name: `Club Act ${i}`, performer: [{ name: `Club Act ${i}` }],
  startDate: `${date}T20:00:00`, endDate: `${date}T23:00:00`,
  url: `https://www.jambase.com/show/${i}`,
  location: { name: `Venue ${i}`, address: { addressLocality: "Phoenix", addressRegion: "AZ" } },
}));
const jbCapRouter = (n, date) => router([
  // Shape-valid empty finder (ld([])); word-only chrome is now
  // festival_lane_parse (zz-ldjson-fixtures.md), not clean empty.
  ["concerts/finder", res(200, ld([]))],
  ["jambase.com/concerts/us/", res(200, ld(jbClub(n, date)) +
    `<a href="/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`)],
]);

test("F4 cap boundary: 201 capped+degraded+capped; exactly 200 stays clean", async () => {
  const capped = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" },
    { fetchImpl: jbCapRouter(201), now: NOW });
  assert.equal(capped.status, "ok"); assert.ok(capped.count <= 200);
  assert.equal(capped.degraded, true); assert.equal(capped.reason, "capped");
  assert.ok(capped.notes.includes("capped_200")); assertMaterialInvariant(capped);
  // One capped fact, every projection agrees (zz-pooltruncated-fix.md).
  assert.equal(capped.laneBounds.poolTruncated, true);
  assert.equal(capped.laneBounds.poolEligibleCount, 201);
  assert.ok(capped.laneBounds.poolDroppedCount > 0);
  const exact = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" },
    { fetchImpl: jbCapRouter(200), now: NOW });
  assert.equal(exact.status, "ok"); assert.equal(exact.count, 200);
  assert.equal(exact.degraded, false); assert.deepEqual(exact.notes, []);
  assert.equal(exact.laneBounds.poolTruncated, false);
  assert.equal(exact.laneBounds.poolDroppedCount, 0);
  assertMaterialInvariant(exact);
});

test("envelope invariant: state_resolved_by_geocode alone stays clean, +material degrades", async () => {
  const nominatim = ["nominatim", { status: 200, ok: true, body: null, text: async () => "",
    json: async () => [{ lat: "33.4484", lon: "-112.0740",
      address: { city: "Phoenix", state: "Arizona" } }] }];
  const info = await getSourceEvents("eventbrite", { city: "Phoenix" },
    { fetchImpl: router([nominatim, ["eventbrite.com", res(200,
      `<script>window.__SERVER_DATA__ = ${JSON.stringify(
        { search_data: { events: { results: [] } } })};</script>`)]]), now: NOW });
  assert.equal(info.status, "empty"); assert.equal(info.degraded, false);
  assert.deepEqual(info.notes, ["state_resolved_by_geocode"]);
  assertMaterialInvariant(info);
  const both = await getSourceEvents("eventbrite", { city: "Phoenix" },
    { fetchImpl: router([nominatim, ["eventbrite.com", ebFilteredPage(true)]]), now: NOW });
  assert.equal(both.status, "empty"); assert.equal(both.degraded, true);
  assert.deepEqual(both.notes, ["state_resolved_by_geocode", "oversized_partial"]);
  assertMaterialInvariant(both);
});

test("F4 route: capped envelope gets short cache tier, never s-maxage=900", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = jbCapRouter(201, "2099-01-01"); // route has no now injection
  try {
    const r = await sourceRoute({
      request: new Request("https://x/api/source/jambase?city=Phoenix&state=AZ"),
      params: { name: "jambase" } });
    assert.equal(r.status, 200);
    const cc = r.headers.get("cache-control") ?? "";
    assert.ok(cc.includes("s-maxage=300"), cc); assert.ok(!cc.includes("s-maxage=900"), cc);
    const body = await r.json();
    assert.equal(body.degraded, true); assert.equal(body.reason, "capped");
    assert.ok(body.notes.includes("capped_200")); assertMaterialInvariant(body);
  } finally { globalThis.fetch = orig; }
});

// ---- Geo backfill rule (a): source-type basis escalation eviction ----
// Per zz-rule-a-scope-1900.md: a coord-less, imageless source-type
// challenger evicting a geo-complete detected incumbent can only win via
// rule (a) (rule (b) needs a challenger image), so these pins fail if
// backfill is ever re-gated to the image disjunct. Distinct ids (by-id
// cannot mask), same artist/date/venue/time (by-show collision, not
// absorption), suburb pages past-only (no later geo copy can mask).
// Image expectation follows current post-gate inheritance
// (backfillImage, pinned by P7): the survivor inherits the incumbent's
// image; the 1900 audit's image-null expectation predates that landing.
const jbHealthyRouter = ({ browse = [], finder = [] } = {}) => router([
  ["concerts/finder", res(200, ld(finder))],
  ["concerts-in-phoenix", (url) => String(url).includes("/page/2")
    ? res(200, ld([]))
    : res(200, ld(browse) +
      `<a href="https://www.jambase.com/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`)],
  ...PHX_SUBURBS.map(([city, lat, lng]) =>
    [`concerts-in-${city.toLowerCase()}`, res(200, ld([jbPast(city, lat, lng)]))]),
]);
const ruleACopy = ({ city = "Tempe", geo = null, image = null, festival = false,
                     url = "https://www.jambase.com/show/rule-a" } = {}) => musicEvent({
  "@type": festival ? "Festival" : "MusicEvent",
  name: "Rule A Festival", url, image,
  performer: [{ name: "Undercard A" }, { name: "Undercard B" },
              { name: "Undercard C" }, { name: "Undercard D" }],
  startDate: "2026-12-20T20:00:00", endDate: "2026-12-21T23:00:00",
  location: { name: "The Venue",
    address: { addressLocality: city, addressRegion: "AZ" },
    ...(geo ? { geo } : {}) },
});
const ruleAChallenger = (over = {}) => ruleACopy({
  city: "Mesa", festival: true,
  url: "https://www.jambase.com/festival/rule-a-2026", ...over,
});

test("geo backfill 9 rule-(a) core: source-type eviction absorbs incumbent pair", async () => {
  const r = await getSourceEvents("jambase", PHX_Q, { fetchImpl: jbHealthyRouter({
    browse: [ruleACopy({ geo: TEMPE_GEO, image: "https://www.jambase.com/wp-content/uploads/a.jpg" })],
    finder: [ruleAChallenger()],
  }), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  const e = r.events[0];
  assert.equal(e.id, "jb-fest:rule-a-2026|2026-12-20|mesa|AZ");
  assert.equal(e.festivalBasis, "source-type"); assert.equal(e.city, "Mesa");
  assert.equal(e.url, "https://www.jambase.com/festival/rule-a-2026");
  assert.equal(e.image, "https://www.jambase.com/wp-content/uploads/a.jpg"); // inherited, see header
  assert.deepEqual([e.lat, e.lng], [33.42, -111.94]); // incumbent pair, verbatim
  assert.equal(e.distanceMiles, 8);
});

// Break-and-reform: under rule-(b)-only geo backfill the pair dies at
// D's rule-(a) eviction and the absorbing survivor is coord-less. D
// also inherits B's image (backfillImage), so E's image cannot evict
// D; D, not E, is the final survivor under current image inheritance.
test("geo backfill 10 break-and-reform chain: pair threads A to B to D", async () => {
  const chainCopy = ({ city, geo = null, image = null, festival = false, url }) =>
    musicEvent({
      "@type": festival ? "Festival" : "MusicEvent",
      name: "Chain Festival", performer: [], url, image,
      location: { name: "The Venue",
        address: { addressLocality: city, addressRegion: "AZ" },
        ...(geo ? { geo } : {}) },
    });
  const r = await getSourceEvents("jambase", PHX_Q, { fetchImpl: jbHealthyRouter({
    browse: [
      chainCopy({ city: "Tempe", geo: TEMPE_GEO,
        url: "https://www.jambase.com/show/chain-a" }), // A: geo, imageless, none
      chainCopy({ city: "Mesa", image: "https://www.jambase.com/wp-content/uploads/chain.jpg",
        url: "https://www.jambase.com/show/chain-b" }), // B: image eviction (rule b)
    ],
    finder: [
      chainCopy({ city: "Scottsdale", festival: true,
        url: "https://www.jambase.com/festival/chain-d" }), // D: rule (a), imageless
      chainCopy({ city: "Glendale", festival: true,
        image: "https://www.jambase.com/wp-content/uploads/chain.jpg",
        url: "https://www.jambase.com/festival/chain-e" }), // E: rule (b), equal basis
    ],
  }), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  const e = r.events[0];
  assert.equal(e.id, "jb-fest:chain-d|2026-12-20|scottsdale|AZ");
  assert.equal(e.festivalBasis, "source-type"); assert.equal(e.city, "Scottsdale");
  assert.equal(e.image, "https://www.jambase.com/wp-content/uploads/chain.jpg");
  assert.deepEqual([e.lat, e.lng], [33.42, -111.94]); // A's pair survives the chain
  assert.equal(e.distanceMiles, 8);
});

test("geo backfill 11 rule-(a) controls: own pair, partial, no splice, far pair", async () => {
  const incumbent = (over = {}) =>
    ruleACopy({ geo: TEMPE_GEO, image: "https://www.jambase.com/wp-content/uploads/a.jpg", ...over });
  // Challenger already geo-complete keeps its own pair, never the incumbent's.
  let r = await getSourceEvents("jambase", PHX_Q, { fetchImpl: jbHealthyRouter({
    browse: [incumbent()],
    finder: [ruleAChallenger({ geo: { latitude: 33.42, longitude: -111.83 } })],
  }), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.deepEqual([r.events[0].lat, r.events[0].lng], [33.42, -111.83]);
  assert.equal(r.events[0].distanceMiles, 14);
  // Partial challenger pair is replaced whole by the incumbent's pair.
  _resetStateForTest();
  r = await getSourceEvents("jambase", PHX_Q, { fetchImpl: jbHealthyRouter({
    browse: [incumbent()],
    finder: [ruleAChallenger({ geo: { latitude: 33.99 } })],
  }), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.deepEqual([r.events[0].lat, r.events[0].lng], [33.42, -111.94]);
  // Complementary partials never splice and nothing is fabricated:
  // no caller coords, so the coord-less survivor stays observable.
  _resetStateForTest();
  r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" },
    { fetchImpl: jbHealthyRouter({
      browse: [incumbent({ geo: { latitude: 33.42 } })],
      finder: [ruleAChallenger({ geo: { longitude: -111.94 } })],
    }), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.equal(r.events[0].festivalBasis, "source-type");
  assert.deepEqual([r.events[0].lat, r.events[0].lng], [null, null]);
  assert.equal(r.events[0].distanceMiles, null);
  assert.equal(r.radiusApplied, false);
  // A donated far pair is judged by radius, not exempted: survivor drops.
  _resetStateForTest();
  r = await getSourceEvents("jambase", PHX_Q, { fetchImpl: jbHealthyRouter({
    browse: [incumbent({ geo: { latitude: 35.2, longitude: -111.65 } })],
    finder: [ruleAChallenger()],
  }), now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0);
});

// The composition test below is the only test allowed to depend on both
// the JamBase survival fix and geo backfill (sole coupling, per
// zz-composition-fixture-1900.md); it retires coordless-matrix case 6
// with its flipped expectation. Every other fixture depends on at most
// one of the two fixes. Caller coords are load-bearing: without them
// radius never runs and the coord-less retained copy survives unaided.
test("[COMPOSITION] jambase: browse+finder down, coord-less suburb winner absorbs discarded duplicate geo = ok+degraded (sole coupling: survival + backfill)", async () => {
  const copy = ({ city, geo = null, url }) => musicEvent({
    name: "Composition Act", performer: [{ name: "Composition Act" }],
    url, image: null,
    location: { name: "The Venue",
      address: { addressLocality: city, addressRegion: "AZ" },
      ...(geo ? { geo } : {}) },
  });
  const retained = copy({ city: "Tempe",
    url: "https://www.jambase.com/show/composition-retained" });
  const donor = copy({ city: "Mesa", geo: TEMPE_GEO,
    url: "https://www.jambase.com/show/composition-donor" });
  const fetchImpl = survivalRouter({ suburbs: {
    Tempe: res(200, ld([retained])),
    Mesa: res(200, ld([donor])),
    Scottsdale: res(200, ld([jbPast("Scottsdale", 33.49, -111.93)])),
    Glendale: res(200, ld([jbPast("Glendale", 33.54, -112.19)])),
    Avondale: res(200, ld([jbPast("Avondale", 33.37, -112.31)])),
  } });
  const r = await getSourceEvents("jambase", PHX_Q, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.degraded, true);
  assert.equal(r.count, 1); assert.equal(r.count, r.events.length);
  assert.equal(r.radiusApplied, true); assert.equal(r.source, "JamBase");
  assert.equal(r.reason, undefined);
  notesEq(r, ["browse_http_5xx", "festival_lane_http_5xx"]);
  assert.equal(fetchImpl.calls.filter((u) => u.includes("concerts/finder")).length, 1);
  assert.equal(fetchImpl.calls.filter((u) =>
    /concerts-in-(tempe|mesa|scottsdale|glendale|avondale)/.test(u)).length, 5);
  const e = r.events[0];
  assert.equal(e.artist, "Composition Act"); assert.equal(e.name, "Composition Act");
  assert.equal(e.date, "2026-12-20"); assert.equal(e.time, "20:00");
  assert.equal(e.venue, "The Venue"); assert.equal(e.city, "Tempe");
  assert.equal(e.state, "AZ");
  assert.equal(e.url, "https://www.jambase.com/show/composition-retained");
  assert.equal(e.image, null); assert.equal(e.isFestival, false);
  assert.equal(e.festivalBasis, "none"); assert.equal(e.price, null);
  assert.deepEqual([e.lat, e.lng], [33.42, -111.94]); // donor pair, atomically
  assert.equal(e.distanceMiles, 8);
});

// ---- Allowlist sync with artifact (zz-allowlist-drift-1700.md) ----
// Austin carries New Braunfels TX and Denver carries Commerce City CO,
// each as the 6th suburb; the fan-out cap is 8 (artifact parity), so the
// 6th entry is actually fetched. Reverse resolution is first-match in
// table order: New Braunfels flips San Antonio -> Austin (austin|TX
// precedes san antonio|TX) until dual-parent fetching lands, and
// Commerce City flips no-parent -> Denver. These tests pin all of it
// through the public lane behavior (mock fetch, no network).
const jbAnyCityRouter = (state) => {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    const m = u.match(/concerts-in-([a-z-]+?)(?:\/page\/\d+)?$/);
    if (!m) return res(404, "not mocked");
    const slug = m[1];
    return res(200, ld([musicEvent({
      name: `${slug} Act`, performer: [{ name: `${slug} Act` }],
      url: `https://www.jambase.com/show/${slug}-act`,
      location: { name: `${slug} Venue`,
        address: { addressLocality: slug, addressRegion: state } },
    })]));
  };
  fetchImpl.calls = calls;
  return fetchImpl;
};
const jbSlugsFetched = (fetchImpl) => fetchImpl.calls
  .map((u) => u.match(/concerts-in-([a-z-]+?)(?:\/page\/\d+)?$/)?.[1])
  .filter(Boolean);

test("allowlist sync forward: Austin fetches 6th suburb New Braunfels, Denver fetches 6th Commerce City (cap >= 6)", async () => {
  const atx = jbAnyCityRouter("TX");
  const r1 = await getSourceEvents("jambase", { city: "Austin", state: "TX" },
    { fetchImpl: atx, now: NOW });
  assert.equal(r1.status, "ok");
  assert.deepEqual(new Set(jbSlugsFetched(atx).filter((s) => s !== "austin")),
    new Set(["round-rock", "cedar-park", "san-marcos", "georgetown", "buda", "new-braunfels"]));

  const den = jbAnyCityRouter("CO");
  const r2 = await getSourceEvents("jambase", { city: "Denver", state: "CO" },
    { fetchImpl: den, now: NOW });
  assert.equal(r2.status, "ok");
  assert.deepEqual(new Set(jbSlugsFetched(den).filter((s) => s !== "denver")),
    new Set(["morrison", "englewood", "greenwood-village", "aurora", "boulder", "commerce-city"]));
});

test("allowlist sync reverse: New Braunfels search resolves to Austin (flip from San Antonio), Commerce City to Denver (was no parent)", async () => {
  const nb = jbAnyCityRouter("TX");
  const r1 = await getSourceEvents("jambase", { city: "New Braunfels", state: "TX" },
    { fetchImpl: nb, now: NOW });
  assert.equal(r1.status, "ok");
  // Metro + siblings of the Austin parent; San Antonio is never fetched.
  assert.deepEqual(new Set(jbSlugsFetched(nb).filter((s) => s !== "new-braunfels")),
    new Set(["austin", "round-rock", "cedar-park", "san-marcos", "georgetown", "buda"]));
  assert.ok(!nb.calls.some((u) => u.includes("concerts-in-san-antonio")));

  const cc = jbAnyCityRouter("CO");
  const r2 = await getSourceEvents("jambase", { city: "Commerce City", state: "CO" },
    { fetchImpl: cc, now: NOW });
  assert.equal(r2.status, "ok");
  assert.deepEqual(new Set(jbSlugsFetched(cc).filter((s) => s !== "commerce-city")),
    new Set(["denver", "morrison", "englewood", "greenwood-village", "aurora", "boulder"]));
});

test("allowlist sync reverse (Songkick hint anchor): New Braunfels resolves Austin, Commerce City Denver, searched-city query only", async () => {
  // G1: no query rewrite. The searched suburb is searched; the
  // allowlist parent anchor on that page is the coord-less hint.
  const nb = router([
    ["songkick.com/search", res(200, `<a href="/metro-areas/11111-us-austin">Austin, TX, US</a>`)],
    ["metro-areas/11111", res(200, ld([musicEvent()]))],
  ]);
  const r1 = await getSourceEvents("songkick", { city: "New Braunfels", state: "TX" },
    { fetchImpl: nb, now: NOW });
  assert.equal(r1.status, "ok"); assert.equal(r1.query.city, "New Braunfels");
  const nbSearches = nb.calls.filter((u) => u.includes("songkick.com/search"));
  assert.equal(nbSearches.length, 1);
  assert.ok(nbSearches[0].includes(`query=${encodeURIComponent("New Braunfels, TX")}`), nbSearches[0]);
  assert.ok(!nb.calls.some((u) => u.includes("San")), nb.calls.join(" "));

  const cc = router([
    ["songkick.com/search", res(200, `<a href="/metro-areas/22222-us-denver">Denver, CO, US</a>`)],
    ["metro-areas/22222", res(200, ld([musicEvent()]))],
  ]);
  const r2 = await getSourceEvents("songkick", { city: "Commerce City", state: "CO" },
    { fetchImpl: cc, now: NOW });
  assert.equal(r2.status, "ok"); assert.equal(r2.query.city, "Commerce City");
  const ccSearches = cc.calls.filter((u) => u.includes("songkick.com/search"));
  assert.equal(ccSearches.length, 1);
  assert.ok(ccSearches[0].includes(`query=${encodeURIComponent("Commerce City, CO")}`), ccSearches[0]);
});


// ---------------------------------------------------------- /api/lineup
// zz-api-lineup-spec-1715.md §9: SSRF zero-fetch matrix, redirects,
// extraction parity, honesty classification, cache tiers, host parity.
// Synthetic fixtures only; mock fetch, no network.
const lres = (status, text = "", headers = {}) => ({
  status, ok: status === 200,
  headers: { get: (n) => headers[n.toLowerCase()] ??
    (n.toLowerCase() === "content-type" && status === 200 ? "text/html; charset=utf-8" : null) },
  text: async () => text, body: null,
});
const lfetch = (handler) => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), init }); return handler(String(url), init, calls.length); };
  fetchImpl.calls = calls;
  return fetchImpl;
};
const ldPage = (performers, over = {}) =>
  `<html>${ld([{ "@type": "MusicEvent", name: "Test Show", performer: performers.map((name) => ({ name })), ...over }])}</html>`;
const diceLineupPage = (lineup, freeTexts = 0) =>
  `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { initialState: JSON.stringify({
      event: { lineup, event: { summary_lineup: { total_free_texts: freeTexts } } },
    }) } },
  })}</script></html>`;
const SK = { url: "https://www.songkick.com/concerts/1-test", source: "Songkick" };

test("lineup SSRF: disallowed URLs -> unsupported, zero fetch, no allowlist leak", async () => {
  const cases = [
    ["https://songkick.com.evil.example/x", "Songkick"],
    ["https://evilsongkick.com/x", "Songkick"],
    ["https://www-songkick.com/x", "Songkick"],
    ["https://api.songkick.com/x", "Songkick"],
    ["https://m.jambase.com/x", "JamBase"],
    ["https://tickets.dice.fm/x", "Dice"],
    ["https://www.songkick.com./x", "Songkick"], // trailing dot
    ["https://127.0.0.1/x", "Songkick"],
    ["https://[::1]/x", "Songkick"],
    ["https://xn--songkick-9we.example/x", "Songkick"], // punycode lookalike
    ["http://www.songkick.com/x", "Songkick"], // https only, never upgraded
    ["ftp://www.songkick.com/x", "Songkick"],
    ["https://user:pass@www.songkick.com/x", "Songkick"],
    ["https://www.songkick.com:8443/x", "Songkick"],
    ["not-a-url", "Songkick"],
    ["//www.songkick.com/x", "Songkick"],
  ];
  for (const [url, source] of cases) {
    const fetchImpl = lfetch(() => lres(200, ldPage(["A One", "B Two"])));
    const r = await getEventLineup({ url, source }, { fetchImpl, now: NOW });
    assert.equal(r.status, "unsupported", url);
    assert.deepEqual(
      { a: r.artists, ls: r.lineupStatus, src: r.lineupSources, c: r.lineupCount, d: r.degraded, f: r.fetchedAt },
      { a: [], ls: "headliner-only", src: [], c: null, d: false, f: null }, url);
    assert.equal(r.reason, "unsupported_source", url);
    assert.equal(fetchImpl.calls.length, 0, url);
    for (const host of ["songkick.com", "jambase.com", "ticketmaster.com", "dice.fm"])
      assert.ok(!JSON.stringify(r).includes(host), `${url} leaks ${host}`);
  }
});

test("lineup SSRF: source<->host mismatch and Eventbrite/StubHub -> unsupported, zero fetch", async () => {
  const cases = [
    ["https://www.jambase.com/show/1", "Songkick"],
    ["https://www.songkick.com/concerts/1", "JamBase"],
    ["https://www.ticketmaster.com/event/1", "Dice"],
    ["https://dice.fm/event/1", "Ticketmaster"],
    ["https://www.eventbrite.com/e/1", "Eventbrite"],
    ["https://www.stubhub.com/event/1", "StubHub"],
    ["https://www.songkick.com/concerts/1", "Eventbrite"],
  ];
  for (const [url, source] of cases) {
    const fetchImpl = lfetch(() => lres(200, ldPage(["A One", "B Two"])));
    const r = await getEventLineup({ url, source }, { fetchImpl, now: NOW });
    assert.equal(r.status, "unsupported", `${source} ${url}`);
    assert.equal(fetchImpl.calls.length, 0, `${source} ${url}`);
  }
});

test("lineup: canonical fetch (query/fragment stripped, case/:443 normalized, fixed headers, no cf)", async () => {
  const fetchImpl = lfetch(() => lres(200, ldPage(["Headliner A", "Opener One"])));
  const r = await getEventLineup(
    { url: "HTTPS://WWW.SONGKICK.COM:443/concerts/1-test?utm=x&ref=y#frag", source: "Songkick", name: "Test Show" },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.equal(fetchImpl.calls.length, 1);
  const { url, init } = fetchImpl.calls[0];
  assert.equal(url, "https://www.songkick.com/concerts/1-test");
  assert.equal(init.redirect, "manual");
  assert.ok(!("cf" in init), "no upstream edge cache");
  assert.deepEqual(Object.keys(init.headers).sort(), ["accept", "accept-language", "user-agent"]);
});

test("lineup JSON-LD: listed, billing order, host-derived source, exact count, fetchedAt", async () => {
  const fetchImpl = lfetch(() => lres(200, ldPage(["Zed Headliner", "Opener One", "Opener Two"])));
  const r = await getEventLineup(
    { url: "https://jambase.com/festival/test-fest", source: "JamBase", name: "Test Fest", venue: "The Venue", isFestival: true },
    { fetchImpl, now: NOW });
  assert.deepEqual(r, {
    artists: ["Zed Headliner", "Opener One", "Opener Two"],
    lineupStatus: "listed", lineupSources: ["JamBase"], lineupCount: 3,
    status: "ok", degraded: false, reason: null,
    fetchedAt: new Date(NOW).toISOString(),
  });
});

test("lineup JSON-LD: junk/self-match/festival-name/The-dupe filtering (performersFrom parity)", async () => {
  const page = ldPage([
    "Winter Lights", // name self-match
    "The Venue", // venue self-match
    "Winter Lights Festival", // festival-name-as-act
    "The Testers", "Testers", // stripThe dupe
    "Some Tour Presents", // junk performer
    "Real Opener",
  ], { name: "Winter Lights Festival" });
  const fetchImpl = lfetch(() => lres(200, page));
  const r = await getEventLineup(
    { ...SK, name: "Winter Lights", venue: "The Venue", isFestival: true }, { fetchImpl, now: NOW });
  assert.deepEqual(r.artists, ["The Testers", "Real Opener"]);
  assert.equal(r.lineupStatus, "listed");
});

test("lineup: >120 -> partial with true count; exactly 120 -> listed; openers-only, no synthesized headliner", async () => {
  const many = Array.from({ length: 121 }, (_, i) => `Act ${i}`);
  let r = await getEventLineup({ ...SK, name: "Big Fest" },
    { fetchImpl: lfetch(() => lres(200, ldPage(many))), now: NOW });
  assert.equal(r.artists.length, 120);
  assert.equal(r.lineupStatus, "partial");
  assert.equal(r.lineupCount, 121);
  r = await getEventLineup({ ...SK, name: "Big Fest" },
    { fetchImpl: lfetch(() => lres(200, ldPage(many.slice(0, 120)))), now: NOW });
  assert.equal(r.lineupStatus, "listed"); assert.equal(r.lineupCount, 120);
  r = await getEventLineup({ ...SK, name: "Missing Headliner" },
    { fetchImpl: lfetch(() => lres(200, ldPage(["Opener One", "Opener Two"]))), now: NOW });
  assert.deepEqual(r.artists, ["Opener One", "Opener Two"]); // name never synthesized in
});

test("lineup JSON-LD: 1 or 0 performers with structured data -> empty, not down", async () => {
  for (const performers of [["Only Act"], []]) {
    const r = await getEventLineup({ ...SK, name: "Test Show" },
      { fetchImpl: lfetch(() => lres(200, ldPage(performers))), now: NOW });
    assert.equal(r.status, "empty");
    assert.deepEqual(r.artists, []); assert.deepEqual(r.lineupSources, []);
    assert.equal(r.lineupStatus, "headliner-only");
    assert.equal(r.lineupCount, null); assert.equal(r.degraded, false);
    assert.equal(r.fetchedAt, new Date(NOW).toISOString());
  }
});

test("lineup JSON-LD: longest-event-wins (pinned parity, spec §8.3 risk)", async () => {
  const page = `<html>${ld([
    { "@type": "MusicEvent", name: "Test Show", performer: [{ name: "Solo Act" }] },
    { "@type": "MusicEvent", name: "Related Show", performer: [{ name: "Act A" }, { name: "Act B" }, { name: "Act C" }] },
  ])}</html>`;
  const r = await getEventLineup({ ...SK, name: "Test Show" },
    { fetchImpl: lfetch(() => lres(200, page)), now: NOW });
  assert.deepEqual(r.artists, ["Act A", "Act B", "Act C"]);
});

test("lineup Dice: artist-type filter, billing order, self-match drop, listed", async () => {
  const page = diceLineupPage([
    { name: "Doors 9pm", type: "free_text" },
    { name: "Test Show", type: "artist" }, // name self-match
    { name: "Headliner A", type: "artist" },
    { name: "The Venue", type: "artist" }, // venue self-match
    { name: "Opener One", type: "artist" },
    { name: "Opener One", type: "artist" }, // dupe
  ]);
  const r = await getEventLineup(
    { url: "https://dice.fm/event/abc", source: "Dice", name: "Test Show", venue: "The Venue" },
    { fetchImpl: lfetch(() => lres(200, page)), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.lineupStatus, "listed");
  assert.deepEqual(r.artists, ["Headliner A", "Opener One"]);
  assert.deepEqual(r.lineupSources, ["Dice"]); assert.equal(r.lineupCount, 2);
});

test("lineup Dice: single-name parity [name]/[Dice], zero -> []/[], overflow -> partial + null count", async () => {
  const dice = (page) => getEventLineup(
    { url: "https://www.dice.fm/event/abc", source: "Dice", name: "Test Show" },
    { fetchImpl: lfetch(() => lres(200, page)), now: NOW });
  let r = await dice(diceLineupPage([{ name: "Solo Act", type: "artist" }]));
  assert.equal(r.status, "empty"); assert.deepEqual(r.artists, ["Solo Act"]);
  assert.deepEqual(r.lineupSources, ["Dice"]); assert.equal(r.lineupStatus, "headliner-only");
  r = await dice(diceLineupPage([]));
  assert.equal(r.status, "empty"); assert.deepEqual(r.artists, []); assert.deepEqual(r.lineupSources, []);
  r = await dice(diceLineupPage([{ name: "Act A", type: "artist" }, { name: "Act B", type: "artist" }], 3));
  assert.equal(r.status, "ok"); assert.equal(r.lineupStatus, "partial");
  assert.equal(r.lineupCount, null); // more acts exist, uncounted
  const many = Array.from({ length: 130 }, (_, i) => ({ name: `Act ${i}`, type: "artist" }));
  r = await dice(diceLineupPage(many, 3));
  assert.equal(r.lineupStatus, "partial"); assert.equal(r.artists.length, 120);
  assert.equal(r.lineupCount, 130); // >120: true count wins over overflow-null
  r = await dice("<html>no next data</html>");
  assert.equal(r.status, "down"); assert.equal(r.reason, "parse"); assert.equal(r.degraded, true);
});

test("lineup redirects: same-family + relative hops succeed", async () => {
  const fetchImpl = lfetch((url) =>
    url === "https://www.songkick.com/concerts/1-test"
      ? lres(301, "", { location: "https://songkick.com/concerts/1-test" })
      : url === "https://songkick.com/concerts/1-test"
        ? lres(302, "", { location: "/concerts/1-test-final" })
        : lres(200, ldPage(["Act A", "Act B"])));
  const r = await getEventLineup(SK, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), [
    "https://www.songkick.com/concerts/1-test",
    "https://songkick.com/concerts/1-test",
    "https://songkick.com/concerts/1-test-final",
  ]);
});

test("lineup redirects: cross-family/off-allowlist/http/loop/4th hop -> down/redirect_blocked, target never fetched", async () => {
  const blocked = [
    "https://www.jambase.com/show/1", // cross-family, though allowlisted
    "https://evil.example/x",
    "http://www.songkick.com/concerts/1-test", // https -> http
    "https://user@www.songkick.com/concerts/1-test",
    "https://www.songkick.com:8443/concerts/1-test",
    "https://www.songkick.com/concerts/1-test", // loop to start
  ];
  for (const location of blocked) {
    const fetchImpl = lfetch(() => lres(302, "", { location }));
    const r = await getEventLineup(SK, { fetchImpl, now: NOW });
    assert.equal(r.status, "down", location);
    assert.equal(r.reason, "redirect_blocked", location);
    assert.equal(r.degraded, true, location);
    assert.equal(fetchImpl.calls.length, 1, `blocked target fetched: ${location}`);
  }
  // 3 hops followed, 4th redirect blocked without fetching its target.
  let n = 0;
  const fetchImpl = lfetch(() => lres(302, "", { location: `/concerts/hop-${++n}` }));
  const r = await getEventLineup(SK, { fetchImpl, now: NOW });
  assert.equal(r.reason, "redirect_blocked");
  assert.equal(fetchImpl.calls.length, 4); // start + 3 hops; hop-4 target never fetched
});

test("lineup honesty: HTTP failures -> down + coarse reason + degraded, never empty", async () => {
  const cases = [[403, "http_403"], [429, "http_429"], [500, "http_5xx"], [503, "http_5xx"], [404, "http_other"], [304, "http_other"]];
  for (const [status, reason] of cases) {
    _resetStateForTest(); // 403/429 now trip the Songkick breaker
    const r = await getEventLineup(SK, { fetchImpl: lfetch(() => lres(status, "nope")), now: NOW });
    assert.equal(r.status, "down", String(status));
    assert.equal(r.reason, reason, String(status));
    assert.equal(r.degraded, true);
    assert.deepEqual(r.artists, []); assert.equal(r.lineupCount, null);
    assert.equal(r.fetchedAt, new Date(NOW).toISOString());
  }
});

test("lineup breaker: TM/Dice/Songkick/JamBase 403 opens family breaker (apex<->www)", async () => {
  // Ticketmaster apex 403 -> www request is circuit_open, zero fetch.
  let fetchImpl = lfetch(() => lres(403, "blocked"));
  let r = await getEventLineup(
    { url: "https://ticketmaster.com/event/1", source: "Ticketmaster" }, { fetchImpl, now: NOW });
  assert.equal(r.reason, "http_403");
  fetchImpl = lfetch(() => lres(200, ldPage(["Act A", "Act B"])));
  r = await getEventLineup(
    { url: "https://www.ticketmaster.com/event/1", source: "Ticketmaster" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "circuit_open");
  assert.equal(fetchImpl.calls.length, 0);
  _resetStateForTest();
  // Dice www 429 -> dice.fm circuit_open.
  r = await getEventLineup({ url: "https://www.dice.fm/event/1", source: "Dice" },
    { fetchImpl: lfetch(() => lres(429, "slow down")), now: NOW });
  assert.equal(r.reason, "http_429");
  fetchImpl = lfetch(() => lres(200, diceLineupPage([])));
  r = await getEventLineup({ url: "https://dice.fm/event/1", source: "Dice" }, { fetchImpl, now: NOW });
  assert.equal(r.reason, "circuit_open"); assert.equal(fetchImpl.calls.length, 0);
  _resetStateForTest();
  // Songkick www 403 -> apex request is circuit_open, zero fetch
  // (zz-breaker-hosts-fix.md: SK/JB lineup now shares the lane
  // breaker; the old re-probe pin predated their lane membership).
  r = await getEventLineup(SK, { fetchImpl: lfetch(() => lres(403, "blocked")), now: NOW });
  assert.equal(r.reason, "http_403");
  fetchImpl = lfetch(() => lres(200, ldPage(["Act A", "Act B"])));
  r = await getEventLineup(
    { url: "https://songkick.com/concerts/1-test", source: "Songkick" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "circuit_open");
  assert.equal(fetchImpl.calls.length, 0);
  _resetStateForTest();
  // JamBase apex 429 -> www request is circuit_open, zero fetch.
  r = await getEventLineup({ url: "https://jambase.com/show/1", source: "JamBase" },
    { fetchImpl: lfetch(() => lres(429, "slow down")), now: NOW });
  assert.equal(r.reason, "http_429");
  fetchImpl = lfetch(() => lres(200, ldPage(["Act A", "Act B"])));
  r = await getEventLineup(
    { url: "https://www.jambase.com/show/1", source: "JamBase" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "circuit_open");
  assert.equal(fetchImpl.calls.length, 0);
});

test("lineup honesty: challenge / no structured data / non-HTML -> down, never empty", async () => {
  const cases = [
    ["<html>Client Challenge — are you a robot?</html>", "challenge"],
    ["<html><body>plain page, no ld+json</body></html>", "parse"],
  ];
  for (const [page, reason] of cases) {
    const r = await getEventLineup(SK, { fetchImpl: lfetch(() => lres(200, page)), now: NOW });
    assert.equal(r.status, "down"); assert.equal(r.reason, reason); assert.equal(r.degraded, true);
  }
  for (const ct of ["application/json", "text/plain", null]) {
    const headers = ct ? { "content-type": ct } : {};
    const res = lres(200, ldPage(["Act A", "Act B"]), headers);
    if (!ct) res.headers = { get: () => null }; // missing content-type
    const r = await getEventLineup(SK, { fetchImpl: lfetch(() => res), now: NOW });
    assert.equal(r.status, "down", String(ct)); assert.equal(r.reason, "parse", String(ct));
  }
  // XHTML with parameters is a page.
  const r = await getEventLineup(SK, {
    fetchImpl: lfetch(() => lres(200, ldPage(["Act A", "Act B"]),
      { "content-type": "application/xhtml+xml; charset=utf-8" })), now: NOW });
  assert.equal(r.status, "ok");
});

test("lineup truncation: >=2 extracted -> partial; <2 -> down/truncated, never empty", async () => {
  const streamRes = (html) => {
    const chunks = [new TextEncoder().encode(html), new TextEncoder().encode("x".repeat(2_600_000))];
    let i = 0;
    return { status: 200, ok: true,
      headers: { get: (n) => n.toLowerCase() === "content-type" ? "text/html" : null },
      body: { getReader: () => ({
        read: async () => i < chunks.length ? { done: false, value: chunks[i++] } : { done: true },
        cancel: async () => {},
      }) },
      text: async () => html };
  };
  let r = await getEventLineup(SK,
    { fetchImpl: lfetch(() => streamRes(ldPage(["Act A", "Act B"]))), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.lineupStatus, "partial");
  assert.deepEqual(r.artists, ["Act A", "Act B"]); assert.equal(r.lineupCount, 2);
  r = await getEventLineup(SK,
    { fetchImpl: lfetch(() => streamRes(ldPage(["Only Act"]))), now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "truncated"); assert.equal(r.degraded, true);
});

test("lineup timeout: TimeoutError -> timeout; connect failure -> down; deadline across hops, no extra fetch", async () => {
  const timeoutErr = new Error("timed out"); timeoutErr.name = "TimeoutError";
  let r = await getEventLineup(SK, { fetchImpl: lfetch(() => { throw timeoutErr; }), now: NOW });
  assert.equal(r.status, "timeout"); assert.equal(r.reason, "upstream_timeout"); assert.equal(r.degraded, true);
  r = await getEventLineup(SK, { fetchImpl: lfetch(() => { throw new Error("ECONNRESET"); }), now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "http_other");
  // Fake clock: first hop burns the whole 8s budget, redirect target
  // must not be fetched.
  let clock = NOW;
  const fetchImpl = lfetch(() => { clock += 8000; return lres(302, "", { location: "/concerts/2" }); });
  r = await getEventLineup(SK, { fetchImpl, now: () => clock });
  assert.equal(r.status, "timeout"); assert.equal(r.reason, "upstream_timeout");
  assert.equal(fetchImpl.calls.length, 1);
});

test("lineup per-hop timeout is min(6s, remaining budget)", async () => {
  const seen = [];
  const orig = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => { seen.push(ms); return orig(ms); };
  try {
    let clock = NOW;
    const fetchImpl = lfetch((url) => {
      if (url.endsWith("1-test")) { clock += 5000; return lres(302, "", { location: "/concerts/2" }); }
      return lres(200, ldPage(["Act A", "Act B"]));
    });
    const r = await getEventLineup(SK, { fetchImpl, now: () => clock });
    assert.equal(r.status, "ok");
    assert.deepEqual(seen, [6000, 3000]); // 8s budget: hop1 capped 6s, hop2 remaining 3s
  } finally { AbortSignal.timeout = orig; }
});

// Route-level: stub global fetch (the handler injects nothing).
async function withGlobalFetch(handler, fn) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push(String(url)); return handler(String(url), init); };
  try { return await fn(calls); } finally { globalThis.fetch = orig; }
}
const lineupReq = (qs) => ({ request: new Request(`https://encore.example/api/lineup?${qs}`) });
const okQs = `url=${encodeURIComponent(SK.url)}&source=Songkick&name=Test+Show`;

test("lineup route validation: 400s with issues, zero upstream fetch", async () => {
  const bad = [
    "source=Songkick", // missing url
    `url=${encodeURIComponent(SK.url)}`, // missing source
    "url=not-a-url&source=Songkick",
    "url=%2F%2Fwww.songkick.com%2Fx&source=Songkick", // protocol-relative
    "url=%2Frelative%2Fpath&source=Songkick",
    `url=${encodeURIComponent("https://www.songkick.com/" + "a".repeat(500))}&source=Songkick`, // >500
    `url=${encodeURIComponent(SK.url)}&source=songkick`, // lowercase enum
    `url=${encodeURIComponent(SK.url)}&source=Foo`,
    `${okQs}&festival=0`, `${okQs}&festival=yes`, `${okQs}&festival=`, `${okQs}&festival=11`,
    `url=${encodeURIComponent(SK.url)}&source=Songkick&name=${"a".repeat(201)}`,
    `${okQs}&venue=${"a".repeat(201)}`,
    `${okQs}&pad=${"a".repeat(2100)}`, // query >2048
  ];
  await withGlobalFetch(() => lres(200, ldPage(["Act A", "Act B"])), async (calls) => {
    for (const qs of bad) {
      const res = await lineupRoute(lineupReq(qs));
      assert.equal(res.status, 400, qs.slice(0, 80));
      assert.equal(res.headers.get("cache-control"), "no-store", qs.slice(0, 80));
      const body = await res.json();
      assert.equal(body.error.code, "validation", qs.slice(0, 80));
    }
    assert.equal(calls.length, 0, "validation failure fetched upstream");
  });
});

test("lineup route: cache tiers, 502/no-store down, security headers, duplicates first-wins", async () => {
  const tiers = [
    [() => lres(200, ldPage(["Act A", "Act B"])), 200,
      "public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600", "listed"],
    [() => lres(200, ldPage(Array.from({ length: 121 }, (_, i) => `Act ${i}`))), 200,
      "public, max-age=900, s-maxage=21600, stale-while-revalidate=3600", "partial"],
    [() => lres(200, ldPage(["Only Act"])), 200,
      "public, max-age=900, s-maxage=21600, stale-while-revalidate=3600", "headliner-only"],
    [() => lres(403, "blocked"), 502, "no-store", "headliner-only"],
  ];
  for (const [handler, status, cache, lineupStatus] of tiers) {
    await withGlobalFetch(handler, async () => {
      const res = await lineupRoute(lineupReq(okQs));
      assert.equal(res.status, status);
      assert.equal(res.headers.get("cache-control"), cache);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.match(res.headers.get("content-security-policy"), /default-src 'none'/);
      const body = await res.json();
      assert.equal(body.lineupStatus, lineupStatus);
      if (status === 502) { assert.equal(body.status, "down"); assert.equal(body.degraded, true); }
    });
  }
  // Unsupported: 200 + its tier, zero fetch.
  await withGlobalFetch(() => lres(200, ""), async (calls) => {
    const res = await lineupRoute(lineupReq(
      `url=${encodeURIComponent("https://evil.example/x")}&source=Songkick`));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "public, max-age=3600, s-maxage=21600");
    assert.equal((await res.json()).status, "unsupported");
    assert.equal(calls.length, 0);
  });
  _resetStateForTest(); // 403 tier above tripped the Songkick breaker
  // Duplicate url: first wins for validation and fetch; unknown param ignored.
  await withGlobalFetch(() => lres(200, ldPage(["Act A", "Act B"])), async (calls) => {
    const res = await lineupRoute(lineupReq(
      `${okQs}&url=${encodeURIComponent("https://evil.example/x")}&extra=1`));
    assert.equal(res.status, 200);
    assert.deepEqual(calls, [SK.url]);
  });
  await withGlobalFetch(() => lres(200, ldPage(["Act A", "Act B"])), async (calls) => {
    const res = await lineupRoute(lineupReq(
      `url=${encodeURIComponent("https://evil.example/x")}&url=${encodeURIComponent(SK.url)}&source=Songkick`));
    assert.equal((await res.json()).status, "unsupported"); // first (evil) wins
    assert.equal(calls.length, 0);
  });
  // festival=1 reaches extraction (festival-name-as-act filter).
  const festPage = ldPage(["Winter Lights Festival", "Act A", "Act B"], { name: "Winter Lights Festival" });
  await withGlobalFetch(() => lres(200, festPage), async () => {
    const res = await lineupRoute(lineupReq(`url=${encodeURIComponent(SK.url)}&source=Songkick&name=Winter+Lights&festival=1`));
    assert.deepEqual((await res.json()).artists, ["Act A", "Act B"]);
  });
});

test("lineup host parity: Vercel adapt() matches Cloudflare handler; POST -> 405", async () => {
  const vercelCall = async (qs, method = "GET") => {
    const out = { headers: {}, statusCode: null, body: null };
    const req = { method, url: `/api/lineup?${qs}`, headers: { host: "encore.example" },
      [Symbol.asyncIterator]: async function* () {} };
    const res = { setHeader: (k, v) => { out.headers[k.toLowerCase()] = v; },
      end: (buf) => { out.body = buf ? buf.toString() : ""; } };
    Object.defineProperty(res, "statusCode", { set: (v) => { out.statusCode = v; }, get: () => out.statusCode });
    await lineupVercel(req, res);
    return out;
  };
  const scenarios = [
    [okQs, () => lres(200, ldPage(["Act A", "Act B"]))],
    [`url=${encodeURIComponent("https://evil.example/x")}&source=Songkick`, () => lres(200, "")],
    [okQs, () => lres(500, "boom")],
  ];
  for (const [qs, handler] of scenarios) {
    await withGlobalFetch(handler, async () => {
      const cf = await lineupRoute(lineupReq(qs));
      const cfBody = await cf.json();
      const vc = await vercelCall(qs);
      assert.equal(vc.statusCode, cf.status);
      assert.equal(vc.headers["cache-control"], cf.headers.get("cache-control"));
      assert.equal(vc.headers["x-content-type-options"], "nosniff");
      const vcBody = JSON.parse(vc.body);
      delete cfBody.fetchedAt; delete vcBody.fetchedAt; // generation time differs per call
      assert.deepEqual(vcBody, cfBody);
    });
  }
  const post = await vercelCall(okQs, "POST");
  assert.equal(post.statusCode, 405);
  assert.equal(post.headers["allow"], "GET");
});

// ---- endDate sanitizer (zz-enddate-sanitizer-1800.md) ----
// NOW = 2026-12-14 (Phoenix), so T=12-14, T+7=12-21, T+3=12-17,
// T+2=12-16, T-1=12-13, T-2=12-12, T-5=12-09 below.

test("parseDateTime: calendar validation + anchored suffix grammar", () => {
  const ok = [
    ["2026-12-20", { date: "2026-12-20", time: null }],
    ["2026-12-20T20:00:00", { date: "2026-12-20", time: "20:00" }],
    ["2026-12-20 20:00", { date: "2026-12-20", time: "20:00" }],
    ["2026-12-20T20:00:00.123Z", { date: "2026-12-20", time: "20:00" }],
    ["2026-12-20T20:00:00-07:00", { date: "2026-12-20", time: "20:00" }],
    ["2026-12-20T20:00-0700", { date: "2026-12-20", time: "20:00" }],
    ["2026-12-20T20:00+07", { date: "2026-12-20", time: "20:00" }],
    ["2028-02-29", { date: "2028-02-29", time: null }],
    ["2000-02-29", { date: "2000-02-29", time: null }],
    // Invalid time degrades to time:null, valid date kept.
    ["2026-12-20T99:99", { date: "2026-12-20", time: null }],
    ["2026-12-20T24:00", { date: "2026-12-20", time: null }],
    ["2026-12-20T20:00:60", { date: "2026-12-20", time: null }],
    ["2026-12-20T8:00", { date: "2026-12-20", time: null }], // single-digit hour precedent
  ];
  for (const [input, expected] of ok) assert.deepEqual(parseDateTime(input), expected, input);
  for (const input of ["2026-02-29", "1900-02-29", "2026-04-31", "2026-13-01",
    "2026-00-10", "2026-12-00", "2026-13-40", "2026-12-201", "2026-12-20garbage",
    "2026-12-20T20:00:00Zjunk", "12/31/2026", "", "  ", null, undefined, 42, {}])
    assert.equal(parseDateTime(input), null, JSON.stringify(input));
});

test("sanitizedEndDate: only a strictly-greater parsed end survives", () => {
  assert.equal(sanitizedEndDate("2026-12-20", { date: "2026-12-21" }), "2026-12-21");
  assert.equal(sanitizedEndDate("2026-12-20", { date: "2026-12-20" }), null);
  assert.equal(sanitizedEndDate("2026-12-20", { date: "2026-12-19" }), null);
  assert.equal(sanitizedEndDate("2026-12-20", null), null);
});

// One-record lane runners; end=undefined omits the upstream end field.
const derived = (e) => e && ({
  isFestival: e.isFestival, festivalBasis: e.festivalBasis,
  festivalSignals: e.festivalSignals, vlogEligible: e.vlogEligible,
  editionYear: e.editionYear, endDate: e.endDate,
});
async function runLdLane(lane, startDate, endDate, query = {}) {
  _resetStateForTest();
  const finderLink = `<a href="https://www.jambase.com/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`;
  let fetchImpl, find;
  if (lane === "songkick") {
    fetchImpl = router([
      ["songkick.com/search", res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`)],
      ["metro-areas/23068", res(200, ld([musicEvent({ startDate, endDate })]))],
    ]);
    find = (r) => r.events.find((e) => e.artist === "Test Artist");
  } else if (lane === "ticketmaster") {
    fetchImpl = router([["ticketmaster.com", res(200, ld([musicEvent({
      name: "Test Artist", url: "https://www.ticketmaster.com/event/1", startDate, endDate })]))]]);
    find = (r) => r.events.find((e) => e.artist === "Test Artist");
  } else if (lane === "jambase-browse") {
    fetchImpl = router([
      ["concerts/finder", res(200, ld([]) + "<p>festival</p>")],
      ["jambase.com/concerts/us/", res(200, ld([musicEvent({
        name: "Test Artist", url: "https://www.jambase.com/show/1",
        performer: [{ name: "Test Artist" }], startDate, endDate })]) + finderLink)],
    ]);
    find = (r) => r.events.find((e) => e.artist === "Test Artist");
  } else { // jambase-finder
    const browse = ld([musicEvent({ name: "Club Act", url: "https://www.jambase.com/show/1",
      performer: [{ name: "Club Act" }] })]) + finderLink;
    const fest = ld([{ "@type": "Festival", name: "Winter Lights Festival",
      startDate, endDate, url: "https://www.jambase.com/festival/winter-lights-2026",
      performer: [{ name: "Undercard A" }, { name: "Headliner B" }],
      location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" },
                  geo: { latitude: 33.37, longitude: -112.31 } },
      image: "https://www.jambase.com/wp-content/uploads/f-1480x832.jpg" }]);
    fetchImpl = router([
      ["concerts/finder", res(200, fest)],
      ["jambase.com/concerts/us/", res(200, browse)],
    ]);
    find = (r) => r.events.find((e) => e.name === "Winter Lights Festival");
  }
  const source = lane.startsWith("jambase") ? "jambase" : lane;
  const r = await getSourceEvents(source, { city: "Phoenix", state: "AZ", ...query },
    { fetchImpl, now: NOW });
  return { r, event: find(r) };
}

for (const lane of ["songkick", "ticketmaster", "jambase-browse", "jambase-finder"]) {
  test(`endDate sanitizer ${lane}: backwards/equal/invalid ends nulled, guard + span intact`, async () => {
    // 1. Start T+7, end T-1: kept as single-day (was dropped in-lane).
    let { event } = await runLdLane(lane, "2026-12-21T20:00:00", "2026-12-13T23:00:00");
    assert.ok(event, `${lane} row1 kept`); assert.equal(event.endDate, null);
    assert.equal(event.date, "2026-12-21");
    // 2. Start T+7, end T+3, window starting T+7: kept and returned.
    ({ event } = await runLdLane(lane, "2026-12-21T20:00:00", "2026-12-17T23:00:00",
      { start: "2026-12-21" }));
    assert.ok(event, `${lane} row2 window`); assert.equal(event.endDate, null);
    // 3. Ongoing T-2..T+2: kept with span (regression pin).
    ({ event } = await runLdLane(lane, "2026-12-12T20:00:00", "2026-12-16T23:00:00"));
    assert.ok(event, `${lane} row3 ongoing`); assert.equal(event.endDate, "2026-12-16");
    // 4. Start T-2, end T-5: dropped, unchanged.
    ({ event } = await runLdLane(lane, "2026-12-12T20:00:00", "2026-12-09T23:00:00"));
    assert.equal(event, undefined, `${lane} row4 dropped`);
    // 5a. End === start: null, unchanged. 5b. Valid start+2 span + signal.
    ({ event } = await runLdLane(lane, "2026-12-21T20:00:00", "2026-12-21T23:00:00"));
    assert.ok(event); assert.equal(event.endDate, null);
    ({ event } = await runLdLane(lane, "2026-12-21T20:00:00", "2026-12-23T23:00:00"));
    assert.ok(event); assert.equal(event.endDate, "2026-12-23");
    assert.ok(event.festivalSignals.includes("multi-day:3"), `${lane} multi-day:3`);
    // 6. Calendar-invalid end, future start: kept, null, twin of no-end.
    const invalid = (await runLdLane(lane, "2026-12-21T20:00:00", "2026-13-40T23:00:00")).event;
    const noEnd = (await runLdLane(lane, "2026-12-21T20:00:00", undefined)).event;
    assert.ok(invalid, `${lane} row6 kept`); assert.equal(invalid.endDate, null);
    assert.deepEqual(derived(invalid), derived(noEnd), `${lane} row6 twin`);
    // 7. Calendar-invalid start: dropped.
    ({ event } = await runLdLane(lane, "2026-13-40T20:00:00", "2026-12-23T23:00:00"));
    assert.equal(event, undefined, `${lane} row7 invalid start dropped`);
    // 9. Scoring-neutrality twin: backwards end === no end, derived fields.
    const backwards = (await runLdLane(lane, "2026-12-21T20:00:00", "2026-12-13T23:00:00")).event;
    assert.deepEqual(derived(backwards), derived(noEnd), `${lane} row9 twin`);
  });
}

test("endDate sanitizer jambase-finder: calendar-invalid end now hits arena-single-night veto", async () => {
  // Pinned exception: NaN span previously suppressed the span-1 veto.
  const mk = (endDate) => {
    const browse = ld([musicEvent({ name: "Club Act", url: "https://www.jambase.com/show/1",
      performer: [{ name: "Club Act" }] })]) +
      `<a href="https://www.jambase.com/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`;
    const fest = ld([{ "@type": "Festival", name: "Winter Lights",
      startDate: "2026-12-21", endDate,
      url: "https://www.jambase.com/festival/winter-lights-2026",
      performer: [{ name: "Undercard A" }, { name: "Headliner B" }],
      location: { name: "Big Arena", address: { addressLocality: "Avondale", addressRegion: "AZ" },
                  geo: { latitude: 33.37, longitude: -112.31 } } }]);
    return router([["concerts/finder", res(200, fest)],
      ["jambase.com/concerts/us/", res(200, browse)]]);
  };
  for (const endDate of ["2026-13-40", undefined]) {
    _resetStateForTest();
    const r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" },
      { fetchImpl: mk(endDate), now: NOW });
    assert.equal(r.events.find((e) => e.name === "Winter Lights"), undefined,
      `arena span-1 veto, end=${endDate}`);
  }
  _resetStateForTest();
  const r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" },
    { fetchImpl: mk("2026-12-23"), now: NOW });
  const kept = r.events.find((e) => e.name === "Winter Lights");
  assert.ok(kept, "valid multi-day arena festival kept");
  assert.equal(kept.endDate, "2026-12-23"); assert.equal(kept.isFestival, true);
});

async function runEventbrite(rec) {
  _resetStateForTest();
  const full = { name: "EB Act", start_date: "2026-12-21", start_time: "20:00:00",
    url: "https://www.eventbrite.com/e/1",
    primary_venue: { name: "Club", latitude: 33.45, longitude: -112.07,
      address: { city: "Phoenix", region: "AZ" } }, ...rec };
  const fetchImpl = router([["eventbrite.com", res(200,
    `<script>window.__SERVER_DATA__ = ${JSON.stringify(
      { search_data: { events: { results: [full] } } })};</script>`)]]);
  const r = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" },
    { fetchImpl, now: NOW });
  return { r, event: r.events.find((e) => e.name === "EB Act") };
}

test("endDate sanitizer eventbrite: raw strings parsed, start-only guard preserved", async () => {
  // Backwards end, future start: kept, null (was stored backwards).
  let { event } = await runEventbrite({ end_date: "2026-12-13" });
  assert.ok(event); assert.equal(event.endDate, null); assert.equal(event.date, "2026-12-21");
  // Malformed end -> null; datetime-shaped end -> date part stored.
  ({ event } = await runEventbrite({ end_date: "12/31/2026" }));
  assert.ok(event); assert.equal(event.endDate, null);
  ({ event } = await runEventbrite({ end_date: "2026-12-23T23:00:00" }));
  assert.ok(event); assert.equal(event.endDate, "2026-12-23");
  // Equal end -> null; calendar-invalid end -> null, kept.
  ({ event } = await runEventbrite({ end_date: "2026-12-21" }));
  assert.ok(event); assert.equal(event.endDate, null);
  ({ event } = await runEventbrite({ end_date: "2026-13-40" }));
  assert.ok(event); assert.equal(event.endDate, null);
  // Ongoing past-start still dropped (policy unchanged); invalid start dropped.
  ({ event } = await runEventbrite({ start_date: "2026-12-12", end_date: "2026-12-16" }));
  assert.equal(event, undefined, "eventbrite ongoing drop preserved");
  ({ event } = await runEventbrite({ start_date: "2026-13-40", end_date: "2026-12-23" }));
  assert.equal(event, undefined, "eventbrite invalid start dropped");
  // Datetime-shaped start normalizes to its date; time still start_time only.
  ({ event } = await runEventbrite({ start_date: "2026-12-21T19:00:00", end_date: "2026-12-22" }));
  assert.ok(event); assert.equal(event.date, "2026-12-21"); assert.equal(event.time, "20:00");
  assert.equal(event.endDate, "2026-12-22");
  // Out-of-range start_time degrades to null instead of storing raw.
  ({ event } = await runEventbrite({ start_time: "99:99:00" }));
  assert.ok(event); assert.equal(event.time, null);
});

test("endDate sanitizer dice control: multi-day gate + start-only guard unchanged", async () => {
  const run = async (dates) => {
    _resetStateForTest();
    const ev = { id: "111111111111111111111111", name: "DJ Night", status: "on-sale", dates,
      venues: [{ name: "Club", address: "1 Main St, Tempe, AZ 85281",
                 city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }],
      price: { currency: "USD", amount: 2500, amount_from: 2000 },
      images: { square: "https://dice-media.imgix.net/d.jpg" } };
    const fetchImpl = router([
      ["dice.fm/browse/austin", res(200, diceBoot([diceCity]))],
      ["/music/gig", res(200, dicePage([ev]))],
      ["/music/dj", res(200, dicePage([]))],
    ]);
    const r = await getSourceEvents("dice",
      { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 }, { fetchImpl, now: NOW });
    return r.events[0];
  };
  let e = await run({ event_start_date: "2026-12-21T21:00:00",
    event_end_date: "2026-12-23T23:00:00", is_multi_days_event: true });
  assert.equal(e.endDate, "2026-12-23");
  e = await run({ event_start_date: "2026-12-21T21:00:00",
    event_end_date: "2026-12-23T23:00:00", is_multi_days_event: false });
  assert.equal(e.endDate, null, "no multi-day flag, no span");
  e = await run({ event_start_date: "2026-12-21T21:00:00",
    event_end_date: "2026-12-13T23:00:00", is_multi_days_event: true });
  assert.ok(e); assert.equal(e.endDate, null, "backwards end nulled, kept");
  e = await run({ event_start_date: "2026-12-12T21:00:00",
    event_end_date: "2026-12-16T23:00:00", is_multi_days_event: true });
  assert.equal(e, undefined, "dice ongoing past-start drop preserved");
  e = await run({ event_start_date: "2026-13-40T21:00:00" });
  assert.equal(e, undefined, "dice invalid start dropped");
});

test("endDate sanitizer stubhub control: endDate always null", async () => {
  const grid = { eventGrids: { 0: { items: [
    { name: "Indie Act", url: "https://www.stubhub.com/e/2", venueCity: "Phoenix",
      venueStateProvince: "AZ", venueName: "Club",
      eventMetadata: { common: { eventStartDateTime: Date.parse("2026-12-21T03:00:00Z") } } },
  ] } } };
  const fetchImpl = router([["stubhub.com",
    res(200, `<script id="index-data">${JSON.stringify(grid)}</script>`)]]);
  const r = await getSourceEvents("stubhub", { city: "Phoenix", state: "AZ" },
    { fetchImpl, now: NOW });
  assert.equal(r.count, 1); assert.equal(r.events[0].endDate, null);
});

// ---- Provenance tags Phase 1 (zz-provenance-tags-1800.md), as
// superseded in-tree by maps slice 2 (zz-maps-fix-1805.md S5): labels
// are nullable and never backfilled from the search, LA neighborhoods
// are not flattened, Dice centroid lives in centroidLat/Lng. Tags:
// asserted/normalized/null (defaulted no longer minted by lanes;
// saved/merge still accept it for legacy records). ----
test("provenance helpers: city asserted/normalized/null pins", () => {
  assert.deepEqual(cityWithSource("Tempe"), { city: "Tempe", citySource: "asserted" });
  // Title-casing alone is presentation: asserted.
  assert.deepEqual(cityWithSource("TEMPE"), { city: "Tempe", citySource: "asserted" });
  // "(XX)" suffix strip changes the claim: normalized.
  assert.deepEqual(cityWithSource("Tempe (AZ)"), { city: "Tempe", citySource: "normalized" });
  // No LA flattening: true locality kept.
  assert.deepEqual(cityWithSource("Hollywood"), { city: "Hollywood", citySource: "asserted" });
  assert.deepEqual(cityWithSource(null), { city: null, citySource: null });
});

test("provenance helpers: state asserted/invalid/null pins", () => {
  assert.deepEqual(stateWithSource("Arizona"), { state: "AZ", stateSource: "asserted" });
  assert.deepEqual(stateWithSource("az"), { state: "AZ", stateSource: "asserted" });
  // Junk/missing region nulls, never the searched state.
  assert.deepEqual(stateWithSource("ZZ"), { state: null, stateSource: null });
  assert.deepEqual(stateWithSource(null), { state: null, stateSource: null });
  assert.deepEqual(stateWithSource("garbage"), { state: null, stateSource: null });
});

test("provenance songkick: missing labels stay null + venue geo; coord-less geoSource null", async () => {
  const noAddr = musicEvent({ location: { name: "The Venue", address: {},
    geo: { latitude: 33.45, longitude: -112.07 } } });
  const noGeo = musicEvent({ name: "Second Act @ The Venue",
    performer: [{ name: "Second Act" }],
    location: { name: "Other Venue",
      address: { addressLocality: "Tempe (AZ)", addressRegion: "Arizona" } } });
  const r = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl: skGeoRouter([noAddr, noGeo]), now: NOW });
  assert.equal(r.count, 2);
  const [a, b] = r.events;
  assert.deepEqual([a.city, a.state, a.citySource, a.stateSource, a.geoSource],
    [null, null, null, null, "venue"]);
  assert.deepEqual([b.city, b.state, b.citySource, b.stateSource, b.geoSource, b.lat],
    ["Tempe", "AZ", "normalized", "asserted", null, null]);
});

test("provenance stubhub: nullable labels, geoSource always null", async () => {
  const item = (over) => ({ name: "Indie Act", url: "https://www.stubhub.com/e/2",
    venueName: "Club",
    eventMetadata: { common: { eventStartDateTime: Date.parse("2026-12-21T03:00:00Z") } },
    ...over });
  const run = async (rec) => {
    _resetStateForTest();
    const fetchImpl = router([["stubhub.com", res(200,
      `<script id="index-data">${JSON.stringify({ eventGrids: { 0: { items: [rec] } } })}</script>`)]]);
    return getSourceEvents("stubhub", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  };
  let r = await run(item({ venueStateProvince: "AZ" }));
  assert.deepEqual([r.events[0].city, r.events[0].citySource, r.events[0].stateSource, r.events[0].geoSource],
    [null, null, "asserted", null]);
  r = await run(item({ venueCity: "Phoenix" }));
  assert.deepEqual([r.events[0].citySource, r.events[0].state, r.events[0].stateSource],
    ["asserted", null, null]);
  r = await run(item({ venueCity: "Phoenix (AZ)", venueStateProvince: "AZ" }));
  assert.equal(r.events[0].city, "Phoenix");
  assert.equal(r.events[0].citySource, "normalized");
  assert.match(r.events[0].id, /\|phoenix\|AZ$/);
});

test("provenance dice: centroid fields only; missing v.city stays null", async () => {
  const base = { id: "111111111111111111111111", name: "DJ Night", status: "on-sale",
    dates: { event_start_date: "2026-12-20T21:00:00" },
    price: { currency: "USD", amount: 2500 },
    images: { square: "https://dice-media.imgix.net/d.jpg" } };
  const run = async (venues, query = { lat: 33.45, lng: -112.07 }) => {
    _resetStateForTest();
    const fetchImpl = router([
      ["nominatim", { status: 200, ok: true, body: null, text: async () => "",
        json: async () => [{ lat: "33.4484", lon: "-112.0740",
          address: { city: "Phoenix", state: "Arizona" } }] }],
      ["dice.fm/browse/austin", res(200, diceBoot([diceCity]))],
      ["/music/gig", res(200, dicePage([{ ...base, venues }]))],
      ["/music/dj", res(200, dicePage([]))],
    ]);
    return getSourceEvents("dice", { city: "Phoenix", state: "AZ", ...query },
      { fetchImpl, now: NOW });
  };
  let r = await run([{ name: "Club", address: "1 Main St, Tempe, AZ 85281",
    city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }]);
  assert.deepEqual([r.events[0].city, r.events[0].citySource, r.events[0].stateSource,
    r.events[0].lat, r.events[0].centroidLat, r.events[0].centroidLng],
    ["Tempe", "asserted", "asserted", null, 33.42, -111.94]);
  r = await run([{ name: "Club", address: "1 Main St, Tempe, AZ 85281" }], {});
  assert.deepEqual([r.events[0].city, r.events[0].citySource, r.events[0].centroidLat],
    [null, null, null]); // browse/search city never substitutes
  // Junk two-letter capture nulls through stateAbbr.
  r = await run([{ name: "Club", address: "1 Main St, Tempe, ZZ 85281",
    city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }]);
  assert.deepEqual([r.events[0].state, r.events[0].stateSource], [null, null]);
});

test("provenance eventbrite: venue geo + asserted; missing address stays null", async () => {
  const eb = (venue) => router([["eventbrite.com", res(200,
    `<script>window.__SERVER_DATA__ = ${JSON.stringify({ search_data: { events: { results: [{
      name: "EB Act", start_date: "2026-12-20", start_time: "20:00:00",
      url: "https://www.eventbrite.com/e/1", primary_venue: venue,
    }] } } })};</script>`)]]);
  let r = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" },
    { fetchImpl: eb({ name: "Club", latitude: 33.45, longitude: -112.07,
      address: { city: "Tempe", region: "AZ" } }), now: NOW });
  assert.deepEqual([r.events[0].city, r.events[0].citySource, r.events[0].stateSource, r.events[0].geoSource],
    ["Tempe", "asserted", "asserted", "venue"]);
  _resetStateForTest();
  r = await getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" },
    { fetchImpl: eb({ name: "Club", address: {} }), now: NOW });
  assert.deepEqual([r.events[0].city, r.events[0].citySource, r.events[0].state, r.events[0].stateSource, r.events[0].geoSource],
    [null, null, null, null, null]);
});

test("provenance backfillGeoPair: venue pair + tag donate; centroid donates as centroid", () => {
  const retained = { lat: null, lng: null, geoSource: null, centroidLat: null, centroidLng: null };
  backfillGeoPair(retained, { lat: 1, lng: 2, geoSource: "venue" });
  assert.deepEqual([retained.lat, retained.lng, retained.geoSource], [1, 2, "venue"]);
  // Legacy city-centroid-tagged lat/lng donates as centroid, never venue.
  const r2 = { lat: null, lng: null, geoSource: null, centroidLat: null, centroidLng: null };
  backfillGeoPair(r2, { lat: 1, lng: 2, geoSource: "city-centroid" });
  assert.deepEqual([r2.lat, r2.geoSource, r2.centroidLat, r2.centroidLng],
    [null, null, 1, 2]);
  // Retained complete pair keeps its own tag; donor never upgrades it.
  const kept = { lat: 1, lng: 2, geoSource: null };
  backfillGeoPair(kept, { lat: 3, lng: 4, geoSource: "venue" });
  assert.deepEqual([kept.lat, kept.geoSource], [1, null]);
});

// ---- Songkick alias/state regression fixtures (zz-alias-fixtures-2210,
// freezing zz-songkick-alias-state-1725) ----
// Anchors are the documented Songkick search labels; the Cambridge CA
// anchor is a synthetic trap label (prefix-matches, contains bare "CA"
// inside CAMBRIDGE, never the ", CA," token). Metro identity is asserted
// by the metro-areas URL actually fetched (Portland ME/OR share the
// us-portland slug text; only the numeric id discriminates), alias cases
// additionally assert no search request fires.
const skAliasAnchor = (slug, label) => `<a href="/metro-areas/${slug}">${label}</a>`;
const skAliasLane = (anchorsHtml, slugs) => router([
  ["songkick.com/search", res(200, anchorsHtml)],
  ...slugs.map((slug) => [`metro-areas/${slug}`,
    res(200, ld([musicEvent({ image: null })]))]),
]);
const skAliasRun = (city, state, fetchImpl) =>
  getSourceEvents("songkick", { city, state }, { fetchImpl, now: NOW });
const skAliasMetroCalls = (fetchImpl) =>
  fetchImpl.calls.filter((u) => u.includes("/metro-areas/"));
const skAliasSearchCalls = (fetchImpl) =>
  fetchImpl.calls.filter((u) => u.includes("/search"));

test("songkick alias fixtures: Portland ME/OR resolve by state token, either anchor order", async () => {
  const me = skAliasAnchor("24590-us-portland", "Portland, ME, US");
  const or = skAliasAnchor("12283-us-portland", "Portland, OR, US");
  // Wrong-state anchor listed first in both runs: first-match alone
  // would pick it; the ", ME," / ", OR," token must skip it.
  let fetchImpl = skAliasLane(or + me, ["24590-us-portland", "12283-us-portland"]);
  let r = await skAliasRun("Portland", "ME", fetchImpl);
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.ok(skAliasMetroCalls(fetchImpl).every((u) => u.includes("24590-us-portland")));
  assert.ok(skAliasSearchCalls(fetchImpl).length > 0, "Portland has no alias; search path");
  fetchImpl = skAliasLane(me + or, ["24590-us-portland", "12283-us-portland"]);
  r = await skAliasRun("Portland", "OR", fetchImpl);
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.ok(skAliasMetroCalls(fetchImpl).every((u) => u.includes("12283-us-portland")));
});

test("songkick alias fixtures: Cambridge MA / Miami Beach FL / Bellevue WA alias, no search", async () => {
  for (const [city, state, slug] of [
    ["Cambridge", "MA", "18842-us-boston-cambridge"],
    ["Miami Beach", "FL", "9776-us-miami"],
    ["Bellevue", "WA", "2846-us-seattle"],
    ["Dallas", "TX", "35129-us-dallas-fort-worth"], // positive control
  ]) {
    const fetchImpl = skAliasLane("", [slug]);
    const r = await skAliasRun(city, state, fetchImpl);
    assert.equal(r.status, "ok", `${city}, ${state}`);
    assert.ok(skAliasMetroCalls(fetchImpl).every((u) => u.includes(slug)), slug);
    assert.deepEqual(skAliasSearchCalls(fetchImpl), [], `${city} alias must skip search`);
  }
});

test("songkick alias fixtures: Dallas OR/GA trap fails closed, never Texas", async () => {
  // "OR" is a substring of FORT; only the ", OR," token guard (plus the
  // state-keyed alias and no state-less fallback) keeps Texas out.
  const anchors = skAliasAnchor("35129-us-dallas-fort-worth", "Dallas - Fort Worth, TX, US");
  for (const state of ["OR", "GA"]) {
    const fetchImpl = skAliasLane(anchors, ["35129-us-dallas-fort-worth"]);
    const r = await skAliasRun("Dallas", state, fetchImpl);
    assert.equal(r.status, "empty", `Dallas, ${state}`);
    assert.equal(r.reason, "no_metro");
    assert.deepEqual(skAliasMetroCalls(fetchImpl), [], "Texas metro must not be fetched");
  }
});

test("songkick alias fixtures: wrong-state siblings never take the alias metro", async () => {
  const cases = [
    // Documented Boston/Cambridge label does not prefix-match Cambridge.
    ["Cambridge", "MN", skAliasAnchor("18842-us-boston-cambridge", "Boston / Cambridge, MA, US")],
    // Synthetic trap: prefix-matches and contains bare CA (CAMBRIDGE).
    ["Cambridge", "CA", skAliasAnchor("18842-us-boston-cambridge", "Cambridge, MA, US")],
    ["Bellevue", "NE",
      skAliasAnchor("2846-us-seattle", "Seattle, WA, US") +
      skAliasAnchor("9999-au-perth", "Perth, WA, AU")],
  ];
  for (const [city, state, anchors] of cases) {
    const fetchImpl = skAliasLane(anchors,
      ["18842-us-boston-cambridge", "2846-us-seattle", "9999-au-perth"]);
    const r = await skAliasRun(city, state, fetchImpl);
    assert.equal(r.status, "empty", `${city}, ${state}`);
    assert.equal(r.reason, "no_metro");
    assert.deepEqual(skAliasMetroCalls(fetchImpl), []);
  }
});

test("songkick alias fixtures: suburb remap re-applies alias (Berkeley/Mountain View/Bloomington)", async () => {
  // Region-label anchors included. G1: the searched suburb is searched
  // first (own-metro check); the region label prefix-fails own/hint, so
  // the parent alias resolves as fallback. Exactly one searched-city
  // search fires; the parent city is never searched.
  const regionAnchors =
    skAliasAnchor("26330-us-sf-bay-area", "SF Bay Area, CA, US") +
    skAliasAnchor("35130-us-twin-cities", "Twin Cities, MN, US") +
    skAliasAnchor("18842-us-boston-cambridge", "Boston / Cambridge, MA, US");
  for (const [city, state, slug] of [
    ["Berkeley", "CA", "26330-us-sf-bay-area"],
    ["Mountain View", "CA", "26330-us-sf-bay-area"],
    ["Bloomington", "MN", "35130-us-twin-cities"],
    ["Somerville", "MA", "18842-us-boston-cambridge"], // same class, via Boston
  ]) {
    const fetchImpl = skAliasLane(regionAnchors, [slug]);
    const r = await skAliasRun(city, state, fetchImpl);
    assert.equal(r.status, "ok", `${city}, ${state}`);
    assert.ok(skAliasMetroCalls(fetchImpl).every((u) => u.includes(slug)), slug);
    const searches = skAliasSearchCalls(fetchImpl);
    assert.equal(searches.length, 1, `${city} one searched-city search`);
    assert.ok(searches[0].includes(
      `query=${encodeURIComponent(`${city}, ${state}`)}`), searches[0]);
  }
  // Wrong-state namesakes are not suburbs of those metros: fail closed.
  for (const [city, state] of [["Bloomington", "IN"], ["Berkeley", "MO"]]) {
    const fetchImpl = skAliasLane(regionAnchors,
      ["26330-us-sf-bay-area", "35130-us-twin-cities"]);
    const r = await skAliasRun(city, state, fetchImpl);
    assert.equal(r.status, "empty", `${city}, ${state}`);
    assert.equal(r.reason, "no_metro");
    assert.deepEqual(skAliasMetroCalls(fetchImpl), []);
  }
});

// ---- Source-security F1/F2/F3 (zz-source-security-prelaunch-1633.md §4) ----
// Manual same-host redirects, exact-host event/image allowlists, Dice
// hex-24 event ids. Mock fetch only; a rejected redirect target must
// never be requested (calls.length pins that).
const redir = (location, status = 302) => ({
  status, ok: false, body: null, text: async () => "",
  headers: new Headers(location == null ? {} : { location }),
});
const ebPage = (results) =>
  `<script>window.__SERVER_DATA__ = ${JSON.stringify(
    { search_data: { events: { results } } })};</script>`;

test("F1: same-host relative redirect followed manually, then 200", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([String(url), init]);
    return calls.length === 1
      ? redir("/d/az--phoenix/music--events/?page=1", 301)
      : res(200, ebPage([]));
  };
  const r = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "empty");
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([, init]) => init.redirect === "manual"));
  assert.equal(calls[1][0],
    "https://www.eventbrite.com/d/az--phoenix/music--events/?page=1");
});

test("F1: off-host / downgrade / userinfo / port / www-apex never fetched", async () => {
  for (const loc of [
    "https://169.254.169.254/latest/meta-data/",
    "https://evil.example/x",
    "//evil.example/x",
    "http://www.eventbrite.com/d/az--phoenix/music--events/",
    "https://eventbrite.com/d/az--phoenix/music--events/", // apex != www
    "https://www.eventbrite.com@evil.example/x",
    "https://user:pass@www.eventbrite.com/x",
    "https://www.eventbrite.com:8443/x",
    "javascript:alert(1)",
    "https://www.eventbrite.com\\@evil.example/",
    "/d/az--phoenix/music--events/ x",
    null, // 302 with no Location
  ]) {
    _resetStateForTest();
    const calls = [];
    const fetchImpl = async (url) => { calls.push(String(url)); return redir(loc); };
    const r = await getSourceEvents("eventbrite",
      { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
    assert.equal(r.status, "down", String(loc));
    assert.equal(r.reason, "redirect", String(loc));
    assert.equal(calls.length, 1, String(loc)); // target never requested
  }
});

test("F1: loop dies on revisit; 4th redirect exceeds hop cap", async () => {
  const loopCalls = [];
  const loop = async (url) => {
    loopCalls.push(String(url));
    return redir(loopCalls.length === 1
      ? "/d/az--phoenix/music--events/?p=2"
      : "https://www.eventbrite.com/d/az--phoenix/music--events/");
  };
  const r1 = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl: loop, now: NOW });
  assert.equal(r1.reason, "redirect"); assert.equal(loopCalls.length, 2);

  let n = 0;
  const chain = async () => redir(`/d/az--phoenix/music--events/?p=${++n}`);
  const r2 = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl: chain, now: NOW });
  assert.equal(r2.reason, "redirect"); assert.equal(n, 4); // 1 + 3 follows
});

test("F1: redirect into 403 still trips the breaker (StubHub)", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return calls.length === 1 ? redir("/search?q=concerts+Phoenix+AZ&p=2")
                              : res(403, "blocked");
  };
  const q = { city: "Phoenix", state: "AZ" };
  const r1 = await getSourceEvents("stubhub", q, { fetchImpl, now: NOW });
  assert.equal(r1.status, "down"); assert.equal(r1.reason, "http_403");
  const r2 = await getSourceEvents("stubhub", q, { fetchImpl, now: NOW });
  assert.equal(r2.reason, "circuit_open");
  assert.equal(calls.length, 2); // second call never fetched
});

test("F1: Nominatim off-host redirect degrades to no place; same-host followed", async () => {
  const evil = async () => redir("https://evil.example/search");
  const r = await geocode("Phoenix, AZ", { fetchImpl: evil });
  assert.equal(r.place, null); assert.deepEqual(r.candidates, []);
  const rr = await reverseGeocode(33.45, -112.07, { fetchImpl: evil });
  assert.equal(rr.place, null);
  let calls = 0;
  const okFetch = async (url, init) => {
    calls++;
    assert.equal(init.redirect, "manual");
    return calls === 1 ? redir("/search?q=Phoenix%2C+AZ&format=jsonv2")
      : { status: 200, ok: true, body: null, text: async () => "",
          json: async () => [{ lat: "33.4484", lon: "-112.0740",
            address: { city: "Phoenix", state: "Arizona" } }] };
  };
  const ok = await geocode("Phoenix, AZ", { fetchImpl: okFetch });
  assert.equal(ok.place?.city, "Phoenix"); assert.equal(calls, 2);
});

test("F1: image verify redirect off-host never fetched; same-host default-artist nulled", async () => {
  const url = skUrl(222222);
  const calls = [];
  assert.equal(await acceptEventImage(url, async (u) => {
    calls.push(String(u)); return redir("https://evil.example/x.jpg");
  }), null);
  assert.equal(calls.length, 1); // evil target never requested
  let n = 0;
  assert.equal(await acceptEventImage(url, async () => ++n === 1
    ? redir("/images/media/default_images/large_avatar/default-artist.png")
    : imgRes(pngBytes(20000), { type: "image/png" })), null);
  assert.equal(n, 2); // same-host hop followed, final URL placeholder-gated
});

test("F2: eventUrl table — parse, allowlist, normalize", () => {
  assert.equal(eventUrl("https://www.eventbrite.com/e/1?utm=x#frag", "eventbrite"),
    "https://www.eventbrite.com/e/1");
  assert.equal(eventUrl("HTTPS://WWW.EVENTBRITE.COM/e/1", "eventbrite"),
    "https://www.eventbrite.com/e/1");
  assert.equal(eventUrl("https://www.eventbrite.com:443/e/1", "eventbrite"),
    "https://www.eventbrite.com/e/1");
  for (const bad of [
    "https://user:pass@www.eventbrite.com/e/1",
    "https://www.eventbrite.com@evil.example/e/1",
    "https://www.eventbrite.com.evil.example/e/1",
    "https://evil.example/e/1",
    "https://www.songkick.com/concerts/1", // right host, wrong source
    "https://www.dice.fm/event/1", // dice table is dice.fm only
    "http://www.eventbrite.com/e/1",
    "//www.eventbrite.com/e/1",
    "javascript:alert(1)", "data:text/html,x",
    "https://www.eventbrite.com:8443/e/1",
    'https://www.eventbrite.com/e/1" onclick="alert(1)',
    "https://www.eventbrite.com/e/1 2",
    "https://www.eventbrite.com\\@evil.example/",
    "https://127.0.0.1/e/1",
    `https://www.eventbrite.com/e/${"a".repeat(2100)}`,
    "", null, undefined, 42,
  ]) assert.equal(eventUrl(bad, "eventbrite"), null, String(bad));
  assert.equal(eventUrl("https://www.eventbrite.com/e/1", "constructor"), null);
  assert.equal(eventUrl("https://www.eventbrite.com/e/1"), null); // absent source fails closed
});

test("F2: usableImage table — per-source CDN, query kept, placeholder null", () => {
  assert.equal(usableImage("https://img.evbuc.com/a.jpg?w=800#x", "eventbrite"),
    "https://img.evbuc.com/a.jpg?w=800");
  assert.equal(usableImage("https://tracker.example/p.gif", "eventbrite"), null);
  assert.equal(usableImage("https://dice-media.imgix.net/a.jpg", "eventbrite"), null);
  assert.equal(usableImage('https://img.evbuc.com/a.jpg" onerror="alert(1)',
    "eventbrite"), null);
  assert.equal(usableImage("https://img.evbuc.com/placeholder.jpg", "eventbrite"), null);
  assert.equal(usableImage("https://s1.ticketm.net/dam/a.jpg", "ticketmaster"), null);
  assert.equal(usableImage("https://img.evbuc.com/a.jpg", "constructor"), null);
  assert.equal(usableImage("https://img.evbuc.com/a.jpg"), null);
});

const ebRec = (over = {}) => ({
  name: "Good Act", start_date: "2026-12-20", start_time: "20:00:00",
  url: "https://www.eventbrite.com/e/good-1?utm=x#frag",
  is_online_event: false,
  primary_venue: { name: "Club", latitude: 33.45, longitude: -112.07,
    address: { city: "Phoenix", region: "AZ" } },
  image: { url: "https://img.evbuc.com/good.jpg?w=800" }, ...over,
});

test("F2: Eventbrite poisoned url dropped, poisoned image nulled", async () => {
  const fetchImpl = router([["eventbrite.com", res(200, ebPage([
    ebRec(),
    ebRec({ name: "Bad Act",
      url: 'https://user:pass@evil.example/x" onclick="alert(1)#frag' }),
  ]))]]);
  const r = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.count, 1);
  assert.equal(r.events[0].url, "https://www.eventbrite.com/e/good-1");
  assert.equal(r.events[0].image, "https://img.evbuc.com/good.jpg?w=800");

  const imgFetch = router([["eventbrite.com", res(200, ebPage([
    ebRec({ image: { url: 'https://tracker.example/p.gif" onerror="alert(1)' } }),
  ]))]]);
  const r2 = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl: imgFetch, now: NOW });
  assert.equal(r2.count, 1); assert.equal(r2.events[0].image, null);
});

test("F2: JamBase off-list offer falls back to listing; known seller kept", async () => {
  const browseWith = (offer) => ld([musicEvent({ name: "Club Act",
    url: "https://www.jambase.com/show/1", performer: [{ name: "Club Act" }],
    offers: [{ url: offer }] })]) +
    `<a href="/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`;
  for (const [offer, want] of [
    ["https://evil.example/tix", "https://www.jambase.com/show/1"],
    ["https://www.axs.com/events/1", "https://www.jambase.com/show/1"],
    ["https://www.ticketmaster.com/event/1?utm=x",
     "https://www.ticketmaster.com/event/1"],
    ["https://www.vividseats.com/event/1", "https://www.vividseats.com/event/1"],
  ]) {
    _resetStateForTest();
    const fetchImpl = router([
      ["concerts/finder", res(200, ld([]))],
      ["jambase.com/concerts/us/", res(200, browseWith(offer))],
    ]);
    const r = await getSourceEvents("jambase",
      { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
    assert.equal(r.events.find((e) => e.artist === "Club Act")?.url, want, offer);
  }
});

test("F3: Dice non-hex-24 event ids dropped, valid id URL exact", async () => {
  const ev = (id, name) => ({ id, name, status: "on-sale",
    dates: { event_start_date: "2026-12-20T21:00:00" },
    venues: [{ name: "Club", address: "1 Main St, Tempe, AZ 85281",
      city: { name: "Tempe", location: { lat: 33.42, lng: -111.94 } } }],
    price: { currency: "USD", amount: 2500 },
    images: { square: "https://dice-media.imgix.net/x.jpg" } });
  const good = "0123456789abcdef01234567";
  const fetchImpl = router([
    ["dice.fm/browse/austin", res(200, diceBoot([diceCity]))],
    ["/music/gig", res(200, dicePage([
      ev(good, "Good Night"),
      ev('../../browse/x?y=1#z" onclick="alert(1)', "Traversal"),
      ev("A".repeat(24), "Uppercase"),
      ev("evt1", "Short"), ev("a".repeat(25), "Long"), ev(12345, "Numeric"),
    ]))],
    ["/music/dj", res(200, dicePage([]))],
  ]);
  const r = await getSourceEvents("dice",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl, now: NOW });
  assert.equal(r.count, 1);
  assert.equal(r.events[0].id, `dice:${good}`);
  assert.equal(r.events[0].url, `https://dice.fm/event/${good}`);
  assert.equal(r.events[0].priceUrl, `https://dice.fm/event/${good}`);
  assert.equal(r.events[0].image, "https://dice-media.imgix.net/x.jpg");
});

test("parity 2210: within-source key includes state, not city (suburb labels collapse)", async () => {
  const at = (city, state, url) => musicEvent({ url, image: null,
    location: { name: "The Venue",
      address: { addressLocality: city, addressRegion: state },
      geo: { latitude: 33.45, longitude: -112.07 } } });
  const lane = (events) => router([
    ["songkick.com/search", res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`)],
    ["metro-areas/23068", res(200, ld(events))],
  ]);
  const q = { city: "Phoenix", state: "AZ" };
  let r = await getSourceEvents("songkick", q, { now: NOW, fetchImpl: lane([
    at("Phoenix", "AZ", "https://www.songkick.com/concerts/1-a"),
    at("Las Vegas", "NV", "https://www.songkick.com/concerts/2-b")]) });
  assert.equal(r.count, 2); // cross-state: another show
  _resetStateForTest();
  r = await getSourceEvents("songkick", q, { now: NOW, fetchImpl: lane([
    at("Phoenix", "AZ", "https://www.songkick.com/concerts/1-a"),
    at("Tempe", "AZ", "https://www.songkick.com/concerts/2-b")]) });
  assert.equal(r.count, 1); // suburb city labels: same show, backfill path
  _resetStateForTest();
  r = await getSourceEvents("songkick", q, { now: NOW, fetchImpl: lane([
    at("Phoenix", "AZ", "https://www.songkick.com/concerts/1-a"),
    at("Phoenix", "AZ", "https://www.songkick.com/concerts/2-b")]) });
  assert.equal(r.count, 1); // identical widened key still collapses
});

// ---- Maps slice 2: remaining lanes nullable (zz-maps-fix-1805 §5.2) ----
test("maps slice2 ticketmaster+jambase: missing locality/venue stay null, no searched backfill", async () => {
  const noLoc = { location: { address: {}, geo: { latitude: 33.45, longitude: -112.07 } } };
  // TM: explicit state, missing venue/city => nulls, no backfill.
  // (Region-less TM rows on a state-scoped search drop by the
  // regionless guard — never labeled the requested state.)
  let r = await getSourceEvents("ticketmaster", { city: "Phoenix", state: "AZ" },
    { fetchImpl: router([["ticketmaster.com", res(200, ld([
      musicEvent({ name: "BIG ACT - WORLD TOUR",
        url: "https://www.ticketmaster.com/event/9",
        location: { address: { addressRegion: "AZ" },
          geo: { latitude: 33.45, longitude: -112.07 } } }),
      musicEvent({ name: "REGIONLESS ACT",
        url: "https://www.ticketmaster.com/event/10", ...noLoc }),
    ]))]]), now: NOW });
  assert.equal(r.count, 1);
  assert.deepEqual([r.events[0].venue, r.events[0].city, r.events[0].state],
    [null, null, "AZ"]);

  _resetStateForTest();
  const browse = ld([musicEvent({ name: "Club Act",
    url: "https://www.jambase.com/show/9", performer: [{ name: "Club Act" }],
    ...noLoc })]) +
    `<a href="https://www.jambase.com/concerts/finder?type-filter=festival&lat=33.45&lng=-112.07">f</a>`;
  const fest = ld([{ "@type": "Festival", name: "Winter Lights Festival",
    startDate: "2026-12-30", endDate: "2026-12-31",
    url: "https://www.jambase.com/festival/winter-lights-2026",
    performer: [{ name: "Undercard A" }],
    location: { address: {}, geo: { latitude: 33.37, longitude: -112.31 } } }]);
  r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" },
    { fetchImpl: router([["concerts/finder", res(200, fest)],
      ["jambase.com/concerts/us/", res(200, browse)]]), now: NOW });
  const club = r.events.find((e) => e.artist === "Club Act");
  const festival = r.events.find((e) => e.isFestival);
  assert.ok(club && festival);
  assert.deepEqual([club.venue, club.city, club.state], [null, null, null]);
  assert.deepEqual([festival.venue, festival.city, festival.state], [null, null, null]);
});

// ---- coordless_dropped:N counted note (zz-maps-coverage-cost.md rec. 1) ----
// Count only, material (degrades, mirroring unknown_state_dropped:N);
// rows reaching membership (post-dedupe/date/q), never raw sightings.
test("coordless_dropped: counted under radius, absent without center or drops", async () => {
  const row = (name, city, geo = null) => musicEvent({
    name: `${name} @ ${name} Venue`, performer: [{ name }], image: null,
    url: `https://www.songkick.com/concerts/${name.toLowerCase()}`,
    location: { name: `${name} Venue`,
      address: city ? { addressLocality: city, addressRegion: "AZ" } : {},
      ...(geo ? { geo } : {}) },
  });
  const fixture = () => [
    row("Alpha", "Phoenix", { latitude: 33.45, longitude: -112.07 }), // venue-coord keep
    row("Bravo", "Phoenix"),                                           // coordless exact keep
    row("Charlie", "Tempe"),                                           // coordless suburb: keep-set keep (2026-12-22 seeding)
    row("Delta", null),                                                // coordless null-city drop
    row("Echo", "Tucson", { latitude: 32.22, longitude: -110.97 }),   // measured out-of-radius
  ];
  // Radius applied: exactly the one coordless drop counts (Delta
  // null-city; Charlie Tempe keeps via the 2026-12-22 keep-set
  // seeding from suburb tuples); the measured out-of-radius drop
  // and the keeps do not. Exact notes array pins count-only (no
  // city/venue/artist/coords leak).
  let r = await getSourceEvents("songkick", PHX_Q,
    { fetchImpl: skGeoRouter(fixture()), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 3);
  assert.equal(r.radiusApplied, true);
  assert.deepEqual(r.notes, ["coordless_dropped:1"]);
  assert.equal(r.degraded, false); // immaterial count: note only, no banner
  // No caller center: metro membership keeps every row, no note,
  // no degradation — the cost (and its count) is radius-conditional.
  _resetStateForTest();
  r = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl: skGeoRouter(fixture()), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 5);
  assert.equal(r.radiusApplied, false);
  assert.deepEqual(r.notes, []); assert.equal(r.degraded, false);
  // Empty shape: sole coordless null-city row under radius is a
  // counted empty — never a silent genuine-empty. (A sole Tempe
  // suburb row now keeps via keep-set seeding, 2026-12-22.)
  _resetStateForTest();
  r = await getSourceEvents("songkick", PHX_Q,
    { fetchImpl: skGeoRouter([row("Delta", null)]), now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.count, 0);
  assert.deepEqual(r.notes, ["coordless_dropped:1"]);
  assert.equal(r.degraded, false); // immaterial count: note only, no banner
  // Zero drops under radius mints no :0 note and does not degrade.
  _resetStateForTest();
  r = await getSourceEvents("songkick", PHX_Q,
    { fetchImpl: skGeoRouter([fixture()[0], fixture()[1]]), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 2);
  assert.deepEqual(r.notes, []); assert.equal(r.degraded, false);
});

// ---- suburbLanes envelope threading (zz-coverage-persource-spec §4) ----
test("suburbLanes: per-city ok/empty/failed/timeout beside suburb_* notes", async () => {
  // One suburb 500 among survivors (T4 shape): failed is attributable.
  let r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl: survivalRouter({ suburbs: { Mesa: res(500, "err") } }), now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.degraded, true);
  assert.deepEqual(r.suburbLanes, {
    "Tempe|AZ": "ok", "Mesa|AZ": "failed", "Scottsdale|AZ": "empty",
    "Glendale|AZ": "empty", "Avondale|AZ": "ok",
  });
  assert.ok(r.notes.includes("suburb_http_5xx"));
  // A suburb page timeout reads "timeout", never "failed"/"empty".
  _resetStateForTest();
  r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl: survivalRouter({ suburbs: { Mesa: () => {
        const e = new Error("t"); e.name = "TimeoutError"; throw e; } } }),
      now: NOW });
  assert.equal(r.suburbLanes["Mesa|AZ"], "timeout");
  assert.ok(r.notes.includes("suburb_upstream_timeout"));
  // Zero-raw-rows parse throw is "failed", never "empty".
  _resetStateForTest();
  r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl: survivalRouter({ suburbs: { Mesa: res(200, "<html>challenge</html>") } }),
      now: NOW });
  assert.equal(r.suburbLanes["Mesa|AZ"], "failed");
});

test("suburbLanes: dead lane still carries fan-out evidence on the envelope", async () => {
  const all500 = Object.fromEntries(PHX_SUBURBS.map(([city]) => [city, res(500, "err")]));
  let r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl: survivalRouter({ suburbs: all500 }), now: NOW });
  assert.equal(r.status, "down"); assert.deepEqual(r.events, []);
  assert.deepEqual(r.suburbLanes, {
    "Tempe|AZ": "failed", "Mesa|AZ": "failed", "Scottsdale|AZ": "failed",
    "Glendale|AZ": "failed", "Avondale|AZ": "failed",
  });
  // All suburbs completed-and-filtered + browse/finder dead: down,
  // with every city honestly "empty" (attempted, not absent).
  _resetStateForTest();
  const pastOnly = Object.fromEntries(PHX_SUBURBS.map(([city, lat, lng]) =>
    [city, res(200, ld([jbPast(city, lat, lng)]))]));
  r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl: survivalRouter({ suburbs: pastOnly }), now: NOW });
  assert.equal(r.status, "down");
  assert.ok(Object.values(r.suburbLanes).every((v) => v === "empty"));
  assert.equal(Object.keys(r.suburbLanes).length, 5);
});

test("suburbLanes: no-allowlist city and non-JamBase lanes omit the key entirely", async () => {
  const fetchImpl = router([
    ["concerts/finder", res(200, ld([]))],
    ["jambase.com/concerts/us/", res(200, ld([musicEvent({
      name: "Club Act", url: "https://www.jambase.com/show/1",
      performer: [{ name: "Club Act" }] })]))],
  ]);
  const r = await getSourceEvents("jambase", { city: "Flagstaff", state: "AZ" },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.ok(!("suburbLanes" in r), "absent, not {}");
  const sk = await getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl: router([["songkick.com/search",
      res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`)],
      ["metro-areas/23068", res(200, ld([musicEvent()]))]]), now: NOW });
  assert.ok(!("suburbLanes" in sk));
});

test("suburbLanes: reverse fan-out keys are metro + siblings, searched city excluded", async () => {
  const fetchImpl = router([
    ["jambase.com/concerts/us/", res(200, ld([musicEvent({
      name: "Club Act", url: "https://www.jambase.com/show/1",
      performer: [{ name: "Club Act" }] })]))],
  ]);
  const r = await getSourceEvents("jambase", { city: "Tempe", state: "AZ" },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.deepEqual(Object.keys(r.suburbLanes).sort(),
    ["Avondale|AZ", "Glendale|AZ", "Mesa|AZ", "Phoenix|AZ", "Scottsdale|AZ"]);
  assert.ok(Object.values(r.suburbLanes).every((v) => v === "ok"));
});

test("suburbLanes: Chicago fan-out names Rosemont|IL failed, lane degraded", async () => {
  const past = ld([musicEvent({ startDate: "2026-12-01T20:00:00",
    endDate: "2026-12-01T23:00:00" })]);
  const fetchImpl = router([
    ["concerts-in-rosemont", res(500, "err")],
    ["concerts-in-chicago", res(200, ld([musicEvent({
      name: "Club Act", url: "https://www.jambase.com/show/1",
      performer: [{ name: "Club Act" }],
      location: { name: "The Venue",
        address: { addressLocality: "Chicago", addressRegion: "IL" },
        geo: { latitude: 41.88, longitude: -87.63 } } })]))],
    ["jambase.com/concerts/us/", res(200, past)],
  ]);
  const r = await getSourceEvents("jambase", { city: "Chicago", state: "IL" },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.degraded, true);
  assert.equal(r.suburbLanes["Rosemont|IL"], "failed");
  assert.equal(r.suburbLanes["Evanston|IL"], "empty");
  assert.equal(Object.keys(r.suburbLanes).length, 5);
  assert.ok(r.notes.includes("suburb_http_5xx"));
});

// ---- JamBase finder coords 3dp cap (zz-jbcoords-privacy-1735 §6.7-10) ----
// Public city-centroid fixture only: 33.448376,-112.074036 -> 33.448,-112.074.
const jbBrowseWith = (href) => ld([musicEvent({ name: "Club Act",
  url: "https://www.jambase.com/show/1", performer: [{ name: "Club Act" }] })]) +
  `<a href="${href}">f</a>`;
const jbFestPage = ld([{ "@type": "Festival", name: "Winter Lights Festival",
  startDate: "2026-12-30", endDate: "2026-12-31",
  url: "https://www.jambase.com/festival/winter-lights-2026",
  performer: [{ name: "Headliner B" }],
  location: { name: "Big Raceway", address: { addressLocality: "Avondale", addressRegion: "AZ" },
              geo: { latitude: 33.37, longitude: -112.31 } },
  image: "https://www.jambase.com/wp-content/uploads/f-1480x832.jpg" }]);

test("jambase jbcoords: over-precise harvest -> finder URL canonical 3dp, no full precision anywhere", async () => {
  const fetchImpl = router([
    ["concerts/finder", res(200, jbFestPage)],
    ["jambase.com/concerts/us/", res(200, jbBrowseWith(
      "/concerts/finder?type-filter=festival&lat=33.448376&lng=-112.074036"))],
  ]);
  const r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  const finder = fetchImpl.calls.filter((u) => u.includes("concerts/finder"));
  assert.equal(finder.length, 1);
  assert.match(finder[0], /lat=-?\d+\.\d{3}&lng=-?\d+\.\d{3}/);
  assert.ok(finder[0].includes("lat=33.448&lng=-112.074"));
  for (const u of fetchImpl.calls) {
    assert.ok(!u.includes("448376") && !u.includes("074036"), u);
  }
  // Envelope never echoes finder coords (query echo excludes lat/lng).
  const envelope = JSON.stringify(r);
  assert.ok(!envelope.includes("448376") && !envelope.includes("074036"));
});

test("jambase jbcoords: full-precision caller center -> finder URL still canonical 3dp", async () => {
  const fetchImpl = router([
    ["concerts/finder", res(200, jbFestPage)],
    ["jambase.com/concerts/us/", res(200, jbBrowseWith(
      "/concerts/finder?type-filter=festival&lat=33.448376&lng=-112.074036"))],
  ]);
  const r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.448376, lng: -112.074036 }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  const finder = fetchImpl.calls.filter((u) => u.includes("concerts/finder"));
  assert.equal(finder.length, 1);
  assert.match(finder[0], /lat=-?\d+\.\d{3}&lng=-?\d+\.\d{3}/);
  assert.ok(!finder[0].includes("448376") && !finder[0].includes("074036"));
});

test("jambase jbcoords: malformed harvest degrades, browse survives, no NaN/null finder call", async () => {
  const malformed = [
    "/concerts/finder?type-filter=festival&lat=999&lng=999",
    "/concerts/finder?type-filter=festival&lat=33.44.55&lng=-112.074036",
    "/concerts/finder?type-filter=festival&lat=0&lng=0",
    "/concerts/finder?type-filter=festival&lat=0.0004&lng=-112.074036",
    "/concerts/finder?type-filter=festival&lat=91.5&lng=-112.074036",
    "/concerts/finder?type-filter=festival&lat=33.448376",
  ];
  for (const href of malformed) {
    const fetchImpl = router([
      ["concerts/finder", res(200, jbFestPage)],
      ["jambase.com/concerts/us/", res(200, jbBrowseWith(href))],
    ]);
    const r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
    assert.equal(r.status, "ok", href);
    assert.equal(r.degraded, true, href);
    assert.ok(r.notes.includes("festival_lane_no_coordinates"), `${href}: ${r.notes}`);
    assert.ok(r.events.some((e) => e.artist === "Club Act"), href);
    assert.equal(fetchImpl.calls.filter((u) => u.includes("concerts/finder")).length, 0, href);
    for (const u of fetchImpl.calls)
      assert.ok(!u.includes("NaN") && !u.includes("lat=null") && !u.includes("lng=null"), u);
  }
});

test("jambase jbcoords: invalid page-1 harvest retries page 2, capped coords win", async () => {
  const fetchImpl = router([
    ["concerts/finder", res(200, jbFestPage)],
    ["concerts-in-phoenix/page/2", res(200, jbBrowseWith(
      "/concerts/finder?type-filter=festival&lat=33.448376&lng=-112.074036"))],
    ["jambase.com/concerts/us/", res(200, jbBrowseWith(
      "/concerts/finder?type-filter=festival&lat=999&lng=999"))],
  ]);
  const r = await getSourceEvents("jambase", { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  const finder = fetchImpl.calls.filter((u) => u.includes("concerts/finder"));
  assert.equal(finder.length, 1);
  assert.ok(finder[0].includes("lat=33.448&lng=-112.074"));
});

test("jambase jbcoords grep gate: no raw coords interpolation at finder sink", () => {
  const src = readFileSync(new URL("./zz-source-adapters.js", import.meta.url), "utf8");
  assert.ok(!src.includes("lat=${coords"), "raw coords.lat interpolated into URL");
  assert.ok(!src.includes("lng=${coords"), "raw coords.lng interpolated into URL");
  assert.ok(src.includes("lat=${fmtCoord(pair.lat)}&lng=${fmtCoord(pair.lng)}"));
  assert.ok(!/lat=\(-\?\[\\d\.\]\+\)/.test(src), "loose harvest regex still present");
});

// ---- Breaker hosts (zz-breaker-hosts-1810 / zz-breaker-hosts-fix) ----
// JamBase composition: first call trips on 403 (honest http_403,
// suburbs already short-circuit), second call is zero-egress
// circuit_open with browse/finder/suburb grammar in notes.
test("jambase breaker: 403 trips, next call zero-egress circuit_open + sub-lane grammar", async () => {
  const fetchImpl = router([["jambase.com", res(403, "blocked")]]);
  const q = { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 };
  const r1 = await getSourceEvents("jambase", q, { fetchImpl, now: NOW });
  assert.equal(r1.status, "down"); assert.equal(r1.reason, "http_403");
  assert.deepEqual(r1.events, []); assert.equal(r1.degraded, true);
  // Browse (2p) + finder raced the trip; suburbs launched after it
  // and short-circuited — grammar names each sub-lane honestly.
  notesEq(r1, ["browse_http_403", "festival_lane_http_403",
    ...Array(5).fill("suburb_circuit_open")]);
  const before = fetchImpl.calls.length;
  assert.equal(before, 3); // 2 browse + 1 finder, no suburb egress
  const r2 = await getSourceEvents("jambase", q, { fetchImpl, now: NOW });
  assert.equal(r2.status, "down"); assert.equal(r2.reason, "circuit_open");
  assert.deepEqual(r2.events, []); assert.equal(r2.degraded, true);
  notesEq(r2, ["browse_circuit_open", "festival_lane_circuit_open",
    ...Array(5).fill("suburb_circuit_open")]);
  assert.deepEqual(r2.suburbLanes, {
    "Tempe|AZ": "failed", "Mesa|AZ": "failed", "Scottsdale|AZ": "failed",
    "Glendale|AZ": "failed", "Avondale|AZ": "failed",
  });
  assert.equal(fetchImpl.calls.length, before); // zero egress while open
  // No caller coords: finder is never attempted (coords ride the
  // browse page), so its note stays no_coordinates — not a
  // fabricated festival_lane_circuit_open. Still zero egress.
  const r3 = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r3.status, "down"); assert.equal(r3.reason, "circuit_open");
  notesEq(r3, ["browse_circuit_open", "festival_lane_no_coordinates",
    ...Array(5).fill("suburb_circuit_open")]);
  assert.equal(fetchImpl.calls.length, before);
});

test("breaker criterion: Songkick + Eventbrite 403/429 trip, next call circuit_open", async () => {
  // Songkick (primary metro, search+pages): search 429 trips.
  let fetchImpl = router([["songkick.com", res(429, "slow down")]]);
  let r = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "http_429");
  const skBefore = fetchImpl.calls.length;
  r = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "circuit_open");
  assert.equal(fetchImpl.calls.length, skBefore);
  _resetStateForTest();
  // Eventbrite (single GET, covered by the same egress criterion).
  fetchImpl = router([["eventbrite.com", res(403, "blocked")]]);
  r = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "http_403");
  const ebBefore = fetchImpl.calls.length;
  r = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "circuit_open");
  assert.equal(fetchImpl.calls.length, ebBefore);
});

test("breaker exact-host: apex/www share one key, lookalikes gain none", () => {
  for (const [host, key] of [
    ["songkick.com", "www.songkick.com"], ["www.songkick.com", "www.songkick.com"],
    ["ticketmaster.com", "www.ticketmaster.com"], ["www.ticketmaster.com", "www.ticketmaster.com"],
    ["eventbrite.com", "www.eventbrite.com"], ["www.eventbrite.com", "www.eventbrite.com"],
    ["stubhub.com", "www.stubhub.com"], ["www.stubhub.com", "www.stubhub.com"],
    ["jambase.com", "www.jambase.com"], ["www.jambase.com", "www.jambase.com"],
    ["dice.fm", "dice.fm"], ["www.dice.fm", "dice.fm"],
    ["WWW.JAMBASE.COM", "www.jambase.com"],
  ]) assert.equal(_breakerKeyForTest(host), key, host);
  for (const host of ["www.jambase.com.evil.example", "notjambase.com",
    "api.jambase.com", "jambase.com.evil.example", "eviljambase.com",
    "www.songkick.com.evil.example", "example.com", "", null, undefined])
    assert.equal(_breakerKeyForTest(host), null, String(host));
});

test("breaker lane<->lineup sharing: JamBase lane trip blocks lineup, lineup trip blocks lane", async () => {
  // Lane 403 -> lineup detail fetch short-circuits, zero egress.
  let fetchImpl = router([["jambase.com", res(403, "blocked")]]);
  let r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 }, { fetchImpl, now: NOW });
  assert.equal(r.reason, "http_403");
  const lineupFetch = lfetch(() => lres(200, ldPage(["Act A", "Act B"])));
  r = await getEventLineup(
    { url: "https://jambase.com/show/1", source: "JamBase" },
    { fetchImpl: lineupFetch, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "circuit_open");
  assert.equal(lineupFetch.calls.length, 0);
  _resetStateForTest();
  // Lineup apex 403 -> lane short-circuits, zero egress. Real clock
  // here: lane fetchText reads Date.now(), lineup reads injected now.
  r = await getEventLineup({ url: "https://jambase.com/show/1", source: "JamBase" },
    { fetchImpl: lfetch(() => lres(403, "blocked")), now: Date.now() });
  assert.equal(r.reason, "http_403");
  fetchImpl = router([["jambase.com", res(200, ld([]))]]);
  r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 }, { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "circuit_open");
  assert.equal(fetchImpl.calls.length, 0);
});

test("breaker redirect target: www->apex redirect blocked, target never fetched, no trip", async () => {
  // fetchText redirects are exact-host only (safe-fetch F1): a
  // www.jambase.com -> jambase.com hop is refused before fetching
  // the target, surfaces as browse/festival redirect grammar, and
  // does NOT trip the breaker (redirect is not a 403/429 wall) —
  // the next call re-probes rather than claiming circuit_open.
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return redir("https://jambase.com/concerts/us/arizona/concerts-in-phoenix");
  };
  const q = { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 };
  const r1 = await getSourceEvents("jambase", q, { fetchImpl, now: NOW });
  assert.equal(r1.status, "down"); assert.equal(r1.reason, "redirect");
  notesEq(r1, ["browse_redirect", "festival_lane_redirect",
    ...Array(5).fill("suburb_redirect")]);
  assert.ok(calls.every((u) => u.startsWith("https://www.jambase.com/")),
    `apex target fetched: ${calls}`);
  const before = calls.length;
  const r2 = await getSourceEvents("jambase", q, { fetchImpl, now: NOW });
  assert.equal(r2.reason, "redirect"); // re-probed, breaker not open
  assert.ok(calls.length > before);
});

test("breaker trip condition stays status-only: JamBase 200 parse page never trips", async () => {
  const fetchImpl = router([["jambase.com", res(200, "<html>Client Challenge</html>")]]);
  const q = { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 };
  const r1 = await getSourceEvents("jambase", q, { fetchImpl, now: NOW });
  assert.equal(r1.status, "down"); assert.equal(r1.reason, "parse");
  const before = fetchImpl.calls.length;
  const r2 = await getSourceEvents("jambase", q, { fetchImpl, now: NOW });
  assert.equal(r2.reason, "parse"); // re-probed: no parse/challenge trip
  assert.ok(fetchImpl.calls.length > before);
});

// ---- reverse suburb-as-search G4b/G3 StubHub harness ----
// shGrid/shRow: minimal StubHub index-data grid; rows are coord-less
// by construction (StubHub never emits coords), city|state are
// upstream-asserted labels, never canonicalized.
const shGrid = (items) => res(200,
  `<script id="index-data">${JSON.stringify({ eventGrids: { 0: { items } } })}</script>`);
const shRow = (name, venueCity, venueStateProvince) => ({
  name, url: `https://www.stubhub.com/e/${name.replace(/ /g, "-")}`,
  venueCity, venueStateProvince, venueName: `${name} Venue`,
  eventMetadata: { common: { eventStartDateTime: Date.parse("2026-12-21T03:00:00Z") } },
});

test("G4b stubhub: Minneapolis keeps Saint Paul + Bloomington suburb rows (keep-set seeded 2026-12-22)", async () => {
  const fetchImpl = router([["stubhub.com", shGrid([
    shRow("Stp Act", "Saint Paul", "MN"),
    shRow("Mpls Act", "Minneapolis", "MN"),
    shRow("Bloom Act", "Bloomington", "MN"),
    shRow("Rodeo Act", "Saint Paul", "OR"), // lane guard drops, uncounted
  ])]]);
  const r = await getSourceEvents("stubhub",
    { city: "Minneapolis", state: "MN", lat: 44.98, lng: -93.27 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  // Bloomington is a curated Minneapolis suburb tuple: coord-less
  // rows keep via the seeded keep-set when geocoding is unavailable.
  // Saint Paul OR (namesake, wrong state) still drops counted.
  assert.deepEqual(r.events.map((e) => e.city).sort(),
    ["Bloomington", "Minneapolis", "Saint Paul"]);
  assert.deepEqual(r.notes, ["coordless_dropped:1"]);
});

// ---- reverse suburb-as-search G4a JamBase (zz-reverse-search-g1g4-0144) ----
const jbRow = (name, city, lat, lng) => musicEvent({
  name: `${name} @ The Venue`, performer: [{ name }],
  url: `https://www.jambase.com/show/${name}`,
  location: { name: "The Venue",
    address: { addressLocality: city, addressRegion: "AZ" },
    geo: { latitude: lat, longitude: lng } },
});
const jbReverseRouter = (phxP2) => router([
  ["concerts/finder", res(500, "err")],
  ["concerts-in-phoenix/page/2", phxP2],
  ["concerts-in-phoenix", res(200, ld([jbRow("PhxP1", "Phoenix", 33.45, -112.07)]))],
  ["concerts-in-tempe/page/2", res(200, ld([jbRow("TempeP2", "Tempe", 33.42, -111.94)]))],
  ["concerts-in-tempe", res(200, ld([jbRow("TempeP1", "Tempe", 33.42, -111.94)]))],
  ["concerts-in-mesa", res(200, ld([jbRow("MesaP1", "Mesa", 33.42, -111.83)]))],
  ["concerts-in-scottsdale", res(200, ld([jbRow("ScottsP1", "Scottsdale", 33.49, -111.93)]))],
  ["concerts-in-glendale", res(200, ld([jbRow("GlendaleP1", "Glendale", 33.54, -112.19)]))],
  ["concerts-in-avondale", res(200, ld([jbRow("AvondaleP1", "Avondale", 33.37, -112.31)]))],
]);

test("G4a jambase: Tempe reverse parent browses pp.1-2 (superset), forward suburb stays p.1", async () => {
  let fetchImpl = jbReverseRouter(
    res(200, ld([jbRow("PhxP2", "Phoenix", 33.45, -112.07)])));
  let r = await getSourceEvents("jambase",
    { city: "Tempe", state: "AZ", lat: 33.42, lng: -111.94 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  const artists = r.events.map((e) => e.artist);
  for (const a of ["PhxP1", "PhxP2", "TempeP1", "TempeP2", "MesaP1"])
    assert.ok(artists.includes(a), `missing ${a}: ${artists}`);
  assert.equal(r.suburbLanes["Phoenix|AZ"], "ok");
  assert.equal(fetchImpl.calls.filter((u) =>
    u.includes("concerts-in-phoenix/page/2")).length, 1);
  _resetStateForTest();
  fetchImpl = jbReverseRouter(
    res(200, ld([jbRow("PhxP2", "Phoenix", 33.45, -112.07)])));
  r = await getSourceEvents("jambase", PHX_Q, { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.ok(!fetchImpl.calls.some((u) => u.includes("concerts-in-tempe/page/2")));
});

test("G4a jambase: reverse parent p.2 failure degrades with suburb note, p.1 rows keep", async () => {
  const fetchImpl = jbReverseRouter(res(500, "err"));
  const r = await getSourceEvents("jambase",
    { city: "Tempe", state: "AZ", lat: 33.42, lng: -111.94 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.degraded, true);
  assert.ok(r.notes.includes("suburb_http_5xx"), JSON.stringify(r.notes));
  assert.equal(r.suburbLanes["Phoenix|AZ"], "ok");
  assert.ok(r.events.some((e) => e.artist === "PhxP1"));
  assert.ok(!r.events.some((e) => e.artist === "PhxP2"));
});

// ---- reverse suburb-as-search G3 StubHub (zz-reverse-search-g1g4-0144;
// Arlington fixture zz-reverse-g4b-normalize-1906; shGrid/shRow above) ----
test("G3+G4b stubhub: Tempe queries parent keyword, coord-less Phoenix row keeps under radius", async () => {
  const fetchImpl = router([["stubhub.com", shGrid([
    shRow("Phx Act", "Phoenix", "AZ"), shRow("Tempe Act", "Tempe", "AZ"),
    shRow("Mesa Act", "Mesa", "AZ"),
  ])]]);
  const r = await getSourceEvents("stubhub",
    { city: "Tempe", state: "AZ", lat: 33.42, lng: -111.94 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.query.city, "Tempe");
  // Sibling Mesa keeps via keep-set seeding (2026-12-22): it is a
  // curated Phoenix suburb tuple and geocoding is unavailable here.
  assert.deepEqual(r.events.map((e) => e.city).sort(),
    ["Mesa", "Phoenix", "Tempe"]);
  assert.deepEqual(r.notes, []);
  assert.ok(fetchImpl.calls[0].includes("q=concerts%20Phoenix%20AZ"));
});

test("G3 stubhub: Jersey City parent keyword keeps NY rows, drops MA", async () => {
  const fetchImpl = router([["stubhub.com", shGrid([
    shRow("Nyc Act", "New York", "NY"), shRow("Jc Act", "Jersey City", "NJ"),
    shRow("Boston Act", "Boston", "MA"),
  ])]]);
  const r = await getSourceEvents("stubhub",
    { city: "Jersey City", state: "NJ", lat: 40.72, lng: -74.07 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.events.map((e) => e.city).sort(), ["Jersey City", "New York"]);
  assert.ok(fetchImpl.calls[0].includes("q=concerts%20New%20York%20NY"));
});

test("G3+G4b stubhub: Arlington keeps coord-less Washington DC parent row, label verbatim", async () => {
  const fetchImpl = router([["stubhub.com", shGrid([
    shRow("Dc Act", "Washington DC", "DC"),
    shRow("Arl Act", "Arlington", "VA"),
    shRow("Alex Act", "Alexandria", "VA"),   // sibling suburb: keep-set keep (2026-12-22)
    shRow("WashVa Act", "Washington", "VA"), // namesake town: drop counted
  ])]]);
  const r = await getSourceEvents("stubhub",
    { city: "Arlington", state: "VA", lat: 38.88, lng: -77.09 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.query.city, "Arlington");
  // Display labels are upstream-asserted, never canonicalized.
  assert.deepEqual(r.events.map((e) => e.city).sort(),
    ["Alexandria", "Arlington", "Washington DC"]);
  assert.deepEqual(r.notes, ["coordless_dropped:1"]); // Washington VA only
  assert.ok(fetchImpl.calls[0].includes("q=concerts%20Washington%20DC"));
});

// ---- reverse suburb-as-search G2 Ticketmaster (zz-reverse-search-
// g1g4-0144 + alias amend zz-reverse-g2-alias-amend-0205 F2-F4;
// D1 ACCEPT zz-reverse-d1-stpaul-probe-0209; Boise B1 accept-unaliased) ----
const tmCityRow = (name, city, region, lat, lng) => musicEvent({
  name, performer: [{ name }],
  url: `https://www.ticketmaster.com/event/${name.replace(/ /g, "-")}`,
  location: { name: `${name} Venue`,
    address: { addressLocality: city, addressRegion: region },
    geo: { latitude: lat, longitude: lng } },
});

test("G2 ticketmaster: Tempe queries discover/phoenix, identity and true labels kept", async () => {
  const fetchImpl = tmFetch([
    tmCityRow("Phx Act", "Phoenix", "AZ", 33.45, -112.07),
    tmCityRow("Tempe Act", "Tempe", "AZ", 33.42, -111.94),
  ]);
  const r = await getSourceEvents("ticketmaster",
    { city: "Tempe", state: "AZ", lat: 33.42, lng: -111.94 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 2);
  assert.equal(r.query.city, "Tempe");
  assert.deepEqual(r.events.map((e) => e.city).sort(), ["Phoenix", "Tempe"]);
  assert.ok(fetchImpl.calls.every((u) => u.includes("discover/phoenix")));
  assert.ok(!fetchImpl.calls.some((u) => u.includes("discover/tempe")));
});

test("G2 ticketmaster: Jersey City queries discover/new-york-city, NY+NJ rows keep, MA still wrong-state", async () => {
  const fetchImpl = tmFetch([
    tmCityRow("Nyc Act", "New York", "NY", 40.71, -74.01),
    tmCityRow("Jc Act", "Jersey City", "NJ", 40.72, -74.07),
    tmCityRow("Boston Act", "Boston", "MA", 42.36, -71.06),
  ]);
  const r = await getSourceEvents("ticketmaster",
    { city: "Jersey City", state: "NJ", lat: 40.72, lng: -74.07 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 2);
  assert.deepEqual(r.notes, ["wrong_state_rows:MA:1"]);
  assert.equal(r.query.city, "Jersey City");
  assert.ok(fetchImpl.calls.every((u) =>
    u.includes("discover/new-york-city?categoryId=")), fetchImpl.calls.join(" "));
});

test("G2 ticketmaster: Arlington VA queries discover/washington-dc, DC+VA keep, MD wrong-state", async () => {
  const fetchImpl = tmFetch([
    tmCityRow("Dc Act", "Washington", "DC", 38.9, -77.04),
    tmCityRow("Arl Act", "Arlington", "VA", 38.88, -77.1),
    tmCityRow("Ss Act", "Silver Spring", "MD", 38.99, -77.03),
  ]);
  const r = await getSourceEvents("ticketmaster",
    { city: "Arlington", state: "VA", lat: 38.88, lng: -77.1 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 2);
  assert.deepEqual(r.notes, ["wrong_state_rows:MD:1"]); // allowedStates={VA,DC}
  assert.equal(r.query.city, "Arlington");
  assert.ok(fetchImpl.calls.every((u) =>
    u.includes("discover/washington-dc?categoryId=")), fetchImpl.calls.join(" "));
});

test("G2 ticketmaster: Maryland Heights queries discover/saint-louis, MO keeps, IL wrong-state", async () => {
  const fetchImpl = tmFetch([
    tmCityRow("Stl Act", "St. Louis", "MO", 38.63, -90.2),
    tmCityRow("Mh Act", "Maryland Heights", "MO", 38.71, -90.48),
    tmCityRow("Sauget Act", "Sauget", "IL", 38.6, -90.17),
  ]);
  const r = await getSourceEvents("ticketmaster",
    { city: "Maryland Heights", state: "MO", lat: 38.71, lng: -90.48 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 2);
  assert.deepEqual(r.notes, ["wrong_state_rows:IL:1"]); // allowedStates={MO}
  assert.equal(r.query.city, "Maryland Heights");
  assert.ok(fetchImpl.calls.every((u) =>
    u.includes("discover/saint-louis?categoryId=")), fetchImpl.calls.join(" "));
});

test("G2 ticketmaster: Minneapolis queries discover/minneapolis via st-paul alias, no 404 lane", async () => {
  const fetchImpl = tmFetch([
    tmCityRow("Mpls Act", "Minneapolis", "MN", 44.98, -93.27),
    tmCityRow("Stp Act", "St Paul", "MN", 44.95, -93.09),
  ]);
  const r = await getSourceEvents("ticketmaster",
    { city: "Minneapolis", state: "MN", lat: 44.98, lng: -93.27 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 2);
  assert.ok(fetchImpl.calls.every((u) =>
    u.includes("discover/minneapolis?categoryId=")), fetchImpl.calls.join(" "));
});

test("G2 ticketmaster: Meridian ID queries discover/boise, 404-degraded pin (no alias evidence)", async () => {
  const fetchImpl = tmFetch(res(404, ""), res(404, ""));
  const r = await getSourceEvents("ticketmaster",
    { city: "Meridian", state: "ID", lat: 43.61, lng: -116.39 },
    { fetchImpl, now: NOW });
  assert.equal(r.reason, "http_404"); assert.equal(r.degraded, true);
  assert.equal(r.query.city, "Meridian"); // identity untouched
  assert.ok(fetchImpl.calls.every((u) =>
    u.includes("discover/boise?categoryId=")), fetchImpl.calls.join(" "));
});

test("G2 ticketmaster: direct New York/Washington/St Louis searches fetch aliased segments", async () => {
  // F4 direct-parent regression: alias fixes today's direct searches
  // independent of the suburb parent hop.
  for (const [city, state, segment, rowCity, lat, lng] of [
    ["New York", "NY", "new-york-city", "New York", 40.71, -74.01],
    ["Washington", "DC", "washington-dc", "Washington", 38.9, -77.04],
    ["St Louis", "MO", "saint-louis", "St. Louis", 38.63, -90.2],
  ]) {
    _resetStateForTest();
    const fetchImpl = tmFetch([tmCityRow("Direct Act", rowCity, state, lat, lng)]);
    const r = await getSourceEvents("ticketmaster",
      { city, state, lat, lng }, { fetchImpl, now: NOW });
    assert.equal(r.status, "ok", city); assert.equal(r.count, 1, city);
    assert.equal(r.query.city, city);
    assert.ok(fetchImpl.calls.every((u) =>
      u.includes(`discover/${segment}?categoryId=`)), fetchImpl.calls.join(" "));
  }
});

// ---- reverse suburb-as-search G1 Songkick (zz-reverse-search-g1g4-0144) ----
// Append at end of lib/zz-source-adapters.test.mjs; uses existing
// router/res/ld/musicEvent/NOW helpers, no new imports.
const geoRes = (city, stateName, lat, lon) => ({
  status: 200, ok: true, body: null, text: async () => "",
  json: async () => [{ lat: String(lat), lon: String(lon),
    address: { city, state: stateName } }],
});
const skAnchor = (metro, label) =>
  `<a href="/metro-areas/${metro}">${label}</a>`;
const skMetroPage = (city, state, lat, lng) => (url) =>
  String(url).includes("page=2") ? res(200, ld([])) : res(200, ld([musicEvent({
    name: `${city} Act @ The Venue`, performer: [{ name: `${city} Act` }],
    location: { name: "The Venue",
      address: { addressLocality: city, addressRegion: state },
      geo: { latitude: lat, longitude: lng } },
  })]));

test("G1 songkick: Chandler (unlisted) accepts Phoenix anchor by <=60mi, searched-city query only", async () => {
  const fetchImpl = router([
    ["nominatim", geoRes("Phoenix", "Arizona", 33.45, -112.07)],
    ["metro-areas/23068", skMetroPage("Phoenix", "AZ", 33.45, -112.07)],
    ["songkick.com/search", res(200, skAnchor("23068-us-phoenix", "Phoenix, AZ, US"))],
  ]);
  const r = await getSourceEvents("songkick",
    { city: "Chandler", state: "AZ", lat: 33.31, lng: -111.84 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
  assert.equal(r.query.city, "Chandler"); // never canonicalized
  assert.equal(r.events[0].city, "Phoenix"); // true label
  assert.ok(fetchImpl.calls.some((u) => u.includes("query=Chandler%2C%20AZ")));
  assert.ok(!fetchImpl.calls.some((u) => u.includes("query=Phoenix")));
});

test("G1 songkick: Flagstaff rejects Phoenix anchor by measured distance, no parent re-search", async () => {
  const fetchImpl = router([
    ["nominatim", geoRes("Phoenix", "Arizona", 33.45, -112.07)],
    ["metro-areas/23068", skMetroPage("Phoenix", "AZ", 33.45, -112.07)],
    ["songkick.com/search", res(200, skAnchor("23068-us-phoenix", "Phoenix, AZ, US"))],
  ]);
  const r = await getSourceEvents("songkick",
    { city: "Flagstaff", state: "AZ", lat: 35.2, lng: -111.65 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.reason, "no_metro");
  assert.equal(r.degraded, false);
  assert.ok(!fetchImpl.calls.some((u) => u.includes("metro-areas/23068-us-phoenix") &&
    !u.includes("/search")));
  assert.equal(fetchImpl.calls.filter((u) => u.includes("songkick.com/search")).length, 1);
});

test("G1 songkick: Tacoma own metro beats Seattle parent, no geocode spent", async () => {
  const fetchImpl = router([
    ["nominatim", geoRes("Seattle", "Washington", 47.61, -122.33)],
    ["metro-areas/999-us-tacoma", skMetroPage("Tacoma", "WA", 47.25, -122.44)],
    ["metro-areas/2846-us-seattle", skMetroPage("Seattle", "WA", 47.61, -122.33)],
    ["songkick.com/search", res(200,
      skAnchor("2846-us-seattle", "Seattle, WA, US") +
      skAnchor("999-us-tacoma", "Tacoma, WA, US"))],
  ]);
  const r = await getSourceEvents("songkick",
    { city: "Tacoma", state: "WA", lat: 47.25, lng: -122.44 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.events[0].city, "Tacoma");
  assert.ok(fetchImpl.calls.some((u) => u.includes("query=Tacoma%2C%20WA")));
  assert.ok(!fetchImpl.calls.some((u) => u.includes("nominatim")));
  assert.ok(!fetchImpl.calls.some((u) => u.includes("metro-areas/2846")));
});

test("G1 songkick: coord-less Tempe resolves by hint anchor; geocode-down Tempe too", async () => {
  const mk = (geo) => router([
    ["nominatim", geo],
    ["metro-areas/23068", skMetroPage("Phoenix", "AZ", 33.45, -112.07)],
    ["songkick.com/search", res(200, skAnchor("23068-us-phoenix", "Phoenix, AZ, US"))],
  ]);
  let fetchImpl = mk(geoRes("Phoenix", "Arizona", 33.45, -112.07));
  let r = await getSourceEvents("songkick", { city: "Tempe", state: "AZ" },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.query.city, "Tempe");
  assert.ok(!fetchImpl.calls.some((u) => u.includes("nominatim")));
  assert.ok(!fetchImpl.calls.some((u) => u.includes("query=Phoenix")));
  _resetStateForTest();
  fetchImpl = mk(res(500, "err")); // Nominatim unavailable != measured far
  r = await getSourceEvents("songkick",
    { city: "Tempe", state: "AZ", lat: 33.42, lng: -111.94 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.count, 1);
});

test("G1 songkick: Berkeley region label falls back to parent alias; Gary cross-state; San Marcos non-US anchor skipped", async () => {
  let fetchImpl = router([
    ["nominatim", { status: 200, ok: true, body: null,
      text: async () => "", json: async () => [] }],
    ["metro-areas/26330", skMetroPage("Oakland", "CA", 37.8, -122.27)],
    ["songkick.com/search", res(200, skAnchor("26330-us-sf-bay-area", "SF Bay Area, CA, US"))],
  ]);
  let r = await getSourceEvents("songkick",
    { city: "Berkeley", state: "CA", lat: 37.87, lng: -122.27 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.query.city, "Berkeley");
  _resetStateForTest();
  fetchImpl = router([
    ["nominatim", geoRes("Chicago", "Illinois", 41.88, -87.63)],
    ["metro-areas/9426-us-chicago", skMetroPage("Chicago", "IL", 41.88, -87.63)],
    ["songkick.com/search", res(200, skAnchor("9426-us-chicago", "Chicago, IL, US"))],
  ]);
  r = await getSourceEvents("songkick",
    { city: "Gary", state: "IN", lat: 41.59, lng: -87.35 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.events[0].city, "Chicago");
  assert.equal(r.query.city, "Gary");
  _resetStateForTest();
  fetchImpl = router([
    ["nominatim", geoRes("Austin", "Texas", 30.27, -97.74)],
    ["metro-areas/9179-us-austin", skMetroPage("Austin", "TX", 30.27, -97.74)],
    ["songkick.com/search", res(200,
      skAnchor("66336-guatemala-san-marcos", "San Marcos, Guatemala") +
      skAnchor("9179-us-austin", "Austin, TX, US"))],
  ]);
  r = await getSourceEvents("songkick",
    { city: "San Marcos", state: "TX", lat: 29.76, lng: -97.99 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok"); assert.equal(r.events[0].city, "Austin");
  assert.ok(!fetchImpl.calls.some((u) => u.includes("66336") && !u.includes("/search")));
});

test("G1 songkick: coord-less Chandler resolves Phoenix by derived metro parent; prefix-boundary stays no_metro", async () => {
  // 2026-12-22: parent resolution derives from registry METROS, so
  // Chandler (phoenix metro member) resolves the Phoenix anchor
  // even coord-less. The mock serves no metro page, so the lane
  // then reports down/parse — proof the metro resolved, not
  // no_metro.
  let fetchImpl = router([
    ["songkick.com/search", res(200, skAnchor("23068-us-phoenix", "Phoenix, AZ, US"))],
  ]);
  let r = await getSourceEvents("songkick", { city: "Chandler", state: "AZ" },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "down"); assert.equal(r.reason, "parse");
  assert.ok(fetchImpl.calls.some((u) => u.includes("metro-areas/23068")));
  _resetStateForTest();
  fetchImpl = router([
    ["songkick.com/search", res(200, skAnchor("1-us-phoenixville", "Phoenixville, PA, US"))],
  ]);
  r = await getSourceEvents("songkick", { city: "Phoenix", state: "PA" },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "empty"); assert.equal(r.reason, "no_metro");
});

test("dice coordless: no venue centroid still serves, distance null", async () => {
  const coordless = { venues: [{ name: "Club", address: "1 Main St",
    city: { name: "Scottsdale" } }] };
  const r = await runDiceImg({
    pages: { "tempe/gig": pg([recA(coordless)]) },
    order: ["tempe/gig", "tempe/dj"] });
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.events[0].distanceMiles, null);
  assert.equal(r.events[0].lat, null);
  assert.ok(!r.notes.some((n) => n.startsWith("coordless_dropped")), r.notes.join(","));
});

test("age policy: explicit statements parse, ambiguity stays null, donors fill", () => {
  // Explicit statements in Ticketmaster free text.
  assert.equal(parseAgeRestriction("This event is 21 and over."), "21+");
  assert.equal(parseAgeRestriction("18+ event. Doors 7pm."), "18+");
  assert.equal(parseAgeRestriction("Ages 16+ admitted."), "16+");
  assert.equal(parseAgeRestriction("All ages welcome."), "All ages");
  assert.equal(parseAgeRestriction(null, "Please Note: this event is 13+."), "13+");
  // "21+ to drink" is the bar, not admission — the all-ages claim stands.
  assert.equal(parseAgeRestriction("All ages. 21+ to drink with valid ID."), "All ages");
  // Nothing stated -> nothing shown. Never guess.
  assert.equal(parseAgeRestriction("Doors at 7, show at 8."), null);
  assert.equal(parseAgeRestriction(""), null);
  assert.equal(parseAgeRestriction(null, undefined), null);
  assert.equal(parseAgeRestriction("Tickets from $25, ages vary"), null);
  // Structured flag: true -> 21+ (US legal drinking age); false proves
  // nothing and must NOT become "All ages".
  assert.equal(ticketmasterAgeRestriction({ ageRestrictions: { legalAgeEnforced: true } }), "21+");
  assert.equal(ticketmasterAgeRestriction({ ageRestrictions: { legalAgeEnforced: false } }), null);
  assert.equal(ticketmasterAgeRestriction({}), null);
  // Explicit text beats the flag.
  assert.equal(ticketmasterAgeRestriction({ info: "This event is 18+", ageRestrictions: { legalAgeEnforced: true } }), "18+");
  // Server backfill: a discarded duplicate donates only into a null slot.
  const retained = { ageRestriction: null, ageRestrictionSource: null };
  backfillAgeRestriction(retained, { ageRestriction: "21+", ageRestrictionSource: "Ticketmaster" });
  assert.equal(retained.ageRestriction, "21+");
  assert.equal(retained.ageRestrictionSource, "Ticketmaster");
  const stated = { ageRestriction: "18+", ageRestrictionSource: "Ticketmaster" };
  backfillAgeRestriction(stated, { ageRestriction: "21+", ageRestrictionSource: "Ticketmaster" });
  assert.equal(stated.ageRestriction, "18+");
  // Client merge: the winner's stated policy wins; a silent winner takes
  // the loser's stated one; two silent records stay silent.
  const base = { artist: "Test Artist", name: "Test Artist", date: "2026-12-20",
    venue: "The Venue", city: "Phoenix", state: "AZ", time: "20:00",
    isFestival: false, festivalBasis: "none", festivalSignals: [],
    artists: ["Test Artist"], lineupCount: 1, lineupSources: [], price: null };
  const silent = { ...base, ageRestriction: null, ageRestrictionSource: null };
  const aged = { ...base, ageRestriction: "21+", ageRestrictionSource: "Ticketmaster" };
  assert.equal(mergeEvents(silent, aged).ageRestriction, "21+");
  assert.equal(mergeEvents(aged, silent).ageRestriction, "21+");
  assert.equal(mergeEvents(silent, { ...silent }).ageRestriction, null);
});
