// Prefetch expiry guardrail (zz-prefetch-expiry-1730.md §§4-5.3, §5.4.10):
// hosting meta/prefetch paths must mint nothing — zero signed-preview
// tokens in any response, and no signed-URL provider host in shipped code —
// keyed to displayed order, claimed once, sampler intent-only on Save-Data.
// The signed token is built dynamically so this file itself keeps the
// tree-wide grep at zero.
// Run: node --test src/encore-prefetch.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { claimDisplayedArtists, samplerPrefetchAllowed, SAMPLER_PREFETCH_LIMIT }
  from "./encore-prefetch.js";
import { createApi } from "./encore-api-shim.js";
import { getSampler, getArtistInfo } from "../lib/itunes.js";
import { onRequestGet as samplerRoute } from "../functions/api/sampler.js";
import { onRequestGet as artistInfoRoute } from "../functions/api/artist-info.js";
import { resetCountersForTest } from "../lib/observability.js";
// Breaker test isolation (wiring packet §10 + review F4): once the
// audio-breaker singleton is wired into the legs, one hard outcome
// would open it and fast-fail later tests in this file. Reset it
// before each test, paired with resetCountersForTest() —
// _resetAudioBreakerForTest does not clear the observability
// registry series. Static import: a renamed/missing export fails
// loudly at load instead of silently losing isolation.
import { _resetAudioBreakerForTest } from "../lib/audio-breaker-live.js";
import { _resetItunesCoalescerForTest } from "../lib/itunes-coalesce.js";
beforeEach(() => {
  resetCountersForTest();
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
});

const SIGNED = "hd" + "nea="; // Deezer signed-preview query token
const SIGNED_HOSTS = ["api." + "deezer" + ".com", "dz" + "cdn" + ".net"];
const evs = (...artists) => artists.map((artist) => ({ artist }));
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});
const assertMintFree = (value, label) =>
  assert.ok(!JSON.stringify(value).includes(SIGNED), `${label} carries a signed URL`);

// --- selection: displayed order + attempted-set + window -------------------

test("claim: displayed order, deduped, capped at the window", () => {
  const attempted = new Set();
  const displayed = evs("C", "A", "C", "B", "D"); // e.g. price-sorted display
  assert.deepEqual(claimDisplayedArtists(displayed, attempted, 3), ["C", "A", "B"]);
  assert.deepEqual([...attempted], ["C", "A", "B"]);
});

test("claim: re-run on list change claims nothing already attempted", () => {
  const attempted = new Set();
  const list = evs(...Array.from({ length: 30 }, (_, i) => `Artist ${i}`));
  assert.equal(claimDisplayedArtists(list, attempted, SAMPLER_PREFETCH_LIMIT).length, 12);
  // Same displayed window, new array identity (price-map update): no re-run,
  // and ranks 13+ are NOT fanned out to just because the effect re-ran.
  assert.deepEqual(claimDisplayedArtists([...list], attempted, SAMPLER_PREFETCH_LIMIT), []);
  // A filter/sort bringing a new artist into the window claims only it.
  const reshuffled = evs("New Act", ...list.slice(0, 29).map((e) => e.artist));
  assert.deepEqual(claimDisplayedArtists(reshuffled, attempted, SAMPLER_PREFETCH_LIMIT),
    ["New Act"]);
});

test("claim: garbage inputs claim nothing and never throw", () => {
  assert.deepEqual(claimDisplayedArtists(null, new Set(), 12), []);
  assert.deepEqual(claimDisplayedArtists(evs("A"), null, 12), []);
  assert.deepEqual(claimDisplayedArtists(evs("A"), new Set(), 0), []);
  assert.deepEqual(claimDisplayedArtists([{ artist: "" }, {}, null], new Set(), 12), []);
});

test("save-data: sampler prefetch intent-only, unknown connection unchanged", () => {
  assert.equal(samplerPrefetchAllowed({ saveData: true }), false);
  assert.equal(samplerPrefetchAllowed({ saveData: false }), true);
  assert.equal(samplerPrefetchAllowed(undefined), true);
  assert.equal(samplerPrefetchAllowed(null), true);
  assert.equal(samplerPrefetchAllowed({}), true);
});

// --- zero-signed-token acceptance (§5.4.10) --------------------------------

