// node --test lib/artist-identity.test.mjs (no network; fetch stubbed)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  resolveArtistIdentity, parseAppleArtistId, parseBandsintownId,
  parseSongkickId, normalizeSocialUrl, mergeIdentityParts,
  identityFromMusicBrainzRelations, identityFromWikidataClaims,
} from "./artist-identity.js";
import { _resetAudioBreakerForTest } from "./audio-breaker-live.js";
import { _resetItunesCoalescerForTest } from "./itunes-coalesce.js";

beforeEach(() => {
  _resetAudioBreakerForTest();
  _resetItunesCoalescerForTest();
});

const ON = { itunes: true };
const noSleep = async () => {};
// Proven no-Wikidata case, values from the live records.
const APPLE_ID = "1448296984";
const MBID = "58047fc9-8b04-40a3-b32a-401c2c62e34e";
const SPOTIFY_ID = "1He0ZKninbT4FMEV9hUZKn";
const OTHER_SPOTIFY_ID = "7w29UYBi0qsHi5RTcv3lmA";
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: () => null },
  json: async () => body,
  body: { cancel: async () => {} },
});
const rel = (resource, type = "streaming") => ({ type, url: { resource } });
const claim = (value) => ({ rank: "normal", mainsnak: { datavalue: { value } } });

// Mindchatter-shaped upstream: iTunes exact, no Wikidata entity,
// MusicBrainz exact name whose relations carry the same Apple ID.
function stubFetch(over = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.startsWith("https://itunes.apple.com/search")) {
      if (over.itunesSearch) return over.itunesSearch(u);
      return jsonRes({ results: [{
        artistId: 1448296984, artistName: "Mindchatter",
        artistLinkUrl: "https://music.apple.com/us/artist/mindchatter/1448296984?uo=4",
        primaryGenreName: "Electronic",
      }] });
    }
    if (u.startsWith("https://itunes.apple.com/lookup"))
      return jsonRes({ results: [] });
    if (u.includes("wikidata.org") && u.includes("list=search")) {
      if (over.wikidataSearch) return over.wikidataSearch(u);
      assert.match(decodeURIComponent(u), /haswbstatement:P2850=1448296984/);
      return jsonRes({ query: { search: [] } });
    }
    if (u.includes("wbgetclaims")) {
      if (over.wikidataClaims) return over.wikidataClaims(u);
      throw new Error(`unexpected wikidata claims fetch ${u}`);
    }
    if (u.startsWith("https://musicbrainz.org/ws/2/artist/?")) {
      if (over.musicbrainzSearch) return over.musicbrainzSearch(u);
      return jsonRes({ artists: [{ id: MBID, name: "Mindchatter", aliases: [] }] });
    }
    if (u.startsWith("https://musicbrainz.org/ws/2/artist/")) {
      if (over.musicbrainzDetail) return over.musicbrainzDetail(u);
      return jsonRes({ name: "Mindchatter", aliases: [], relations: [
        rel(`https://open.spotify.com/artist/${SPOTIFY_ID}`, "free streaming"),
        rel(`https://itunes.apple.com/us/artist/id${APPLE_ID}`, "purchase for download"),
        rel(`https://music.apple.com/us/artist/${APPLE_ID}`),
        rel("https://www.instagram.com/mindchatter_/", "social network"),
        rel("https://www.bandsintown.com/a/15587123"),
        rel("https://www.songkick.com/artists/10123456-mindchatter"),
        rel("https://mindchatter.example.com/", "official homepage"),
        rel("https://www.facebook.com/mindchattermusic", "social network"),
      ] });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  return { fetchImpl, calls };
}

const resolve = (fetchImpl, artist = "mindchatter") =>
  resolveArtistIdentity(artist, { fetchImpl, flags: ON, sleepImpl: noSleep });

test("parseAppleArtistId: slug, slugless, and itunes id forms only", () => {
  assert.equal(parseAppleArtistId(
    "https://music.apple.com/us/artist/mindchatter/1448296984"), APPLE_ID);
  assert.equal(parseAppleArtistId(
    "https://music.apple.com/us/artist/1448296984"), APPLE_ID);
  assert.equal(parseAppleArtistId(
    "https://itunes.apple.com/us/artist/mindchatter/id1448296984"), APPLE_ID);
  assert.equal(parseAppleArtistId(
    "https://itunes.apple.com/us/artist/id1448296984"), APPLE_ID);
  assert.equal(parseAppleArtistId(
    "https://music.apple.com/us/album/x/1448296984"), null);
  assert.equal(parseAppleArtistId(
    "https://example.com/us/artist/mindchatter/1448296984"), null);
  assert.equal(parseAppleArtistId("not a url"), null);
});

