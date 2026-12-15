// Sampler ranking tests (zz-sampler-ranking-state-1725.md fixes):
// album-cap backfill, collab matching, generic/dominance gate,
// unresolved-fallback removal. node --test lib/itunes.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { creditedArtistMatches, filterTracks, getArtistInfo, getSampler } from "./itunes.js";
import { onRequestGet as samplerRoute } from "../functions/api/sampler.js";
import { onRequestGet as artistInfoRoute } from "../functions/api/artist-info.js";
import { resetCountersForTest } from "./observability.js";
// Breaker test isolation (wiring packet §10 + review F4): once the
// audio-breaker singleton is wired into the legs, one hard outcome
// would open it and fast-fail later tests in this file. Reset it
// before each test, paired with resetCountersForTest() —
// _resetAudioBreakerForTest does not clear the observability
// registry series. Static import: a renamed/missing export fails
// loudly at load instead of silently losing isolation.
import { _resetAudioBreakerForTest } from "./audio-breaker-live.js";
import { _resetItunesCoalescerForTest } from "./itunes-coalesce.js";
beforeEach(() => {
  resetCountersForTest();
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
});

const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
const ON = { flags: { itunes: true } };
const track = (over = {}) => ({ kind: "song", wrapperType: "track", trackId: 1, trackName: "Song One",
  artistName: "Test Artist", collectionName: "Album", collectionId: 9, trackTimeMillis: 200000,
  previewUrl: "https://audio.example/p.m4a", artworkUrl100: "https://img.example/100x100bb.jpg",
  trackViewUrl: "https://music.apple.com/x", ...over });
const ids = (tracks) => tracks.map((t) => t.trackId);

test("album cap: single-album artist backfills deferred in order to 5", () => {
  const pool = [1, 2, 3, 4, 5, 6].map((i) => track({ trackId: i, trackName: `Song ${i}` }));
  assert.deepEqual(ids(filterTracks(pool, "Test Artist").tracks), [1, 2, 3, 4, 5]);
});

test("album cap: deferred track falls behind later albums, backfills only if room", () => {
  const pool = [
    track({ trackId: 1, trackName: "A1" }), track({ trackId: 2, trackName: "A2" }),
    track({ trackId: 3, trackName: "A3" }),
    track({ trackId: 4, trackName: "B1", collectionName: "Other", collectionId: 10 }),
  ];
  assert.deepEqual(ids(filterTracks(pool, "Test Artist").tracks), [1, 2, 4, 3]);
  const full = [...pool,
    track({ trackId: 5, trackName: "B2", collectionName: "Other", collectionId: 10 }),
    track({ trackId: 6, trackName: "C1", collectionName: "Third", collectionId: 11 })];
  assert.deepEqual(ids(filterTracks(full, "Test Artist").tracks), [1, 2, 4, 5, 6]);
});

test("album cap: deluxe/explicit editions fold into base album; missing album uncapped", () => {
  const folded = [
    track({ trackId: 1, trackName: "S1", collectionName: "Album", collectionId: 9 }),
    track({ trackId: 2, trackName: "S2", collectionName: "Album (Deluxe)", collectionId: 90 }),
    track({ trackId: 3, trackName: "S3", collectionName: "Album - Explicit", collectionId: 91 }),
    track({ trackId: 4, trackName: "S4", collectionName: "Other", collectionId: 10 }),
    track({ trackId: 5, trackName: "S5", collectionName: "Other", collectionId: 10 }),
  ];
  assert.deepEqual(ids(filterTracks(folded, "Test Artist").tracks), [1, 2, 4, 5, 3]);
  const noAlbum = [1, 2, 3, 4, 5].map((i) =>
    track({ trackId: i, trackName: `Loose ${i}`, collectionName: null, collectionId: undefined }));
  assert.deepEqual(ids(filterTracks(noAlbum, "Test Artist").tracks), [1, 2, 3, 4, 5]);
});

test("collab matching: co-billing counts, featured credit does not", () => {
  for (const credited of ["Test Artist & Someone", "Someone & Test Artist",
    "Test Artist and Someone", "Someone and Test Artist",
    "Test Artist, Someone", "Someone, Test Artist",
    "Test Artist feat. Someone", "Test Artist featuring Someone", "Test Artist ft. Someone"]) {
    assert.equal(creditedArtistMatches(credited, "Test Artist"), true, credited);
  }
  for (const credited of ["Someone feat. Test Artist", "Someone featuring Test Artist",
    "Someone ft. Test Artist", "Test Artist Tribute", "Someone Else"]) {
    assert.equal(creditedArtistMatches(credited, "Test Artist"), false, credited);
  }
});

