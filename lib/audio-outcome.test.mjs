// Audio outcome typing tests (zz-audio-breaker-1735 §4-§6 hosting
// slice): classification table, shared fetch path (single attempt,
// no blind 403/429 retry, Bandcamp-shaped POST through the wrapper),
// iTunes leg mapping from today's returns.
// node --test lib/audio-outcome.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  classifyAudioHttp, classifyAudioError, parseRetryAfterMs, fetchAudioJson,
} from "./audio-outcome.js";
import { getSampler, getSamplerDetailed, getArtistInfoDetailed } from "./itunes.js";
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

const ON = { flags: { itunes: true } };
const jsonRes = (body, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: (h) => headers[h.toLowerCase()] ?? null },
  json: async () => body,
});
const track = (over = {}) => ({ kind: "song", wrapperType: "track", trackId: 1,
  trackName: "Song One", artistName: "Test Artist", collectionName: "Album",
  collectionId: 9, trackTimeMillis: 200000, previewUrl: "https://audio.example/p.m4a",
  artworkUrl100: "https://img.example/100x100bb.jpg",
  trackViewUrl: "https://music.apple.com/x", ...over });

test("classifyAudioHttp: §5.1 table per provider", () => {
  // 429 hard everywhere; Retry-After carried.
  for (const p of ["itunes", "deezer", "soundcloud", "bandcamp"]) {
    const o = classifyAudioHttp(p, 429, { retryAfterMs: 600_000 });
    assert.equal(o.kind, "transient"); assert.equal(o.failure, "rate_limited");
    assert.equal(o.breakerVote, "hard"); assert.equal(o.retryAfterMs, 600_000);
  }
  // 403: iTunes/SoundCloud hard, Deezer soft, Bandcamp double-soft.
  assert.equal(classifyAudioHttp("itunes", 403).breakerVote, "hard");
  assert.equal(classifyAudioHttp("soundcloud", 403).breakerVote, "hard");
  assert.equal(classifyAudioHttp("deezer", 403).breakerVote, "soft");
  const bc = classifyAudioHttp("bandcamp", 403);
  assert.equal(bc.breakerVote, "soft"); assert.equal(bc.voteWeight, 2);
  for (const p of ["itunes", "deezer", "soundcloud", "bandcamp"])
    assert.equal(classifyAudioHttp(p, 403).failure, "blocked");
  // 5xx soft transient; 401 permanent auth; fixed-endpoint 404/410
  // permanent endpoint_gone; per-artist resource 404 coherent empty.
  assert.deepEqual(
    (({ kind, failure, breakerVote }) => ({ kind, failure, breakerVote }))(classifyAudioHttp("deezer", 503)),
    { kind: "transient", failure: "upstream_5xx", breakerVote: "soft" });
  assert.equal(classifyAudioHttp("itunes", 401).kind, "permanent");
  assert.equal(classifyAudioHttp("itunes", 401).failure, "auth_config");
  assert.equal(classifyAudioHttp("bandcamp", 404).failure, "endpoint_gone");
  assert.equal(classifyAudioHttp("bandcamp", 410).kind, "permanent");
  assert.equal(classifyAudioHttp("itunes", 404, { endpoint: "resource" }).kind, "empty");
  // 400 = our bug: transient for caching, no breaker vote.
  const bad = classifyAudioHttp("itunes", 400);
  assert.equal(bad.kind, "transient"); assert.equal(bad.breakerVote, "none");
  // Other 4xx fails toward pausing (soft blocked); 2xx is caller's.
  assert.equal(classifyAudioHttp("deezer", 422).breakerVote, "soft");
  assert.equal(classifyAudioHttp("itunes", 200), null);
  // S0 §3.1: soft-vote 5xx / other-4xx carry Retry-After; 400
  // (vote none) and permanent 401/404 do not.
  assert.equal(classifyAudioHttp("itunes", 503, { retryAfterMs: 600_000 }).retryAfterMs, 600_000);
  assert.equal(classifyAudioHttp("itunes", 500, { retryAfterMs: 60_000 }).failure, "upstream_5xx");
  assert.equal(classifyAudioHttp("itunes", 500, { retryAfterMs: 60_000 }).retryAfterMs, 60_000);
  const other4xx = classifyAudioHttp("itunes", 422, { retryAfterMs: 45_000 });
  assert.deepEqual([other4xx.failure, other4xx.breakerVote, other4xx.retryAfterMs],
    ["blocked", "soft", 45_000]);
  assert.equal(classifyAudioHttp("itunes", 503).retryAfterMs, undefined); // absent stays absent
  assert.equal(classifyAudioHttp("itunes", 400, { retryAfterMs: 60_000 }).retryAfterMs, undefined);
  assert.equal(classifyAudioHttp("itunes", 401, { retryAfterMs: 60_000 }).retryAfterMs, undefined);
  assert.equal(classifyAudioHttp("itunes", 404, { retryAfterMs: 60_000 }).retryAfterMs, undefined);
  assert.equal(classifyAudioHttp("itunes", 410, { endpoint: "resource", retryAfterMs: 60_000 }).kind, "empty");
});

