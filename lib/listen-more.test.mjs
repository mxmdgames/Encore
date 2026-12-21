// node --test lib/listen-more.test.mjs (no network; fetch stubbed)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resolveListenMore, listenFallbackLinks } from "./listen-more.js";
import { _resetAudioBreakerForTest } from "./audio-breaker-live.js";
import { _resetItunesCoalescerForTest } from "./itunes-coalesce.js";

beforeEach(() => {
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
});

const ON = { itunes: true };
const SPOTIFY_ID = "3SozjO3Lat463tQICI9LcE";
const MBID = "45425c84-9092-4e2c-b732-e1d0280b580a";
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: () => null },
  json: async () => body,
  body: { cancel: async () => {} },
});

// Full happy-path upstream stub; `over` replaces a leg by key.
function stubFetch(over = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.startsWith("https://itunes.apple.com/search")) {
      if (over.itunesSearch) return over.itunesSearch(u);
      return jsonRes({ results: [{
        artistId: 1552925732, artistName: "Tyla",
        artistLinkUrl: "https://music.apple.com/us/artist/tyla/1552925732?uo=4",
        primaryGenreName: "Pop",
      }] });
    }
    if (u.startsWith("https://itunes.apple.com/lookup"))
      return jsonRes({ results: [] });
    if (u.includes("wikidata.org") && u.includes("list=search")) {
      if (over.wikidataSearch) return over.wikidataSearch(u);
      assert.match(decodeURIComponent(u), /haswbstatement:P2850=1552925732/);
      return jsonRes({ query: { search: [{ title: "Q118105408" }] } });
    }
    if (u.includes("wbgetclaims")) {
      if (over.wikidataClaims) return over.wikidataClaims(u);
      const claim = (value) => ({ rank: "normal",
        mainsnak: { datavalue: { value } } });
      if (u.includes("property=P434"))
        return jsonRes({ claims: { P434: [claim(MBID)] } });
      if (u.includes("property=P1902"))
        return jsonRes({ claims: { P1902: [claim(SPOTIFY_ID)] } });
      return jsonRes({ claims: { P2850: [claim("1552925732")] } });
    }
    if (u.startsWith("https://musicbrainz.org/ws/2/artist/?")) {
      if (over.musicbrainzSearch) return over.musicbrainzSearch(u);
      return jsonRes({ artists: [] });
    }
    if (u.startsWith("https://musicbrainz.org/ws/2/artist/")) {
      if (over.musicbrainz) return over.musicbrainz(u);
      return jsonRes({ name: "Tyla", aliases: [], relations: [
        { type: "streaming", url: { resource: `https://open.spotify.com/artist/${SPOTIFY_ID}` } },
      ] });
    }
    if (u.startsWith("https://open.spotify.com/oembed")) {
      if (over.oembed) return over.oembed(u);
      return jsonRes({ title: "Tyla",
        iframe_url: `https://open.spotify.com/embed/artist/${SPOTIFY_ID}?utm_source=oembed` });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  return { fetchImpl, calls };
}

test("fallback links: actual artist, no quotes, never /artists suffix", () => {
  const links = listenFallbackLinks("Earth, Wind & Fire");
  assert.equal(links.spotify.href,
    "https://open.spotify.com/search/Earth%2C%20Wind%20%26%20Fire");
  assert.equal(links.apple.href,
    "https://music.apple.com/us/search?term=Earth%2C%20Wind%20%26%20Fire");
  assert.ok(!links.spotify.href.endsWith("/artists"));
  assert.ok(!links.spotify.href.includes("%22"));
});

test("full chain resolves both direct profiles", async () => {
  const { fetchImpl } = stubFetch();
  const r = await resolveListenMore("Tyla", { fetchImpl, flags: ON });
  assert.equal(r.status, "ok");
  assert.equal(r.degraded, false);
  assert.deepEqual(r.links.apple,
    { href: "https://music.apple.com/us/artist/tyla/1552925732", direct: true });
  assert.deepEqual(r.links.spotify,
    { href: `https://open.spotify.com/artist/${SPOTIFY_ID}`, direct: true });
});

