// Sampler/artist-info cache ladder (zz-sampler-cache-headers-1730):
// failure-empty (incl. malformed upstream 200) must never share the
// genuine-empty hour. Regression: against the pre-fix routes the
// failure-empty header was s-maxage=3600 (later the audio-outcome
// 120s degraded tier) and bodies carried no status at all.
// node --test lib/sampler-cache-headers.test.mjs (mock fetch only;
// itunes flag true here is a unit stub — prod flags stay all false).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  CACHE_FAIL_60, CACHE_EMPTY_3600, CACHE_POSITIVE_DAY, outcomeCache,
} from "./http.js";
import { getSampler, getArtistInfo, getArtistInfoDetailed } from "./itunes.js";
import { onRequestGet as samplerRoute } from "../functions/api/sampler.js";
import { onRequestGet as artistInfoRoute } from "../functions/api/artist-info.js";
import samplerVercel from "../api/sampler.js";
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

const ON = { flags: { itunes: true } };
const ENV = { ENCORE_ENABLE_ITUNES_PREVIEWS: "true" };
const FP = "fp=i1d0s0b0";
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: () => null }, json: async () => body,
});
const track = (over = {}) => ({ kind: "song", wrapperType: "track", trackId: 1,
  trackName: "Song One", artistName: "Test Artist", collectionName: "Album",
  collectionId: 9, trackTimeMillis: 200000, previewUrl: "https://audio.example/p.m4a",
  artworkUrl100: "https://img.example/100x100bb.jpg",
  trackViewUrl: "https://music.apple.com/x", ...over });
const resolved = { artistId: 42, artistName: "Test Artist", primaryGenreName: "Dance",
  artistLinkUrl: "https://music.apple.com/a" };
const samplerFetch = (lookup) => async (url) =>
  String(url).includes("entity=musicArtist")
    ? jsonRes({ results: [resolved] }) : lookup(url);
const album = { wrapperType: "collection", collectionName: "Album", collectionId: 2,
  releaseDate: "2024-01-01", primaryGenreName: "Dance",
  artworkUrl100: "https://img.example/100x100bb.jpg" };

test("http ladder: exact strings, no SWR on negatives, failure max-age=0", () => {
  assert.equal(CACHE_FAIL_60, "public, max-age=0, s-maxage=60");
  assert.equal(CACHE_EMPTY_3600, "public, max-age=60, s-maxage=3600");
  assert.equal(CACHE_POSITIVE_DAY,
    "public, max-age=60, s-maxage=86400, stale-while-revalidate=3600");
  for (const neg of [CACHE_FAIL_60, CACHE_EMPTY_3600])
    assert.ok(!neg.includes("stale-while-revalidate"), neg);
});

test("outcomeCache: failure wins over empty wins over positive", () => {
  assert.equal(outcomeCache({ failed: true, empty: true, positive: CACHE_POSITIVE_DAY }),
    CACHE_FAIL_60);
  assert.equal(outcomeCache({ failed: true, positive: CACHE_POSITIVE_DAY }), CACHE_FAIL_60);
  assert.equal(outcomeCache({ empty: true, positive: CACHE_POSITIVE_DAY }), CACHE_EMPTY_3600);
  assert.equal(outcomeCache({ positive: CACHE_POSITIVE_DAY }), CACHE_POSITIVE_DAY);
  assert.equal(outcomeCache({}), undefined); // json() then defaults no-store
});

test("getSampler status matrix: ok / partial / relaxed / empty", async () => {
  const five = [1, 2, 3, 4, 5].map((i) =>
    track({ trackId: i, trackName: `Song ${i}`, collectionName: `A${i}`, collectionId: i }));
  let r = await getSampler("Test Artist",
    { ...ON, fetchImpl: samplerFetch(async () => jsonRes({ results: five })) });
  assert.equal(r.status, "ok"); assert.equal(r.coverage, "full");

  r = await getSampler("Test Artist",
    { ...ON, fetchImpl: samplerFetch(async () => jsonRes({ results: [track()] })) });
  assert.equal(r.status, "partial"); assert.equal(r.coverage, "partial");

  // relaxed_filters is deterministic catalog shape, never "down".
  r = await getSampler("Test Artist", { ...ON,
    fetchImpl: samplerFetch(async () =>
      jsonRes({ results: [track({ trackTimeMillis: 70_000 })] })) });
  assert.equal(r.status, "partial");
  assert.ok(r.warnings.includes("relaxed_filters"));

  // Exact artist, only wrong-artist/junk tracks survive: genuine empty.
  r = await getSampler("Test Artist", { ...ON,
    fetchImpl: samplerFetch(async () => jsonRes({ results: [
      track({ artistName: "Someone Else" }),
      track({ trackId: 2, trackName: "Song Karaoke Version" })] })) });
  assert.equal(r.status, "empty"); assert.deepEqual(r.warnings, []);

  // No exact artist / answered-empty catalog: genuine empty.
  for (const results of [[{ artistId: 7, artistName: "Someone Else" }], []]) {
    r = await getSampler("Test Artist",
      { ...ON, fetchImpl: async () => jsonRes({ results }) });
    assert.equal(r.status, "empty");
    assert.ok(!r.warnings.includes("itunes_unavailable"));
  }

  // Flag off / generic gate: config/deterministic empty, zero fetch,
  // never failure (fp bucket + gate make the hour safe).
  let calls = 0;
  const counting = async () => { calls += 1; return jsonRes({ results: [] }); };
  r = await getSampler("Test Artist", { fetchImpl: counting });
  assert.equal(r.status, "empty"); assert.deepEqual(r.sourcesChecked, []);
  r = await getSampler("Nova", { ...ON, fetchImpl: counting });
  assert.equal(r.status, "empty");
  assert.deepEqual(r.warnings, ["artist_generic_uncorroborated"]);
  assert.equal(calls, 0);
});

