// Plain-node tests: node --test lib/search-bounds-slice1.test.mjs
// Artist-search bounds slice 1 (encore/swarm100/
// zz-artist-search-bounds-1755.md §7.1): copy tier-1 + 1-char parity +
// venue first-class pre-cap, hosting surface. Fixture IDs cite §8.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  artistMatchTier,
  artistQueryIgnoredReason,
  effectiveArtistQuery,
  isArtistQueryApplied,
  matchesArtistQuery,
  normalizeSearchText,
  rankArtistMatches,
} from "./artist-search.js";
import { getSourceEvents, _resetStateForTest } from "./zz-source-adapters.js";
import { createApi } from "../src/encore-api-shim.js";

const ev = (over = {}) => ({
  artist: "Some Act",
  name: "Some Act",
  venue: "The Van Buren",
  artists: ["Some Act"],
  date: "2026-12-20",
  ...over,
});

// --- §4 / C1-C3: 2-normalized-char parity predicate -------------------
test("C1: sub-threshold queries are unsearched on the shared predicate", () => {
  for (const q of ["z", "é", "a!", "!!", "", "   ", null, undefined]) {
    assert.equal(effectiveArtistQuery(q), "", String(q));
    assert.equal(isArtistQueryApplied(q), false, String(q));
    // Browse, never an empty/filtered slice:
    assert.equal(matchesArtistQuery(ev(), q), true, String(q));
    assert.equal(artistMatchTier(ev(), q), null, String(q));
  }
  for (const q of ["z", "é", "a!", "!!"])
    assert.equal(artistQueryIgnoredReason(q), "too_short", q);
  assert.equal(artistQueryIgnoredReason(""), null);
  assert.equal(artistQueryIgnoredReason("   "), null);
  assert.equal(artistQueryIgnoredReason("ab"), null);
});

test("C2: '  ab  ' applies as 'ab'; broad 2-char query applies", () => {
  assert.equal(effectiveArtistQuery("  ab  "), "ab");
  assert.equal(effectiveArtistQuery("th"), "th");
  assert.equal(matchesArtistQuery(ev({ artist: "The National" }), "th"), true);
});

test("C3: normalization table (one shared norm, &/and not equivalent)", () => {
  const table = [
    ["Beyoncé", "beyonce"],
    ["Sigur Rós", "sigur ros"],
    ["Guns N' Roses", "guns n roses"],
    ["Simon & Garfunkel", "simon garfunkel"],
    ["Simon and Garfunkel", "simon and garfunkel"],
    ["AC/DC", "ac dc"],
    ["  CHVRCHES! ", "chvrches"],
  ];
  for (const [raw, norm] of table)
    assert.equal(normalizeSearchText(raw), norm, raw);
  assert.notEqual(
    normalizeSearchText("Simon & Garfunkel"),
    normalizeSearchText("Simon and Garfunkel"),
  );
});

// --- §3 / V1-V5: venue first-class, tiers, placeholders ---------------
test("V3: placeholder venues never venue-match; longer real names do", () => {
  for (const venue of ["Venue TBA", "TBA", "", null, undefined]) {
    const row = ev({ venue });
    assert.equal(matchesArtistQuery(row, "venue"), false, String(venue));
    assert.equal(matchesArtistQuery(row, "tba"), false, String(venue));
    assert.equal(artistMatchTier(row, "venue"), null, String(venue));
  }
  const real = ev({ venue: "Venue TBA Hall" }); // longer real name
  assert.equal(artistMatchTier(real, "venue"), 2);
  // Artist/name matches still work on placeholder-venue rows.
  assert.equal(matchesArtistQuery(ev({ venue: "Venue TBA" }), "some act"), true);
});