test("acceptance: meta hits artist-info only; meta+prefetch payloads mint-free", async () => {
  const urls = [];
  const api = createApi({
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes("/health")) return jsonRes({ flagsFingerprint: "i1d0s0b0" });
      if (url.includes("/sampler"))
        return jsonRes({ tracks: [{ id: "t1", source: "iTunes",
          audioUrl: "https://audio.example/p.m4a" }], sourcesUsed: ["iTunes"] });
      if (url.includes("/artist-info"))
        return jsonRes({ info: { name: "The Band", genre: "Rock", artwork: null, albums: [] } });
      return jsonRes({});
    },
  });
  const meta = await api.getArtistMeta({ artists: ["The Band", "Other Act"] });
  assert.ok(urls.every((u) => !u.includes("/sampler")),
    `meta must never call the sampler/audio path: ${urls.join(",")}`);
  assertMintFree(meta, "getArtistMeta response");
  urls.length = 0;
  const audio = await api.getArtistAudio({ artist: "The Band" }); // prefetch leg
  assertMintFree(audio, "prefetched getArtistAudio response");
  assertMintFree(urls, "prefetch request URLs");
});

test("acceptance: server sampler/info mint-free; all-off makes zero upstream calls", async () => {
  const upstream = [];
  const fetchImpl = async (url) => {
    upstream.push(String(url));
    return String(url).includes("entity=musicArtist")
      ? jsonRes({ results: [{ artistId: 42, artistName: "Test Artist",
          primaryGenreName: "Rock", artistLinkUrl: "https://music.apple.com/a" }] })
      : jsonRes({ results: [{ wrapperType: "artist" },
          { kind: "song", wrapperType: "track", trackId: 1, trackName: "Song One",
            artistName: "Test Artist", collectionName: "Album", collectionId: 9,
            trackTimeMillis: 200000, previewUrl: "https://audio.example/p.m4a",
            artworkUrl100: "https://img.example/100x100bb.jpg",
            trackViewUrl: "https://music.apple.com/x" }] });
  };
  const sampler = await getSampler("Test Artist", { fetchImpl, flags: { itunes: true } });
  const info = await getArtistInfo("Test Artist", { fetchImpl, flags: { itunes: true } });
  assert.equal(sampler.tracks.length, 1); // playable preview still ships
  assertMintFree(sampler, "getSampler body");
  assertMintFree(info, "getArtistInfo body");
  assert.ok(upstream.length > 0 && upstream.every((u) =>
    new URL(u).hostname === "itunes.apple.com"),
    `upstream must be iTunes-only: ${upstream.join(",")}`);

  upstream.length = 0;
  const off = { itunes: false, deezer: false, soundcloud: false, bandcamp: false };
  assertMintFree(await getSampler("Test Artist", { fetchImpl, flags: off }), "all-off sampler");
  assertMintFree(await getArtistInfo("Test Artist", { fetchImpl, flags: off }), "all-off info");
  assert.deepEqual(upstream, []); // providers all false: no fetch, no mint
});

test("acceptance: all-off routes ship mint-free bodies, providers all false", async () => {
  for (const [route, path] of [
    [samplerRoute, "/api/sampler?artist=Test%20Artist&fp=i0d0s0b0"],
    [artistInfoRoute, "/api/artist-info?artist=Test%20Artist&fp=i0d0s0b0"],
  ]) {
    const res = await route({ env: {}, request: new Request(`https://x${path}`) });
    const body = await res.json();
    assertMintFree(body, `${path} body`);
    assert.deepEqual(body.providers,
      { itunes: false, deezer: false, soundcloud: false, bandcamp: false });
  }
});

test("acceptance: no signed token or signed-provider host in shipped source", () => {
  const roots = ["../src/", "../api/", "../functions/", "../lib/"];
  const walk = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`]);
  for (const file of roots.flatMap(walk)) {
    if (!/\.(js|ts|tsx|mjs)$/.test(file)) continue;
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(!text.includes(SIGNED), `${file} contains a signed-preview token`);
    if (!file.endsWith(".test.mjs"))
      for (const host of SIGNED_HOSTS)
        assert.ok(!text.includes(host), `${file} references ${host} — minting must ` +
          "land as durable sampler + intent-time resolve, not a prefetch port (§5.3)");
  }
});

// --- App wiring pins (no unit harness for App.tsx; static, like siblings) --

test("App: prefetch/meta/photos keyed to displayed order, claimed, save-data gated", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.ok(!app.includes("rawEvents.slice(0, 12)"),
    "sampler prefetch must not key off rawEvents order");
  assert.match(app, /claimDisplayedArtists\(\s*events, prefetchAttemptedRef\.current, SAMPLER_PREFETCH_LIMIT\)/);
  assert.match(app, /samplerPrefetchAllowed\(/);
  assert.match(app, /claimDisplayedArtists\(\s*events\.slice\(0, visibleCount\), imageAttemptedRef\.current, visibleCount\)/);
  assert.match(app, /claimDisplayedArtists\(\s*events\.slice\(0, visibleCount\), metaAttemptedRef\.current, visibleCount\)/);
});
