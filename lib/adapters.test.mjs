// Mock-fetch tests: node --test lib/adapters.test.mjs (no network).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { filterTracks, getSampler, getArtistInfo, normName } from "./itunes.js";
import { filterVlogs, getVlogs } from "./youtube.js";
import { placeFrom, geocode, reverseGeocode, is2dpCoord } from "./geo.js";
import { getPhoto } from "./photos.js";
import { onRequestGet as vlogsRoute } from "../functions/api/vlogs.js";
import { onRequestGet as pricesRoute } from "../functions/api/prices.js";
import { onRequestGet as geocodeRoute } from "../functions/api/geocode.js";
import { onRequestPost as reverseRoute } from "../functions/api/geocode/reverse.js";
import { onRequestGet as sourceRoute } from "../functions/api/source/[name].js";
import { onRequestGet as samplerRoute } from "../functions/api/sampler.js";
import { onRequestGet as artistInfoRoute } from "../functions/api/artist-info.js";
import { onRequestGet as photosRoute } from "../functions/api/photos.js";
import { onRequestGet as healthRoute } from "../functions/api/health.js";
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

const jsonRes = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
const track = (over = {}) => ({ kind: "song", wrapperType: "track", trackId: 1, trackName: "Song One",
  artistName: "Test Artist", collectionName: "Album", collectionId: 9, trackTimeMillis: 200000,
  previewUrl: "https://audio.example/p.m4a", artworkUrl100: "https://img.example/100x100bb.jpg",
  trackViewUrl: "https://music.apple.com/x", ...over });

test("normName strips the/diacritics/feat", () => {
  assert.equal(normName("The Björk feat. X"), "bjork");
});
test("filterTracks: exact artist only, junk + duration rejected, dedupe", () => {
  const { tracks } = filterTracks([
    track(), track({ trackId: 2, trackName: "Song One (feat. Y)" }),
    track({ trackId: 3, artistName: "Other Artist", trackName: "Nope" }),
    track({ trackId: 4, trackName: "Song Karaoke Version" }),
    track({ trackId: 5, trackName: "Short", trackTimeMillis: 30000 }),
    track({ trackId: 6, trackName: "Second", collectionId: 10 }),
  ], "Test Artist");
  assert.deepEqual(tracks.map((t) => t.trackId), [1, 6]);
});
test("getSampler resolves exact artist then lookup; AudioItem shape", async () => {
  const fetchImpl = async (url) => url.includes("entity=musicArtist")
    ? jsonRes({ results: [{ artistId: 42, artistName: "Test Artist", primaryGenreName: "Rock", artistLinkUrl: "https://music.apple.com/a" },
                           { artistId: 43, artistName: "Test Artist Tribute" }] })
    : jsonRes({ results: [{ wrapperType: "artist" }, track(), track({ trackId: 2, trackName: "Two", collectionId: 11 })] });
  const r = await getSampler("test artist", { fetchImpl, flags: { itunes: true } });
  assert.equal(r.artist.itunesArtistId, 42);
  assert.equal(r.tracks.length, 2);
  assert.equal(r.tracks[0].kind, "preview");
  assert.equal(r.tracks[0].audioUrl, r.tracks[0].previewUrl);
  assert.match(r.tracks[0].artwork, /600x600bb/);
  assert.deepEqual(r.sourcesUsed, ["iTunes"]);
});
test("getSampler upstream failure degrades to none + links, never throws", async () => {
  const r = await getSampler("Whoever", { flags: { itunes: true }, fetchImpl: async () => { throw new Error("down"); } });
  assert.equal(r.coverage, "none"); assert.deepEqual(r.tracks, []);
  assert.ok(r.links.youtubeSearch.includes("Whoever"));
});
test("getArtistInfo: no exact match => null (no wrong artist)", async () => {
  const fetchImpl = async () => jsonRes({ results: [{ artistId: 1, artistName: "Someone Else" }] });
  assert.equal(await getArtistInfo("Test Artist", { fetchImpl, flags: { itunes: true } }), null);
});
test("filterVlogs: year/city/signal/exclusion rules", () => {
  const item = (id, title, channel = "Fan", desc = "") =>
    ({ id: { videoId: id }, snippet: { title, channelTitle: channel, description: desc, publishedAt: "2025-01-01", thumbnails: {} } });
  const v = filterVlogs([
    item("a", "Decadence 2025 Phoenix vlog day 1"),
    item("b", "Decadence 2024 Phoenix vlog"),               // wrong edition
    item("c", "Decadence 2025 Denver vlog"),                 // wrong city
    item("d", "Decadence 2025 Phoenix official aftermovie"), // excluded
    item("e", "Decadence 2025 Phoenix", "Fan2", "my experience recap"),
  ], { festival: "Decadence", year: "2025", city: "Phoenix" });
  assert.deepEqual(v.map((x) => x.videoId).sort(), ["a", "e"]);
  assert.equal(v[0].url, `https://www.youtube.com/watch?v=${v[0].videoId}`);
});
test("getVlogs without key = unconfigured empty + searchUrl", async () => {
  const r = await getVlogs({ festival: "Decadence", year: "2025", city: "Phoenix" }, {});
  assert.equal(r.coverage, "unconfigured"); assert.deepEqual(r.videos, []);
  assert.ok(r.searchUrl.includes("youtube.com/results"));
});
test("vlogs route: bad year 400; no key 200 degraded", async () => {
  const bad = await vlogsRoute({ request: new Request("https://x/api/vlogs?festival=F&year=25"), env: {} });
  assert.equal(bad.status, 400);
  const ok = await vlogsRoute({ request: new Request("https://x/api/vlogs?festival=F&year=2025"), env: {} });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).coverage, "unconfigured");
});
test("prices route: honest null, never invented", async () => {
  const r = pricesRoute({ request: new Request("https://x/api/prices?artist=A&city=Phoenix&date=2026-01-01") });
  const b = await r.json();
  assert.equal(r.status, 200); assert.equal(b.price, null); assert.equal(b.coverage, "unconfigured");
});
test("placeFrom + geocode candidates dedupe", async () => {
  const row = { lat: "33.4484", lon: "-112.0740", address: { city: "Phoenix", state: "Arizona" } };
  assert.deepEqual(placeFrom(row, 100), { city: "Phoenix", state: "AZ", label: "Phoenix, AZ", lat: 33.45, lng: -112.07 });
  const r = await geocode("Phoenix", { fetchImpl: async () => jsonRes([row, row]) });
  assert.equal(r.status, "ok");
  assert.equal(r.candidates.length, 1); assert.equal(r.place.city, "Phoenix");
  const down = await geocode("Phoenix", { fetchImpl: async () => { throw new Error("x"); } });
  assert.deepEqual(down, { status: "unavailable", place: null, candidates: [] });
});

