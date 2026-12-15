// Plain-node tests for the shared saved store:
// node --test src/encore-saved-local.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SAVED_KEY,
  LEGACY_SAVED_KEY,
  listSaved,
  toggleSaved,
  isSaved,
  clearSaved,
  importSaved,
  exportSaved,
  subscribeSaved,
  savedIsSessionOnly,
  probeSavedStorage,
  safeHref,
  safePriceHref,
  safeImageSrc,
  validateEvent,
  migrateEventId,
  eventsMatch,
  createSavedMatcher,
  _resetSavedForTests,
} from "./encore-saved-local.js";

const ev = (over = {}) => ({
  id: "sk:the band|2027-01-20|the van buren|20:00|phoenix|AZ",
  name: "The Band",
  artist: "The Band",
  venue: "The Van Buren",
  city: "Phoenix",
  state: "AZ",
  date: "2027-01-20",
  time: "20:00",
  endDate: null,
  url: "https://www.songkick.com/concerts/123-the-band",
  source: "Songkick",
  artists: [],
  lineupStatus: "headliner-only",
  lineupSources: [],
  lat: null,
  lng: null,
  image: null,
  isFestival: false,
  festivalBasis: "none",
  festivalSignals: [],
  lineupCount: null,
  editionYear: null,
  vlogEligible: false,
  distanceMiles: null,
  price: null,
  priceSource: null,
  priceUrl: null,
  soldOut: false,
  soldOutSource: null,
  priceFrom: true,
  ...over,
});

function mockStorage(seed = {}, { failSet = false } = {}) {
  const store = new Map(Object.entries(seed));
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      if (failSet) throw new Error("QuotaExceededError");
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k),
  };
  _resetSavedForTests();
  return store;
}
const teardown = () => {
  delete globalThis.localStorage;
  _resetSavedForTests();
};

test("legacy merge: canonical written, legacy deleted only after read-back", () => {
  const legacy = [ev({ id: "sk:the band|2027-01-20|the van buren|20:00" })]; // pre-fix 4 seg
  const store = mockStorage({ [LEGACY_SAVED_KEY]: JSON.stringify(legacy) });
  try {
    const { events } = listSaved();
    assert.equal(events.length, 1);
    // ID migrated to 6-segment city/state form.
    assert.equal(events[0].id, "sk:the band|2027-01-20|the van buren|20:00|phoenix|AZ");
    const doc = JSON.parse(store.get(SAVED_KEY));
    assert.equal(doc.version, 1);
    assert.equal(doc.items.length, 1);
    assert.ok(doc.items[0].savedAt);
    assert.equal(store.has(LEGACY_SAVED_KEY), false);
    // Idempotent: second read changes nothing.
    assert.equal(listSaved().events.length, 1);
  } finally {
    teardown();
  }
});

test("legacy merge write failure: both keys untouched, session-only, hearts work", () => {
  const legacyRaw = JSON.stringify([ev()]);
  const store = mockStorage({ [LEGACY_SAVED_KEY]: legacyRaw }, { failSet: true });
  try {
    assert.equal(listSaved().events.length, 1); // merged in memory
    assert.equal(savedIsSessionOnly(), true);
    assert.equal(store.get(LEGACY_SAVED_KEY), legacyRaw); // untouched
    assert.equal(store.has(SAVED_KEY), false);
    assert.deepEqual(toggleSaved({ event: ev() }), { saved: false }); // one-tap unsave
    assert.equal(listSaved().events.length, 0);
  } finally {
    teardown();
  }
});

test("ID migration per prefix; dice/unknown/new byte-identical; SH null-time kept", () => {
  assert.equal(
    migrateEventId(ev({ id: "eb:the band|2027-01-20|the van buren", source: "Eventbrite" })).id,
    "eb:the band|2027-01-20|the van buren|20:00|phoenix|AZ",
  );
  const shNull = ev({
    id: "sh:the band|2027-01-20|the van buren",
    source: "StubHub",
    url: "https://www.stubhub.com/x",
    time: null,
  });
  assert.equal(migrateEventId(shNull).id, shNull.id);
  const fest = ev({
    id: "jb-fest:decadence",
    name: "Decadence",
    artist: "Decadence",
    isFestival: true,
    source: "JamBase",
    url: "https://www.jambase.com/festival/decadence-arizona?x=1",
  });
  assert.equal(migrateEventId(fest).id, "jb-fest:decadence-arizona|2027-01-20|phoenix|AZ");
  assert.equal(migrateEventId(ev({ id: "dice:abc123" })).id, "dice:abc123");
  assert.equal(migrateEventId(ev({ id: "zz:whatever" })).id, "zz:whatever");
  assert.equal(migrateEventId(ev()).id, ev().id); // already new format
});

