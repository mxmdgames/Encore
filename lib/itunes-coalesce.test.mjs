// Shared-resolve coalescing tests (zz-itunes-shared-resolve-0141.md).
// node --test lib/itunes-coalesce.test.mjs
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createAudioBreaker } from "./audio-breaker.js";
import { getSamplerDetailed, getArtistInfoDetailed } from "./itunes.js";
import { getPhoto } from "./photos.js";
import {
  createItunesCoalescer, itunesResolveKey, itunesAlbumKey,
  _resetItunesCoalescerForTest,
} from "./itunes-coalesce.js";
import { _resetAudioBreakerForTest } from "./audio-breaker-live.js";
import { resetCountersForTest, snapshotCounters } from "./observability.js";
import { onRequestGet as samplerRoute } from "../functions/api/sampler.js";
import { onRequestGet as artistInfoRoute } from "../functions/api/artist-info.js";
import { onRequestGet as photosRoute } from "../functions/api/photos.js";

const ON = { itunes: true };
const ARTIST = "Test Artist";
const realFetch = globalThis.fetch;
beforeEach(() => {
  resetCountersForTest();
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
});
afterEach(() => { globalThis.fetch = realFetch; });

function harness(coalescerOpts = {}) {
  let t = 1_700_000_000_000;
  return {
    breaker: createAudioBreaker({ now: () => t, random: () => 0.5 }),
    coalescer: createItunesCoalescer({ now: () => t, ...coalescerOpts }),
    advance: (ms) => { t += ms; },
  };
}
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
function stubFetch(handlers = {}) {
  const calls = { wiki: 0, search: 0, songLookup: 0, albumLookup: 0, other: 0 };
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("wikipedia")) { calls.wiki++; return (handlers.wiki ?? (() => res({}, 404)))(); }
    if (u.includes("entity=musicArtist")) { calls.search++; return (handlers.search ?? (() => res({ results: [resolvedRow] })))(); }
    if (u.includes("entity=song")) { calls.songLookup++; return (handlers.songLookup ?? (() => res({ results: [trackRow] })))(); }
    if (u.includes("entity=album")) { calls.albumLookup++; return (handlers.albumLookup ?? (() => res({ results: [albumRow] })))(); }
    calls.other++; return res({ results: [] });
  };
  return { fetchImpl, calls, itunesCalls: () => calls.search + calls.songLookup + calls.albumLookup };
}
const statusStub = (status) => () => res({}, status);
const legs = (h, stub, extra = {}) => ({
  fetchImpl: stub.fetchImpl, flags: ON, breaker: h.breaker, coalescer: h.coalescer, ...extra,
});

test("page concurrent: sampler+info+photos = 3 iTunes calls (was 6)", async () => {
  const h = harness(); const stub = stubFetch();
  const [sampler, info, photo] = await Promise.all([
    getSamplerDetailed(ARTIST, legs(h, stub)),
    getArtistInfoDetailed(ARTIST, legs(h, stub)),
    getPhoto(ARTIST, legs(h, stub)),
  ]);
  assert.deepEqual(
    { s: stub.calls.search, song: stub.calls.songLookup, a: stub.calls.albumLookup },
    { s: 1, song: 1, a: 1 });
  assert.equal(stub.itunesCalls(), 3);
  assert.equal(sampler.body.tracks.length, 1);
  assert.equal(info.info.genre, "Dance");
  assert.equal(photo.source, "itunes-artwork");
  assert.ok(Object.isFrozen(info.info.albums));
});

test("page sequential within TTL: photos after wiki delay still joins memo, 3 calls; after TTL refetches", async () => {
  const h = harness(); const stub = stubFetch();
  await getSamplerDetailed(ARTIST, legs(h, stub));
  await getArtistInfoDetailed(ARTIST, legs(h, stub));
  h.advance(30_000);
  const photo = await getPhoto(ARTIST, legs(h, stub));
  assert.equal(photo.source, "itunes-artwork");
  assert.equal(stub.itunesCalls(), 3);
  assert.equal(h.coalescer.snapshot().joined_memo, 3); // info joins resolve; photos joins resolve + album
  h.advance(30_001); // past 60 s from settle
  await getArtistInfoDetailed(ARTIST, legs(h, stub));
  assert.equal(stub.calls.search, 2);
  assert.equal(stub.calls.albumLookup, 2);
});

test("unresolved + ambiguous page: 1 search, no lookups, divergent leg outcomes preserved", async () => {
  const h = harness();
  const none = stubFetch({ search: () => res({ results: [] }) });
  const [s, i, p] = await Promise.all([
    getSamplerDetailed(ARTIST, legs(h, none)),
    getArtistInfoDetailed(ARTIST, legs(h, none)),
    getPhoto(ARTIST, legs(h, none)),
  ]);
  assert.equal(none.itunesCalls(), 1);
  assert.ok(s.body.warnings.includes("artist_unresolved"));
  assert.equal(i.outcome, "miss");
  assert.equal(p.status, "empty");

  const h2 = harness();
  const amb = stubFetch({ search: () => res({ results: [resolvedRow, { ...resolvedRow, artistId: 43 }] }) });
  const [s2, i2] = await Promise.all([
    getSamplerDetailed(ARTIST, legs(h2, amb)),
    getArtistInfoDetailed(ARTIST, legs(h2, amb)),
  ]);
  assert.equal(amb.itunesCalls(), 1);
  assert.equal(s2.legOutcomes.itunes.reason, "ambiguous_exact");
  assert.equal(i2.legOutcome.reason, "no_exact"); // info divergence pinned, not "fixed"
});