test("AT-CITYLINK-08 geocode status: unknown vs unavailable never collapse", async () => {
  // Upstream answered, no rows / no usable rows -> genuinely unknown.
  for (const rows of [[], [{ lat: "x", lon: "y", address: {} }], [null]]) {
    assert.deepEqual(
      await geocode("Nowhere", { fetchImpl: async () => jsonRes(rows) }),
      { status: "not_found", place: null, candidates: [] },
    );
  }
  // Fetch threw / non-OK / unparseable / non-array body -> we don't know.
  const unavailable = { status: "unavailable", place: null, candidates: [] };
  assert.deepEqual(
    await geocode("Austin", { fetchImpl: async () => jsonRes([], false, 503) }),
    unavailable,
  );
  assert.deepEqual(
    await geocode("Austin", {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } }),
    }),
    unavailable,
  );
  for (const body of [null, {}, { error: "x" }, "oops"]) {
    assert.deepEqual(
      await geocode("Austin", { fetchImpl: async () => jsonRes(body) }),
      unavailable,
    );
  }
});

test("geo-privacy step 3 + AT-CITYLINK-08: typed geocode route is private/no-store for every status", async () => {
  const row = { lat: "30.2672", lon: "-97.7431", address: { city: "Austin", state: "Texas" } };
  const originalFetch = globalThis.fetch;
  const call = () => geocodeRoute({
    request: new Request("https://x/api/geocode?query=austin%2C%20TX"),
  });
  try {
    globalThis.fetch = async () => { throw new Error("upstream down"); };
    const down = await call();
    assert.equal(down.status, 200);
    assert.equal(down.headers.get("cache-control"), "private, no-store");
    const downBody = await down.json();
    assert.equal(downBody.status, "unavailable");
    assert.equal(downBody.place, null); assert.deepEqual(downBody.candidates, []);
    assert.ok(Number.isFinite(Date.parse(downBody.fetchedAt)));

    globalThis.fetch = async () => jsonRes([row]);
    const ok = await call();
    assert.equal(ok.headers.get("cache-control"), "private, no-store");
    assert.equal((await ok.json()).status, "ok");

    globalThis.fetch = async () => jsonRes([]);
    const missing = await call();
    assert.equal(missing.headers.get("cache-control"), "private, no-store");
    const missingBody = await missing.json();
    assert.equal(missingBody.status, "not_found");
    assert.ok(Number.isFinite(Date.parse(missingBody.fetchedAt)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test("getPhoto: guarded wikipedia, else null (no wrong person)", async () => {
  const wiki = async () => jsonRes({ type: "standard", title: "Test Artist",
    description: "American singer", extract: "Test Artist is a singer.",
    thumbnail: { source: "https://upload.wikimedia.org/x.jpg" } });
  assert.equal((await getPhoto("Test Artist", { fetchImpl: wiki })).source, "wikipedia");
  const wrong = async (url) => url.includes("wikipedia")
    ? jsonRes({ type: "standard", title: "Test Artist", description: "American football player",
        extract: "plays football", thumbnail: { source: "https://upload.wikimedia.org/y.jpg" } })
    : jsonRes({ results: [] });
  assert.equal((await getPhoto("Test Artist", { fetchImpl: wrong })).image, null);
});

test("placeFrom zero-rounding 2dp: rounded-zero axis is no place (asymmetric boundary)", () => {
  const row = (lat, lon) => ({ lat, lon, address: { city: "Phoenix", state: "Arizona" } });
  assert.equal(placeFrom(row("0.004", "-112.07"), 100), null);
  assert.equal(placeFrom(row("-0.005", "-112.07"), 100), null); // -0.005 -> -0
  assert.equal(placeFrom(row("33.45", "-0.004"), 100), null);
  assert.equal(placeFrom(row("0", "-112.07"), 100), null);
  assert.equal(placeFrom(row("0.005", "-112.07"), 100).lat, 0.01); // +0.005 -> 0.01
});

test("placeFrom scale is required: absent/invalid scale is no place", () => {
  const row = { lat: "33.4484", lon: "-112.0740", address: { city: "Phoenix", state: "Arizona" } };
  assert.equal(placeFrom(row), null);
  assert.equal(placeFrom(row, undefined), null);
  assert.equal(placeFrom(row, 10), null);
  assert.equal(placeFrom(row, 100).lat, 33.45); // hosting cap: 2dp centroid
});

test("geo-privacy steps 1+3: neither geocode path cf-caches upstream", async () => {
  const row = { lat: "33.45", lon: "-112.07", address: { city: "Phoenix", state: "Arizona" } };
  let revOpts;
  const rev = await reverseGeocode(33.45, -112.07, {
    fetchImpl: async (url, opts) => { revOpts = opts; return jsonRes(row); },
  });
  assert.equal(rev.place.city, "Phoenix");
  assert.equal("cf" in revOpts, false); // user cell never edge-cached upstream
  let typedOpts;
  await geocode("Phoenix", {
    fetchImpl: async (url, opts) => { typedOpts = opts; return jsonRes([row]); },
  });
  assert.equal("cf" in typedOpts, false); // typed text never edge-cached upstream
});

test("reverse status discriminator: ok vs not_found vs unavailable never collapse", async () => {
  const row = { lat: "33.45", lon: "-112.07", address: { city: "Phoenix", state: "Arizona" } };
  assert.equal((await reverseGeocode(33.45, -112.07,
    { fetchImpl: async () => jsonRes(row) })).status, "ok");
  // Answered, no usable city -> genuinely not found.
  for (const body of [{ address: {} }, { lat: "x", lon: "y", address: {} }])
    assert.equal((await reverseGeocode(33.45, -112.07,
      { fetchImpl: async () => jsonRes(body) })).status, "not_found");
  // Throw / non-OK / malformed body -> unavailable, never not_found.
  assert.equal((await reverseGeocode(33.45, -112.07,
    { fetchImpl: async () => { throw new Error("x"); } })).status, "unavailable");
  assert.equal((await reverseGeocode(33.45, -112.07,
    { fetchImpl: async () => jsonRes({}, false, 503) })).status, "unavailable");
  for (const body of [null, [], "oops"])
    assert.equal((await reverseGeocode(33.45, -112.07,
      { fetchImpl: async () => jsonRes(body) })).status, "unavailable");
});

const reversePost = (body, url = "https://x/api/geocode/reverse") => reverseRoute({
  request: new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }),
});

test("geo-privacy step 5: reverse is POST+body, private/no-store, upstream uncached", async () => {
  // Stub centroid (33.42,-111.83) differs from submitted cell
  // (33.41,-111.82): returned place is the capped centroid, not the cell.
  const row = { lat: "33.4249", lon: "-111.8349", address: { city: "Phoenix", state: "Arizona" } };
  const realFetch = globalThis.fetch;
  let upstreamOpts, upstreamUrl;
  globalThis.fetch = async (url, opts) => { upstreamUrl = url; upstreamOpts = opts; return jsonRes(row); };
  try {
    const r = await reversePost({ lat: 33.41, lng: -111.82 });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("Cache-Control"), "private, no-store");
    assert.equal("cf" in upstreamOpts, false);
    assert.match(upstreamUrl, /lat=33\.41&lon=-111\.82/); // 2dp cell only, upstream
    const revBody = await r.json();
    assert.equal(revBody.place.city, "Phoenix");
    assert.equal(revBody.place.lat, 33.42);
    assert.equal(revBody.place.lng, -111.83);
    assert.equal(revBody.status, "ok");
    assert.ok(Number.isFinite(Date.parse(revBody.fetchedAt)));
    globalThis.fetch = async () => { throw new Error("down"); };
    const degraded = await reversePost({ lat: 33.41, lng: -111.82 });
    assert.equal(degraded.status, 200);
    assert.equal(degraded.headers.get("Cache-Control"), "private, no-store");
    assert.equal((await degraded.json()).place, null);
  } finally { globalThis.fetch = realFetch; }
});

test("geo-privacy step 5 / F7: >2dp rejected 400 on reverse + source, nothing forwarded upstream", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return jsonRes({}); };
  try {
    // Reverse: precise numbers, trailing-zero and exponent strings,
    // bool/null traps, malformed JSON, query-string cell — all 400.
    for (const body of [
      { lat: 33.448376, lng: -112.074036 },
      { lat: "33.450", lng: "-112.07" },
      { lat: "3.345e1", lng: "-112.07" },
      { lat: true, lng: -112.07 },
      { lat: null, lng: -112.07 },
      { lat: 33.45 },
      { lat: "33.45", lng: "-112.07" }, // strings: JSON numbers only
      { lat: 33.45, lng: -112.07, extra: 1 }, // exact {lat,lng} only
      { lat: 91, lng: -112.07 }, // out of range
      "not json",
      "[33.45,-112.07]",
    ]) {
      const r = await reversePost(body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal((await r.json()).error.code, "validation");
    }
    const inUrl = await reversePost({ lat: 33.45, lng: -112.07 },
      "https://x/api/geocode/reverse?lat=33.45&lng=-112.07");
    assert.equal(inUrl.status, 400); // body only, never the URL
    const noType = await reverseRoute({ request: {
      url: "https://x/api/geocode/reverse",
      headers: new Headers(), // no Content-Type at all
      text: async () => JSON.stringify({ lat: 33.45, lng: -112.07 }),
    } });
    assert.equal(noType.status, 400); // Content-Type: application/json required
    // Source: precise / non-canonical centroid params refused too.
    for (const qs of ["lat=33.448376&lng=-112.074036", "lat=33.450&lng=-112.07",
                      "lat=33.45&lng=-112.070"]) {
      const r = await sourceRoute({
        request: new Request(`https://x/api/source/songkick?city=Phoenix&state=AZ&${qs}`),
        params: { name: "songkick" },
      });
      assert.equal(r.status, 400, qs);
      assert.equal((await r.json()).error.code, "validation");
    }
    assert.equal(calls, 0); // refused, not laundered: zero upstream calls
  } finally { globalThis.fetch = realFetch; }
});

test("is2dpCoord: canonical 2dp only", () => {
  for (const ok of [33.45, -112.07, 33, 0, -0, "33.45", "-112.07", "33.4", "33", "-0.00"])
    assert.equal(is2dpCoord(ok), true, String(ok));
  for (const bad of [33.448376, 33.451, NaN, Infinity, "33.450", "3.345e1", "0x21",
                     "", "  ", ".45", "+33.45", "33.", true, null, undefined, [], {}])
    assert.equal(is2dpCoord(bad), false, String(bad));
});

// --- Stage A provider flags (zz-stagea-hosting-2110 §5.7) ---
test("Stage A: all-off adapters make zero iTunes fetches, empty shapes", async () => {
  let calls = 0;
  const counting = async () => { calls++; return jsonRes({ results: [] }); };
  const allOff = { itunes: false, deezer: false, soundcloud: false, bandcamp: false };
  for (const flags of [allOff, undefined, {}]) {
    const r = await getSampler("Test Artist", { fetchImpl: counting, flags });
    assert.deepEqual(r.tracks, []);
    assert.deepEqual(r.sourcesChecked, []);
    assert.deepEqual(r.sourcesUnavailable, []);
    assert.deepEqual(r.providers, allOff);
    assert.equal(r.flagsFingerprint, "i0d0s0b0");
    assert.equal(await getArtistInfo("Test Artist", { fetchImpl: counting, flags }), null);
  }
  assert.equal(calls, 0); // gated before any fetch, omitted flags too
});

test("Stage A: getPhoto all-off skips iTunes-artwork leg, Wikipedia unchanged", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return jsonRes({ type: "standard", title: "Test Artist",
      description: "American football player", extract: "plays football",
      thumbnail: { source: "https://upload.wikimedia.org/y.jpg" } });
  };
  const r = await getPhoto("Test Artist", { fetchImpl });
  assert.equal(r.image, null);
  assert.equal(r.flagsFingerprint, "i0d0s0b0");
  assert.equal(urls.length, 1);
  assert.match(urls[0], /wikipedia/);
  assert.ok(!urls.some((u) => u.includes("itunes.apple.com")));
});