test("identity: Portland OR/ME distinct; null-time matches confirmed; two sets distinct", () => {
  const or = ev({ city: "Portland", state: "OR", id: "sk:a|2027-01-20|v|20:00|portland|OR" });
  const me = ev({ city: "Portland", state: "ME", id: "sk:a|2027-01-20|v|20:00|portland|ME" });
  assert.equal(eventsMatch(or, me), false);
  const unconfirmed = ev({ time: null, id: "sh:the band|2027-01-20|the van buren" });
  assert.equal(eventsMatch(unconfirmed, ev()), true); // heart lights
  assert.equal(eventsMatch(ev({ time: "18:00" }), ev({ time: "21:00" })), false);
  // Cross-source flip still matches.
  assert.equal(eventsMatch(ev(), ev({ id: "tm:x", source: "Ticketmaster" })), true);
  // Festival venue drift matches on festival key.
  const f1 = ev({ isFestival: true, name: "Decadence", artist: "Decadence", venue: "Phoenix Raceway" });
  const f2 = ev({ isFestival: true, name: "Decadence", artist: "Decadence", venue: "Avondale" });
  assert.equal(eventsMatch(f1, f2), true);
});

test("matcher agrees with eventsMatch/id on fixtures", () => {
  const saved = [ev(), ev({ time: null, artist: "Other", name: "Other", id: "sh:o" })];
  const match = createSavedMatcher(saved);
  for (const probe of [
    ev(),
    ev({ id: "tm:other", source: "Ticketmaster" }),
    ev({ artist: "Other", name: "Other", time: "19:00", id: "sk:o2" }),
    ev({ artist: "Nope", name: "Nope", id: "sk:n" }),
    ev({ city: "Portland", state: "ME" }),
  ]) {
    const brute = saved.some((s) => s.id === probe.id || eventsMatch(s, probe));
    assert.equal(match(probe), brute, probe.id);
  }
});

test("transition + cross-source dupes collapse; one-tap unsave removes all", () => {
  const oldRow = ev({ id: "sk:the band|2027-01-20|the van buren|20:00" });
  const tmRow = ev({
    id: "tm:the band|2027-01-20|the van buren|20:00|phoenix|AZ",
    source: "Ticketmaster",
    url: "https://www.ticketmaster.com/event/1",
  });
  const store = mockStorage({
    [SAVED_KEY]: JSON.stringify({
      version: 1,
      updatedAt: "2026-12-14T00:00:00.000Z",
      importedAt: null,
      items: [
        { savedAt: "2026-12-01T00:00:00.000Z", event: oldRow },
        { savedAt: "2026-12-02T00:00:00.000Z", event: tmRow },
      ],
    }),
  });
  try {
    assert.equal(listSaved().events.length, 1); // deduped on read
    assert.equal(isSaved(ev()), true);
    assert.deepEqual(toggleSaved({ event: ev() }), { saved: false });
    assert.equal(listSaved().events.length, 0);
    assert.equal(JSON.parse(store.get(SAVED_KEY)).items.length, 0);
  } finally {
    teardown();
  }
});

test("poison fixtures: bad url drops item, bad priceUrl/image nulled, sibling survives", () => {
  const poisoned = [
    ev({ id: "sk:bad1", artist: "Bad1", priceUrl: "javascript:alert(1)", image: "data:image/svg+xml,x" }),
    ev({ id: "sk:bad2", artist: "Bad2", url: "https://www.songkick.com@evil.example/" }),
    ev({ id: "sk:bad3", artist: "Bad3", url: "data:text/html,hi" }),
    ev({ id: "sk:bad4", artist: "Bad4", url: "http://www.songkick.com/x" }),
    ev({ id: "sk:bad5", artist: "Bad5", url: "//www.songkick.com/x" }),
    ev({ id: "sk:bad6", artist: "Bad6", url: "https://www.songkick.com:8443/x" }),
    ev({ id: "sk:good", artist: "Good Act", name: "Good Act" }),
  ];
  mockStorage({ [LEGACY_SAVED_KEY]: JSON.stringify(poisoned) });
  try {
    const { events } = listSaved();
    assert.deepEqual(events.map((e) => e.artist).sort(), ["Bad1", "Good Act"]);
    const bad1 = events.find((e) => e.artist === "Bad1");
    assert.equal(bad1.priceUrl, null);
    assert.equal(bad1.image, null);
  } finally {
    teardown();
  }
  // Sink guards agree.
  assert.equal(safeHref("javascript:alert(1)", "Songkick"), undefined);
  assert.equal(safeHref("https://www.songkick.com@evil.example/", "Songkick"), undefined);
  assert.equal(safeHref("https://evil.example/", "Songkick"), undefined);
  assert.equal(safeHref("https://www.ticketmaster.com/e/1", "Songkick"), undefined); // wrong source host
  assert.equal(safeHref("https://www.songkick.com/concerts/1", "Songkick"), "https://www.songkick.com/concerts/1");
  assert.equal(safePriceHref("https://www.vividseats.com/x"), "https://www.vividseats.com/x");
  assert.equal(safePriceHref("https://www.ticketmaster.com/x"), undefined);
  assert.equal(validateEvent(ev({ url: "https://example.com/t" })), null); // off-allowlist
});