test("parseBandsintownId/parseSongkickId/normalizeSocialUrl shapes", () => {
  assert.equal(parseBandsintownId("https://www.bandsintown.com/a/15587123"), "15587123");
  assert.equal(parseBandsintownId("15587123"), "15587123");
  assert.equal(parseBandsintownId("https://www.bandsintown.com/mindchatter"), null);
  assert.equal(parseSongkickId("https://www.songkick.com/artists/10123456-mindchatter"), "10123456");
  assert.equal(parseSongkickId("10123456"), "10123456");
  assert.equal(normalizeSocialUrl("https://www.instagram.com/mindchatter_/"),
    "https://www.instagram.com/mindchatter_");
  assert.equal(normalizeSocialUrl("https://www.instagram.com/p/ABC123/"), null);
  assert.equal(normalizeSocialUrl("https://www.facebook.com/mindchattermusic/"),
    "https://www.facebook.com/mindchattermusic");
  assert.equal(normalizeSocialUrl("https://www.facebook.com/sharer.php?u=x"), null);
});

test("mergeIdentityParts: conflicts drop single fields, Spotify flagged", () => {
  const merged = mergeIdentityParts(
    { spotifyIds: [SPOTIFY_ID], bandsintownIds: ["111"],
      songkickIds: ["222"], officialUrls: ["https://a.example.com"],
      facebookUrls: [], instagramUrls: [] },
    { spotifyIds: [OTHER_SPOTIFY_ID], bandsintownIds: ["999"],
      songkickIds: ["222"], officialUrls: ["https://a.example.com"],
      facebookUrls: ["https://www.facebook.com/x"], instagramUrls: [] });
  assert.deepEqual(merged.spotifyIds, [SPOTIFY_ID, OTHER_SPOTIFY_ID]);
  assert.equal(merged.spotifyConflict, true);
  assert.equal(merged.spotifyId, null);
  assert.equal(merged.bandsintownId, null);
  assert.equal(merged.songkickId, "222");
  assert.equal(merged.officialUrl, "https://a.example.com");
  assert.equal(merged.facebookUrl, "https://www.facebook.com/x");
  assert.deepEqual(merged.conflicts.sort(), ["bandsintown", "spotify"]);
});

test("identityFromWikidataClaims validates per property", () => {
  const { part, musicBrainzIds } = identityFromWikidataClaims({
    P434: [MBID.toUpperCase(), "junk"],
    P1902: [SPOTIFY_ID, "short"],
    P7195: ["15587123", "mindchatter"],
    P3478: ["10123456"],
    P856: ["https://mindchatter.example.com/", "not a url"],
  });
  assert.deepEqual(musicBrainzIds, [MBID]);
  assert.deepEqual(part.spotifyIds, [SPOTIFY_ID]);
  assert.deepEqual(part.bandsintownIds, ["15587123"]);
  assert.deepEqual(part.songkickIds, ["10123456"]);
  assert.deepEqual(part.officialUrls, ["https://mindchatter.example.com"]);
});

test("identityFromMusicBrainzRelations collects Apple IDs for the anchor check", () => {
  const { part, appleIds } = identityFromMusicBrainzRelations([
    rel(`https://itunes.apple.com/us/artist/id${APPLE_ID}`),
    rel(`https://open.spotify.com/artist/${SPOTIFY_ID}`),
  ]);
  assert.deepEqual(appleIds, [APPLE_ID]);
  assert.deepEqual(part.spotifyIds, [SPOTIFY_ID]);
});

test("MB-direct success with no Wikidata entity (mindchatter shape)", async () => {
  const { fetchImpl, calls } = stubFetch();
  const r = await resolve(fetchImpl);
  assert.equal(r.status, "resolved");
  assert.equal(r.degraded, false);
  assert.equal(r.appleId, APPLE_ID);
  assert.equal(r.spotifyId, SPOTIFY_ID);
  assert.deepEqual(r.spotifyIds, [SPOTIFY_ID]);
  assert.equal(r.spotifyConflict, false);
  assert.equal(r.bandsintownId, "15587123");
  assert.equal(r.songkickId, "10123456");
  assert.equal(r.officialUrl, "https://mindchatter.example.com");
  assert.equal(r.facebookUrl, "https://www.facebook.com/mindchattermusic");
  assert.equal(r.instagramUrl, "https://www.instagram.com/mindchatter_");
  assert.deepEqual(r.musicBrainzIds, [MBID]);
  assert.deepEqual(r.wikidataIds, []);
  assert.equal(r.sources.musicBrainzDirect, true);
  assert.ok(calls.some((c) => c.includes("musicbrainz.org/ws/2/artist/?")));
});

