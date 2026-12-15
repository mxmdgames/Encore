// Plain-node tests: node --test lib/artist-search.test.mjs
// Shared artist-search matcher + searchable-alias hybrid part A
// (encore/swarm100/zz-searchable-alias-1800.md): query-side stylization
// table, whole-query expansion, search-only, one matcher on the client,
// shim, and per-source server surfaces.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SEARCH_ALIASES,
  expandArtistQuery,
  matchesArtistQuery,
  normalizeSearchText,
} from "./artist-search.js";
import { getSourceEvents, _resetStateForTest } from "./zz-source-adapters.js";
import { createApi } from "../src/encore-api-shim.js";

const ev = (over = {}) => ({
  artist: "CHVRCHES",
  name: "CHVRCHES",
  venue: "The Van Buren",
  artists: ["CHVRCHES"],
  ...over,
});
const beyonce = ev({ artist: "Beyoncé", name: "Beyoncé", artists: ["Beyoncé"] });

test("normalize: diacritics fold, punctuation to space, case folds", () => {
  assert.equal(normalizeSearchText("Beyoncé"), "beyonce");
  assert.equal(normalizeSearchText("BEYONCÉ"), "beyonce");
  assert.equal(normalizeSearchText("Sigur Rós"), "sigur ros");
  assert.equal(normalizeSearchText("Guns N' Roses"), "guns n roses");
  assert.equal(normalizeSearchText("  CHVRCHES! "), "chvrches");
  assert.equal(normalizeSearchText(null), "");
  assert.equal(normalizeSearchText(undefined), "");
});

test("beyonce: accent-insensitive both directions, display untouched", () => {
  for (const q of ["beyonce", "Beyonce", "BEYONCE", "beyoncé", "BEYONCÉ", "beyon"])
    assert.equal(matchesArtistQuery(beyonce, q), true, q);
  // ASCII-billed source row found by accented query.
  const ascii = ev({ artist: "Beyonce", name: "Beyonce", artists: ["Beyonce"] });
  assert.equal(matchesArtistQuery(ascii, "beyoncé"), true);
  assert.equal(matchesArtistQuery(ev({ artist: "Sigur Rós", name: "Sigur Rós", artists: [] }), "sigur ros"), true);
  assert.equal(matchesArtistQuery(ev({ artist: "Björk", name: "Björk", artists: [] }), "bjork"), true);
  assert.equal(beyonce.artist, "Beyoncé"); // never folded for display
});

test("churches -> CHVRCHES via whole-query alias (AT-21)", () => {
  for (const q of ["churches", "Churches", "CHURCHES", "  churches  ", "churches!"])
    assert.equal(matchesArtistQuery(ev(), q), true, q);
  for (const q of ["chvrches", "CHVRCHES", "Chvrches", "chvr"])
    assert.equal(matchesArtistQuery(ev(), q), true, q);
  assert.equal(ev().artist, "CHVRCHES"); // never de-stylized
});

test("whole-query only: no substring/token expansion", () => {
  assert.equal(matchesArtistQuery(ev(), "church"), false);
  assert.equal(matchesArtistQuery(ev(), "churches live"), false);
  assert.equal(matchesArtistQuery(ev(), "the churches"), false);
  assert.equal(matchesArtistQuery(ev(), "churchess"), false);
  assert.deepEqual(expandArtistQuery("churches"), ["churches", "chvrches"]);
  assert.deepEqual(expandArtistQuery("church"), ["church"]);
  assert.deepEqual(expandArtistQuery("churches live"), ["churches live"]);
});

test("literal match still works: a real act named Churches is found too", () => {
  const literal = ev({ artist: "Churches", name: "Churches", artists: ["Churches"] });
  assert.equal(matchesArtistQuery(literal, "churches"), true);
  assert.equal(matchesArtistQuery(literal, "chvrches"), false);
});

test("ce ce winans -> CeCe Winans; bare cece gets no alias row", () => {
  const cece = ev({ artist: "CeCe Winans", name: "CeCe Winans", artists: ["CeCe Winans"] });
  assert.equal(matchesArtistQuery(cece, "ce ce winans"), true);
  assert.equal(matchesArtistQuery(cece, "Ce Ce Winans"), true);
  assert.equal(matchesArtistQuery(cece, "cece winans"), true);
  assert.equal(matchesArtistQuery(cece, "CECE WINANS"), true);
  assert.deepEqual(expandArtistQuery("cece"), ["cece"]); // no promotion
  assert.equal(matchesArtistQuery(cece, "ce ce"), false); // no expansion, no substring
});