test("import: same pipeline, re-import of pre-fix export adds 0, poison not stored", () => {
  mockStorage();
  try {
    assert.deepEqual(toggleSaved({ event: ev() }), { saved: true });
    const preFixExport = JSON.stringify({
      version: 1,
      items: [
        { savedAt: "2026-12-01T00:00:00.000Z", event: ev({ id: "sk:the band|2027-01-20|the van buren|20:00" }) },
        { savedAt: "2026-12-01T00:00:00.000Z", event: ev({ id: "sk:x", artist: "X", url: "javascript:alert(1)" }) },
      ],
    });
    assert.deepEqual(importSaved(preFixExport), { added: 0, total: 1 });
    // Export round-trips.
    const exported = exportSaved();
    assert.deepEqual(importSaved(exported), { added: 0, total: 1 });
    assert.throws(() => importSaved("{nope"));
    assert.throws(() => importSaved(JSON.stringify({ version: 2, items: [] })));
  } finally {
    teardown();
  }
});

test("future version: stored bytes untouched, session-only saves still toggle", () => {
  const future = JSON.stringify({ version: 99, items: [] });
  const store = mockStorage({ [SAVED_KEY]: future });
  try {
    assert.deepEqual(toggleSaved({ event: ev() }), { saved: true });
    assert.equal(store.get(SAVED_KEY), future);
    assert.equal(listSaved().events.length, 1);
    assert.equal(savedIsSessionOnly(), true);
    assert.equal(probeSavedStorage(), false);
  } finally {
    teardown();
  }
});

test("corrupt canonical + valid legacy recovers; corrupt alone starts clean", () => {
  const store = mockStorage({
    [SAVED_KEY]: "{nope",
    [LEGACY_SAVED_KEY]: JSON.stringify([ev()]),
  });
  try {
    assert.equal(listSaved().events.length, 1);
    assert.equal(JSON.parse(store.get(SAVED_KEY)).items.length, 1);
    assert.equal(store.has(LEGACY_SAVED_KEY), false);
  } finally {
    teardown();
  }
  mockStorage({ [SAVED_KEY]: "{nope" });
  try {
    assert.equal(listSaved().events.length, 0);
    assert.deepEqual(toggleSaved({ event: ev() }), { saved: true }); // overwrites
  } finally {
    teardown();
  }
});

test("cap: 500 future refuse visibly; past-dated pruned to make room", () => {
  const items = Array.from({ length: 500 }, (_, i) => ({
    savedAt: "2026-12-01T00:00:00.000Z",
    event: ev({ id: `sk:act ${i}|2027-02-01|v|20:00|phoenix|AZ`, artist: `Act ${i}`, name: `Act ${i}`, date: "2027-02-01" }),
  }));
  mockStorage({
    [SAVED_KEY]: JSON.stringify({ version: 1, updatedAt: null, importedAt: null, items }),
  });
  try {
    const r = toggleSaved({ event: ev({ artist: "One More", name: "One More" }) });
    assert.equal(r.saved, false);
    assert.equal(r.full, true);
    assert.equal(listSaved().events.length, 500); // nothing dropped
  } finally {
    teardown();
  }
  items[0].event = ev({ id: "sk:old|2020-01-01|v|20:00|phoenix|AZ", artist: "Old", name: "Old", date: "2020-01-01" });
  mockStorage({
    [SAVED_KEY]: JSON.stringify({ version: 1, updatedAt: null, importedAt: null, items }),
  });
  try {
    assert.deepEqual(toggleSaved({ event: ev({ artist: "One More", name: "One More" }) }), { saved: true });
    const artists = listSaved().events.map((e) => e.artist);
    assert.equal(artists.length, 500);
    assert.ok(!artists.includes("Old"));
    assert.ok(artists.includes("One More"));
  } finally {
    teardown();
  }
});