test("same-name candidate with a different Apple ID is rejected", async () => {
  const { fetchImpl } = stubFetch({
    musicbrainzDetail: () => jsonRes({ name: "Mindchatter", aliases: [], relations: [
      rel(`https://open.spotify.com/artist/${OTHER_SPOTIFY_ID}`),
      rel("https://music.apple.com/us/artist/mindchatter/999999999"),
    ] }),
  });
  const r = await resolve(fetchImpl);
  assert.equal(r.status, "partial");
  assert.equal(r.degraded, false);
  assert.deepEqual(r.spotifyIds, []);
  assert.equal(r.spotifyId, null);
  assert.equal(r.sources.musicBrainzDirect, false);
});

test("exact-name candidate with no Apple relation is not corroborated", async () => {
  const { fetchImpl } = stubFetch({
    musicbrainzDetail: () => jsonRes({ name: "Mindchatter", aliases: [], relations: [
      rel(`https://open.spotify.com/artist/${OTHER_SPOTIFY_ID}`),
      rel("https://www.instagram.com/someoneelse/", "social network"),
    ] }),
  });
  const r = await resolve(fetchImpl);
  assert.deepEqual(r.spotifyIds, []);
  assert.equal(r.instagramUrl, null);
  assert.equal(r.degraded, false);
});

test("tribute candidate never reaches the detail fetch", async () => {
  const { fetchImpl, calls } = stubFetch({
    musicbrainzSearch: () => jsonRes({ artists: [
      { id: MBID, name: "Mindchatter Tribute", aliases: [] },
    ] }),
  });
  const r = await resolve(fetchImpl);
  assert.deepEqual(r.spotifyIds, []);
  assert.equal(r.degraded, false);
  assert.ok(!calls.some((c) =>
    c.startsWith("https://musicbrainz.org/ws/2/artist/") && !c.includes("?query")));
});

test("two Apple-corroborated exact candidates are ambiguous: fail closed", async () => {
  const otherMbid = "11111111-2222-4333-8444-555555555555";
  const { fetchImpl } = stubFetch({
    musicbrainzSearch: () => jsonRes({ artists: [
      { id: MBID, name: "Mindchatter", aliases: [] },
      { id: otherMbid, name: "Mindchatter", aliases: [] },
    ] }),
    musicbrainzDetail: (u) => jsonRes({ name: "Mindchatter", aliases: [], relations: [
      rel(`https://open.spotify.com/artist/${u.includes(otherMbid) ? OTHER_SPOTIFY_ID : SPOTIFY_ID}`),
      rel(`https://music.apple.com/us/artist/${APPLE_ID}`),
    ] }),
  });
  const r = await resolve(fetchImpl);
  assert.equal(r.status, "partial");
  assert.equal(r.reason, "musicbrainz_ambiguous");
  assert.deepEqual(r.spotifyIds, []);
  assert.equal(r.degraded, false);
});

test("MusicBrainz search down: degraded, no direct IDs", async () => {
  const { fetchImpl } = stubFetch({
    musicbrainzSearch: () => jsonRes({ error: "busy" }, 503),
  });
  const r = await resolve(fetchImpl);
  assert.equal(r.status, "partial");
  assert.equal(r.degraded, true);
  assert.equal(r.reason, "musicbrainz_down");
  assert.deepEqual(r.spotifyIds, []);
  assert.equal(r.appleId, APPLE_ID);
});

test("Wikidata down: degraded, MusicBrainz-direct not attempted", async () => {
  const { fetchImpl, calls } = stubFetch({
    wikidataSearch: () => jsonRes({}, 503),
  });
  const r = await resolve(fetchImpl);
  assert.equal(r.degraded, true);
  assert.equal(r.reason, "wikidata_down");
  assert.deepEqual(r.spotifyIds, []);
  assert.ok(!calls.some((c) => c.includes("musicbrainz")));
});

test("unverified Wikidata claimant fails closed without MusicBrainz", async () => {
  const { fetchImpl, calls } = stubFetch({
    wikidataSearch: () => jsonRes({ query: { search: [{ title: "Q123" }] } }),
    wikidataClaims: () => jsonRes({ claims: { P2850: [claim("999")] } }),
  });
  const r = await resolve(fetchImpl);
  assert.equal(r.reason, "wikidata_unverified");
  assert.equal(r.degraded, false);
  assert.deepEqual(r.spotifyIds, []);
  assert.ok(!calls.some((c) => c.includes("musicbrainz")));
});