test("V4/V2: exact tier 0, substring tier 1, venue-only tier 2 ranking", () => {
  const substring = ev({ artist: "Hall & Oates Tribute", name: "Hall Night", artists: [] });
  const exact = ev({ artist: "Hall", name: "Hall", artists: ["Hall"], date: "2027-01-01" });
  const venueOnly = ev({ artist: "Other", name: "Other", artists: [], venue: "Crescent Ballroom Hall" });
  const both = ev({ artist: "Hall", name: "Hall", artists: [], venue: "Hall" });
  assert.equal(artistMatchTier(exact, "hall"), 0);
  assert.equal(artistMatchTier(substring, "hall"), 1);
  assert.equal(artistMatchTier(venueOnly, "hall"), 2);
  assert.equal(artistMatchTier(both, "hall"), 0); // artist tier wins
  // Exact dated after substring still ranks first; venue last; stable in tier.
  const ranked = rankArtistMatches([venueOnly, substring, exact], "hall");
  assert.deepEqual(ranked, [exact, substring, venueOnly]);
  // Support act only in artists[] (V5), exact via lineup is tier 0.
  const support = ev({ artist: "Headliner", name: "Headliner", artists: ["Headliner", "Opener Act"] });
  assert.equal(artistMatchTier(support, "opener act"), 0);
  assert.equal(matchesArtistQuery(support, "opener"), true);
  // No city field matching (§1 non-goal).
  assert.equal(matchesArtistQuery(ev({ city: "Avondale" }), "avondale"), false);
});

test("V2 hosting cap: artist rows cannot be crowded out by venue rows", () => {
  const venueRows = Array.from({ length: 200 }, (_, i) =>
    ev({ artist: `Act ${i}`, name: `Act ${i}`, artists: [], venue: "Grand Hall" }),
  );
  const artistRows = Array.from({ length: 5 }, (_, i) =>
    ev({ artist: `Hall Act ${i}`, name: `Hall Act ${i}`, artists: [] }),
  );
  const ranked = rankArtistMatches([...venueRows, ...artistRows], "hall");
  assert.equal(ranked.length, 205);
  assert.deepEqual(ranked.slice(0, 5), artistRows);
});

// --- hosting surfaces: shim pre-cap + sub-threshold -------------------
const shimEv = (over = {}) => ({
  id: "e1", name: "Some Act", artist: "Some Act", venue: "The Van Buren",
  city: "Phoenix", state: "AZ", date: "2026-12-20", time: "20:00",
  endDate: null, url: "https://example.com/t", source: "Songkick",
  artists: ["Some Act"], lineupStatus: "headliner-only", lineupSources: [],
  lat: null, lng: null, image: null, isFestival: false,
  festivalBasis: "none", festivalSignals: [], lineupCount: 1,
  editionYear: null, vlogEligible: false, distanceMiles: null,
  price: null, priceSource: null, priceUrl: null, soldOut: false,
  priceFrom: true, ...over,
});
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});

test("V1 shim: venue-only match beyond browse cap is found pre-cap", async () => {
  const many = Array.from({ length: 150 }, (_, i) =>
    shimEv({
      id: `n${i}`, artist: `Filler ${i}`, name: `Filler ${i}`,
      artists: [`Filler ${i}`], venue: "Other Room",
      date: `2026-12-${String(20 + (i % 9)).padStart(2, "0")}`,
    }),
  );
  const venueHit = shimEv({
    id: "venue-hit", artist: "Far Act", name: "Far Act",
    artists: ["Far Act"], venue: "Crescent Ballroom", date: "2027-06-01",
  });
  const seenUrls = [];
  const api = createApi({
    fetchImpl: async (url) => {
      seenUrls.push(String(url));
      if (String(url).includes("/source/songkick"))
        return jsonRes({ events: [...many, venueHit] });
      return jsonRes({ error: { code: "not_implemented" } }, 501);
    },
  });
  const r = await api.getEvents({
    city: "Phoenix", state: "AZ", artistQuery: "crescent ballroom",
  });
  assert.deepEqual(r.events.map((e) => e.id), ["venue-hit"]);
  assert.ok(seenUrls.some((u) => u.includes("q=crescent+ballroom")), seenUrls[0]);
});