test("clearSaved names count, empties canonical and merged legacy", () => {
  const store = mockStorage({
    [LEGACY_SAVED_KEY]: JSON.stringify([ev(), ev({ artist: "Two", name: "Two", id: "sk:two|2027-01-21|v|20:00", date: "2027-01-21" })]),
  });
  try {
    assert.deepEqual(clearSaved(), { removed: 2 });
    assert.equal(listSaved().events.length, 0);
    assert.equal(store.has(LEGACY_SAVED_KEY), false);
  } finally {
    teardown();
  }
});

test("cross-tab: storage event clears memory and fires cb for both keys", () => {
  const store = mockStorage();
  const listeners = new Map();
  globalThis.window = {
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t) => listeners.delete(t),
  };
  try {
    toggleSaved({ event: ev() });
    let calls = 0;
    const unsub = subscribeSaved(() => calls++);
    // Other tab unsaves: canonical now empty.
    store.set(SAVED_KEY, JSON.stringify({ version: 1, updatedAt: null, importedAt: null, items: [] }));
    listeners.get("storage")({ key: SAVED_KEY });
    assert.equal(calls, 1);
    assert.equal(listSaved().events.length, 0);
    listeners.get("storage")({ key: "some-prefs-key" });
    assert.equal(calls, 1); // prefs writes don't disturb saves
    unsub();
    assert.equal(listeners.has("storage"), false);
  } finally {
    delete globalThis.window;
    teardown();
  }
});

test("blocked storage probe + no localStorage at all fail open", () => {
  mockStorage({}, { failSet: true });
  try {
    assert.equal(probeSavedStorage(), false);
    assert.equal(savedIsSessionOnly(), true);
    assert.deepEqual(toggleSaved({ event: ev() }), { saved: true });
    assert.equal(listSaved().events.length, 1);
  } finally {
    teardown();
  }
  _resetSavedForTests(); // no global localStorage
  assert.equal(probeSavedStorage(), false);
  assert.deepEqual(toggleSaved({ event: ev() }), { saved: true });
  assert.equal(isSaved(ev()), true);
  teardown();
});

// --- Hybrid tuple atomicity on save/read (zz-hybrid-record-1900 S1/S2) ---
test("hybrid T6: saved Dice tuple intact w/ link; amputated tuple nulled whole", () => {
  const dice = validateEvent(ev({ price: 42, priceSource: "Dice",
    priceUrl: "https://dice.fm/event/x", priceFrom: true }));
  assert.deepEqual([dice.price, dice.priceSource, dice.priceUrl], [42, "Dice", "https://dice.fm/event/x"]);
  for (const bad of [
    ev({ price: 42, priceSource: "Dice", priceUrl: "https://www.vividseats.com/x" }), // seller/link mismatch
    ev({ price: 42, priceSource: null, priceUrl: "https://www.vividseats.com/x" }),   // no seller
    ev({ price: 42, priceSource: "Vivid Seats", priceUrl: null }),                    // no link
    ev({ price: 0, priceSource: "Dice", priceUrl: "https://dice.fm/event/x" }),       // $0 unknown
  ]) {
    const out = validateEvent(bad);
    assert.deepEqual([out.price, out.priceSource, out.priceUrl], [null, null, null]);
  }
  const vivid = validateEvent(ev({ price: 62, priceSource: "Vivid Seats",
    priceUrl: "https://www.vividseats.com/x", priceFrom: true }));
  assert.equal(vivid.price, 62);
});
test("hybrid T5/S2: festival hybrid (JamBase + StubHub url) survives validation", () => {
  const out = validateEvent(ev({ source: "JamBase", ticketSource: "StubHub",
    url: "https://www.stubhub.com/event/x", isFestival: true, festivalBasis: "source-type" }));
  assert.ok(out);
  assert.deepEqual([out.source, out.ticketSource, out.url],
    ["JamBase", "StubHub", "https://www.stubhub.com/event/x"]);
  // Without ticketSource the mismatched host still drops (no silent trust).
  assert.equal(validateEvent(ev({ source: "JamBase", url: "https://www.stubhub.com/event/x" })), null);
});

// ---- Provenance tags Phase 1 (zz-provenance-tags-1800.md S3) ----
test("saved provenance: enum round-trip, junk nulls item kept, legacy nulls", () => {
  const tagged = validateEvent(ev({ citySource: "normalized", stateSource: "defaulted",
    lat: 33.45, lng: -112.07, geoSource: "venue" }));
  assert.deepEqual([tagged.citySource, tagged.stateSource, tagged.geoSource],
    ["normalized", "defaulted", "venue"]);
  for (const bad of ["Asserted", "venue ", 7, {}, "x".repeat(10000), undefined]) {
    const out = validateEvent(ev({ citySource: bad, stateSource: bad,
      lat: 33.45, lng: -112.07, geoSource: bad }));
    assert.ok(out, String(bad)); // item kept
    assert.deepEqual([out.citySource, out.stateSource, out.geoSource],
      [null, null, null]);
  }
  const legacy = validateEvent(ev());
  assert.deepEqual([legacy.citySource, legacy.stateSource, legacy.geoSource],
    [null, null, null]);
  // Identity ignores tags: legacy copy still matches tagged copy.
  assert.equal(eventsMatch(legacy, tagged), true);
});