test("getSampler status matrix: every failure shape is down, links kept", async () => {
  const failures = [
    async () => { throw new Error("network down"); },
    async () => jsonRes({}, 429),
    async () => jsonRes({}, 500),
    async () => jsonRes({ nope: 1 }),              // malformed 200
    async () => jsonRes({ results: "not-array" }), // malformed 200
    async () => ({ ok: true, status: 200, headers: { get: () => null },
      json: async () => { throw new SyntaxError("bad json"); } }),
    samplerFetch(async () => { throw new Error("lookup down"); }),
    samplerFetch(async () => jsonRes({}, 503)),
    samplerFetch(async () => jsonRes({ nope: 1 })),
  ];
  for (const fetchImpl of failures) {
    const r = await getSampler("Test Artist", { ...ON, fetchImpl });
    assert.equal(r.status, "down");
    assert.equal(r.coverage, "none");
    assert.deepEqual(r.tracks, []);
    assert.deepEqual(r.warnings, ["itunes_unavailable"]);
    assert.ok(r.links.youtubeSearch.includes("Test%20Artist"));
    assert.deepEqual(r.sourcesUnavailable, ["iTunes"]);
  }
});

test("getArtistInfo internal status; public/photos shape unchanged", async () => {
  let d = await getArtistInfoDetailed("Test Artist", { ...ON,
    fetchImpl: samplerFetch(async () => jsonRes({ results: [album] })) });
  assert.equal(d.status, "ok"); assert.equal(d.outcome, "hit");
  assert.equal(d.info.albums.length, 1);

  // Albums lookup failed: degraded positive, not ok, not down.
  // Legacy outcome stays "error" (photos TTL ladder reads it).
  d = await getArtistInfoDetailed("Test Artist", { ...ON,
    fetchImpl: samplerFetch(async () => jsonRes({}, 503)) });
  assert.equal(d.status, "degraded"); assert.equal(d.outcome, "error");
  assert.equal(d.info.genre, "Dance");
  assert.equal(d.info.artwork, null); assert.deepEqual(d.info.albums, []);
  // Wrapper still returns the bare info object.
  const info = await getArtistInfo("Test Artist", { ...ON,
    fetchImpl: samplerFetch(async () => jsonRes({}, 503)) });
  assert.equal(info.genre, "Dance");

  d = await getArtistInfoDetailed("Test Artist", { ...ON,
    fetchImpl: async () => jsonRes({ results: [{ artistId: 7, artistName: "Someone Else" }] }) });
  assert.equal(d.status, "empty"); assert.equal(d.outcome, "miss");
  assert.equal(d.info, null);

  for (const fetchImpl of [
    async () => { throw new Error("down"); },
    async () => jsonRes({}, 429),
    async () => jsonRes({ nope: 1 }),
  ]) {
    d = await getArtistInfoDetailed("Test Artist", { ...ON, fetchImpl });
    assert.equal(d.status, "down"); assert.equal(d.outcome, "error");
    assert.equal(await getArtistInfo("Test Artist", { ...ON, fetchImpl }), null);
  }

  // Skipped (flag off / generic): status empty, outcome skipped, no fetch.
  let calls = 0;
  const counting = async () => { calls += 1; return jsonRes({ results: [] }); };
  d = await getArtistInfoDetailed("Test Artist", { fetchImpl: counting });
  assert.deepEqual([d.status, d.outcome, d.info], ["empty", "skipped", null]);
  d = await getArtistInfoDetailed("Nova", { ...ON, fetchImpl: counting });
  assert.deepEqual([d.status, d.outcome, d.info], ["empty", "skipped", null]);
  assert.equal(calls, 0);
});

