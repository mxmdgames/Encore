// Audio breaker WIRING tests
// (zz-audio-breaker-wiring-0106.md §10 cases 1-12, mapping spec
// zz-audio-breaker-1735 §8; packet §2 probe token, §3 classification
// residuals, §4 leg wiring, §5 cache/status ladder, §6 registry,
// §7 flag-off proof; amendment 0115 A1/A3/A5/A6/A10).
//
// S2+S3 wiring has landed flag-off: lib/audio-breaker-live.js
// (singleton `audioBreaker`, fail-open `acquireAudioLeg`/
// `recordAudioLeg`, `_resetAudioBreakerForTest`), the injectable
// `breaker` option on getSamplerDetailed/getArtistInfoDetailed/
// getPhoto, and the §5.2 dead-tier deletion. This file is in the
// default gate (scripts/run-tests.mjs); targeted run:
//   npm run test:breaker-wiring
//   node --test lib/audio-breaker-wiring.test.mjs
// No product behavior is mocked into passing: breakers are the real
// createAudioBreaker machine, fetch is stubbed at the network edge
// only, and the one throwing-breaker stub (case 10) is the packet's
// own fail-open requirement.
//
// Test isolation (packet §10 + amendment A4): a 429 case opens the
// singleton and would fast-fail the next test in the same file, so
// beforeEach resets the singleton via _resetAudioBreakerForTest()
// paired with resetCountersForTest() (the breaker reset does not
// clear registry series). The same paired reset lives in the 8
// leg-caller files: lib/itunes.test.mjs, lib/audio-outcome.test.mjs,
// lib/sampler-cache-headers.test.mjs, lib/photos.test.mjs,
// lib/observability.test.mjs, lib/adapters.test.mjs,
// lib/generic-gate.test.mjs, src/encore-prefetch.test.mjs.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createAudioBreaker, BREAKER_STATES } from "./audio-breaker.js";
import { AUDIO_PROVIDERS, disabledOutcome, transientOutcome, okOutcome } from "./audio-outcome.js";
import { getSamplerDetailed, getArtistInfoDetailed } from "./itunes.js";
import { _resetItunesCoalescerForTest } from "./itunes-coalesce.js";
import { getPhoto } from "./photos.js";
import {
  COUNTER_LABELS, snapshotCounters as registryCounters, resetCountersForTest,
} from "./observability.js";
import { CACHE_FAIL_60, CACHE_EMPTY_3600, CACHE_PHOTO_DEGRADED_3600 } from "./http.js";
import { onRequestGet as samplerRoute } from "../functions/api/sampler.js";
import { onRequestGet as artistInfoRoute } from "../functions/api/artist-info.js";
import { onRequestGet as photosRoute } from "../functions/api/photos.js";

// The live singleton module is the packet §4.1 seam. Dynamic import
// + requireLive() so a missing module/export fails each dependent
// case by name instead of collapsing the file into one import error.
const live = await import("./audio-breaker-live.js").catch(() => null);
const requireLive = () => {
  assert.ok(live, "seam missing: lib/audio-breaker-live.js (packet §4.1) not built yet");
  for (const name of ["audioBreaker", "acquireAudioLeg", "recordAudioLeg", "_resetAudioBreakerForTest"])
    assert.ok(live[name] !== undefined, `seam missing: audio-breaker-live.js must export ${name} (packet §4.1)`);
  return live;
};

const MIN = 60_000;
const ON = { itunes: true };
const OFF = { itunes: false, deezer: false, soundcloud: false, bandcamp: false };
const ENV_ON = { ENCORE_ENABLE_ITUNES_PREVIEWS: "true" };
const ARTIST = "Test Artist"; // non-generic per lib/generic-gate.js
const GENERIC = "Nova"; // generic-shaped: pre-fetch gate, zero network

const realFetch = globalThis.fetch;
beforeEach(() => {
  resetCountersForTest();
  // Singleton test-isolation reset (packet §10): mandatory once wired.
  live?._resetAudioBreakerForTest?.();
  _resetItunesCoalescerForTest();
});
afterEach(() => { globalThis.fetch = realFetch; });

// Real breaker machine, fake clock + zero jitter (random()=0.5) so
// cooldown expiries are exact. Injected via the legs' `breaker`
// option (packet §4.1 deterministic-test seam); prod omits it and
// gets the singleton.
function harness() {
  let t = 1_700_000_000_000;
  const breaker = createAudioBreaker({ now: () => t, random: () => 0.5 });
  return { breaker, advance: (ms) => { t += ms; }, now: () => t };
}
const snap = (breaker) => breaker.snapshot("itunes");
const series = (counters, name, labels = {}) =>
  counters.filter((c) => c.name === name &&
    Object.entries(labels).every(([k, v]) => c.labels[k] === v));
const seriesValue = (counters, name, labels = {}) =>
  series(counters, name, labels).reduce((n, c) => n + c.value, 0);
const breakerOutcomes = (breaker, labels = {}) =>
  seriesValue(breaker.snapshotCounters(), "encore_audio_breaker_outcomes_total", labels);
const breakerTransitions = (breaker, labels = {}) =>
  seriesValue(breaker.snapshotCounters(), "encore_audio_breaker_transitions_total", labels);

// Network-edge stub. Handlers keyed by leg sub-call; every call is
// counted by bucket so "zero fetch" asserts the exact bucket.
const res = (body, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: (h) => headers[String(h).toLowerCase()] ?? null },
  json: async () => body,
});
const resolvedRow = { artistId: 42, artistName: ARTIST, primaryGenreName: "Dance",
  artistLinkUrl: "https://music.apple.com/a" };
const trackRow = { kind: "song", wrapperType: "track", trackId: 1, trackName: "Song One",
  artistName: ARTIST, collectionName: "Album", collectionId: 9, trackTimeMillis: 200000,
  previewUrl: "https://audio.example/p.m4a", artworkUrl100: "https://img.example/100x100bb.jpg",
  trackViewUrl: "https://music.apple.com/x" };
const albumRow = { wrapperType: "collection", collectionName: "Album", collectionId: 2,
  releaseDate: "2024-01-01", primaryGenreName: "Dance",
  artworkUrl100: "https://img.example/100x100bb.jpg",
  collectionViewUrl: "https://music.apple.com/al" };