test("saved provenance: consistency nulling + atomic pair, no upgrade", () => {
  // geoSource with half-pair: pair and tag nulled.
  let out = validateEvent(ev({ lat: 33.45, lng: null, geoSource: "venue" }));
  assert.deepEqual([out.lat, out.lng, out.geoSource], [null, null, null]);
  // Out-of-range coordinate nulls both.
  out = validateEvent(ev({ lat: 999, lng: -112.07, geoSource: "venue" }));
  assert.deepEqual([out.lat, out.lng, out.geoSource], [null, null, null]);
  // Complete pair + no tag stays null (granularity unknown, no inference).
  out = validateEvent(ev({ lat: 33.45, lng: -112.07 }));
  assert.deepEqual([out.lat, out.geoSource], [33.45, null]);
  // Zero axis: any-zero pair nulls atomically, tag null.
  out = validateEvent(ev({ lat: 0, lng: -112.07, geoSource: "venue" }));
  assert.deepEqual([out.lat, out.lng, out.geoSource], [null, null, null]);
  // Tag describing a non-label nulls.
  out = validateEvent(ev({ city: "", citySource: "defaulted",
    state: "", stateSource: "asserted" }));
  assert.deepEqual([out.citySource, out.stateSource], [null, null]);
});

// ---- Maps slice 2 saved validation (zz-maps-fix-1805 §5.6/§6/F14) ----
test("saved maps slice2: null locality round-trips; legacy centroid/sentinel/state heal", () => {
  let out = validateEvent(ev({ venue: null, city: null, state: null }));
  assert.deepEqual([out.venue, out.city, out.state], [null, null, null]);
  out = validateEvent(ev({ venue: "Venue TBA (Main Room)", city: "  ",
    state: "Arizona" }));
  // Full-name state heals to its code (zz-saved-validation2 §1;
  // this assertion previously pinned "Arizona" -> null).
  assert.deepEqual([out.venue, out.city, out.state], [null, null, "AZ"]);
  out = validateEvent(ev({ city: " Avondale ", state: " az " }));
  assert.deepEqual([out.city, out.state], ["Avondale", "AZ"]);
  // Legacy Dice centroid in lat/lng migrates to centroid fields;
  // distance claim dropped, record kept.
  out = validateEvent(ev({ lat: 33.42, lng: -111.94,
    geoSource: "city-centroid", distanceMiles: 12 }));
  assert.deepEqual([out.lat, out.lng, out.centroidLat, out.centroidLng,
    out.geoSource, out.distanceMiles],
    [null, null, 33.42, -111.94, null, null]);
  // 0,0 pair nulls whole.
  out = validateEvent(ev({ lat: 0, lng: 0, geoSource: "venue" }));
  assert.deepEqual([out.lat, out.lng], [null, null]);
});

// ---- Saved healing narrower guard (zz-saved-healing-edge.md §5/§6) ----
// Tier S storage column: validateEvent nulls only unambiguous
// sentinels; head+space names and ambiguous bare words round-trip
// verbatim (Tier M suppresses their maps link instead — see
// encore-maps.test.mjs / encore-placeholder-venue.test.mjs).
test("saved healing Tier S: §6 venue fixtures", () => {
  const heals = [
    "Venue TBA (Main Room)", "Venue TBA - Main Room", "TBA (Main Room)",
    "TBA", "TBD", "T.B.A.", "Venue: TBA", "(tbd)", "Location TBA",
    "Secret Location", "To Be Confirmed", "N/A", "—", "–", "?", "", "  ",
  ];
  for (const venue of heals) {
    assert.equal(validateEvent(ev({ venue })).venue, null, JSON.stringify(venue));
  }
  const kept = [
    "Unknown Mortal Orchestra", "Unknown Pleasures", "Unknown Bar",
    "TBA Brooklyn", "TBA Hall", "TBD Fest", "None Such Club",
    "None More Black", "Null Cell", "Na Na Na", "The Unknown Room",
    "Unknown", "None", "Null", "NA", "Unknown - Main Room",
    "Unknown (Main Room)", "Secret Location Sessions",
    "Venue TBA Main Room",
  ];
  for (const venue of kept) {
    assert.equal(validateEvent(ev({ venue })).venue, venue, JSON.stringify(venue));
  }
});