test("Stage A: iTunes-on mechanism still works + capability fields", async () => {
  const fetchImpl = async (url) => url.includes("entity=musicArtist")
    ? jsonRes({ results: [{ artistId: 42, artistName: "Test Artist" }] })
    : jsonRes({ results: [track()] });
  const r = await getSampler("Test Artist", { fetchImpl, flags: { itunes: true } });
  assert.equal(r.tracks.length, 1);
  assert.deepEqual(r.sourcesChecked, ["iTunes"]);
  assert.deepEqual(r.sourcesUnavailable, []);
  assert.equal(r.flagsFingerprint, "i1d0s0b0");
  const down = await getSampler("Test Artist", {
    flags: { itunes: true }, fetchImpl: async () => { throw new Error("down"); },
  });
  assert.deepEqual(down.sourcesChecked, ["iTunes"]);
  assert.deepEqual(down.sourcesUnavailable, ["iTunes"]);
});

test("Stage A: filterTracks drops rows without an https trackViewUrl", () => {
  const { tracks } = filterTracks([
    track(),
    track({ trackId: 2, trackName: "No Link", trackViewUrl: undefined }),
    track({ trackId: 3, trackName: "Http Link", trackViewUrl: "http://music.apple.com/x" }),
    track({ trackId: 4, trackName: "Null Link", trackViewUrl: null }),
  ], "Test Artist");
  assert.deepEqual(tracks.map((t) => t.trackId), [1]);
});