const wikiMiss = () => res({}, 404);
const wikiHit = () => res({ type: "standard", title: ARTIST, description: "British DJ",
  extract: `${ARTIST} is a DJ.`, thumbnail: { source: "https://upload.wikimedia.org/ta.jpg" } });

function stubFetch(handlers = {}) {
  const calls = { wiki: 0, search: 0, songLookup: 0, albumLookup: 0, other: 0 };
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("wikipedia")) { calls.wiki += 1; return (handlers.wiki ?? wikiMiss)(); }
    if (u.includes("entity=musicArtist")) {
      calls.search += 1;
      return (handlers.search ?? (() => res({ results: [resolvedRow] })))();
    }
    if (u.includes("entity=song")) {
      calls.songLookup += 1;
      return (handlers.songLookup ?? (() => res({ results: [trackRow] })))();
    }
    if (u.includes("entity=album")) {
      calls.albumLookup += 1;
      return (handlers.albumLookup ?? (() => res({ results: [albumRow] })))();
    }
    calls.other += 1;
    return res({ results: [] });
  };
  return { fetchImpl, calls, itunesCalls: () => calls.search + calls.songLookup + calls.albumLookup };
}
const statusStub = (status, headers) => () => res({}, status, headers);

// §10.1 (§8.1): sampler 429 opens; next sampler call zero-fetch
// fast-fail, down/60 ladder at the route, no-store on fp mismatch.
test("wiring 1: sampler 429 opens breaker; next call zero-fetch breaker_open down, route CACHE_FAIL_60 / fp-mismatch no-store (§10.1/§8.1)", async () => {
  const { breaker } = harness();
  const down = stubFetch({ search: statusStub(429) });
  const first = await getSamplerDetailed(ARTIST, { fetchImpl: down.fetchImpl, flags: ON, breaker });
  assert.equal(first.body.status, "down");
  assert.equal(snap(breaker).state, "open", "429 leg must record exactly one hard vote and open (packet §4.2)");

  const wouldSucceed = stubFetch();
  const second = await getSamplerDetailed(ARTIST, { fetchImpl: wouldSucceed.fetchImpl, flags: ON, breaker });
  assert.equal(wouldSucceed.itunesCalls(), 0, "breaker_open fast-fail must make zero network calls");
  assert.equal(second.body.status, "down");
  assert.deepEqual(second.body.tracks, []);
  assert.equal(second.body.coverage, "none");
  assert.deepEqual(second.body.warnings, ["itunes_unavailable"]);
  assert.deepEqual(second.body.sourcesChecked, [], "provider not consulted on fast-fail");
  assert.deepEqual(second.body.sourcesUnavailable, ["iTunes"], "packet §4.2 fast-fail arm pins sourcesUnavailable");
  assert.equal(second.legOutcomes.itunes.kind, "transient");
  assert.equal(second.legOutcomes.itunes.failure, "breaker_open");
  assert.equal(second.legOutcomes.itunes.breakerVote, "none");

  // Route ladder through the singleton (packet §5): first route call
  // 429s upstream, second fast-fails locally; header is the 60s
  // failure tier on fp match and no-store on fp mismatch.
  requireLive();
  let routeCalls = 0;
  globalThis.fetch = async () => { routeCalls += 1; return res({}, 429); };
  const r1 = await samplerRoute({ env: ENV_ON,
    request: new Request(`https://x/api/sampler?artist=${encodeURIComponent(ARTIST)}&fp=i1d0s0b0`) });
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).status, "down");
  assert.equal(r1.headers.get("cache-control"), CACHE_FAIL_60);
  const callsAfterOpen = routeCalls;
  const r2 = await samplerRoute({ env: ENV_ON,
    request: new Request(`https://x/api/sampler?artist=${encodeURIComponent(ARTIST)}&fp=i1d0s0b0`) });
  assert.equal(routeCalls, callsAfterOpen, "route fast-fail must not refetch upstream");
  assert.equal((await r2.json()).status, "down");
  assert.equal(r2.headers.get("cache-control"), CACHE_FAIL_60);
  const r3 = await samplerRoute({ env: ENV_ON,
    request: new Request(`https://x/api/sampler?artist=${encodeURIComponent(ARTIST)}&fp=i0d0s0b0`) });
  assert.equal(r3.headers.get("cache-control"), "no-store", "fp mismatch keeps no-store precedence");
});

// §10.2 (§8.14): one shared state, both directions, photos included.
test("wiring 2: shared breaker state both directions — info 429 fast-fails sampler, sampler 429 fast-fails photos artwork, photos-path 429 fast-fails artist-info (§10.2/§8.14)", async () => {
  { // info leg trips -> sampler fast-fails
    const { breaker } = harness();
    const down = stubFetch({ search: statusStub(429) });
    const info = await getArtistInfoDetailed(ARTIST, { fetchImpl: down.fetchImpl, flags: ON, breaker });
    assert.equal(info.status, "down");
    assert.equal(snap(breaker).state, "open", "info leg must record its vote (packet §4.3)");
    const ok = stubFetch();
    const sampler = await getSamplerDetailed(ARTIST, { fetchImpl: ok.fetchImpl, flags: ON, breaker });
    assert.equal(ok.itunesCalls(), 0);
    assert.equal(sampler.legOutcomes.itunes.failure, "breaker_open");
    assert.equal(sampler.body.status, "down");
  }
  { // sampler trips -> photos artwork leg fast-fails (wiki miss)
    const { breaker } = harness();
    const down = stubFetch({ search: statusStub(429) });
    await getSamplerDetailed(ARTIST, { fetchImpl: down.fetchImpl, flags: ON, breaker });
    assert.equal(snap(breaker).state, "open");
    const photoStub = stubFetch({ wiki: wikiMiss });
    const photo = await getPhoto(ARTIST, { fetchImpl: photoStub.fetchImpl, flags: ON, breaker });
    assert.equal(photoStub.itunesCalls(), 0, "photos artwork leg must fast-fail on the shared breaker");
    assert.equal(photo.image, null);
    assert.equal(photo.status, "down", "wiki miss + breaker_open info leg = down (packet §4.3b/§5)");
  }
  { // photos path (via L2) trips -> artist-info fast-fails
    const { breaker } = harness();
    const down = stubFetch({ wiki: wikiMiss, search: statusStub(429) });
    const photo = await getPhoto(ARTIST, { fetchImpl: down.fetchImpl, flags: ON, breaker });
    assert.equal(photo.status, "down");
    assert.equal(snap(breaker).state, "open", "photos-path L2 leg votes once via getArtistInfoDetailed, never in photos.js");
    const ok = stubFetch();
    const info = await getArtistInfoDetailed(ARTIST, { fetchImpl: ok.fetchImpl, flags: ON, breaker });
    assert.equal(ok.itunesCalls(), 0);
    assert.deepEqual(
      { info: info.info, outcome: info.outcome, status: info.status },
      { info: null, outcome: "error", status: "down" });
    assert.equal(info.legOutcome.failure, "breaker_open");
  }
});