test("oEmbed title mismatch fails closed to Spotify search, Apple stays direct", async () => {
  const { fetchImpl } = stubFetch({
    oembed: () => jsonRes({ title: "Tyla Tribute",
      iframe_url: `https://open.spotify.com/embed/artist/${SPOTIFY_ID}` }),
  });
  const r = await resolveListenMore("Tyla", { fetchImpl, flags: ON });
  assert.equal(r.status, "partial");
  assert.deepEqual(r.links.spotify,
    { href: "https://open.spotify.com/search/Tyla", direct: false });
  assert.equal(r.links.apple.direct, true);
});

test("MusicBrainz exact-label mismatch never reaches oEmbed", async () => {
  const { fetchImpl, calls } = stubFetch({
    musicbrainz: () => jsonRes({ name: "Tyla Seethal", aliases: [], relations: [
      { url: { resource: `https://open.spotify.com/artist/${SPOTIFY_ID}` } },
    ] }),
  });
  const r = await resolveListenMore("Tyla", { fetchImpl, flags: ON });
  assert.equal(r.links.spotify.direct, false);
  assert.ok(!calls.some((c) => c.includes("oembed")));
});

test("Wikidata claim not matching the Apple ID is not joined", async () => {
  const claim = (value) => ({ rank: "normal", mainsnak: { datavalue: { value } } });
  const { fetchImpl, calls } = stubFetch({
    wikidataClaims: () => jsonRes({ claims: { P2850: [claim("999")] } }),
  });
  const r = await resolveListenMore("Tyla", { fetchImpl, flags: ON });
  assert.equal(r.status, "partial");
  assert.equal(r.links.spotify.direct, false);
  assert.ok(!calls.some((c) => c.includes("musicbrainz")));
});

test("ambiguous iTunes exact matches (no dominance) -> search only", async () => {
  const { fetchImpl } = stubFetch({
    itunesSearch: (u) => u.includes("entity=song")
      ? jsonRes({ results: [] })
      : jsonRes({ results: [
          { artistId: 1, artistName: "Tyla",
            artistLinkUrl: "https://music.apple.com/us/artist/tyla/1" },
          { artistId: 2, artistName: "Tyla",
            artistLinkUrl: "https://music.apple.com/us/artist/tyla/2" },
        ] }),
  });
  const r = await resolveListenMore("Tyla", { fetchImpl, flags: ON });
  assert.equal(r.status, "fallback");
  assert.equal(r.links.apple.href, "https://music.apple.com/us/search?term=Tyla");
  assert.equal(r.links.spotify.href, "https://open.spotify.com/search/Tyla");
});

test("upstream failure behind a missing direct link is degraded", async () => {
  const { fetchImpl } = stubFetch({
    wikidataSearch: () => jsonRes({}, 503),
  });
  const r = await resolveListenMore("Tyla", { fetchImpl, flags: ON });
  assert.equal(r.status, "partial");
  assert.equal(r.degraded, true);
  assert.equal(r.links.spotify.direct, false);
});

test("iTunes flag off: no upstream request, search links only", async () => {
  const { fetchImpl, calls } = stubFetch();
  const r = await resolveListenMore("Tyla", { fetchImpl, flags: { itunes: false } });
  assert.equal(r.status, "fallback");
  assert.equal(calls.length, 0);
  assert.equal(r.links.spotify.href, "https://open.spotify.com/search/Tyla");
});

test("MusicBrainz 503 retries once spaced, then resolves direct", async () => {
  let mbCalls = 0;
  const { fetchImpl } = stubFetch({
    musicbrainz: () => (++mbCalls === 1
      ? jsonRes({ error: "busy" }, 503)
      : jsonRes({ name: "Tyla", aliases: [], relations: [
          { url: { resource: `https://open.spotify.com/artist/${SPOTIFY_ID}` } },
        ] })),
  });
  const r = await resolveListenMore("Tyla",
    { fetchImpl, flags: ON, sleepImpl: async () => {} });
  assert.equal(r.status, "ok");
  assert.equal(mbCalls, 2);
});