test("Stage A routes: fp match cacheable, missing/mismatch no-store, no upstream", async () => {
  const realFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => { urls.push(String(url)); return jsonRes({}, false, 404); };
  try {
    const env = {
      ENCORE_ENABLE_ITUNES_PREVIEWS: "false", ENCORE_ENABLE_DEEZER_PREVIEWS: "false",
      ENCORE_ENABLE_SOUNDCLOUD_SCRAPE: "false", ENCORE_ENABLE_BANDCAMP_SCRAPE: "false",
    };
    for (const [route, path] of [
      [samplerRoute, "/api/sampler?artist=Test%20Artist"],
      [artistInfoRoute, "/api/artist-info?artist=Test%20Artist"],
      [photosRoute, "/api/photos?artist=Test%20Artist"],
    ]) {
      const match = await route({ request: new Request(`https://x${path}&fp=i0d0s0b0`), env });
      assert.match(match.headers.get("cache-control"), /s-maxage=/, path);
      const missing = await route({ request: new Request(`https://x${path}`), env });
      assert.equal(missing.headers.get("cache-control"), "no-store", path);
      // A foreign bucket (iTunes-on fp) must never be poisoned/served.
      const foreign = await route({ request: new Request(`https://x${path}&fp=i1d0s0b0`), env });
      assert.equal(foreign.headers.get("cache-control"), "no-store", path);
      const body = await match.clone().json();
      assert.equal(body.flagsFingerprint, "i0d0s0b0", path);
      if (path.includes("sampler")) {
        assert.deepEqual(body.tracks, []);
        assert.deepEqual(body.sourcesChecked, []);
      }
      if (path.includes("artist-info")) assert.equal(body.info, null);
    }
    assert.ok(!urls.some((u) => u.includes("itunes.apple.com")), urls.join(","));
    const health = await healthRoute({ env });
    const hb = await health.json();
    assert.deepEqual(hb.providers, {
      itunes: false, deezer: false, soundcloud: false, bandcamp: false,
    });
    assert.equal(hb.flagsFingerprint, "i0d0s0b0");
    assert.equal(hb.deezerPreviews, false);
    assert.equal(health.headers.get("cache-control"), "no-store");
  } finally { globalThis.fetch = realFetch; }
});
