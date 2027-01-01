// Geo-pair selection in mergeEvents (zz-five-discard-shapes-1659 point 5 /
// zz-hasgeopair-helper-1659 client rows): a pair is one value, never spliced.
// Run: node --test src/encore-merge.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeEvents, hasGeoPair } from "./encore-merge.js";

const ev = (over = {}) => ({
  name: "Test Artist", artist: "Test Artist", artists: ["Test Artist"],
  venue: "The Venue", city: "Tempe", state: "AZ", date: "2026-12-20",
  time: "20:00", endDate: null, url: "https://example.com/show",
  source: "Songkick", image: null, isFestival: false, festivalBasis: "none",
  festivalSignals: [], editionYear: null, vlogEligible: false,
  lat: null, lng: null, distanceMiles: null,
  price: null, priceSource: null, priceUrl: null, priceFrom: true,
  soldOut: null, ...over,
});

test("hasGeoPair client copy matches server predicate classes", () => {
  assert.equal(hasGeoPair({ lat: 1, lng: 2 }), true);
  assert.equal(hasGeoPair({ lat: 999, lng: -999 }), false); // range (§3.5)
  assert.equal(hasGeoPair({ lat: 91, lng: 2 }), false);
  assert.equal(hasGeoPair({ lat: 1, lng: 181 }), false);
  for (const v of [0, -0, null, undefined, NaN, Infinity, "1", true, {}, []]) {
    assert.equal(hasGeoPair({ lat: v, lng: 2 }), false);
    assert.equal(hasGeoPair({ lat: 1, lng: v }), false);
  }
  assert.equal(hasGeoPair(null), false);
  assert.equal(hasGeoPair("x"), false);
});

test("mergeEvents geo: lat-only winner + lng-only loser => null pair, no splice (F11)", () => {
  const m = mergeEvents(ev({ lat: 1, lng: null }), ev({ lat: null, lng: 2 }));
  assert.deepEqual([m.lat, m.lng], [null, null]);
  const mirror = mergeEvents(ev({ lat: null, lng: 2 }), ev({ lat: 1, lng: null }));
  assert.deepEqual([mirror.lat, mirror.lng], [null, null]);
  for (const bad of [{ lat: 0, lng: 0 }, { lat: NaN, lng: 2 },
      { lat: 91, lng: 2 }, { lat: undefined, lng: 2 }]) {
    const out = mergeEvents(ev(bad), ev(bad));
    assert.deepEqual([out.lat, out.lng, out.geoSource], [null, null, null]);
  }
});

test("mergeEvents geo: incomplete winner takes loser pair verbatim, distance nulled", () => {
  const m = mergeEvents(
    ev({ lat: 1, lng: null, distanceMiles: 42 }),
    ev({ lat: 3, lng: 4, distanceMiles: 7 }));
  assert.deepEqual([m.lat, m.lng], [3, 4]); // winner lat discarded, not kept
  assert.equal(m.distanceMiles, null); // never the loser's distance
  const n = mergeEvents(ev(), ev({ lat: 3, lng: 4, distanceMiles: 7 }));
  assert.deepEqual([n.lat, n.lng], [3, 4]);
  assert.equal(n.distanceMiles, null);
});

test("mergeEvents geo: complete winner keeps pair and distance; neither complete keeps winner", () => {
  const m = mergeEvents(
    ev({ lat: 1, lng: 2, distanceMiles: 42 }),
    ev({ lat: 3, lng: 4, distanceMiles: 7 }));
  assert.deepEqual([m.lat, m.lng], [1, 2]);
  assert.equal(m.distanceMiles, 42);
  const n = mergeEvents(ev(), ev());
  assert.deepEqual([n.lat, n.lng], [null, null]);
  assert.equal(n.distanceMiles, null);
});

// --- Dedupe pass 1 two-show collapse (F1, zz-id-collision-state-1705) ---
import { dedupeEvents } from "./encore-merge.js";

const show = (over = {}) => ev({
  id: "sk:x", name: "Act A", artist: "Act A", artists: ["Act A"],
  venue: "Venue One", city: "Phoenix", state: "AZ",
  date: "2027-01-20", time: "20:00", ...over,
});