test("MusicBrainz down: verified entity P1902 + oEmbed exact = direct", async () => {
  const { fetchImpl } = stubFetch({
    musicbrainz: () => jsonRes({ error: "busy" }, 503),
  });
  const r = await resolveListenMore("Tyla",
    { fetchImpl, flags: ON, sleepImpl: async () => {} });
  assert.equal(r.status, "ok");
  assert.equal(r.degraded, false);
  assert.deepEqual(r.links.spotify,
    { href: `https://open.spotify.com/artist/${SPOTIFY_ID}`, direct: true });
});

test("MusicBrainz label mismatch does NOT fall back to P1902", async () => {
  const { fetchImpl, calls } = stubFetch({
    musicbrainz: () => jsonRes({ name: "Someone Else", aliases: [], relations: [
      { url: { resource: `https://open.spotify.com/artist/${SPOTIFY_ID}` } },
    ] }),
  });
  const r = await resolveListenMore("Tyla",
    { fetchImpl, flags: ON, sleepImpl: async () => {} });
  assert.equal(r.links.spotify.direct, false);
  assert.ok(!calls.some((c) => c.includes("P1902")));
});

test("duplicate Spotify profiles: exactly one oEmbed-exact title wins", async () => {
  const other = "7w29UYBi0qsHi5RTcv3lmA";
  const { fetchImpl } = stubFetch({
    musicbrainz: () => jsonRes({ name: "Tyla", aliases: [], relations: [
      { url: { resource: `https://open.spotify.com/artist/${other}` } },
      { url: { resource: `https://open.spotify.com/artist/${SPOTIFY_ID}` } },
    ] }),
    oembed: (u) => jsonRes(u.includes(other)
      ? { title: "Tyla Seethal", iframe_url: `https://open.spotify.com/embed/artist/${other}` }
      : { title: "Tyla", iframe_url: `https://open.spotify.com/embed/artist/${SPOTIFY_ID}` }),
  });
  const r = await resolveListenMore("Tyla", { fetchImpl, flags: ON });
  assert.equal(r.status, "ok");
  assert.equal(r.links.spotify.href, `https://open.spotify.com/artist/${SPOTIFY_ID}`);
});

// No-Wikidata artist (mindchatter shape): MusicBrainz-direct lane,
// accepted only because its relations carry the same Apple ID.
function mindchatterStub(over = {}) {
  const claim = (value) => ({ rank: "normal",
    mainsnak: { datavalue: { value } } });
  return stubFetch({
    itunesSearch: () => jsonRes({ results: [{
      artistId: 1448296984, artistName: "Mindchatter",
      artistLinkUrl: "https://music.apple.com/us/artist/mindchatter/1448296984?uo=4",
      primaryGenreName: "Electronic",
    }] }),
    wikidataSearch: () => jsonRes({ query: { search: [] } }),
    musicbrainzSearch: () => jsonRes({ artists: [
      { id: "58047fc9-8b04-40a3-b32a-401c2c62e34e", name: "Mindchatter", aliases: [] },
    ] }),
    musicbrainz: () => jsonRes({ name: "Mindchatter", aliases: [], relations: [
      { url: { resource: "https://open.spotify.com/artist/1He0ZKninbT4FMEV9hUZKn" } },
      { url: { resource: "https://itunes.apple.com/us/artist/id1448296984" } },
      { url: { resource: "https://music.apple.com/us/artist/1448296984" } },
    ] }),
    oembed: () => jsonRes({ title: "Mindchatter",
      iframe_url: "https://open.spotify.com/embed/artist/1He0ZKninbT4FMEV9hUZKn?utm_source=oembed" }),
    wikidataClaims: (u) => u.includes("property=P2850")
      ? jsonRes({ claims: { P2850: [claim("1448296984")] } })
      : jsonRes({ claims: {} }),
    ...over,
  });
}