// Verified Wikidata entity with no P434: P1902 + Bandsintown from
// Wikidata merge with the MB-direct part; disagreements drop/flag.
function wikidataStub(over = {}) {
  return stubFetch({
    wikidataSearch: () =>
      jsonRes({ query: { search: [{ title: "Q123456" }] } }),
    wikidataClaims: (u) => {
      if (u.includes("property=P2850"))
        return jsonRes({ claims: { P2850: [claim(APPLE_ID)] } });
      if (u.includes("property=P1902"))
        return jsonRes({ claims: { P1902: [claim(OTHER_SPOTIFY_ID)] } });
      if (u.includes("property=P7195"))
        return jsonRes({ claims: { P7195: [claim("99999999")] } });
      if (u.includes("property=P3478"))
        return jsonRes({ claims: { P3478: [claim("10123456")] } });
      return jsonRes({ claims: {} });
    },
    ...over,
  });
}

test("Wikidata/MB-direct Spotify conflict: candidates kept, flagged, no pick", async () => {
  const { fetchImpl } = wikidataStub();
  const r = await resolve(fetchImpl);
  assert.equal(r.status, "resolved");
  assert.deepEqual(r.spotifyIds, [OTHER_SPOTIFY_ID, SPOTIFY_ID]);
  assert.equal(r.spotifyConflict, true);
  assert.equal(r.spotifyId, null);
  // Bandsintown disagrees (Wikidata 99999999 vs MB 15587123): dropped.
  assert.equal(r.bandsintownId, null);
  assert.ok(r.conflicts.includes("bandsintown"));
  // Songkick agrees across sources: kept.
  assert.equal(r.songkickId, "10123456");
  assert.deepEqual(r.wikidataIds, ["Q123456"]);
  assert.equal(r.sources.wikidata, true);
  assert.equal(r.sources.musicBrainzDirect, true);
});

test("verified entity + P434 exact artist merges without MB-direct search", async () => {
  const { fetchImpl, calls } = stubFetch({
    wikidataSearch: () =>
      jsonRes({ query: { search: [{ title: "Q123456" }] } }),
    wikidataClaims: (u) => {
      if (u.includes("property=P2850"))
        return jsonRes({ claims: { P2850: [claim(APPLE_ID)] } });
      if (u.includes("property=P434"))
        return jsonRes({ claims: { P434: [claim(MBID)] } });
      if (u.includes("property=P1902"))
        return jsonRes({ claims: { P1902: [claim(SPOTIFY_ID)] } });
      return jsonRes({ claims: {} });
    },
  });
  const r = await resolve(fetchImpl);
  assert.equal(r.status, "resolved");
  assert.equal(r.spotifyId, SPOTIFY_ID);
  assert.equal(r.sources.musicBrainz, true);
  assert.equal(r.sources.musicBrainzDirect, false);
  assert.ok(!calls.some((c) => c.includes("musicbrainz.org/ws/2/artist/?")));
});

test("label mismatch via P434 never reaches P1902 or MB-direct", async () => {
  const { fetchImpl, calls } = stubFetch({
    wikidataSearch: () =>
      jsonRes({ query: { search: [{ title: "Q123456" }] } }),
    wikidataClaims: (u) => {
      if (u.includes("property=P2850"))
        return jsonRes({ claims: { P2850: [claim(APPLE_ID)] } });
      if (u.includes("property=P434"))
        return jsonRes({ claims: { P434: [claim(MBID)] } });
      return jsonRes({ claims: {} });
    },
    musicbrainzDetail: () => jsonRes({ name: "Someone Else", aliases: [], relations: [
      rel(`https://open.spotify.com/artist/${SPOTIFY_ID}`),
    ] }),
  });
  const r = await resolve(fetchImpl);
  assert.deepEqual(r.spotifyIds, []);
  assert.equal(r.reason, "musicbrainz_label_mismatch");
  assert.ok(!calls.some((c) => c.includes("P1902")));
  assert.ok(!calls.some((c) => c.includes("musicbrainz.org/ws/2/artist/?")));
});

test("iTunes flag off: no upstream request", async () => {
  const { fetchImpl, calls } = stubFetch();
  const r = await resolveArtistIdentity("mindchatter",
    { fetchImpl, flags: { itunes: false }, sleepImpl: noSleep });
  assert.equal(r.reason, "flag_off");
  assert.equal(calls.length, 0);
});