test("shared search failure: one fetch, both down, ONE soft vote; failure not memoized", async () => {
  const h = harness(); const stub = stubFetch({ search: statusStub(503) });
  const [s, i] = await Promise.all([
    getSamplerDetailed(ARTIST, legs(h, stub)),
    getArtistInfoDetailed(ARTIST, legs(h, stub)),
  ]);
  assert.equal(stub.calls.search, 1);
  assert.equal(s.body.status, "down");
  assert.equal(i.status, "down");
  const votes = [s.legOutcomes.itunes.breakerVote, i.legOutcome.breakerVote].sort();
  assert.deepEqual(votes, ["none", "soft"]); // owner votes, joiner does not
  assert.equal(h.breaker.snapshot("itunes").consecutiveTransient, 1);
  const retry = await getSamplerDetailed(ARTIST, legs(h, stub));
  assert.equal(stub.calls.search, 2); // fresh retry, no stale-failure memo
  assert.equal(retry.legOutcomes.itunes.breakerVote, "soft");
  assert.equal(h.breaker.snapshot("itunes").consecutiveTransient, 2);
});

test("shared 429: breaker opens once, joiner vote none, next leg fast-fails zero-fetch", async () => {
  const h = harness(); const stub = stubFetch({ search: statusStub(429) });
  const [s, i] = await Promise.all([
    getSamplerDetailed(ARTIST, legs(h, stub)),
    getArtistInfoDetailed(ARTIST, legs(h, stub)),
  ]);
  assert.equal(stub.calls.search, 1);
  assert.deepEqual([s.legOutcomes.itunes.breakerVote, i.legOutcome.breakerVote].sort(), ["hard", "none"]);
  assert.equal(h.breaker.snapshot("itunes").state, "open");
  const next = await getSamplerDetailed(ARTIST, legs(h, stub));
  assert.equal(stub.calls.search, 1);
  assert.equal(next.body.status, "down");
});

test("album failure shared in-flight: info degraded, photos degraded, retry refetches album only", async () => {
  const h = harness(); const stub = stubFetch({ albumLookup: statusStub(503) });
  const [info, photo] = await Promise.all([
    getArtistInfoDetailed(ARTIST, legs(h, stub)),
    getPhoto(ARTIST, legs(h, stub)),
  ]);
  assert.deepEqual({ s: stub.calls.search, a: stub.calls.albumLookup }, { s: 1, a: 1 });
  assert.equal(info.status, "degraded");
  assert.ok(info.legOutcome.partialFailure);
  assert.equal(photo.status, "degraded");
  const retry = await getPhoto(ARTIST, legs(h, stub));
  assert.equal(stub.calls.search, 1);      // resolve memo hit
  assert.equal(stub.calls.albumLookup, 2); // album failure not memoized
  assert.equal(retry.status, "degraded");
});

test("mixed ownership: joiner that owns a sub-call still votes", async () => {
  const h = harness();
  const stub = stubFetch({ songLookup: statusStub(503) });
  await getArtistInfoDetailed(ARTIST, legs(h, stub)); // owns resolve+album
  const s = await getSamplerDetailed(ARTIST, legs(h, stub)); // joins resolve, owns song
  assert.equal(stub.calls.search, 1);
  assert.equal(s.body.status, "down");
  assert.equal(s.legOutcomes.itunes.breakerVote, "soft");
});

test("probe bypasses memo: half-open probe fetches fresh despite warm memo", async () => {
  const h = harness(); const stub = stubFetch();
  await getArtistInfoDetailed(ARTIST, legs(h, stub)); // warm memo
  assert.equal(stub.calls.search, 1);
  const down = stubFetch({ search: statusStub(429) });
  await getSamplerDetailed("Other Artist", legs(h, down)); // opens breaker
  assert.equal(h.breaker.snapshot("itunes").state, "open");
  h.advance(5 * 60_000 + 1); // hard cooldown (jitter zeroed in harness)
  const probe = await getSamplerDetailed(ARTIST, legs(h, stub));
  assert.equal(stub.calls.search, 2); // fresh network evidence, not memo
  assert.equal(probe.body.tracks.length, 1);
  assert.equal(h.breaker.snapshot("itunes").state, "closed");
});

test("flag-off + generic: zero fetch, coalescer untouched", async () => {
  const h = harness(); const stub = stubFetch();
  const off = { fetchImpl: stub.fetchImpl, flags: { itunes: false }, breaker: h.breaker, coalescer: h.coalescer };
  await getSamplerDetailed(ARTIST, off);
  await getArtistInfoDetailed(ARTIST, off);
  await getPhoto(ARTIST, off);
  const gen = await getSamplerDetailed("Nova", legs(h, stub));
  assert.equal(gen.body.status, "empty");
  assert.equal(stub.itunesCalls(), 0);
  assert.deepEqual(h.coalescer.snapshot(),
    { resolveEntries: 0, albumEntries: 0, owner: 0, joined_inflight: 0, joined_memo: 0, evicted: 0, expired: 0 });
});