test("saved healing Tier S: city split, state fixture, artist never healed", () => {
  // City uses the identical Tier S rule.
  assert.equal(validateEvent(ev({ city: "Unknown" })).city, "Unknown");
  assert.equal(validateEvent(ev({ city: "Location TBA" })).city, null);
  const out = validateEvent(ev({ city: " Avondale ", state: " az " }));
  assert.deepEqual([out.city, out.state], ["Avondale", "AZ"]);
  // Artist/name/artists[] are identity fields: never healed.
  for (const artist of ["Unknown Mortal Orchestra", "TBA", "Unknown Artist", "None", "Null"]) {
    const o = validateEvent(ev({ artist, name: artist, artists: [artist] }));
    assert.deepEqual([o.artist, o.name, o.artists], [artist, artist, [artist]]);
  }
});

test("saved healing Tier S: identity/dedupe survive head-word venues", () => {
  // Pre-fix both venues healed to null and collapsed to one identity;
  // now they stay distinct and the live card still heart-matches.
  const a = validateEvent(ev({ id: "sk:a", venue: "Unknown Pleasures" }));
  const b = validateEvent(ev({ id: "sk:b", venue: "Unknown Bar" }));
  assert.notEqual(a.venue, b.venue);
  assert.equal(eventsMatch(a, ev({ id: "tm:live", venue: "Unknown Pleasures" })), true);
  assert.equal(eventsMatch(a, b), false);
  const matcher = createSavedMatcher([a]);
  assert.equal(matcher(ev({ id: "tm:live", venue: "Unknown Pleasures" })), true);
  assert.equal(matcher(ev({ id: "tm:other", venue: "Unknown Bar" })), false);
});

// ---- Saved validation 2 (zz-saved-validation2.md §4 fixtures) ----
test("saved validation2 state: name heal, bogus codes null, no provenance upgrade", () => {
  const row = (state, stateSource = "asserted") => {
    const out = validateEvent(ev({ state, stateSource }));
    assert.ok(out, JSON.stringify(state)); // record kept in all rows
    return [out.state, out.stateSource];
  };
  for (const s of ["Arizona", "arizona", " Arizona "]) {
    assert.deepEqual(row(s), ["AZ", "asserted"], s);
  }
  assert.deepEqual(row("New York"), ["NY", "asserted"]);
  assert.deepEqual(row("District of Columbia"), ["DC", "asserted"]);
  assert.deepEqual(row("Puerto Rico"), ["PR", "asserted"]);
  assert.deepEqual(row("U.S. Virgin Islands"), ["VI", "asserted"]);
  assert.deepEqual(row("US Virgin Islands"), ["VI", "asserted"]);
  // Name-heal keeps a valid tag, never upgrades a missing/invalid one.
  assert.deepEqual(
    (() => { const o = validateEvent(ev({ state: "Arizona" })); return [o.state, o.stateSource]; })(),
    ["AZ", null]); // no stateSource key at all
  assert.deepEqual(row("Arizona", "normalized"), ["AZ", null]);
  assert.deepEqual(row("Arizona", "defaulted"), ["AZ", "defaulted"]);
  for (const s of [" az ", "AZ", "PR", "GU", "UM"]) {
    assert.deepEqual(row(s), [s.trim().toUpperCase(), "asserted"], s);
  }
  for (const s of ["NA", "XX", "ZZ", "Ariz.", "A1", "", null, 42]) {
    assert.deepEqual(row(s), [null, null], JSON.stringify(s));
  }
});