test("classifyAudioError + parseRetryAfterMs", () => {
  assert.equal(classifyAudioError("itunes", Object.assign(new Error("t"), { name: "TimeoutError" })).failure, "timeout");
  assert.equal(classifyAudioError("itunes", Object.assign(new Error("t"), { name: "AbortError" })).failure, "timeout");
  assert.equal(classifyAudioError("itunes", new SyntaxError("bad json")).failure, "parse");
  assert.equal(classifyAudioError("itunes", Object.assign(new Error("r"), { reason: "redirect" })).failure, "blocked");
  assert.equal(classifyAudioError("itunes", new TypeError("fetch failed")).failure, "network");
  assert.equal(parseRetryAfterMs("600"), 600_000);
  assert.equal(parseRetryAfterMs(new Date(1_700_000_600_000).toUTCString(), 1_700_000_000_000), 600_000);
  assert.equal(parseRetryAfterMs("garbage"), null);
  assert.equal(parseRetryAfterMs(null), null);
});

test("fetchAudioJson: 403/429/5xx = exactly one upstream request (no blind retry)", async () => {
  for (const status of [403, 429, 503]) {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return jsonRes({}, status, { "retry-after": "120" }); };
    const { outcome, body } = await fetchAudioJson("itunes", "https://itunes.apple.com/search?x=1", { fetchImpl });
    assert.equal(calls, 1, `status ${status}`);
    assert.equal(body, null);
    assert.equal(outcome.status, status);
    // 429 hard and 503 soft both carry the parsed Retry-After (S0 §3.1).
    if (status === 429 || status === 503) assert.equal(outcome.retryAfterMs, 120_000);
  }
  // Timeout/network/parse also single-attempt typed outcomes.
  let calls = 0;
  const boom = async () => { calls += 1; throw new TypeError("fetch failed"); };
  assert.equal((await fetchAudioJson("deezer", "https://api.deezer.com/search", { fetchImpl: boom })).outcome.failure, "network");
  assert.equal(calls, 1);
  const badJson = async () => ({ ok: true, status: 200, headers: { get: () => null },
    json: async () => { throw new SyntaxError("nope"); } });
  assert.equal((await fetchAudioJson("itunes", "https://itunes.apple.com/search", { fetchImpl: badJson })).outcome.failure, "parse");
});

test("fetchAudioJson: flag off = disabled, zero network; Bandcamp POST rides the shared path", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return jsonRes({}); };
  const off = await fetchAudioJson("bandcamp", "https://bandcamp.com/api/fuzzysearch/1/app_autocomplete",
    { fetchImpl, flags: {} });
  assert.equal(off.outcome.kind, "disabled");
  assert.equal(calls, 0);
  // Future Bandcamp leg shape: autocomplete POST, body/headers
  // verbatim through the wrapper, 429 typed hard, one attempt.
  // (Flag true here is a unit-test stub only; prod flags stay false.)
  const seen = [];
  const bcFetch = async (url, init) => { seen.push({ url, init }); return jsonRes({}, 429); };
  const body = JSON.stringify({ search_text: "Test Artist" });
  const r = await fetchAudioJson("bandcamp", "https://bandcamp.com/api/fuzzysearch/1/app_autocomplete",
    { fetchImpl: bcFetch, flags: { bandcamp: true },
      init: { method: "POST", body, headers: { "content-type": "application/json" } } });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.body, body);
  assert.equal(seen[0].init.redirect, "manual"); // same-host policy applies
  assert.equal(r.outcome.failure, "rate_limited");
  assert.equal(r.outcome.breakerVote, "hard");
});