test("alias matches support acts via real artists[]; event never mutated", () => {
  const bill = Object.freeze(ev({
    artist: "Headliner", name: "Headliner",
    artists: Object.freeze(["Headliner", "CHVRCHES"]),
  }));
  assert.equal(matchesArtistQuery(bill, "churches"), true);
  assert.deepEqual([...bill.artists], ["Headliner", "CHVRCHES"]); // bill unchanged
});

test("venue is first-class, literal-only: alias never matches a venue", () => {
  const venueOnly = ev({ artist: "Other Act", name: "Other Act", artists: [], venue: "Chvrches Hall" });
  assert.equal(matchesArtistQuery(venueOnly, "churches"), false);
  assert.equal(matchesArtistQuery(venueOnly, "chvrches"), true);
  const literalVenue = ev({ artist: "Other Act", name: "Other Act", artists: [], venue: "Churches Hall" });
  assert.equal(matchesArtistQuery(literalVenue, "churches"), true);
  // Legacy opt-out is ignored — no surface may recreate the asymmetry.
  assert.equal(matchesArtistQuery(literalVenue, "churches", { includeVenue: false }), true);
});

test("searchableAliases[] is read if present (part B field), absent is fine", () => {
  const withAliases = ev({ artist: "Dice Act", name: "Dice Act", artists: ["Dice Act"],
    searchableAliases: ["Stylized Variant"] });
  assert.equal(matchesArtistQuery(withAliases, "stylized variant"), true);
  assert.equal(matchesArtistQuery(ev(), "churches"), true); // no field at all
});

test("empty/punctuation/sub-threshold query = unsearched browse (§4)", () => {
  for (const q of ["", "   ", "!!!", null, undefined])
    assert.equal(matchesArtistQuery(ev(), q), true, String(q));
  assert.deepEqual(expandArtistQuery("!!!"), []);
  // 1 normalized char never filters, even an exact 1-char artist name.
  const x = ev({ artist: "X", name: "X", artists: ["X"] });
  assert.equal(matchesArtistQuery(x, "x"), true);
  assert.equal(matchesArtistQuery(ev(), "x"), true);
});

test("malformed inputs and prototype keys do not crash or expand", () => {
  assert.equal(matchesArtistQuery(null, "churches"), false);
  assert.equal(matchesArtistQuery(undefined, ""), false);
  assert.equal(matchesArtistQuery(ev({ artists: "CHVRCHES", searchableAliases: 7 }), "churches"), true);
  assert.deepEqual(expandArtistQuery("constructor"), ["constructor"]);
  assert.deepEqual(expandArtistQuery("toString"), ["tostring"]);
  assert.equal(matchesArtistQuery(ev(), "constructor"), false);
});

test("O3: ø/æ/ß fold + &/and equivalence, matcher-scoped only", () => {
  const named = (artist) => ev({ artist, name: artist, artists: [artist] });
  // Fold both directions, uppercase variants included.
  assert.equal(matchesArtistQuery(named("Søren"), "soren"), true);
  assert.equal(matchesArtistQuery(named("Soren"), "SØREN"), true);
  assert.equal(matchesArtistQuery(named("Æther"), "aether"), true);
  assert.equal(matchesArtistQuery(named("Aether"), "ÆTHER"), true);
  assert.equal(matchesArtistQuery(named("Straße"), "strasse"), true);
  assert.equal(matchesArtistQuery(named("Strasse"), "STRAẞE"), true);
  assert.deepEqual(expandArtistQuery("Søren"), ["soren"]);
  // &/and equivalence both directions; bare "and" matches nothing extra.
  assert.equal(matchesArtistQuery(named("Earth, Wind & Fire"), "earth wind and fire"), true);
  assert.equal(matchesArtistQuery(named("Earth Wind and Fire"), "earth wind & fire"), true);
  assert.equal(matchesArtistQuery(named("Simon & Garfunkel"), "simon and garfunkel"), true);
  assert.equal(matchesArtistQuery(named("Some Act"), "and"), false);
  // Base normalize stays unfolded: it feeds non-matcher dedupe keys, and
  // the global norm copies must not drift (see artist-search.js header).
  assert.equal(normalizeSearchText("Søren"), "s ren");
  assert.equal(normalizeSearchText("Simon and Garfunkel"), "simon and garfunkel");
});