test("saved validation2 drift pin: state table + image hosts mirror server", async () => {
  const { readFileSync } = await import("node:fs");
  const { stateAbbr, IMAGE_HOSTS } = await import("../lib/zz-source-adapters.js");
  const server = readFileSync(new URL("../lib/zz-source-adapters.js", import.meta.url), "utf8");
  // Every server STATE_ABBR name heals to its code in saved validation.
  const abbrBlock = server.match(/const STATE_ABBR = \{([\s\S]*?)\n\};/)[1];
  const names = [...abbrBlock.matchAll(/(?:"([^"]+)"|([a-z]+)):\s*"([A-Z]{2})"/g)];
  assert.ok(names.length >= 57, `STATE_ABBR entries parsed: ${names.length}`);
  for (const [, quoted, bare, code] of names) {
    const name = quoted ?? bare;
    assert.equal(validateEvent(ev({ state: name })).state, code, name);
    assert.equal(stateAbbr(name), code, name);
  }
  // Every server STATE_TZ key is a kept code; no other 2-letter code is.
  const tzBlock = server.match(/const STATE_TZ = \{([\s\S]*?)\n\};/)[1];
  const tzKeys = [...tzBlock.matchAll(/\b([A-Z]{2}):/g)].map((m) => m[1]);
  assert.ok(tzKeys.length >= 57, `STATE_TZ keys parsed: ${tzKeys.length}`);
  for (const code of tzKeys) {
    assert.equal(validateEvent(ev({ state: code })).state, code, code);
  }
  for (const a of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    for (const b of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const code = a + b;
      assert.equal(validateEvent(ev({ state: code })).state, stateAbbr(code), code);
    }
  }
  // Image host union is exactly the server's, and each host is kept.
  const union = [...new Set(Object.values(IMAGE_HOSTS).flat())];
  // 9 since TicketWeb (www.ticketweb.com) + Ticketmaster (s1.ticketm.net)
  // image hosts joined the server table; client mirror updated 2026-12-15.
  assert.equal(union.length, 9);
  for (const host of union) {
    assert.equal(safeImageSrc(`https://${host}/x.jpg`), `https://${host}/x.jpg`, host);
  }
});

test("saved validation2 image: host union + segment-anchored placeholder", () => {
  const kept = [
    "https://img.evbuc.com/original.jpg",
    "https://dice-media.imgix.net/x.jpg?w=800",
    "https://images.jambase.com/x.jpg",
    "https://img.evbuc.com/blank-canvas.jpg",
    "https://img.evbuc.com/default-punk.jpg",
    "https://img.evbuc.com/defaults/x.jpg",
    "https://img.evbuc.com/x-default.jpg",
    "https://img.evbuc.com/x.jpg?artist=blank",
    "https://img.evbuc.com/x.jpg#default",
  ];
  for (const u of kept) assert.equal(safeImageSrc(u), u, u);
  const nulled = [
    "https://evil.example/track.jpg", // host not in union (tracking pixel)
    "https://img.example/real.jpg",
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
    "https://images.sk-static.com/images/media/profile_images/artists/123/huge_avatar",
    "https://images.sk-static.com/images/media/profile_images/artists/123/large_avatar.jpg",
    "http://img.evbuc.com/x.jpg",
    "data:image/svg+xml,x",
    "https://user@img.evbuc.com/x.jpg",
    "https://img.evbuc.com:8443/x.jpg",
    "https://127.0.0.1/x.jpg",
  ];
  for (const u of nulled) assert.equal(safeImageSrc(u), undefined, u);
  // Cap mirrors server 2048 (event/price URLs stay 1000).
  const longOk = `https://img.evbuc.com/${"a".repeat(1100)}.jpg`;
  assert.equal(safeImageSrc(longOk), longOk);
  assert.equal(safeImageSrc(`https://img.evbuc.com/${"a".repeat(2100)}.jpg`), undefined);
  // Via validateEvent: off-list legacy image nulls, record kept.
  const legacy = validateEvent(ev({ image: "https://evil.example/track.jpg" }));
  assert.ok(legacy);
  assert.equal(legacy.image, null);
  assert.equal(
    validateEvent(ev({ image: "https://img.evbuc.com/blank-canvas.jpg" })).image,
    "https://img.evbuc.com/blank-canvas.jpg",
  );
});

test("saved validation2 defaults: closed enums or null, no injection, idempotent", () => {
  const { lineupStatus: _l, festivalBasis: _f, ...missing } = ev();
  const rows = [
    [missing, null, null, false],
    [ev({ lineupStatus: null, festivalBasis: null }), null, null, false],
    [ev({ lineupStatus: 42, festivalBasis: 42 }), null, null, false],
    [ev({ lineupStatus: "", festivalBasis: "" }), null, null, false],
    [ev({ lineupStatus: "bogus", festivalBasis: "bogus" }), null, null, false],
    [ev({ lineupStatus: "Listed", festivalBasis: "Detected" }), null, null, false],
    [ev({ lineupStatus: "listed" }), "listed", "none", false],
    [ev({ lineupStatus: "partial" }), "partial", "none", false],
    [ev({ lineupStatus: "headliner-only", artists: ["A", "B", "C"] }),
      "headliner-only", "none", false], // vocabulary only, not corrected
    [ev({ festivalBasis: "source-type", isFestival: true }), "headliner-only", "source-type", true],
    [ev({ festivalBasis: "detected", isFestival: true }), "headliner-only", "detected", true],
    [ev({ festivalBasis: "none", isFestival: false }), "headliner-only", "none", false],
    // Consistency nulling: basis nulls, isFestival unchanged.
    [ev({ festivalBasis: "detected", isFestival: false }), "headliner-only", null, false],
    [ev({ festivalBasis: "none", isFestival: true }), "headliner-only", null, true],
  ];
  for (const [input, lineup, basis, fest] of rows) {
    const out = validateEvent(input);
    assert.ok(out);
    assert.deepEqual([out.lineupStatus, out.festivalBasis, out.isFestival],
      [lineup, basis, fest]);
    // Round-trip idempotent: no re-injection on re-read.
    assert.deepEqual(validateEvent(out), out);
  }
});

// 2026-12-15 heart bug: TicketWeb was a live source lane but missing
// from SOURCE_HOSTS, so validateEvent refused every TicketWeb heart;
// JamBase rows whose integrated-offer URL landed on another source's
// host (ticketSource still "JamBase" in cached payloads) refused too.
test("heart: TicketWeb show saves, lists, and unsaves", () => {
  mockStorage();
  const tw = ev({
    id: "tw:the band|2027-01-20|the van buren|20:00|phoenix|AZ",
    url: "https://www.ticketweb.com/event/the-band-tickets/123",
    source: "TicketWeb",
    ticketSource: "TicketWeb",
    image: "https://www.ticketweb.com/img/band.jpg",
  });
  assert.deepEqual(toggleSaved({ event: tw }), { saved: true });
  assert.equal(isSaved(tw), true);
  const listed = listSaved().events;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].url, tw.url);
  assert.equal(listed[0].image, tw.image); // artwork survives the save
  assert.deepEqual(toggleSaved({ event: tw }), { saved: false });
  assert.equal(listSaved().events.length, 0);
  teardown();
});