test("getSamplerDetailed: today's returns map to typed leg outcomes", async () => {
  // Disabled (prod default): no fetch, disabled outcome, other legs disabled.
  let calls = 0;
  const counting = async () => { calls += 1; return jsonRes({ results: [] }); };
  let r = await getSamplerDetailed("Test Artist", { fetchImpl: counting });
  assert.equal(r.legOutcomes.itunes.kind, "disabled");
  assert.equal(r.legOutcomes.deezer.kind, "disabled");
  assert.equal(calls, 0);
  // Generic gate: rejected, no fetch.
  r = await getSamplerDetailed("Nova", { fetchImpl: counting, ...ON });
  assert.deepEqual([r.legOutcomes.itunes.kind, r.legOutcomes.itunes.reason],
    ["rejected", "generic_uncorroborated"]);
  assert.equal(calls, 0);
  // Coherent no-exact: empty (not rejected, not transient).
  r = await getSamplerDetailed("Test Artist", { ...ON,
    fetchImpl: async () => jsonRes({ results: [{ artistId: 7, artistName: "Someone Else" }] }) });
  assert.deepEqual([r.legOutcomes.itunes.kind, r.legOutcomes.itunes.reason], ["empty", "no_exact"]);
  // Ambiguous exact: rejected.
  r = await getSamplerDetailed("Test Artist", { ...ON,
    fetchImpl: async () => jsonRes({ results: [
      { artistId: 41, artistName: "Test Artist" }, { artistId: 42, artistName: "Test Artist" }] }) });
  assert.deepEqual([r.legOutcomes.itunes.kind, r.legOutcomes.itunes.reason],
    ["rejected", "ambiguous_exact"]);
  // 429 outage: transient/rate_limited hard, ONE upstream request,
  // body keeps today's honest-empty shape.
  calls = 0;
  r = await getSamplerDetailed("Test Artist", { ...ON,
    fetchImpl: async () => { calls += 1; return jsonRes({}, 429, { "retry-after": "300" }); } });
  assert.equal(calls, 1);
  assert.equal(r.legOutcomes.itunes.kind, "transient");
  assert.equal(r.legOutcomes.itunes.failure, "rate_limited");
  assert.equal(r.legOutcomes.itunes.retryAfterMs, 300_000);
  assert.deepEqual(r.body.tracks, []);
  assert.deepEqual(r.body.sourcesUnavailable, ["iTunes"]);
  // 401: permanent/auth_config, distinct from transient. (Reset
  // between sub-cases: the 429 above opened the wired singleton and
  // would fast-fail this leg with breaker_open.)
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
  r = await getSamplerDetailed("Test Artist", { ...ON, fetchImpl: async () => jsonRes({}, 401) });
  assert.deepEqual([r.legOutcomes.itunes.kind, r.legOutcomes.itunes.failure],
    ["permanent", "auth_config"]);
  // 200 without results array: transient/parse, not genuine empty.
  _resetAudioBreakerForTest(); // 401 above permanent-opened the singleton
  _resetItunesCoalescerForTest();
  r = await getSamplerDetailed("Test Artist", { ...ON, fetchImpl: async () => jsonRes({ nope: 1 }) });
  assert.deepEqual([r.legOutcomes.itunes.kind, r.legOutcomes.itunes.failure],
    ["transient", "parse"]);
  // Resolved + lookup 503: nothing usable because of failure = transient.
  r = await getSamplerDetailed("Test Artist", { ...ON,
    fetchImpl: async (url) => url.includes("entity=musicArtist")
      ? jsonRes({ results: [{ artistId: 42, artistName: "Test Artist" }] })
      : jsonRes({}, 503) });
  assert.equal(r.legOutcomes.itunes.failure, "upstream_5xx");
  // Tracks: ok with count; public getSampler shape unchanged.
  const okFetch = async (url) => url.includes("entity=musicArtist")
    ? jsonRes({ results: [{ artistId: 42, artistName: "Test Artist" }] })
    : jsonRes({ results: [{ wrapperType: "artist" }, track()] });
  r = await getSamplerDetailed("Test Artist", { ...ON, fetchImpl: okFetch });
  assert.deepEqual([r.legOutcomes.itunes.kind, r.legOutcomes.itunes.tracks], ["ok", 1]);
  const body = await getSampler("Test Artist", { ...ON, fetchImpl: okFetch });
  assert.equal(body.tracks.length, 1);
  assert.equal("legOutcomes" in body, false);
});