test("collab matching: duo/group names containing &, comma, and match own billing", () => {
  assert.equal(creditedArtistMatches("Simon & Garfunkel", "Simon & Garfunkel"), true);
  assert.equal(creditedArtistMatches("Simon and Garfunkel", "Simon & Garfunkel"), true);
  assert.equal(creditedArtistMatches("Earth, Wind & Fire", "Earth, Wind & Fire"), true);
  assert.equal(creditedArtistMatches("Someone & Simon & Garfunkel", "Simon & Garfunkel"), true);
  assert.equal(creditedArtistMatches("Simon & Garfunkel & Someone", "Simon & Garfunkel"), true);
  assert.equal(creditedArtistMatches("Simon & Garfunkel Tribute", "Simon & Garfunkel"), false);
  assert.equal(creditedArtistMatches("Paul Simon", "Simon & Garfunkel"), false);
  // ...and through filterTracks, not just the helper.
  const pool = [track({ artistName: "Earth, Wind & Fire" })];
  assert.equal(filterTracks(pool, "Earth, Wind & Fire").tracks.length, 1);
});

test("getSampler: unresolved artist ships no tracks and never song-searches", async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url);
    return jsonRes({ results: [{ artistId: 7, artistName: "Someone Else" }] }); };
  const r = await getSampler("Test Artist", { fetchImpl, ...ON });
  assert.deepEqual(r.tracks, []);
  assert.equal(r.coverage, "none");
  assert.deepEqual(r.warnings, ["artist_unresolved"]);
  assert.equal(r.artist.itunesArtistId, null);
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes("entity=musicArtist"));
});

test("getSampler: collab-billed artist entity does not resolve as the lead", async () => {
  const fetchImpl = async () =>
    jsonRes({ results: [{ artistId: 7, artistName: "Test Artist feat. Someone" }] });
  const r = await getSampler("Test Artist", { fetchImpl, ...ON });
  assert.deepEqual(r.tracks, []);
  assert.deepEqual(r.warnings, ["artist_unresolved"]);
});

test("getSampler: multiple exact same-name artists = ambiguous, fail closed, no lookup", async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url);
    return jsonRes({ results: [
      { artistId: 41, artistName: "Test Artist" },
      { artistId: 42, artistName: "Test Artist" },
    ] }); };
  const r = await getSampler("Test Artist", { fetchImpl, ...ON });
  assert.deepEqual(r.tracks, []);
  assert.equal(r.coverage, "none");
  assert.deepEqual(r.warnings, ["artist_ambiguous"]);
  assert.equal(urls.length, 1); // no /lookup for either candidate
});

test("getSampler: duplicate rows for one artistId are not ambiguous", async () => {
  const fetchImpl = async (url) => url.includes("entity=musicArtist")
    ? jsonRes({ results: [
        { artistId: 42, artistName: "Test Artist" },
        { artistId: 42, artistName: "Test Artist" },
      ] })
    : jsonRes({ results: [{ wrapperType: "artist" }, track()] });
  const r = await getSampler("Test Artist", { fetchImpl, ...ON });
  assert.equal(r.artist.itunesArtistId, 42);
  assert.equal(r.tracks.length, 1);
});

test("getSampler: generic-shaped name fails closed before any fetch", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return jsonRes({ results: [] }); };
  for (const name of ["Nova", "CeCe", "Phoenix"]) {
    const r = await getSampler(name, { fetchImpl, ...ON });
    assert.deepEqual(r.tracks, [], name);
    assert.equal(r.coverage, "none", name);
    assert.deepEqual(r.warnings, ["artist_generic_uncorroborated"], name);
    assert.ok(r.links.youtubeSearch.includes(encodeURIComponent(name)), name);
  }
  assert.equal(calls, 0);
});

test("getArtistInfo: generic-shaped name = null info (no genre/albums/art), zero fetches", async () => {
  let calls = 0;
  // Stub WOULD resolve a same-name stranger with genre + album art.
  const fetchImpl = async (url) => { calls += 1;
    return String(url).includes("entity=musicArtist")
      ? jsonRes({ results: [{ artistId: 7, artistName: "Ghost", primaryGenreName: "Pop",
          artistLinkUrl: "https://music.apple.com/ghost" }] })
      : jsonRes({ results: [{ wrapperType: "collection", collectionName: "Stranger Album",
          collectionId: 1, releaseDate: "2025-01-01", primaryGenreName: "Pop",
          artworkUrl100: "https://img.example/100x100bb.jpg" }] }); };
  for (const name of ["Ghost", "CeCe", "The Masquerade", "Nova"]) {
    assert.equal(await getArtistInfo(name, { fetchImpl, ...ON }), null, name);
  }
  assert.equal(calls, 0);
});