async function withFetch(fetchImpl, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try { return await fn(); } finally { globalThis.fetch = real; }
}
const route = (handler, path) =>
  handler({ env: ENV, request: new Request(`https://x${path}`) });

test("sampler route headers: day / genuine-empty hour / failure 60s", async () => {
  const five = [1, 2, 3, 4, 5].map((i) =>
    track({ trackId: i, trackName: `Song ${i}`, collectionName: `A${i}`, collectionId: i }));
  await withFetch(samplerFetch(async () => jsonRes({ results: five })), async () => {
    const r = await route(samplerRoute, `/api/sampler?artist=Test%20Artist&${FP}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), CACHE_POSITIVE_DAY);
    assert.equal((await r.json()).status, "ok");
  });
  await withFetch(samplerFetch(async () => jsonRes({ results: [track()] })), async () => {
    const r = await route(samplerRoute, `/api/sampler?artist=Test%20Artist&${FP}`);
    assert.equal(r.headers.get("cache-control"), CACHE_POSITIVE_DAY);
    assert.equal((await r.json()).status, "partial");
  });
  await withFetch(async () => jsonRes({ results: [] }), async () => {
    const r = await route(samplerRoute, `/api/sampler?artist=Test%20Artist&${FP}`);
    assert.equal(r.headers.get("cache-control"), "public, max-age=60, s-maxage=3600");
    assert.equal((await r.json()).status, "empty");
  });
  // THE regression: failure-empty (throw, non-OK, malformed 200)
  // is 60s/no-SWR, distinguishable from genuine empty by header alone.
  for (const fetchImpl of [
    async () => { throw new Error("down"); },
    async () => jsonRes({}, 429),
    async () => jsonRes({ nope: 1 }),
  ]) {
    await withFetch(fetchImpl, async () => {
      const r = await route(samplerRoute, `/api/sampler?artist=Test%20Artist&${FP}`);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("cache-control"), "public, max-age=0, s-maxage=60");
      assert.ok(!r.headers.get("cache-control").includes("stale-while-revalidate"));
      const body = await r.json();
      assert.equal(body.status, "down");
      assert.deepEqual(body.warnings, ["itunes_unavailable"]);
    });
  }
  // fp mismatch still no-store even on failure; validation 400 no-store.
  await withFetch(async () => jsonRes({}, 503), async () => {
    const r = await route(samplerRoute, "/api/sampler?artist=Test%20Artist&fp=i0d0s0b0");
    assert.equal(r.headers.get("cache-control"), "no-store");
  });
  let calls = 0;
  await withFetch(async () => { calls += 1; return jsonRes({ results: [] }); }, async () => {
    const r = await route(samplerRoute, `/api/sampler?${FP}`);
    assert.equal(r.status, 400);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(calls, 0);
  });
});

test("artist-info route headers: day / degraded+empty hour / failure 60s", async () => {
  const cases = [
    [samplerFetch(async () => jsonRes({ results: [album] })), CACHE_POSITIVE_DAY, "ok"],
    // Degraded info must not inherit the day TTL.
    [samplerFetch(async () => jsonRes({}, 503)), CACHE_EMPTY_3600, "degraded"],
    [async () => jsonRes({ results: [] }), CACHE_EMPTY_3600, "empty"],
    [async () => { throw new Error("down"); }, CACHE_FAIL_60, "down"],
    [async () => jsonRes({ nope: 1 }), CACHE_FAIL_60, "down"],
  ];
  for (const [fetchImpl, cache, status] of cases) {
    _resetAudioBreakerForTest();
    _resetItunesCoalescerForTest();
    await withFetch(fetchImpl, async () => {
      const r = await route(artistInfoRoute, `/api/artist-info?artist=Test%20Artist&${FP}`);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("cache-control"), cache, status);
      assert.equal((await r.json()).status, status);
    });
  }
});

test("Vercel passthrough: sampler failure-empty 200 + 60s header intact", async () => {
  const prev = process.env.ENCORE_ENABLE_ITUNES_PREVIEWS;
  process.env.ENCORE_ENABLE_ITUNES_PREVIEWS = "true";
  try {
    await withFetch(async () => { throw new Error("down"); }, async () => {
      const req = { method: "GET",
        url: `/api/sampler?artist=Test%20Artist&${FP}`,
        headers: { host: "encore.example" },
        async *[Symbol.asyncIterator]() {} };
      const res = { statusCode: null, headers: {}, body: null,
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
        end(b) { this.body = b ? b.toString() : ""; } };
      await samplerVercel(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["cache-control"], "public, max-age=0, s-maxage=60");
      assert.equal(JSON.parse(res.body).status, "down");
    });
  } finally {
    if (prev === undefined) delete process.env.ENCORE_ENABLE_ITUNES_PREVIEWS;
    else process.env.ENCORE_ENABLE_ITUNES_PREVIEWS = prev;
  }
});