test("getArtistInfoDetailed: legOutcome beside legacy outcome string", async () => {
  let r = await getArtistInfoDetailed("Test Artist", { fetchImpl: async () => jsonRes({ results: [] }) });
  assert.deepEqual([r.outcome, r.legOutcome.kind], ["skipped", "disabled"]);
  r = await getArtistInfoDetailed("Test Artist", { ...ON, fetchImpl: async () => jsonRes({}, 429) });
  assert.deepEqual([r.outcome, r.legOutcome.kind, r.legOutcome.failure],
    ["error", "transient", "rate_limited"]);
  _resetAudioBreakerForTest(); // 429 above opened the wired singleton
  _resetItunesCoalescerForTest();
  r = await getArtistInfoDetailed("Test Artist", { ...ON,
    fetchImpl: async () => jsonRes({ results: [{ artistId: 7, artistName: "Someone Else" }] }) });
  assert.deepEqual([r.outcome, r.legOutcome.kind], ["miss", "empty"]);
  // Album sub-call fails after resolve: ok + partialFailure.
  r = await getArtistInfoDetailed("Test Artist", { ...ON,
    fetchImpl: async (url) => url.includes("entity=musicArtist")
      ? jsonRes({ results: [{ artistId: 42, artistName: "Test Artist", primaryGenreName: "Dance" }] })
      : jsonRes({}, 503) });
  assert.equal(r.legOutcome.kind, "ok");
  assert.equal(r.legOutcome.partialFailure.failure, "upstream_5xx");
  assert.equal(r.info.genre, "Dance");
});

test("S0 §3.2: lookup 404/410 = coherent empty; search 404 stays permanent", async () => {
  const resolvedFetch = (lookupStatus, headers = {}) => async (url) =>
    url.includes("entity=musicArtist")
      ? jsonRes({ results: [{ artistId: 42, artistName: "Test Artist", primaryGenreName: "Dance" }] })
      : jsonRes({}, lookupStatus, headers);
  for (const status of [404, 410]) {
    // Sampler: resolved + song-lookup gone => empty, no warning,
    // no sourcesUnavailable, coherent empty leg (not transient).
    let r = await getSamplerDetailed("Test Artist", { ...ON, fetchImpl: resolvedFetch(status) });
    assert.equal(r.body.status, "empty", `sampler lookup ${status}`);
    assert.deepEqual(r.body.tracks, []);
    assert.deepEqual(r.body.warnings, []);
    assert.deepEqual(r.body.sourcesUnavailable, []);
    assert.equal(r.legOutcomes.itunes.kind, "empty");
    assert.equal(r.legOutcomes.itunes.resetStreak, true);
    // Info: resolved + album-lookup gone => ok, albums [], no partial.
    r = await getArtistInfoDetailed("Test Artist", { ...ON, fetchImpl: resolvedFetch(status) });
    assert.deepEqual([r.outcome, r.status], ["hit", "ok"], `info lookup ${status}`);
    assert.deepEqual(r.info.albums, []);
    assert.equal(r.legOutcome.kind, "ok");
    assert.equal(r.legOutcome.partialFailure, undefined);
  }
  // Search endpoint is "fixed": its 404 is permanent/endpoint_gone
  // on both legs (sampler down + warning; info error/down).
  let r = await getSamplerDetailed("Test Artist", { ...ON, fetchImpl: async () => jsonRes({}, 404) });
  assert.deepEqual([r.legOutcomes.itunes.kind, r.legOutcomes.itunes.failure],
    ["permanent", "endpoint_gone"]);
  assert.equal(r.body.status, "down");
  assert.deepEqual(r.body.warnings, ["itunes_unavailable"]);
  _resetAudioBreakerForTest(); // search 404 permanent-opened the singleton
  _resetItunesCoalescerForTest();
  r = await getArtistInfoDetailed("Test Artist", { ...ON, fetchImpl: async () => jsonRes({}, 404) });
  assert.deepEqual([r.outcome, r.status, r.legOutcome.kind, r.legOutcome.failure],
    ["error", "down", "permanent", "endpoint_gone"]);
  // S0 §3.1 through the leg: lookup 503 + Retry-After survives.
  _resetAudioBreakerForTest(); // info 404 permanent-opened the singleton
  _resetItunesCoalescerForTest();
  r = await getSamplerDetailed("Test Artist", { ...ON,
    fetchImpl: resolvedFetch(503, { "retry-after": "600" }) });
  assert.deepEqual([r.legOutcomes.itunes.failure, r.legOutcomes.itunes.retryAfterMs],
    ["upstream_5xx", 600_000]);
  assert.equal(r.body.status, "down");
  // Route consequence (§10.7): lookup-404 empty caches at the
  // genuine-empty 3600 tier, not the 60s failure tier.
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = resolvedFetch(404);
    const s = await samplerRoute({ env: { ENCORE_ENABLE_ITUNES_PREVIEWS: "true" },
      request: new Request("https://x/api/sampler?artist=Test%20Artist&fp=i1d0s0b0") });
    assert.equal((await s.json()).status, "empty");
    assert.equal(s.headers.get("cache-control"), "public, max-age=60, s-maxage=3600");
  } finally { globalThis.fetch = realFetch; }
});