test("no Wikidata entity: MB-direct resolves Spotify direct (mindchatter)", async () => {
  const { fetchImpl } = mindchatterStub();
  const r = await resolveListenMore("mindchatter",
    { fetchImpl, flags: ON, sleepImpl: async () => {} });
  assert.equal(r.status, "ok");
  assert.equal(r.degraded, false);
  assert.deepEqual(r.links.apple,
    { href: "https://music.apple.com/us/artist/mindchatter/1448296984", direct: true });
  assert.deepEqual(r.links.spotify,
    { href: "https://open.spotify.com/artist/1He0ZKninbT4FMEV9hUZKn", direct: true });
});

test("MB-direct same-name without Apple corroboration stays search", async () => {
  const { fetchImpl, calls } = mindchatterStub({
    musicbrainz: () => jsonRes({ name: "Mindchatter", aliases: [], relations: [
      { url: { resource: "https://open.spotify.com/artist/1He0ZKninbT4FMEV9hUZKn" } },
    ] }),
  });
  const r = await resolveListenMore("mindchatter",
    { fetchImpl, flags: ON, sleepImpl: async () => {} });
  assert.equal(r.status, "partial");
  assert.equal(r.degraded, false);
  assert.equal(r.links.spotify.direct, false);
  assert.ok(!calls.some((c) => c.includes("oembed")));
});

// Wikidata P1902 and MB-direct disagree on Spotify: the oEmbed
// exact-title gate is the only disambiguator.
function conflictStub(oembed) {
  const claim = (value) => ({ rank: "normal",
    mainsnak: { datavalue: { value } } });
  return mindchatterStub({
    wikidataSearch: () => jsonRes({ query: { search: [{ title: "Q123456" }] } }),
    wikidataClaims: (u) => {
      if (u.includes("property=P2850"))
        return jsonRes({ claims: { P2850: [claim("1448296984")] } });
      if (u.includes("property=P1902"))
        return jsonRes({ claims: { P1902: [claim("7w29UYBi0qsHi5RTcv3lmA")] } });
      return jsonRes({ claims: {} });
    },
    oembed,
  });
}

test("Spotify source conflict: exactly one oEmbed-exact title wins", async () => {
  const { fetchImpl } = conflictStub((u) => jsonRes(
    u.includes("7w29UYBi0qsHi5RTcv3lmA")
      ? { title: "Mindchatter Tribute",
          iframe_url: "https://open.spotify.com/embed/artist/7w29UYBi0qsHi5RTcv3lmA" }
      : { title: "Mindchatter",
          iframe_url: "https://open.spotify.com/embed/artist/1He0ZKninbT4FMEV9hUZKn" }));
  const r = await resolveListenMore("mindchatter",
    { fetchImpl, flags: ON, sleepImpl: async () => {} });
  assert.equal(r.status, "ok");
  assert.equal(r.links.spotify.href,
    "https://open.spotify.com/artist/1He0ZKninbT4FMEV9hUZKn");
});

test("Spotify source conflict: two oEmbed-exact titles fail closed", async () => {
  const { fetchImpl } = conflictStub((u) => jsonRes({
    title: "Mindchatter",
    iframe_url: `https://open.spotify.com/embed/artist/${
      u.includes("7w29UYBi0qsHi5RTcv3lmA")
        ? "7w29UYBi0qsHi5RTcv3lmA" : "1He0ZKninbT4FMEV9hUZKn"}`,
  }));
  const r = await resolveListenMore("mindchatter",
    { fetchImpl, flags: ON, sleepImpl: async () => {} });
  assert.equal(r.status, "partial");
  assert.equal(r.links.spotify.direct, false);
  assert.equal(r.links.apple.direct, true);
});