test("heart: JamBase integrated-offer URLs save under either ticketSource label", () => {
  mockStorage();
  const offers = [
    "https://www.eventbrite.com/e/2004732106697",
    "https://www.ticketweb.com/event/the-band-tickets/456",
    "https://www.vividseats.com/the-band-tickets/production/789",
    "https://www.stubhub.com/the-band-tickets/event/101",
  ];
  offers.forEach((url, i) => {
    // Cached pre-fix payload shape: ticketSource "JamBase" over an
    // offer URL on another source's host must still heart.
    const cached = ev({
      id: `jb:the band|2027-01-2${i}|the van buren|20:00|phoenix|AZ`,
      date: `2027-01-2${i}`,
      url,
      source: "JamBase",
      ticketSource: "JamBase",
    });
    assert.ok(validateEvent(cached), `${url} cached JamBase label`);
    // Unlabeled mismatched host keeps refusing (T5, no silent trust).
    const unlabeled = ev({
      id: `jb:the band|2027-01-2${i}|the van buren|20:00|phoenix|AZ`,
      date: `2027-01-2${i}`,
      url,
      source: "JamBase",
    });
    assert.equal(validateEvent(unlabeled), null, `${url} unlabeled`);
    // Correctly-labeled owner (post-fix server payloads) also saves.
    const labeled = ev({
      id: `jb:the band|2027-01-2${i}|the van buren|20:00|phoenix|AZ`,
      date: `2027-01-2${i}`,
      url,
      source: "JamBase",
      ticketSource: ["Eventbrite", "TicketWeb", "Vivid Seats", "StubHub"][i],
    });
    assert.deepEqual(toggleSaved({ event: labeled }), { saved: true }, url);
  });
  assert.equal(listSaved().events.length, offers.length);
  teardown();
});

test("heart drift pin: every server source lane can heart its own URL", async () => {
  const { EVENT_HOSTS, SOURCES, offerHostSource } =
    await import("../lib/zz-source-adapters.js");
  // A show minted by any current/future lane must validate + heart:
  // if a lane is added server-side without the client allowlist, this
  // fails instead of silently refusing hearts in production.
  for (const [key, hosts] of Object.entries(EVENT_HOSTS)) {
    for (const host of hosts) {
      const row = ev({
        url: `https://${host}/event/1`,
        source: SOURCES[key],
        ticketSource: SOURCES[key],
      });
      assert.ok(validateEvent(row), `${key} ${host}`);
      assert.equal(offerHostSource(row.url), SOURCES[key], `${key} ${host}`);
    }
  }
  assert.equal(
    offerHostSource("https://www.vividseats.com/x/production/1"),
    "Vivid Seats",
  );
  assert.equal(offerHostSource("https://evil.example/x"), null);
  // Per-source exactness still holds outside the JamBase offer union:
  // a Songkick-labeled row wearing an Eventbrite URL is refused.
  assert.equal(
    validateEvent(ev({ url: "https://www.eventbrite.com/e/1" })),
    null,
  );
});