// §10.3 (§8.5 + packet §2 token): half-open single probe under
// concurrency; concurrent recorded fast-fails must not release the
// probe; stale-probe record after lease lapse + re-grant moves
// nothing.
test("wiring 3: half-open single probe under concurrent fast-fail; recorded breaker_open outcomes do not release probe (token); stale probe moves nothing (§10.3/§8.5)", async () => {
  const { breaker, advance } = harness();
  const down = stubFetch({ search: statusStub(429) });
  await getSamplerDetailed(ARTIST, { fetchImpl: down.fetchImpl, flags: ON, breaker });
  assert.equal(snap(breaker).state, "open");
  advance(5 * MIN + 1); // hard cooldown (5 min, zero jitter) expired

  // Probe leg held in flight by a deferred search fetch.
  let releaseSearch, searchEntered;
  const entered = new Promise((r) => { searchEntered = r; });
  const held = new Promise((r) => { releaseSearch = r; });
  const probeStub = stubFetch({
    search: () => { searchEntered(); return held.then(() => res({ results: [resolvedRow] })); },
  });
  const probePromise = getSamplerDetailed(ARTIST, { fetchImpl: probeStub.fetchImpl, flags: ON, breaker });
  await entered;
  assert.equal(snap(breaker).state, "half_open");
  assert.equal(snap(breaker).probeInFlight, true);
  assert.notEqual(snap(breaker).probeId, null, "probe grant must mint a probeId token (packet §2)");
  const liveProbeId = snap(breaker).probeId;

  // Concurrent sampler + info legs fast-fail with zero network, and
  // recording their breaker_open outcomes must NOT release the probe.
  const concurrent = stubFetch();
  const [cSampler, cInfo] = await Promise.all([
    getSamplerDetailed(ARTIST, { fetchImpl: concurrent.fetchImpl, flags: ON, breaker }),
    getArtistInfoDetailed(ARTIST, { fetchImpl: concurrent.fetchImpl, flags: ON, breaker }),
  ]);
  assert.equal(concurrent.itunesCalls(), 0, "concurrent legs fast-fail while probe in flight");
  assert.equal(cSampler.legOutcomes.itunes.failure, "breaker_open");
  assert.equal(cInfo.legOutcome.failure, "breaker_open");
  assert.equal(snap(breaker).state, "half_open", "fast-fail records must not resolve half-open");
  assert.equal(snap(breaker).probeInFlight, true, "fast-fail records must not release the probe slot (packet §2)");
  assert.equal(snap(breaker).probeId, liveProbeId);
  assert.equal(breakerOutcomes(breaker, { failure: "breaker_open", state: "half_open" }), 2,
    "both fast-fails are still counted for §7 volume");

  releaseSearch();
  const probe = await probePromise;
  assert.equal(probe.body.status, "partial"); // 1 track served
  assert.equal(snap(breaker).state, "closed", "probe success closes");
  assert.equal(snap(breaker).reopenCount, 0);
  const next = stubFetch();
  const after = await getSamplerDetailed(ARTIST, { fetchImpl: next.fetchImpl, flags: ON, breaker });
  assert.ok(next.itunesCalls() > 0, "next leg after probe success fetches normally");
  assert.equal(after.body.status, "partial");

  // Stale probe: lease lapses, a new probe is granted, then records
  // carrying the stale token (or none) move nothing.
  const h2 = harness();
  const b2 = h2.breaker;
  b2.record("itunes", transientOutcome("rate_limited", { status: 429, breakerVote: "hard" }), { flags: ON });
  h2.advance(5 * MIN + 1);
  const grant1 = b2.acquire("itunes", { flags: ON });
  assert.equal(grant1.probe, true);
  assert.notEqual(grant1.probeId, null, "acquire probe decision must carry probeId (packet §2)");
  h2.advance(61_000); // 60s probe lease lapses
  const grant2 = b2.acquire("itunes", { flags: ON });
  assert.equal(grant2.probe, true);
  assert.notEqual(grant2.probeId, grant1.probeId, "re-grant mints a fresh token");
  b2.record("itunes", transientOutcome("breaker_open", { breakerVote: "none" }),
    { flags: ON, probeId: grant1.probeId });
  assert.equal(snap(b2).state, "half_open", "stale-token record must not resolve half-open");
  assert.equal(snap(b2).probeInFlight, true, "stale-token record must not release the live probe");
  b2.record("itunes", transientOutcome("breaker_open", { breakerVote: "none" }), { flags: ON });
  assert.equal(snap(b2).probeInFlight, true, "tokenless fast-fail record must not release the live probe");
  b2.record("itunes", okOutcome(1), { flags: ON, probeId: grant2.probeId });
  assert.equal(snap(b2).state, "closed", "only the live probe holder resolves half-open");
});