test("C1 shim: 1-char query sends no q and returns browse, not a slice", async () => {
  const seenUrls = [];
  const api = createApi({
    fetchImpl: async (url) => {
      seenUrls.push(String(url));
      if (String(url).includes("/source/songkick"))
        return jsonRes({ events: [shimEv(), shimEv({ id: "e2", artist: "Zed", name: "Zed", artists: ["Zed"], date: "2026-12-21" })] });
      return jsonRes({ error: { code: "not_implemented" } }, 501);
    },
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ", artistQuery: "z" });
  assert.equal(r.events.length, 2); // unsearched browse
  assert.ok(seenUrls.every((u) => !u.includes("q=")), seenUrls.join(" "));
});

// --- hosting surface: per-source adapter q ----------------------------
const NOW = Date.parse("2026-12-14T18:00:00Z");
const res = (status, text) => ({ status, ok: status === 200, text: async () => text, body: null });
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const musicEvent = (artist, venue, date) => ({
  "@type": "MusicEvent", name: artist, // venue-only: name must not contain the venue
  startDate: `${date}T20:00:00`, endDate: `${date}T23:00:00`,
  url: `https://www.songkick.com/concerts/${artist.replace(/ /g, "")}`,
  performer: [{ name: artist }],
  location: { name: venue, address: { addressLocality: "Phoenix", addressRegion: "AZ" },
              geo: { latitude: 33.45, longitude: -112.07 } },
  image: "https://img.example/a.jpg",
});
const songkickFetch = async (url) => {
  const u = String(url);
  if (u.includes("songkick.com/search"))
    return res(200, `<a href="/metro-areas/23068-us-phoenix">Phoenix, AZ, US</a>`);
  if (u.includes("metro-areas/23068"))
    return res(200, ld([
      musicEvent("Alpha Act", "Crescent Ballroom", "2026-12-20"),
      musicEvent("Beta Act", "Other Room", "2026-12-21"),
    ]));
  return res(404, "not mocked");
};

test("adapter q: venue match found; 1-char q is unsearched browse", async () => {
  _resetStateForTest();
  const r1 = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ", q: "crescent" }, { fetchImpl: songkickFetch, now: NOW });
  assert.deepEqual(r1.events.map((e) => e.artist), ["Alpha Act"]);
  _resetStateForTest();
  const r2 = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ", q: "a" }, { fetchImpl: songkickFetch, now: NOW });
  assert.equal(r2.events.length, 2);
  assert.equal(r2.query.q, null); // sub-threshold never claimed as a search
});

// --- §6 copy / E7 grep gate + client wiring (static, App has no harness)
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const shim = readFileSync(new URL("../src/encore-api-shim.js", import.meta.url), "utf8");

test("E7: forbidden non-existence copy absent from client source", () => {
  assert.doesNotMatch(app, /No upcoming shows for/);
  assert.doesNotMatch(app, /has no shows|isn't playing near|isn’t playing near/);
  assert.match(app, /No matches for “\$\{artistQuery\}” near \$\{place\.city\} yet\./);
  // Slice 2 moved the tier-1 subcopy into lib/search-bounds.js
  // (emptySearchCopy qualifier e); App renders it via emptySearchSubcopy.
  const bounds = readFileSync(new URL("./search-bounds.js", import.meta.url), "utf8");
  assert.match(bounds, /We searched the listings we can see near/);
  assert.match(bounds, /listed under a slightly different name/);
  assert.match(app, /emptySearchSubcopy/);
});

test("§6.2-3: filter-emptied matches blame filters, with Clear filters", () => {
  assert.match(app, /No matches with those filters\./);
  assert.match(app, /Your price filter may be hiding a match/);
  assert.match(app, /Festivals-only is on\./);
  assert.match(app, /Clear search and filters/);
  assert.match(app, /filtersEmptiedMatches/);
});

test("§4 client: effective query in key+request, hint, venue labeling", () => {
  assert.match(app, /range\.end, effectiveQuery\]/); // query key
  assert.match(app, /artistQuery: effectiveQuery/); // sent, not hard-coded ""
  assert.doesNotMatch(app, /artistQuery: ""/);
  assert.match(app, /Type at least 2 characters to search artists and venues\./);
  assert.match(app, /placeholder="Search artists or venues"/);
  assert.match(app, /aria-label="Search artists or venues"/);
  assert.match(app, /Venue match/);
  assert.match(app, /artistMatchTier\(e, effectiveQuery\) === 2/);
  assert.match(shim, /rankArtistMatches\(events, effectiveQuery\)/);
});