test("alias table invariants: pre-normalized, frozen, no self-rows", () => {
  assert.equal(Object.isFrozen(SEARCH_ALIASES), true);
  for (const [key, values] of Object.entries(SEARCH_ALIASES)) {
    assert.equal(normalizeSearchText(key), key, key);
    assert.equal(Object.isFrozen(values), true);
    for (const v of values) {
      assert.equal(normalizeSearchText(v), v, v);
      assert.notEqual(v, key);
    }
  }
});

// --- surface parity: shim filter -------------------------------------------
const shimEv = (over = {}) => ({
  id: "e1", name: "CHVRCHES", artist: "CHVRCHES", venue: "The Van Buren",
  city: "Phoenix", state: "AZ", date: "2026-12-20", time: "20:00",
  endDate: null, url: "https://example.com/t", source: "Songkick",
  artists: ["CHVRCHES"], lineupStatus: "headliner-only", lineupSources: [],
  lat: null, lng: null, image: null, isFestival: false,
  festivalBasis: "none", festivalSignals: [], lineupCount: 1,
  editionYear: null, vlogEligible: false, distanceMiles: null,
  price: null, priceSource: null, priceUrl: null, soldOut: false,
  priceFrom: true, ...over,
});
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});

test("shim getEvents: churches finds CHVRCHES, beyonce finds Beyoncé", async () => {
  const api = createApi({
    fetchImpl: async (url) => {
      if (String(url).includes("/source/songkick"))
        return jsonRes({ events: [
          shimEv(),
          shimEv({ id: "e2", artist: "Beyoncé", name: "Beyoncé", artists: ["Beyoncé"], date: "2026-12-21" }),
        ] });
      return jsonRes({ error: { code: "not_implemented" } }, 501);
    },
  });
  const r1 = await api.getEvents({ city: "Phoenix", state: "AZ", artistQuery: "churches" });
  assert.deepEqual(r1.events.map((e) => e.artist), ["CHVRCHES"]);
  const r2 = await api.getEvents({ city: "Phoenix", state: "AZ", artistQuery: "beyonce" });
  assert.deepEqual(r2.events.map((e) => e.artist), ["Beyoncé"]);
  const r3 = await api.getEvents({ city: "Phoenix", state: "AZ", artistQuery: "church" });
  assert.deepEqual(r3.events, []);
});

// --- surface parity: per-source server filter -------------------------------
const NOW = Date.parse("2026-12-14T18:00:00Z");
const res = (status, text) => ({ status, ok: status === 200, text: async () => text, body: null });
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const musicEvent = (artist, date) => ({
  "@type": "MusicEvent", name: `${artist} @ The Venue`,
  startDate: `${date}T20:00:00`, endDate: `${date}T23:00:00`,
  url: `https://www.songkick.com/concerts/${artist}`,
  performer: [{ name: artist }],
  location: { name: "The Venue", address: { addressLocality: "Phoenix", addressRegion: "AZ" },
              geo: { latitude: 33.45, longitude: -112.07 } },
  image: "https://img.example/a.jpg",
});
const songkickFetch = async (url) => {
  const u = String(url);
  if (u.includes("songkick.com/search"))
    return res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`);
  if (u.includes("metro-areas/23068"))
    return res(200, ld([musicEvent("CHVRCHES", "2026-12-20"), musicEvent("Beyoncé", "2026-12-21")]));
  return res(404, "not mocked");
};

test("source adapter q: churches finds CHVRCHES, beyonce finds Beyoncé", async () => {
  _resetStateForTest();
  const r1 = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ", q: "churches" }, { fetchImpl: songkickFetch, now: NOW });
  assert.deepEqual(r1.events.map((e) => e.artist), ["CHVRCHES"]);
  _resetStateForTest();
  const r2 = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ", q: "beyonce" }, { fetchImpl: songkickFetch, now: NOW });
  assert.deepEqual(r2.events.map((e) => e.artist), ["Beyoncé"]);
  _resetStateForTest();
  const r3 = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ", q: "church" }, { fetchImpl: songkickFetch, now: NOW });
  assert.deepEqual(r3.events, []);
});