// §10.4: generic gate consumes no probe and moves no breaker state.
test("wiring 4: generic name while open = generic empty, zero fetch, breaker unchanged; generic first in half-open consumes no probe (§10.4)", async () => {
  const { breaker, advance } = harness();
  const down = stubFetch({ search: statusStub(429) });
  await getSamplerDetailed(ARTIST, { fetchImpl: down.fetchImpl, flags: ON, breaker });
  assert.equal(snap(breaker).state, "open", "precondition: breaker open before generic legs");
  const before = snap(breaker);
  const countersBefore = breaker.snapshotCounters();

  const stub = stubFetch();
  const gSampler = await getSamplerDetailed(GENERIC, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
  assert.equal(gSampler.body.status, "empty", "generic empty shape, not breaker down");
  assert.deepEqual(gSampler.body.warnings, ["artist_generic_uncorroborated"]);
  assert.equal(gSampler.legOutcomes.itunes.kind, "rejected");
  const gInfo = await getArtistInfoDetailed(GENERIC, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
  assert.deepEqual(
    { info: gInfo.info, outcome: gInfo.outcome, status: gInfo.status },
    { info: null, outcome: "skipped", status: "empty" });
  assert.equal(stub.itunesCalls(), 0, "generic gate is pre-fetch: zero network");
  assert.deepEqual(snap(breaker), before,
    "generic legs neither acquire nor record: state/cooldown/streak untouched (packet §4.2)");
  assert.deepEqual(breaker.snapshotCounters(), countersBefore, "generic legs mint no breaker series");

  // Generic arriving first after cooldown expiry must not consume
  // the half-open probe; the next real leg is the probe.
  advance(5 * MIN + 1);
  const gFirst = await getSamplerDetailed(GENERIC, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
  assert.equal(gFirst.body.status, "empty");
  assert.equal(snap(breaker).state, "open", "generic leg must not transition open -> half_open");
  assert.equal(snap(breaker).probeInFlight, false);
  const probeStub = stubFetch();
  const probe = await getSamplerDetailed(ARTIST, { fetchImpl: probeStub.fetchImpl, flags: ON, breaker });
  assert.ok(probeStub.itunesCalls() > 0, "first non-generic leg after expiry is the probe and fetches");
  assert.equal(probe.body.status, "partial");
  assert.equal(snap(breaker).state, "closed");
});

// §10.5 (§7 flag-off proof): golden bodies/headers, zero iTunes
// fetch, zero breaker series, garbage flags, on(open)->off->on
// closed, photos-only flag-off reset, singleton reset isolation.
test("wiring 5: flag-off golden bodies/headers + zero fetch + zero breaker series; garbage flags identical; on(open)->off->on closed; photos-only reset; singleton reset (§10.5/§7)", async () => {
  const goldenSamplerBody = {
    artist: { name: ARTIST, itunesArtistId: null },
    tracks: [], coverage: "none", status: "empty", sourcesUsed: [],
    links: {
      appleMusic: null,
      youtubeSearch: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${ARTIST} official audio`)}`,
      spotifySearch: `https://open.spotify.com/search/${encodeURIComponent(ARTIST)}`,
      bandcamp: null,
    },
    warnings: [], providers: OFF, flagsFingerprint: "i0d0s0b0",
    sourcesChecked: [], sourcesUnavailable: [],
  };
  const { breaker } = harness();
  for (const flags of [OFF, { itunes: "true" }, { itunes: 1 }, {}, undefined]) {
    const stub = stubFetch();
    const sampler = await getSamplerDetailed(ARTIST, { fetchImpl: stub.fetchImpl, flags, breaker });
    assert.deepEqual(sampler.body, goldenSamplerBody, `flag-off sampler golden body, flags=${JSON.stringify(flags)}`);
    const info = await getArtistInfoDetailed(ARTIST, { fetchImpl: stub.fetchImpl, flags, breaker });
    assert.deepEqual(
      { info: info.info, outcome: info.outcome, status: info.status },
      { info: null, outcome: "skipped", status: "empty" });
    assert.equal(info.legOutcome.kind, "disabled");
    const photo = await getPhoto(ARTIST, { fetchImpl: stub.fetchImpl, flags, breaker });
    assert.deepEqual(photo, { artist: ARTIST, image: null, source: null, status: "empty",
      providers: OFF, flagsFingerprint: "i0d0s0b0" },
      "flag-off photos golden body (wiki miss; iTunes leg never consulted)");
    assert.equal(stub.itunesCalls(), 0, "flag-off/garbage flags: zero iTunes fetch");
  }
  assert.deepEqual(breaker.snapshotCounters(), [], "flag-off legs mint zero breaker series");
  assert.equal(snap(breaker).state, "closed");

  // Route goldens flag-off: fp match keeps the 3600 empty tier,
  // fp mismatch is no-store; bodies identical to pre-wiring shapes.
  let routeItunesCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes("wikipedia")) return wikiMiss();
    routeItunesCalls += 1;
    return res({ results: [resolvedRow] });
  };
  const sRoute = await samplerRoute({ env: {},
    request: new Request(`https://x/api/sampler?artist=${encodeURIComponent(ARTIST)}&fp=i0d0s0b0`) });
  assert.deepEqual(await sRoute.json(), goldenSamplerBody);
  assert.equal(sRoute.headers.get("cache-control"), CACHE_EMPTY_3600);
  const sMismatch = await samplerRoute({ env: {},
    request: new Request(`https://x/api/sampler?artist=${encodeURIComponent(ARTIST)}&fp=i1d0s0b0`) });
  assert.equal(sMismatch.headers.get("cache-control"), "no-store");
  const iRoute = await artistInfoRoute({ env: {},
    request: new Request(`https://x/api/artist-info?artist=${encodeURIComponent(ARTIST)}&fp=i0d0s0b0`) });
  assert.deepEqual(await iRoute.json(),
    { info: null, status: "empty", providers: OFF, flagsFingerprint: "i0d0s0b0" });
  assert.equal(iRoute.headers.get("cache-control"), CACHE_EMPTY_3600);
  const pRoute = await photosRoute({ env: {},
    request: new Request(`https://x/api/photos?artist=${encodeURIComponent(ARTIST)}&fp=i0d0s0b0`) });
  const { fetchedAt, ...photoBody } = await pRoute.json();
  assert.ok(Number.isFinite(Date.parse(fetchedAt)), "photos fetchedAt marker present (excluded from golden)");
  assert.deepEqual(photoBody, { artist: ARTIST, image: null, source: null, status: "empty",
    providers: OFF, flagsFingerprint: "i0d0s0b0" });
  assert.equal(pRoute.headers.get("cache-control"), CACHE_EMPTY_3600);
  assert.equal(routeItunesCalls, 0, "flag-off routes make zero iTunes calls");
  assert.deepEqual(
    registryCounters().filter((c) => c.name.startsWith("encore_audio_breaker_")), [],
    "flag-off traffic mints zero encore_audio_breaker_* registry series");

  // on(open) -> off -> on starts closed, reopenCount 0 (packet §3.3
  // via the flag-off acquire-reset, §4.2/§4.3).
  const h2 = harness();
  const down = stubFetch({ search: statusStub(429) });
  await getSamplerDetailed(ARTIST, { fetchImpl: down.fetchImpl, flags: ON, breaker: h2.breaker });
  assert.equal(snap(h2.breaker).state, "open");
  const offStub = stubFetch();
  const offLeg = await getSamplerDetailed(ARTIST, { fetchImpl: offStub.fetchImpl, flags: OFF, breaker: h2.breaker });
  assert.deepEqual(offLeg.body, goldenSamplerBody, "flag-off leg after open still returns the golden empty body");
  assert.equal(snap(h2.breaker).state, "closed", "first flag-off leg resets the breaker closed");
  assert.equal(snap(h2.breaker).reopenCount, 0);
  assert.equal(snap(h2.breaker).consecutiveTransient, 0);
  const onStub = stubFetch();
  const onLeg = await getSamplerDetailed(ARTIST, { fetchImpl: onStub.fetchImpl, flags: ON, breaker: h2.breaker });
  assert.ok(onStub.itunesCalls() > 0, "re-enabled leg fetches: on->off->on starts closed, no inherited fast-fail");
  assert.equal(onLeg.body.status, "partial");

  // Photos-only flag-off traffic also resets (packet §4.3a): photos
  // returns before L2 when iTunes is off, so it must acquire-reset
  // itself or a stale open breaker survives to re-enable.
  const h3 = harness();
  await getSamplerDetailed(ARTIST, { fetchImpl: stubFetch({ search: statusStub(429) }).fetchImpl, flags: ON, breaker: h3.breaker });
  assert.equal(snap(h3.breaker).state, "open");
  const photoOff = stubFetch({ wiki: wikiMiss });
  await getPhoto(ARTIST, { fetchImpl: photoOff.fetchImpl, flags: OFF, breaker: h3.breaker });
  assert.equal(photoOff.itunesCalls(), 0);
  assert.equal(snap(h3.breaker).state, "closed", "photos-only flag-off traffic resets a stale open breaker");

  // Singleton + test-isolation reset (packet §4.1/§10): legs without
  // an injected breaker use the singleton; _resetAudioBreakerForTest
  // returns it closed/zeroed so the next test cannot inherit an open
  // breaker.
  const { audioBreaker, _resetAudioBreakerForTest } = requireLive();
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
  assert.equal(audioBreaker.snapshot("itunes").state, "closed");
  assert.deepEqual(audioBreaker.snapshotCounters(), [], "singleton snapshot zeroed after reset");
  const singletonDown = stubFetch({ search: statusStub(429) });
  await getSamplerDetailed(ARTIST, { fetchImpl: singletonDown.fetchImpl, flags: ON });
  assert.equal(audioBreaker.snapshot("itunes").state, "open",
    "leg without injected breaker records into the singleton");
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
  assert.equal(audioBreaker.snapshot("itunes").state, "closed");
  assert.deepEqual(audioBreaker.snapshotCounters(), []);
  const singletonOk = stubFetch();
  const afterReset = await getSamplerDetailed(ARTIST, { fetchImpl: singletonOk.fetchImpl, flags: ON });
  assert.ok(singletonOk.itunesCalls() > 0, "post-reset leg fetches instead of inheriting fast-fail");
  assert.equal(afterReset.body.status, "partial");
});

// §10.6 (§8.6/§8.7 adapted): record exactly once per leg.
test("wiring 6: record-exactly-once — one leg one outcomes increment max; partial info records ok only; unbuilt providers mint no series (§10.6)", async () => {
  const { breaker } = harness();
  // Search ok + song lookup 500 = ONE transient leg outcome, however
  // many sub-calls ran.
  const lookupDown = stubFetch({ songLookup: statusStub(500) });
  const failed = await getSamplerDetailed(ARTIST, { fetchImpl: lookupDown.fetchImpl, flags: ON, breaker });
  assert.equal(failed.body.status, "down");
  assert.equal(lookupDown.calls.search, 1);
  assert.equal(lookupDown.calls.songLookup, 1);
  assert.equal(snap(breaker).consecutiveTransient, 1, "one soft vote per leg, not per sub-call");
  assert.equal(breakerOutcomes(breaker), 1, "exactly one outcomes increment for the leg");
  assert.equal(breakerOutcomes(breaker, { failure: "upstream_5xx", vote: "soft" }), 1);

  // Healthy search+lookup leg: recorded once as ok (uncounted by
  // design), streak reset, no second outcomes increment.
  const ok = stubFetch();
  const healthy = await getSamplerDetailed(ARTIST, { fetchImpl: ok.fetchImpl, flags: ON, breaker });
  assert.equal(healthy.body.status, "partial");
  assert.equal(snap(breaker).consecutiveTransient, 0, "coherent leg resets the streak");
  assert.equal(breakerOutcomes(breaker), 1, "healthy leg mints no outcomes series");

  // Partial info leg (albums 500): records the ok only;
  // partialFailure is never separately recorded/counted.
  const h2 = harness();
  await getSamplerDetailed(ARTIST,
    { fetchImpl: stubFetch({ songLookup: statusStub(500) }).fetchImpl, flags: ON, breaker: h2.breaker });
  assert.equal(snap(h2.breaker).consecutiveTransient, 1);
  const partialStub = stubFetch({ albumLookup: statusStub(500) });
  const partial = await getArtistInfoDetailed(ARTIST, { fetchImpl: partialStub.fetchImpl, flags: ON, breaker: h2.breaker });
  assert.equal(partial.status, "degraded");
  assert.equal(partial.legOutcome.kind, "ok");
  assert.ok(partial.legOutcome.partialFailure, "partialFailure carried on the ok outcome");
  assert.equal(snap(h2.breaker).consecutiveTransient, 0, "partial-is-ok resets the streak (packet §4.3)");
  assert.equal(breakerOutcomes(h2.breaker), 1,
    "partialFailure not separately counted: still only the seeding leg's increment");

  // Unbuilt providers: flag-on-but-unbuilt slots are never recorded.
  const h3 = harness();
  const allOn = { itunes: true, deezer: true, soundcloud: true, bandcamp: true };
  const leg = await getSamplerDetailed(ARTIST, { fetchImpl: stubFetch().fetchImpl, flags: allOn, breaker: h3.breaker });
  for (const p of ["deezer", "soundcloud", "bandcamp"]) {
    assert.equal(leg.legOutcomes[p].kind, "disabled", p);
    assert.equal(leg.legOutcomes[p].reason, "adapter_not_built", p);
    assert.equal(h3.breaker.snapshot(p).state, "closed", p);
  }
  assert.deepEqual(
    h3.breaker.snapshotCounters().filter((c) => c.labels.provider !== "itunes"), [],
    "unbuilt providers mint no breaker series");
});

// §10.7 (packet §3.2): lookup is a resource; search 404 is permanent.
test("wiring 7: lookup 404/410 = coherent empty (sampler empty/no-warning, info ok/no-partial); search 404 = permanent-open (§10.7)", async () => {
  for (const status of [404, 410]) {
    const { breaker } = harness();
    const stub = stubFetch({ songLookup: statusStub(status) });
    const sampler = await getSamplerDetailed(ARTIST, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
    assert.equal(sampler.body.status, "empty", `song lookup ${status}: genuine empty tier, not down`);
    assert.deepEqual(sampler.body.warnings, [], `song lookup ${status}: no itunes_unavailable warning`);
    assert.equal(sampler.legOutcomes.itunes.kind, "empty");
    assert.equal(sampler.legOutcomes.itunes.reason, "upstream_empty"); // A6 truthful pin
    assert.equal(snap(breaker).state, "closed", "resource 404 is a coherent reset vote, never permanent");
    assert.equal(breakerTransitions(breaker), 0);
  }
  {
    const { breaker } = harness();
    const stub = stubFetch({ albumLookup: statusStub(404) });
    const info = await getArtistInfoDetailed(ARTIST, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
    assert.equal(info.outcome, "hit");
    assert.equal(info.status, "ok", "album lookup 404: ok, not degraded");
    assert.deepEqual(info.info.albums, []);
    assert.equal(info.legOutcome.kind, "ok");
    assert.equal(info.legOutcome.partialFailure, undefined, "resource-empty album lookup is not a partial failure");
    assert.equal(snap(breaker).state, "closed");
  }
  {
    const { breaker } = harness();
    const stub = stubFetch({ search: statusStub(404) });
    const sampler = await getSamplerDetailed(ARTIST, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
    assert.equal(sampler.body.status, "down");
    assert.equal(sampler.legOutcomes.itunes.kind, "permanent");
    assert.equal(sampler.legOutcomes.itunes.failure, "endpoint_gone");
    assert.equal(snap(breaker).state, "permanent_open", "search-endpoint 404 votes permanent");
    assert.equal(breakerTransitions(breaker, { to: "permanent_open", trigger: "permanent" }), 1,
      "permanent-open transition series minted (alert source, packet §6.3)");
  }
});

// §10.8 (packet §3.1/§8.2): 5xx Retry-After carry on the
// threshold-crossing soft leg; 400 mints no vote.
test("wiring 8: 503 + Retry-After 600 as threshold-crossing soft leg honors 10min cooldown capped at max; 400 + Retry-After mints no vote (§10.8)", async () => {
  const { breaker, now } = harness();
  for (let i = 0; i < 3; i += 1) {
    const leg = await getSamplerDetailed(ARTIST,
      { fetchImpl: stubFetch({ search: statusStub(503) }).fetchImpl, flags: ON, breaker });
    assert.equal(leg.body.status, "down");
  }
  assert.equal(snap(breaker).state, "closed", "3 soft votes below iTunes threshold 4");
  assert.equal(snap(breaker).consecutiveTransient, 3);
  const crossing = await getSamplerDetailed(ARTIST, {
    fetchImpl: stubFetch({ search: statusStub(503, { "retry-after": "600" }) }).fetchImpl,
    flags: ON, breaker,
  });
  assert.equal(crossing.legOutcomes.itunes.failure, "upstream_5xx");
  assert.equal(crossing.legOutcomes.itunes.retryAfterMs, 600_000,
    "classifyAudioHttp must carry Retry-After on 5xx (packet §3.1)");
  assert.equal(snap(breaker).state, "open", "4th soft vote crosses the threshold");
  assert.equal(snap(breaker).cooldownMs, 600_000,
    "opening leg's Retry-After honored: max(soft 2min, 600s) capped at 15min max");
  assert.equal(snap(breaker).openUntil, now() + 600_000);

  const h2 = harness();
  const bad = await getSamplerDetailed(ARTIST, {
    fetchImpl: stubFetch({ search: statusStub(400, { "retry-after": "600" }) }).fetchImpl,
    flags: ON, breaker: h2.breaker,
  });
  assert.equal(bad.legOutcomes.itunes.breakerVote, "none", "400 is the our-bug vote-none row");
  assert.equal(bad.legOutcomes.itunes.retryAfterMs, undefined,
    "Retry-After not carried on 400: nothing consumes it (packet §3.1)");
  assert.equal(snap(h2.breaker).state, "closed");
  assert.equal(snap(h2.breaker).consecutiveTransient, 0, "400 mints no vote and no streak");
});

// §10.9 (packet §6): registry series/labels exact, reopen buckets
// incl. 4plus, unknown collapse, parity, no banned label values.
test("wiring 9: registry exact breaker series/labels, reopen 4plus, unknown collapses to other, parity, no artist/URL/status labels (§10.9)", async () => {
  // Allowlist parity (packet §6.1).
  const transitionsSpec = COUNTER_LABELS.encore_audio_breaker_transitions_total;
  const outcomesSpec = COUNTER_LABELS.encore_audio_breaker_outcomes_total;
  assert.ok(transitionsSpec, "registry must register encore_audio_breaker_transitions_total");
  assert.ok(outcomesSpec, "registry must register encore_audio_breaker_outcomes_total");
  assert.deepEqual([...transitionsSpec.provider], AUDIO_PROVIDERS,
    "provider allowlist parity-pinned to AUDIO_PROVIDERS (not AUDIO_LEGS: no generic_all_source)");
  assert.deepEqual([...transitionsSpec.from], [...BREAKER_STATES]);
  assert.deepEqual([...transitionsSpec.to], [...BREAKER_STATES]);
  assert.deepEqual([...transitionsSpec.trigger],
    ["hard", "soft", "probe_hard", "probe_soft", "probe_ok",
     "permanent", "probe_permanent", "schema_drift",
     "cooldown_expired", "disabled_reset"]);
  assert.deepEqual([...transitionsSpec.reopen], ["0", "1", "2", "3", "4plus"]);
  assert.deepEqual([...outcomesSpec.provider], AUDIO_PROVIDERS);
  assert.deepEqual([...outcomesSpec.kind], ["disabled", "transient", "permanent"]);
  assert.deepEqual([...outcomesSpec.failure],
    ["none", "rate_limited", "blocked", "upstream_5xx", "timeout",
     "network", "parse", "breaker_open", "endpoint_gone",
     "auth_config", "schema_drift"]);
  assert.deepEqual([...outcomesSpec.vote], ["hard", "soft", "permanent", "none"]);
  assert.deepEqual([...outcomesSpec.state], [...BREAKER_STATES]);

  // Live forwarding: singleton events land in the registry with
  // surface added, exact labels, nothing collapsed to "other".
  const { audioBreaker, _resetAudioBreakerForTest } = requireLive();
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
  resetCountersForTest();
  await getSamplerDetailed(ARTIST,
    { fetchImpl: stubFetch({ search: statusStub(429) }).fetchImpl, flags: ON });
  const fastFail = await getSamplerDetailed(ARTIST, { fetchImpl: stubFetch().fetchImpl, flags: ON });
  assert.equal(fastFail.legOutcomes.itunes.failure, "breaker_open");
  let registry = registryCounters();
  assert.equal(seriesValue(registry, "encore_audio_breaker_transitions_total",
    { provider: "itunes", from: "closed", to: "open", trigger: "hard", reopen: "0", surface: "hosting" }), 1,
    "hard-open transition series with reopen bucket");
  assert.equal(seriesValue(registry, "encore_audio_breaker_outcomes_total",
    { provider: "itunes", kind: "transient", failure: "breaker_open", vote: "none", state: "open", surface: "hosting" }), 1,
    "fast-fail outcomes series");
  assert.equal(seriesValue(registry, "encore_audio_gate_decisions_total",
    { leg: "itunes", outcome: "error", reason: "breaker_open", surface: "hosting" }), 1,
    "AUDIO_REASONS gains breaker_open: decision reason must not collapse to other");
  assert.deepEqual(registry.filter((c) =>
    c.name.startsWith("encore_audio_breaker_") &&
    Object.values(c.labels).includes("other")), [],
    "no breaker label collapses to other on the happy wiring path");

  // Permanent-open series + disabled failure:"none" (packet §6.1).
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
  resetCountersForTest();
  await getSamplerDetailed(ARTIST,
    { fetchImpl: stubFetch({ search: statusStub(404) }).fetchImpl, flags: ON });
  audioBreaker.record("itunes", disabledOutcome("provider_disabled"), { flags: ON });
  registry = registryCounters();
  assert.equal(seriesValue(registry, "encore_audio_breaker_transitions_total",
    { provider: "itunes", from: "closed", to: "permanent_open", trigger: "permanent", reopen: "0", surface: "hosting" }), 1);
  assert.equal(seriesValue(registry, "encore_audio_breaker_outcomes_total",
    { provider: "itunes", kind: "permanent", failure: "endpoint_gone", vote: "permanent", state: "permanent_open", surface: "hosting" }), 1);
  assert.equal(seriesValue(registry, "encore_audio_breaker_outcomes_total",
    { provider: "itunes", kind: "disabled", failure: "none", vote: "none", surface: "hosting" }), 1,
    "disabled outcomes carry failure none, not other (packet §6.1)");

  // Reopen buckets incl. 4plus after 4 failed probes (machine emit;
  // the open->1h alert filter, packet §6.2/§6.3).
  const { breaker, advance } = harness();
  const hard = () => transientOutcome("rate_limited", { status: 429, breakerVote: "hard" });
  breaker.record("itunes", hard(), { flags: ON });
  for (let i = 0; i < 4; i += 1) {
    advance(16 * MIN); // past any capped cooldown
    const grant = breaker.acquire("itunes", { flags: ON });
    assert.equal(grant.probe, true);
    breaker.record("itunes", hard(), { flags: ON, probeId: grant.probeId });
  }
  assert.equal(snap(breaker).reopenCount, 4);
  for (const bucket of ["1", "2", "3", "4plus"])
    assert.equal(breakerTransitions(breaker,
      { to: "open", trigger: "probe_hard", reopen: bucket }), 1,
      `probe_hard transition carries reopen bucket ${bucket}`);

  // Unknown trigger/provider collapses to other + unknown-label count.
  const { incrementCounter } = await import("./observability.js");
  resetCountersForTest();
  incrementCounter("encore_audio_breaker_transitions_total",
    { provider: "bogus", from: "closed", to: "open", trigger: "bogus_trigger", reopen: "0", surface: "hosting" });
  registry = registryCounters();
  assert.equal(seriesValue(registry, "encore_audio_breaker_transitions_total",
    { provider: "other", trigger: "other" }), 1, "unknown provider/trigger collapse to other");
  assert.ok(seriesValue(registry, "encore_counter_unknown_label_total",
    { counter: "encore_audio_breaker_transitions_total" }) >= 1,
    "collapse is fail-visible via the unknown-label counter");

  // No artist/URL/status/free-text label anywhere in breaker series.
  for (const c of [...registry, ...breaker.snapshotCounters()]) {
    if (!c.name.startsWith("encore_audio_breaker_")) continue;
    for (const [k, v] of Object.entries(c.labels)) {
      assert.ok(!["artist", "url", "status", "name"].includes(k), `banned label key ${k}`);
      assert.ok(!String(v).includes(ARTIST) && !String(v).includes("http"),
        `banned label value ${k}=${v}`);
    }
  }
});

// §10.10 (packet §4.1): fail-open wrappers.
test("wiring 10: fail-open — throwing breaker: legs proceed, fetch happens, error class counted, no throw escapes (§10.10)", async () => {
  const throwingBreaker = {
    acquire() { throw new TypeError("breaker bug"); },
    record() { throw new TypeError("breaker bug"); },
    snapshot() { throw new TypeError("breaker bug"); },
    snapshotCounters() { return []; },
    reset() {},
  };
  const samplerStub = stubFetch();
  const sampler = await getSamplerDetailed(ARTIST,
    { fetchImpl: samplerStub.fetchImpl, flags: ON, breaker: throwingBreaker });
  assert.equal(sampler.body.status, "partial", "breaker bug must never take audio down");
  assert.ok(samplerStub.itunesCalls() > 0, "leg proceeds to fetch when acquire throws");
  assert.equal(seriesValue(registryCounters(), "encore_api_error_total",
    { error_class: "type", surface: "hosting" }), 2,
    "acquireAudioLeg + recordAudioLeg each count the error class (packet §4.1)");

  resetCountersForTest();
  const infoStub = stubFetch();
  const info = await getArtistInfoDetailed(ARTIST,
    { fetchImpl: infoStub.fetchImpl, flags: ON, breaker: throwingBreaker });
  assert.equal(info.status, "ok");
  assert.ok(infoStub.itunesCalls() > 0);
  assert.equal(seriesValue(registryCounters(), "encore_api_error_total",
    { error_class: "type", surface: "hosting" }), 2);
});

// §10.11 (packet §4.3b/§5): photos status ladder.
test("wiring 11: photos ladder — wiki miss + breaker_open down/60; wiki error + artwork degraded/3600; partial-no-artwork degraded/3600; wiki hit never acquires (§10.11)", async () => {
  { // wiki miss + breaker_open => down, route CACHE_FAIL_60
    const { breaker } = harness();
    await getSamplerDetailed(ARTIST,
      { fetchImpl: stubFetch({ search: statusStub(429) }).fetchImpl, flags: ON, breaker });
    assert.equal(snap(breaker).state, "open");
    const stub = stubFetch({ wiki: wikiMiss });
    const photo = await getPhoto(ARTIST, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
    assert.equal(stub.itunesCalls(), 0);
    assert.equal(photo.status, "down");

    requireLive();
    let routeItunesCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes("wikipedia")) return wikiMiss();
      routeItunesCalls += 1;
      return res({}, 429);
    };
    await samplerRoute({ env: ENV_ON,
      request: new Request(`https://x/api/sampler?artist=${encodeURIComponent(ARTIST)}&fp=i1d0s0b0`) });
    const callsAfterOpen = routeItunesCalls;
    const pRoute = await photosRoute({ env: ENV_ON,
      request: new Request(`https://x/api/photos?artist=${encodeURIComponent(ARTIST)}&fp=i1d0s0b0`) });
    assert.equal(routeItunesCalls, callsAfterOpen, "photos artwork leg fast-fails: zero iTunes fetch");
    assert.equal((await pRoute.json()).status, "down");
    assert.equal(pRoute.headers.get("cache-control"), CACHE_FAIL_60);
  }
  { // wiki error + artwork hit => degraded (3600 tier), and the ok
    // leg records through the shared breaker (streak reset).
    const { breaker } = harness();
    await getSamplerDetailed(ARTIST,
      { fetchImpl: stubFetch({ songLookup: statusStub(500) }).fetchImpl, flags: ON, breaker });
    assert.equal(snap(breaker).consecutiveTransient, 1, "precondition: soft streak seeded via sampler leg");
    const stub = stubFetch({ wiki: statusStub(503) });
    const photo = await getPhoto(ARTIST, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
    assert.equal(photo.source, "itunes-artwork");
    assert.equal(photo.status, "degraded");
    assert.equal(CACHE_PHOTO_DEGRADED_3600, "public, max-age=60, s-maxage=3600");
    assert.equal(snap(breaker).consecutiveTransient, 0,
      "photos artwork ok leg records once via L2 and resets the streak");
  }
  { // partial-no-artwork => degraded/3600 (0057 §4 drift fix):
    // legOutcome ok + partialFailure is not a failure verdict.
    const { breaker } = harness();
    const stub = stubFetch({ wiki: wikiMiss, albumLookup: statusStub(500) });
    const photo = await getPhoto(ARTIST, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
    assert.equal(photo.image, null);
    assert.equal(photo.status, "degraded",
      "partial info leg (ok+partialFailure) + wiki miss = degraded, was down (packet §4.3b)");
    assert.equal(snap(breaker).state, "closed", "partial leg records ok, no vote");
  }
  { // wiki hit => iTunes leg never acquired, breaker untouched even
    // while open (no fast-fail record minted).
    const { breaker } = harness();
    await getSamplerDetailed(ARTIST,
      { fetchImpl: stubFetch({ search: statusStub(429) }).fetchImpl, flags: ON, breaker });
    assert.equal(snap(breaker).state, "open");
    const countersBefore = breaker.snapshotCounters();
    const stub = stubFetch({ wiki: wikiHit });
    const photo = await getPhoto(ARTIST, { fetchImpl: stub.fetchImpl, flags: ON, breaker });
    assert.equal(photo.status, "ok");
    assert.equal(photo.source, "wikipedia");
    assert.equal(stub.itunesCalls(), 0);
    assert.deepEqual(breaker.snapshotCounters(), countersBefore,
      "wiki hit must not acquire/record the iTunes leg");
    assert.equal(snap(breaker).state, "open", "wiki hit does not reset or resolve the breaker");
  }
});

// §10.12 (packet §5.2): dead 120s tier retired in the wiring slice.
test("wiring 12: dead tier gone — no audioCacheDecision/DEGRADED_* in lib/functions/api prod code; isDegradedOutcome remains (§10.12)", () => {
  const roots = [new URL("./", import.meta.url), new URL("../functions/api/", import.meta.url)];
  const offenders = [];
  for (const root of roots) {
    for (const entry of readdirSync(root, { recursive: true })) {
      const name = String(entry);
      if (!name.endsWith(".js") || name.endsWith(".test.mjs")) continue;
      const text = readFileSync(new URL(name, root), "utf8");
      for (const dead of ["audioCacheDecision", "DEGRADED_TTL_SEC", "DEGRADED_CACHE_CONTROL"])
        if (text.includes(dead)) offenders.push(`${name}: ${dead}`);
    }
  }
  assert.deepEqual(offenders, [],
    "dead 120s tier must be deleted in S3 so lib/http.js stays the only TTL authority (packet §5.2)");
  const outcomeSource = readFileSync(new URL("./audio-outcome.js", import.meta.url), "utf8");
  assert.ok(outcomeSource.includes("isDegradedOutcome"),
    "isDegradedOutcome remains for the multi-provider merge rule (packet §5.1)");
});