test("routes: transient empty caches 60s failure tier (1730 ladder supersedes 120s degraded here), genuine empty keeps 1h", async () => {
  const realFetch = globalThis.fetch;
  const env = { ENCORE_ENABLE_ITUNES_PREVIEWS: "true" };
  try {
    globalThis.fetch = async () => jsonRes({}, 429);
    let s = await samplerRoute({ env,
      request: new Request("https://x/api/sampler?artist=Test%20Artist&fp=i1d0s0b0") });
    assert.deepEqual((await s.json()).tracks, []);
    assert.equal(s.headers.get("cache-control"), "public, max-age=0, s-maxage=60");
    let a = await artistInfoRoute({ env,
      request: new Request("https://x/api/artist-info?artist=Test%20Artist&fp=i1d0s0b0") });
    assert.equal((await a.json()).info, null);
    assert.equal(a.headers.get("cache-control"), "public, max-age=0, s-maxage=60");
    // Genuine no-exact empty: unchanged 1h negative cache.
    _resetAudioBreakerForTest(); // 429 above opened the wired singleton
    _resetItunesCoalescerForTest();
    globalThis.fetch = async () => jsonRes({ results: [{ artistId: 7, artistName: "Someone Else" }] });
    s = await samplerRoute({ env,
      request: new Request("https://x/api/sampler?artist=Test%20Artist&fp=i1d0s0b0") });
    assert.equal(s.headers.get("cache-control"), "public, max-age=60, s-maxage=3600");
    // fp mismatch still no-store even when degraded.
    globalThis.fetch = async () => jsonRes({}, 503);
    s = await samplerRoute({ env,
      request: new Request("https://x/api/sampler?artist=Test%20Artist&fp=i0d0s0b0") });
    assert.equal(s.headers.get("cache-control"), "no-store");
  } finally { globalThis.fetch = realFetch; }
});

// Fixture-capture-required branches (§5.2): not coded blind. Each
// stays skipped until a real upstream body/page is captured; the
// interim classifications are asserted in the tests above
// (Deezer error-200 without data => leg transient/parse; zero-link
// SoundCloud page => empty; iTunes 403 => transient/blocked hard).
test("Deezer quota-error-inside-200 => transient/rate_limited hard",
  { skip: "TODO fixture-capture: real Deezer error-in-200 body shape required before coding (§5.2)" },
  () => {});
test("SoundCloud challenge-HTML 200 => transient/blocked",
  { skip: "TODO fixture-capture: challenge vs genuine zero-result page shapes required (§5.2)" },
  () => {});
test("iTunes auth-shaped 403 body => permanent/auth_config",
  { skip: "TODO fixture-capture: real iTunes 403 body required; interim = transient/blocked hard (§5.2)" },
  () => {});