test("key isolation: country / fp / exact spelling miss; album shares by artistId", async () => {
  const h = harness(); const stub = stubFetch();
  await getArtistInfoDetailed(ARTIST, legs(h, stub));
  await getArtistInfoDetailed(ARTIST, legs(h, stub, { country: "GB" }));
  assert.equal(stub.calls.search, 2);
  await getArtistInfoDetailed(ARTIST, legs(h, stub, { flags: { itunes: true, deezer: true } }));
  assert.equal(stub.calls.search, 3);
  await getArtistInfoDetailed("test artist", legs(h, stub)); // spelling variant: new search…
  assert.equal(stub.calls.search, 4);
  assert.equal(stub.calls.albumLookup, 3); // …but album shared by resolved id (US/fp bucket)
});

test("fetchImpl without coalescer = no sharing (existing tests isolated); coalescer:null disables", async () => {
  const stub = stubFetch();
  const bare = { fetchImpl: stub.fetchImpl, flags: ON, breaker: harness().breaker };
  await getArtistInfoDetailed(ARTIST, bare);
  await getArtistInfoDetailed(ARTIST, bare);
  assert.equal(stub.calls.search, 2);
  const h = harness();
  await getArtistInfoDetailed(ARTIST, legs(h, stub, { coalescer: null }));
  await getArtistInfoDetailed(ARTIST, legs(h, stub, { coalescer: null }));
  assert.equal(stub.calls.search, 4);
});

test("machine: peek states, cap evicts oldest settled never in-flight, validation, event discipline", async () => {
  let t = 0;
  const events = [];
  const c = createItunesCoalescer({ now: () => t, ttlMs: 1000, maxEntries: 2, onEvent: (e) => events.push(e) });
  const k = (a) => itunesResolveKey({ artist: a, country: "US", fp: "i1d0s0b0" });
  assert.equal(c.peek("resolve", k("A")), null);
  let release;
  const slow = c.shareResolve(k("A"), () => new Promise((r) => { release = () => r("a"); }));
  assert.equal(c.peek("resolve", k("A")), "inflight");
  assert.equal(slow.owner, true);
  const join = c.shareResolve(k("A"), async () => "dup");
  assert.equal(join.owner, false); assert.equal(join.joined, "inflight");
  release();
  assert.equal(await slow.promise, "a");
  assert.equal(await join.promise, "a");
  assert.equal(c.peek("resolve", k("A")), "memo");
  await c.shareResolve(k("B"), async () => "b").promise;
  await c.shareResolve(k("C"), async () => "c").promise; // cap 2: evicts A (oldest settled)
  assert.equal(c.peek("resolve", k("A")), null);
  assert.equal(c.snapshot().evicted, 1);
  t += 1000;
  assert.equal(c.peek("resolve", k("B")), null); // expired at TTL boundary
  for (const e of events) assert.deepEqual(Object.keys(e).sort(), ["kind", "role"]);
  assert.throws(() => c.shareResolve(k("X"), null) && c.peek("song", k("X")), TypeError);
  assert.throws(() => createItunesCoalescer({ now: 5 }), TypeError);
  assert.throws(() => createItunesCoalescer({ ttlMs: 0 }), TypeError);
  assert.throws(() => createItunesCoalescer({ maxEntries: 0 }), TypeError);
  const bad = createItunesCoalescer({ onEvent: () => { throw new Error("sink"); } });
  assert.equal(await bad.shareAlbum(itunesAlbumKey({ artistId: 1, country: "US", fp: "i1d0s0b0" }), async () => 7).promise, 7);
});

test("routes sequential (prod singleton path): sampler+info+photos = 3 calls", async () => {
  const stub = stubFetch();
  globalThis.fetch = stub.fetchImpl;
  const env = { ENCORE_ENABLE_ITUNES_PREVIEWS: "true" };
  const req = (path) => ({ request: new Request(`https://x.test${path}`), env });
  const s = await (await samplerRoute(req(`/api/sampler?artist=${encodeURIComponent(ARTIST)}&fp=i1d0s0b0`))).json();
  const i = await (await artistInfoRoute(req(`/api/artist-info?artist=${encodeURIComponent(ARTIST)}&fp=i1d0s0b0`))).json();
  const p = await (await photosRoute(req(`/api/photos?artist=${encodeURIComponent(ARTIST)}&fp=i1d0s0b0`))).json();
  assert.equal(stub.itunesCalls(), 3);
  assert.equal(s.tracks.length, 1);
  assert.equal(i.info.genre, "Dance");
  assert.equal(p.source, "itunes-artwork");
  const series = snapshotCounters().filter((c) => c.name === "encore_itunes_coalesce_total");
  assert.ok(series.length > 0);
  for (const c of series) assert.deepEqual(Object.keys(c.labels).sort(), ["kind", "role", "surface"]);
});