test("dedupe pass1: two venues/times/cities same artist+date stay 2", () => {
  const out = dedupeEvents([
    show(),
    show({ id: "tm:y", source: "Ticketmaster", venue: "Venue Two", city: "Tempe", time: "22:00" }),
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((e) => e.venue).sort(), ["Venue One", "Venue Two"]);
});

test("dedupe pass1: matinee + evening same venue stay 2", () => {
  const out = dedupeEvents([
    show({ time: "14:00" }),
    show({ id: "tm:y", source: "Ticketmaster", time: "20:00" }),
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((e) => e.time), ["14:00", "20:00"]);
});

test("dedupe pass1: 'The Act A' vs 'Act A' in different cities stay 2", () => {
  const out = dedupeEvents([
    show({ artist: "The Act A", name: "The Act A", artists: ["The Act A"] }),
    show({ id: "tm:y", source: "Ticketmaster", venue: "Venue Three", city: "Tucson" }),
  ]);
  assert.equal(out.length, 2);
});

test("dedupe pass1: same venue name, different states stay 2", () => {
  const out = dedupeEvents([
    show({ city: "Portland", state: "OR" }),
    show({ id: "tm:y", source: "Ticketmaster", city: "Portland", state: "ME" }),
  ]);
  assert.equal(out.length, 2);
});

test("dedupe: same show across sources still merges to 1", () => {
  const out = dedupeEvents([
    show(),
    show({ id: "tm:y", source: "Ticketmaster", image: "https://img/x.jpg", price: 42 }),
    // suburb filing + doors-vs-showtime drift, same venue: still one show
    show({ id: "jb:z", source: "JamBase", city: "Avondale", time: "19:30" }),
    // unconfirmed time + TBA venue in same city: still one show
    show({ id: "eb:w", source: "Eventbrite", venue: "Venue TBA", time: null }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].image, "https://img/x.jpg");
  assert.equal(out[0].price, 42);
});

// --- Venue-name containment (2027-01-01): one room, short + long name ---
test("dedupe: truncated venue name merges into the full one (Roosevelt)", () => {
  // Live Phoenix 2027-01-01: Songkick "Roosevelt Row Marketplace" vs
  // JamBase "Roosevelt", same Will Clarke 4 PM show listed twice.
  // Token Jaccard is 1/3 (< 0.4); containment is what makes them one.
  const out = dedupeEvents([
    show({ id: "sk:1", artist: "Will Clarke", name: "Will Clarke", artists: ["Will Clarke"],
      venue: "Roosevelt Row Marketplace", date: "2027-01-01", time: "16:00",
      url: "https://www.songkick.com/concerts/43553353-will-clarke-at-roosevelt-row-marketplace" }),
    show({ id: "jb:2", source: "JamBase", artist: "Will Clarke", name: "Will Clarke",
      artists: ["Will Clarke"], venue: "Roosevelt", date: "2027-01-01", time: "16:00",
      url: "https://www.jambase.com/show/will-clarke-roosevelt-20270101",
      ticketSource: "JamBase" }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].venue, "Roosevelt Row Marketplace");
  const urls = [out[0].url, out[0].altUrl].sort();
  assert.deepEqual(urls, [
    "https://www.jambase.com/show/will-clarke-roosevelt-20270101",
    "https://www.songkick.com/concerts/43553353-will-clarke-at-roosevelt-row-marketplace",
  ]);
  assert.equal(out[0].altTicketSource, "JamBase");
});

test("dedupe: containment does not over-merge different rooms", () => {
  // Same artist, same time, genuinely different venue: stays 2.
  const two = dedupeEvents([
    show({ id: "sk:1", artist: "Will Clarke", name: "Will Clarke", artists: ["Will Clarke"],
      venue: "Roosevelt Row Marketplace", date: "2027-01-01", time: "16:00" }),
    show({ id: "jb:2", source: "JamBase", artist: "Will Clarke", name: "Will Clarke",
      artists: ["Will Clarke"], venue: "Valley Bar", date: "2027-01-01", time: "16:00" }),
  ]);
  assert.equal(two.length, 2);
  // Near-miss name sharing one token but no containment and weak
  // Jaccard ("Row House" vs "Roosevelt Row Marketplace"): stays 2.
  const nearMiss = dedupeEvents([
    show({ id: "sk:1", artist: "Will Clarke", name: "Will Clarke", artists: ["Will Clarke"],
      venue: "Roosevelt Row Marketplace", date: "2027-01-01", time: "16:00" }),
    show({ id: "jb:2", source: "JamBase", artist: "Will Clarke", name: "Will Clarke",
      artists: ["Will Clarke"], venue: "Row House", date: "2027-01-01", time: "16:00" }),
  ]);
  assert.equal(nearMiss.length, 2);
});

// --- Hybrid price tuple atomicity (zz-hybrid-record-1900 H1/H2/B1) ---
test("hybrid T1: loser Dice tuple travels whole onto Songkick winner", () => {
  const m = mergeEvents(ev(), ev({ source: "Dice", price: 42, priceSource: "Dice",
    priceUrl: "https://dice.fm/event/x", priceFrom: true }));
  assert.deepEqual([m.source, m.price, m.priceSource, m.priceUrl, m.priceFrom],
    ["Songkick", 42, "Dice", "https://dice.fm/event/x", true]);
});
test("hybrid T2: winner price w/ null source/url borrows nothing from loser", () => {
  const m = mergeEvents(
    ev({ source: "Dice", price: 42, priceSource: null, priceUrl: null, priceFrom: false }),
    ev({ price: 62, priceSource: "Vivid Seats", priceUrl: "https://www.vividseats.com/x", priceFrom: true }));
  assert.deepEqual([m.price, m.priceSource, m.priceUrl, m.priceFrom], [42, null, null, false]);
});
test("hybrid H2: sold-out donor carried, not winner source", () => {
  const m = mergeEvents(ev(), ev({ source: "Dice", soldOut: true, soldOutSource: "Dice" }));
  assert.deepEqual([m.soldOut, m.soldOutSource], [true, "Dice"]);
  const n = mergeEvents(ev({ soldOut: true, soldOutSource: "Songkick" }),
    ev({ source: "Dice", soldOut: true, soldOutSource: "Dice" }));
  assert.equal(n.soldOutSource, "Songkick");
});
test("hybrid T5: festival URL swap carries ticketSource (StubHub resale)", () => {
  const m = mergeEvents(
    ev({ source: "JamBase", isFestival: true, festivalBasis: "source-type",
      url: "https://www.jambase.com/festival/x" }),
    ev({ source: "StubHub", url: "https://www.stubhub.com/event/x" }));
  assert.deepEqual([m.source, m.url, m.ticketSource],
    ["JamBase", "https://www.stubhub.com/event/x", "StubHub"]);
  const n = mergeEvents(ev(), ev({ source: "Dice" }));
  assert.equal(n.ticketSource, "Songkick"); // no swap: winner's own
});

// ---- Provenance tags Phase 1 (zz-provenance-tags-1800.md) ----
test("mergeEvents provenance: geoSource follows pair donor, labels keep winner tags", () => {
  // Winner coord-less + loser venue pair: loser pair + venue tag,
  // winner label/tags retained.
  const m = mergeEvents(
    ev({ citySource: "defaulted", stateSource: "defaulted", geoSource: null }),
    ev({ lat: 3, lng: 4, geoSource: "venue", citySource: "asserted" }));
  assert.deepEqual([m.lat, m.lng, m.geoSource], [3, 4, "venue"]);
  assert.deepEqual([m.citySource, m.stateSource], ["defaulted", "defaulted"]);
  // Winner legacy centroid pair (in lat/lng) + loser venue pair:
  // venue pair wins lat/geoSource; centroid survives as centroid.
  const n = mergeEvents(
    ev({ lat: 1, lng: 2, geoSource: "city-centroid", citySource: "asserted", stateSource: "asserted" }),
    ev({ lat: 3, lng: 4, geoSource: "venue" }));
  assert.deepEqual([n.lat, n.geoSource, n.citySource, n.centroidLat],
    [3, "venue", "asserted", 1]);
  // Half-pair winner + complete loser: no splice, loser tag.
  const h = mergeEvents(ev({ lat: 1, lng: null, geoSource: "venue" }),
    ev({ lat: 3, lng: 4, geoSource: "city-centroid" }));
  assert.deepEqual([h.lat, h.lng, h.geoSource, h.centroidLat],
    [null, null, null, 3]); // centroid donor never becomes venue pair
  // Neither complete: partial pairs null atomically, geoSource null.
  const p = mergeEvents(ev({ lat: 1, lng: null, geoSource: "venue" }),
    ev({ lat: null, lng: 2, geoSource: "venue" }));
  assert.deepEqual([p.lat, p.lng, p.geoSource], [null, null, null]);
  // Legacy/junk tags null, never pass through.
  const j = mergeEvents(ev({ citySource: "Asserted", stateSource: 7, geoSource: "venue " }),
    ev({ lat: 3, lng: 4, geoSource: "venue" }));
  assert.deepEqual([j.citySource, j.stateSource, j.geoSource], [null, null, "venue"]);
  const legacy = mergeEvents(ev(), ev());
  assert.deepEqual([legacy.citySource, legacy.stateSource, legacy.geoSource],
    [null, null, null]);
});

// --- Merge parity 2210 (zz-eventbrite-state-1725 + zz-dice-state-1725) ---
test("parity: photo'd Eventbrite never promotes over imageless Songkick (both orders)", () => {
  const sk = show({ id: "sk:1" });
  const eb = show({ id: "eb:1", source: "Eventbrite",
    name: "Act A Live In Phoenix", artist: "Act A",
    image: "https://img.example/eb-flyer.jpg",
    url: "https://www.eventbrite.com/e/1" });
  for (const order of [[sk, eb], [eb, sk]]) {
    const out = dedupeEvents(order.map((e) => ({ ...e })));
    assert.equal(out.length, 1);
    assert.equal(out[0].source, "Songkick"); // richer record wins
    assert.equal(out[0].image, "https://img.example/eb-flyer.jpg"); // photo inherited
    assert.equal(out[0].url, sk.url);
  }
});
test("parity: Eventbrite photo vs imageless Dice — Dice wins, tuple+soldOut carry", () => {
  const out = dedupeEvents([
    show({ id: "eb:1", source: "Eventbrite", image: "https://img.example/eb.jpg" }),
    show({ id: "dice:1", source: "Dice", price: 42, priceSource: "Dice",
      priceUrl: "https://dice.fm/event/x", priceFrom: true,
      soldOut: true, soldOutSource: "Dice" }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].source, "Dice");
  assert.deepEqual([out[0].price, out[0].priceSource, out[0].priceUrl],
    [42, "Dice", "https://dice.fm/event/x"]);
  assert.deepEqual([out[0].soldOut, out[0].soldOutSource], [true, "Dice"]);
  assert.equal(out[0].image, "https://img.example/eb.jpg");
});
test("parity: Eventbrite vs Eventbrite keeps image preference", () => {
  const out = dedupeEvents([
    show({ id: "eb:1", source: "Eventbrite" }),
    show({ id: "eb:2", source: "Eventbrite", image: "https://img.example/eb2.jpg" }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "eb:2");
  assert.equal(out[0].image, "https://img.example/eb2.jpg");
});
test("parity: soldOut tri-state true>false>null, source follows true side", () => {
  const nn = mergeEvents(ev(), ev({ source: "Dice" }));
  assert.deepEqual([nn.soldOut, nn.soldOutSource], [null, null]); // not invented false
  const fn = mergeEvents(ev({ soldOut: false }), ev({ source: "Dice" }));
  assert.deepEqual([fn.soldOut, fn.soldOutSource], [false, null]);
  const nf = mergeEvents(ev(), ev({ source: "Dice", soldOut: false }));
  assert.deepEqual([nf.soldOut, nf.soldOutSource], [false, null]);
  const ft = mergeEvents(ev({ soldOut: false }),
    ev({ source: "Dice", soldOut: true, soldOutSource: "Dice" }));
  assert.deepEqual([ft.soldOut, ft.soldOutSource], [true, "Dice"]);
});
test("parity: stale priceSource on null-price winner cannot block Dice tuple", () => {
  const m = mergeEvents(
    ev({ price: null, priceSource: "Vivid Seats", priceUrl: "https://www.vividseats.com/stale" }),
    ev({ source: "Dice", price: 42, priceSource: "Dice",
      priceUrl: "https://dice.fm/event/x", priceFrom: false }));
  assert.deepEqual([m.price, m.priceSource, m.priceUrl, m.priceFrom],
    [42, "Dice", "https://dice.fm/event/x", false]);
});
test("parity: widened key discriminates city/state and time bucket", () => {
  // Same artist/date/venue/time, different city+state: two shows.
  assert.equal(dedupeEvents([
    show({ city: "Phoenix", state: "AZ" }),
    show({ id: "tm:y", source: "Ticketmaster", city: "Las Vegas", state: "NV" }),
  ]).length, 2);
  // Same venue/city/state, shows >90 min apart: two performances.
  assert.equal(dedupeEvents([
    show({ time: "19:00" }),
    show({ id: "tm:y", source: "Ticketmaster", time: "21:30" }),
  ]).length, 2);
});

// ---- Maps slice 2: nullable locality merge (zz-maps-fix-1805 §5.4) ----
test("mergeEvents locality: null-city winner takes loser city+state+tags whole", () => {
  const m = mergeEvents(
    ev({ venue: null, city: null, state: "AZ", citySource: null, stateSource: "asserted" }),
    ev({ venue: "Club", city: "Avondale", state: "AZ",
      citySource: "asserted", stateSource: "asserted" }));
  assert.deepEqual([m.venue, m.city, m.state, m.citySource],
    ["Club", "Avondale", "AZ", "asserted"]);
  // Both null city: stays null, winner state kept, no invented city.
  const n = mergeEvents(ev({ city: null }), ev({ city: null, state: null }));
  assert.deepEqual([n.city, n.state], [null, "AZ"]);
});
test("dedupe: null-city TBA records do not bridge as same-city", () => {
  const out = dedupeEvents([
    show({ id: "eb:1", source: "Eventbrite", venue: null, city: null, state: null }),
    show({ id: "sh:2", source: "StubHub", venue: null, city: null, state: null }),
  ]);
  assert.equal(out.length, 2);
});

// ---- Credited-source union (zz-coverage-persource-spec §3.2) ----
test("mergeEvents _srcs: set-union of tags, missing => [], never inferred from source", () => {
  const m = mergeEvents(
    ev({ _srcs: ["songkick", "dice"] }),
    ev({ source: "Dice", _srcs: ["dice", "jambase"] }));
  assert.deepEqual([...m._srcs].sort(), ["dice", "jambase", "songkick"]);
  // Untagged direct callers get no fabricated credit, even when the
  // row's own source names a lane.
  assert.deepEqual(
    mergeEvents(ev({ source: "Dice" }), ev({ source: "Songkick" }))._srcs, []);
  // Non-array / junk tags earn nothing.
  assert.deepEqual(
    mergeEvents(ev({ _srcs: "dice" }), ev({ _srcs: [42, "", null] }))._srcs, []);
  assert.deepEqual(
    mergeEvents(ev({ _srcs: ["dice"] }), ev())._srcs, ["dice"]);
});

test("dedupe _srcs: pass 1 merge and pass 2 merge both preserve the union", () => {
  // Pass 1: same artist|date, compatible venue/time/locality.
  const pass1 = dedupeEvents([
    show({ _srcs: ["songkick"] }),
    show({ id: "dice:x", source: "Dice", _srcs: ["dice"] }),
  ]);
  assert.equal(pass1.length, 1);
  assert.deepEqual([...pass1[0]._srcs].sort(), ["dice", "songkick"]);
  // Pass 2 only: different artist strings (pass-1 buckets differ),
  // same date/venue with a shared distinctive artist token.
  const pass2 = dedupeEvents([
    show({ artist: "Alpha Wolves", name: "Alpha Wolves", _srcs: ["songkick"] }),
    show({ id: "dice:y", source: "Dice", artist: "Wolves Alpha",
      name: "Wolves Alpha", _srcs: ["dice"] }),
  ]);
  assert.equal(pass2.length, 1);
  assert.deepEqual([...pass2[0]._srcs].sort(), ["dice", "songkick"]);
  // Unmerged tagged row keeps its tag through the pass-2 spread.
  const solo = dedupeEvents([show({ _srcs: ["jambase"] })]);
  assert.deepEqual(solo[0]._srcs, ["jambase"]);
});

// ---- Placeholder convergence M1+M2 (zz-placeholder-followups-0210 §2,
// PV-43/PV-44). Tier M governs merge bridging/donor/tokens only; stored
// saved-data healing stays Tier S elsewhere. M3 atomicity below.
// Divergence rows: local regexes said real, Tier M says placeholder.
const PLACEHOLDER_DIVERGENCE = [
  "Secret Location", "Unknown", "Location TBA", "Venue TBA (Main Room)",
  "T.B.A.", "N/A", "None", "To Be Confirmed", "Unknown - Main Room",
];

test("PV-43: Tier-M placeholder venues bridge pass 1 within one city", () => {
  for (const venue of PLACEHOLDER_DIVERGENCE) {
    // Placeholder record is the Songkick winner, so the merged venue
    // must also come from the real-venue loser (donor, M2).
    const out = dedupeEvents([
      show({ venue }),
      show({ id: "tm:y", source: "Ticketmaster", venue: "Example Hall" }),
    ]);
    assert.equal(out.length, 1, venue);
    assert.equal(out[0].venue, "Example Hall", venue);
  }
  // Same-city gate unchanged: bridging never crosses cities.
  for (const venue of ["Secret Location", "Unknown"]) {
    const out = dedupeEvents([
      show({ venue }),
      show({ id: "tm:y", source: "Ticketmaster", venue: "Example Hall",
        city: "Tempe" }),
    ]);
    assert.equal(out.length, 2, venue);
  }
});

test("M2 donor: placeholder winner takes loser venue; real head+space winner stays", () => {
  for (const venue of [...PLACEHOLDER_DIVERGENCE, null, ""]) {
    const m = mergeEvents(ev({ venue }), ev({ venue: "Example Hall" }));
    assert.equal(m.venue, "Example Hall", String(venue));
  }
  // Head + plain space is a real name (incl. accepted residual
  // "Venue TBA Main Room"): winner remains its own donor.
  for (const venue of ["TBA Brooklyn", "Unknown Pleasures",
      "Venue TBA Main Room", "Example Hall"]) {
    const m = mergeEvents(ev({ venue }), ev({ venue: "Other Hall" }));
    assert.equal(m.venue, venue, venue);
  }
});

test("PV-44: placeholder venues contribute no venue tokens in pass 2", () => {
  // Different pass-1 buckets, shared distinctive artist token: only a
  // venue-token match could merge these, and placeholders have none.
  const pair = (venueA, venueB) => dedupeEvents([
    show({ artist: "Alpha Wolves", name: "Alpha Wolves", venue: venueA }),
    show({ id: "tm:y", source: "Ticketmaster", artist: "Wolves Alpha",
      name: "Wolves Alpha", venue: venueB }),
  ]);
  assert.equal(pair("Venue TBA", "TBA").length, 2);
  // One-sided: identical words, but the placeholder side is tokenless.
  assert.equal(pair("Secret Location", "Secret Location Hall").length, 2);
});

test("placeholder convergence: real head+space venues do not bridge pass 1", () => {
  for (const venue of ["TBA Brooklyn", "Unknown Pleasures",
      "Venue TBA Main Room"]) {
    const out = dedupeEvents([
      show({ venue }),
      show({ id: "tm:y", source: "Ticketmaster", venue: "Example Hall" }),
    ]);
    assert.equal(out.length, 2, venue);
  }
});

// ---- M3 atomic place donor, Option A+ (zz-merge-atomicity-m3-0220,
// PV-45/PV-46). Venue+city+state+tags from ONE record: complete
// winner, else complete loser, else winner stands. H3 geo rider
// not included. Winner/loser below are post-festRank (tie -> a).
import { mapsLinks } from "./encore-maps.js";

test("PV-45 (F01): placeholder winner + complete loser adopts loser place whole", () => {
  const m = mergeEvents(
    ev({ venue: "Venue TBA", city: "Phoenix", state: "AZ",
      citySource: "defaulted", stateSource: "defaulted" }),
    ev({ venue: "Example Hall", city: "Avondale", state: "AZ",
      citySource: "asserted", stateSource: "asserted" }));
  // Avondale stays Avondale: never Example Hall spliced onto Phoenix.
  assert.deepEqual([m.venue, m.city, m.state, m.citySource, m.stateSource],
    ["Example Hall", "Avondale", "AZ", "asserted", "asserted"]);
  const links = mapsLinks(m);
  assert.ok(links.google.href.includes(encodeURIComponent("Example Hall, Avondale, AZ")));
  assert.ok(!links.google.href.includes("Phoenix"));
});

test("PV-46 (F02/F10/F11/F18/F20): incomplete loser never splices; winner stands", () => {
  // F02: loser real venue, null city -> winner placeholder + locality.
  const f02 = mergeEvents(
    ev({ venue: "Venue TBA", city: "Phoenix" }),
    ev({ venue: "Example Hall", city: null }));
  assert.deepEqual([f02.venue, f02.city], ["Venue TBA", "Phoenix"]);
  assert.equal(mapsLinks(f02), null);
  // F10: loser city is itself placeholder.
  const f10 = mergeEvents(
    ev({ venue: "Venue TBA", city: "Phoenix" }),
    ev({ venue: "Example Hall", city: "TBA" }));
  assert.deepEqual([f10.venue, f10.city], ["Venue TBA", "Phoenix"]);
  assert.equal(mapsLinks(f10), null);
  // F11/F18: winner placeholder string kept, not the loser's.
  for (const loserVenue of ["TBA", null]) {
    const m = mergeEvents(
      ev({ venue: "Venue TBA", city: "Phoenix" }),
      ev({ venue: loserVenue, city: "Avondale" }));
    assert.deepEqual([m.venue, m.city], ["Venue TBA", "Phoenix"], String(loserVenue));
    assert.equal(mapsLinks(m), null);
  }
  // F20: neither complete, both city null -> winner state kept.
  const f20 = mergeEvents(
    ev({ venue: "Venue TBA", city: null, state: "AZ" }),
    ev({ venue: "Example Hall", city: null, state: null }));
  assert.deepEqual([f20.venue, f20.city, f20.state], ["Venue TBA", null, "AZ"]);
  assert.equal(mapsLinks(f20), null);
});

test("M3 A+ adoption rows (F06/F07/F08/F09/F12): complete loser place whole", () => {
  const rows = [
    // [winner venue/city, loser venue/city, expected venue/city]
    [["Venue TBA", "Phoenix"], ["Example Hall", "Phoenix"], ["Example Hall", "Phoenix"]], // F06 same-city
    [["Venue TBA", null], ["Example Hall", "Avondale"], ["Example Hall", "Avondale"]], // F07
    [["Secret Location", "Phoenix"], ["Example Hall", "Avondale"], ["Example Hall", "Avondale"]], // F08
    [["Example Hall", "TBA"], ["Example Hall", "Avondale"], ["Example Hall", "Avondale"]], // F09 same venue, city gain
    [[null, "Phoenix"], ["Example Hall", "Avondale"], ["Example Hall", "Avondale"]], // F12
  ];
  for (const [[wv, wc], [lv, lc], expected] of rows) {
    const m = mergeEvents(ev({ venue: wv, city: wc }), ev({ venue: lv, city: lc }));
    assert.deepEqual([m.venue, m.city], expected, `${wv}/${wc} + ${lv}/${lc}`);
    assert.ok(mapsLinks(m).google.href.includes(encodeURIComponent(expected[1])));
  }
});

test("M3 A+ winner-stands rows (F03/F04/F05/F13/F19 + keeper): no city borrowing", () => {
  const rows = [
    [["Example Hall", "Phoenix"], ["Venue TBA", "Avondale"], ["Example Hall", "Phoenix"]], // F03
    [["Example Hall", "Phoenix"], ["Example Hall", "Avondale"], ["Example Hall", "Phoenix"]], // F13 winner-asserted
    [["Example Hall", "Phoenix"], ["Other Hall", "Avondale"], ["Example Hall", "Phoenix"]], // F19
    // F04/F05 cost rows: real winner venue, null city. The borrowed
    // Avondale label was never asserted for this venue, and a
    // different complete loser venue must not replace it either.
    [["Example Hall", null], ["Venue TBA", "Avondale"], ["Example Hall", null]], // F04
    [["Example Hall", null], ["Other Hall", "Avondale"], ["Example Hall", null]], // F05
    [["TBA Brooklyn", "Phoenix"], ["Other Hall", "Avondale"], ["TBA Brooklyn", "Phoenix"]], // keeper
  ];
  for (const [[wv, wc], [lv, lc], expected] of rows) {
    const m = mergeEvents(ev({ venue: wv, city: wc }), ev({ venue: lv, city: lc }));
    assert.deepEqual([m.venue, m.city], expected, `${wv}/${wc} + ${lv}/${lc}`);
    if (expected[1] === null) assert.equal(mapsLinks(m), null, wv);
  }
});

test("M3 festival pass 2: Desert Lights splice shape lands in Avondale", () => {
  const out = dedupeEvents([
    show({ id: "jb:fest", source: "JamBase", name: "Desert Lights",
      artist: "Desert Lights", artists: ["Desert Lights"],
      venue: "Venue TBA", city: "Phoenix",
      isFestival: true, festivalBasis: "source-type" }),
    show({ id: "tm:hall", source: "Ticketmaster", name: "Desert Lights",
      artist: "Desert Lights", artists: ["Desert Lights"],
      venue: "Example Hall", city: "Avondale" }),
  ]);
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].venue, out[0].city, out[0].state],
    ["Example Hall", "Avondale", "AZ"]);
  assert.ok(mapsLinks(out[0]).google.href.includes("Avondale"));
});