test("getArtistInfo: non-generic genre/albums/artwork unchanged", async () => {
  const fetchImpl = async (url) => String(url).includes("entity=musicArtist")
    ? jsonRes({ results: [{ artistId: 9, artistName: "Chris Lake", primaryGenreName: "Dance",
        artistLinkUrl: "https://music.apple.com/cl" }] })
    : jsonRes({ results: [{ wrapperType: "collection", collectionName: "Album",
        collectionId: 2, releaseDate: "2024-01-01", primaryGenreName: "Dance",
        artworkUrl100: "https://img.example/100x100bb.jpg" }] });
  const info = await getArtistInfo("Chris Lake", { fetchImpl, ...ON });
  assert.equal(info.genre, "Dance");
  assert.equal(info.primaryGenre, "Dance");
  assert.equal(info.albums[0].title, "Album");
  assert.match(info.artwork, /600x600bb/);
});

test("routes: generic sampler/artist-info fail closed, 1h negative cache, zero upstream", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return jsonRes({ results: [] }); };
  const env = { ENCORE_ENABLE_ITUNES_PREVIEWS: "true" };
  try {
    const s = await samplerRoute({ env,
      request: new Request("https://x/api/sampler?artist=Ghost&fp=i1d0s0b0") });
    const sBody = await s.json();
    assert.deepEqual(sBody.tracks, []);
    assert.deepEqual(sBody.warnings, ["artist_generic_uncorroborated"]);
    assert.equal(s.headers.get("cache-control"), "public, max-age=60, s-maxage=3600");

    const a = await artistInfoRoute({ env,
      request: new Request("https://x/api/artist-info?artist=Ghost&fp=i1d0s0b0") });
    assert.equal((await a.json()).info, null); // no genre to leak to cards
    assert.equal(a.headers.get("cache-control"), "public, max-age=60, s-maxage=3600");
    assert.equal(calls, 0);
  } finally { globalThis.fetch = realFetch; }
});

test("getSampler: resolved single-album pool ships full 5 via backfill", async () => {
  const pool = [1, 2, 3, 4, 5].map((i) => track({ trackId: i, trackName: `Song ${i}` }));
  const fetchImpl = async (url) => url.includes("entity=musicArtist")
    ? jsonRes({ results: [{ artistId: 42, artistName: "Test Artist" }] })
    : jsonRes({ results: [{ wrapperType: "artist" }, ...pool] });
  const r = await getSampler("Test Artist", { fetchImpl, ...ON });
  assert.equal(r.tracks.length, 5);
  assert.equal(r.coverage, "full");
});

const redirectRes = (location) => ({ ok: false, status: 302,
  headers: { get: (h) => (h.toLowerCase() === "location" ? location : null) },
  body: { cancel: async () => {} }, json: async () => ({}) });

test("safe-fetch residual: iTunes off-host redirect never fetched, degrades unavailable", async () => {
  const urls = [], inits = [];
  const fetchImpl = async (url, init) => { urls.push(String(url)); inits.push(init);
    return redirectRes("https://evil.example/search?term=x"); };
  const r = await getSampler("Test Artist", { fetchImpl, ...ON });
  assert.deepEqual(r.tracks, []);
  assert.ok(r.warnings.includes("itunes_unavailable"), r.warnings.join(","));
  assert.equal(urls.length, 1); // evil target never fetched
  assert.match(urls[0], /^https:\/\/itunes\.apple\.com\//);
  assert.equal(inits[0].redirect, "manual");
  // Downgrade same-host is likewise refused before any second fetch.
  urls.length = 0;
  const down = async (url) => { urls.push(String(url));
    return redirectRes("http://itunes.apple.com/search"); };
  assert.equal(await getArtistInfo("Test Artist", { fetchImpl: down, ...ON }), null);
  assert.equal(urls.length, 1);
});

test("safe-fetch residual: iTunes same-host redirect followed", async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(String(url));
    if (urls.length === 1) return redirectRes("/search?term=Test%20Artist&entity=musicArtist");
    return jsonRes({ results: [{ artistId: 7, artistName: "Test Artist", primaryGenreName: "Dance" }] }); };
  const info = await getArtistInfo("Test Artist", { fetchImpl, ...ON });
  assert.equal(info?.itunesArtistId, 7);
  assert.equal(urls.length, 3); // search redirect + search + album lookup
  assert.ok(urls.every((u) => u.startsWith("https://itunes.apple.com/")), urls.join(" "));
});
