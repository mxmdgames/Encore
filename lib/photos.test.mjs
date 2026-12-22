// Generic-name photo gate tests: node --test lib/photos.test.mjs
// (mock fetch, no network). Port of zz-photo-generic-gate-2110.md
// fixtures P1/P2/P5/P6 to the hosting tree, where no multi-catalog
// corroboration exists yet, so generic names must fail closed with
// zero upstream fetches. P3/P4/P7/P8 (corroborated accept) have no
// hosting equivalent until a second catalog lands.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getPhoto, wikipediaPhoto, PHOTO_OVERRIDES } from "./photos.js";
import { getArtistInfo, isGenericArtistName } from "./itunes.js";
import {
  CACHE_PHOTO_HIT_CAPPED, CACHE_PHOTO_GENERIC_HIT, CACHE_PHOTO_DEGRADED_3600,
} from "./http.js";
import { onRequestGet as photosRoute } from "../functions/api/photos.js";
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

// Stubs that WOULD return a stranger's photo/artwork for any name.
const strangerFetch = (calls) => async (url) => {
  calls.push(String(url));
  if (String(url).includes("wikipedia"))
    return jsonRes({ type: "standard", title: "Ghost", description: "American singer",
      extract: "Ghost is a singer.", thumbnail: { source: "https://upload.wikimedia.org/stranger.jpg" } });
  if (String(url).includes("entity=musicArtist"))
    return jsonRes({ results: [{ artistId: 7, artistName: "Ghost", primaryGenreName: "Pop" }] });
  return jsonRes({ results: [{ wrapperType: "collection", collectionName: "Stranger Album",
    collectionId: 1, releaseDate: "2025-01-01", artworkUrl100: "https://img.example/100x100bb.jpg" }] });
};

test("isGenericArtistName: widened classifier (strengthen §4, lib/generic-gate.js)", () => {
  for (const n of ["CeCe", "DONK", "Ghost", "Masquerade", "The Masquerade", "Nova", "ab", "The The",
                   "Equip", "Llama", "Lazy Summer", "Indian School", "Love Parade", "The National"])
    assert.equal(isGenericArtistName(n), true, n);
  for (const n of ["Chris Lake", "Fred again..", "Metallica"])
    assert.equal(isGenericArtistName(n), false, n);
  assert.equal(isGenericArtistName(""), true); // empty fails closed
  assert.equal(isGenericArtistName(null), true);
});

test("P6-hosting: generic getPhoto = null, zero upstream fetches", async () => {
  for (const name of ["CeCe", "DONK", "Ghost", "The Masquerade"]) {
    const calls = [];
    const r = await getPhoto(name, { fetchImpl: strangerFetch(calls), flags: { itunes: true } });
    assert.equal(r.artist, name);
    assert.equal(r.image, null, name);
    assert.equal(r.source, null, name);
    assert.deepEqual(calls, [], `${name}: no wikipedia/itunes fetch`);
  }
});

test("wikipediaPhoto leg itself is gated (future-caller defense)", async () => {
  const calls = [];
  assert.equal(await wikipediaPhoto("Ghost", { fetchImpl: strangerFetch(calls) }), null);
  assert.deepEqual(calls, []);
});

test("P5-hosting: non-generic chain unchanged (wiki, then iTunes art)", async () => {
  const wiki = async () => jsonRes({ type: "standard", title: "Chris Lake",
    description: "British DJ", extract: "Chris Lake is a DJ and producer.",
    thumbnail: { source: "https://upload.wikimedia.org/cl.jpg" } });
  const wikiHit = await getPhoto("Chris Lake", { fetchImpl: wiki, flags: { itunes: true } });
  assert.equal(wikiHit.image, "https://upload.wikimedia.org/cl.jpg");
  assert.equal(wikiHit.source, "wikipedia");

  const itunesOnly = async (url) => String(url).includes("wikipedia")
    ? jsonRes({}, false, 404)
    : String(url).includes("entity=musicArtist")
      ? jsonRes({ results: [{ artistId: 9, artistName: "Chris Lake", primaryGenreName: "Dance" }] })
      : jsonRes({ results: [{ wrapperType: "collection", collectionName: "Album", collectionId: 2,
          releaseDate: "2024-01-01", artworkUrl100: "https://img.example/100x100bb.jpg" }] });
  const r = await getPhoto("Chris Lake", { fetchImpl: itunesOnly, flags: { itunes: true } });
  assert.equal(r.source, "itunes-artwork");
  assert.match(r.image, /600x600bb/);
});

test("getArtistInfo generic may corroborate info, but photo guard still fails closed", async () => {
  // Audio/info resolution corroborates identity (unique exact id /
  // dominance); a face/artwork claim is stricter and stays gated.
  const calls = [];
  const info = await getArtistInfo("Ghost", { fetchImpl: strangerFetch(calls), flags: { itunes: true } });
  assert.equal(info?.name, "Ghost");
  const photoCalls = [];
  const photo = await getPhoto("Ghost", { fetchImpl: strangerFetch(photoCalls), flags: { itunes: true } });
  assert.equal(photo.image, null);
  assert.deepEqual(photoCalls, []);
});

test("photos route cache ladder: generic/genuine empty 3600, failure 60, hit total capped 86400", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  // Wikipedia 404 (genuine miss) + iTunes answered empty = genuine empty.
  globalThis.fetch = async (url) => { calls++;
    return String(url).includes("wikipedia") ? jsonRes({}, false, 404) : jsonRes({ results: [] }); };
  const env = { ENCORE_ENABLE_ITUNES_PREVIEWS: "true" };
  try {
    const generic = await photosRoute({ env, request: new Request("https://x/api/photos?artist=CeCe&fp=i1d0s1b1") });
    assert.equal(generic.status, 200);
    const genericBody = await generic.json();
    assert.equal(genericBody.artist, "CeCe");
    assert.equal(genericBody.image, null);
    assert.equal(genericBody.source, null);
    assert.equal(generic.headers.get("cache-control"), "public, max-age=60, s-maxage=3600");
    assert.equal(calls, 0); // gated before any upstream fetch

    const plain = await photosRoute({ env, request: new Request("https://x/api/photos?artist=Chris%20Lake&fp=i1d0s1b1&pv=1") });
    const plainBody = await plain.json();
    assert.equal(plainBody.image, null);
    assert.equal(plainBody.status, "empty");
    assert.ok(Number.isFinite(Date.parse(plainBody.fetchedAt)));
    assert.equal(plain.headers.get("cache-control"), "public, max-age=60, s-maxage=3600");
    assert.ok(calls > 0); // non-generic still resolves upstream

    // Provider failure (Wikipedia 503 + iTunes answered empty) = down/60s.
    globalThis.fetch = async (url) =>
      String(url).includes("wikipedia") ? jsonRes({}, false, 503) : jsonRes({ results: [] });
    const down = await photosRoute({ env, request: new Request("https://x/api/photos?artist=Chris%20Lake&fp=i1d0s1b1&pv=1") });
    assert.equal((await down.json()).status, "down");
    assert.equal(down.headers.get("cache-control"), "public, max-age=0, s-maxage=60");

    // Clean hit: TOTAL window (s-maxage+SWR) capped at 86400 until
    // the purge drill passes (not 30d, and not 86400+86400 SWR).
    globalThis.fetch = async () => jsonRes({ type: "standard", title: "Chris Lake",
      description: "British DJ", extract: "Chris Lake is a DJ.",
      thumbnail: { source: "https://upload.wikimedia.org/cl.jpg" } });
    const hit = await photosRoute({ env, request: new Request("https://x/api/photos?artist=Chris%20Lake&fp=i1d0s1b1&pv=1") });
    assert.equal((await hit.json()).status, "ok");
    assert.equal(hit.headers.get("cache-control"),
      "public, max-age=3600, s-maxage=82800, stale-while-revalidate=3600");
  } finally { globalThis.fetch = realFetch; }
});

const redirectRes = (location) => ({ ok: false, status: 302,
  headers: { get: (h) => (h.toLowerCase() === "location" ? location : null) },
  body: { cancel: async () => {} }, json: async () => ({}) });

test("safe-fetch residual: Wikipedia off-host redirect never fetched, photo null", async () => {
  const urls = [], inits = [];
  const fetchImpl = async (url, init) => { urls.push(String(url)); inits.push(init);
    return redirectRes("https://evil.example/Chris_Lake"); };
  assert.equal(await wikipediaPhoto("Chris Lake", { fetchImpl }), null);
  assert.equal(urls.length, 1); // evil target never fetched
  assert.match(urls[0], /^https:\/\/en\.wikipedia\.org\//);
  assert.equal(inits[0].redirect, "manual");
});

test("safe-fetch residual: Wikipedia same-host page-move redirect followed", async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(String(url));
    if (urls.length === 1)
      return redirectRes("https://en.wikipedia.org/api/rest_v1/page/summary/Chris_Lake_(DJ)");
    return jsonRes({ type: "standard", title: "Chris Lake", description: "British DJ",
      extract: "Chris Lake is a DJ and producer.",
      thumbnail: { source: "https://upload.wikimedia.org/cl.jpg" } }); };
  assert.equal(await wikipediaPhoto("Chris Lake", { fetchImpl }),
    "https://upload.wikimedia.org/cl.jpg");
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => u.startsWith("https://en.wikipedia.org/")), urls.join(" "));
});

test("getPhoto status ladder: down vs empty vs degraded vs ok", async () => {
  const itunesArt = (url) => String(url).includes("entity=musicArtist")
    ? jsonRes({ results: [{ artistId: 9, artistName: "Chris Lake", primaryGenreName: "Dance" }] })
    : jsonRes({ results: [{ wrapperType: "collection", collectionName: "Album", collectionId: 2,
        releaseDate: "2024-01-01", artworkUrl100: "https://img.example/100x100bb.jpg" }] });
  const itunesEmpty = async () => jsonRes({ results: [] });
  const route = (wiki, itunes) => async (url) =>
    String(url).includes("wikipedia") ? wiki() : itunes(url);
  const flags = { itunes: true };
  // Wiki throw + iTunes empty -> down. Wiki 503 likewise.
  assert.equal((await getPhoto("Chris Lake", { flags,
    fetchImpl: route(() => { throw new Error("x"); }, itunesEmpty) })).status, "down");
  assert.equal((await getPhoto("Chris Lake", { flags,
    fetchImpl: route(() => jsonRes({}, false, 503), itunesEmpty) })).status, "down");
  // Wiki guard-reject (answered) + iTunes empty -> empty.
  assert.equal((await getPhoto("Chris Lake", { flags,
    fetchImpl: route(() => jsonRes({ type: "standard", title: "Chris Lake",
      description: "football player", extract: "plays",
      thumbnail: { source: "https://upload.wikimedia.org/y.jpg" } }), itunesEmpty) })).status, "empty");
  // Wiki genuine miss + iTunes lookup failure -> down (preferred plumbing).
  assert.equal((await getPhoto("Chris Lake", { flags,
    fetchImpl: route(() => jsonRes({}, false, 404),
      async () => jsonRes({}, false, 503)) })).status, "down");
  // Wiki error + iTunes artwork -> degraded; wiki miss + artwork -> ok.
  const degraded = await getPhoto("Chris Lake", { flags,
    fetchImpl: route(() => { throw new Error("x"); }, itunesArt) });
  assert.equal(degraded.status, "degraded"); assert.ok(degraded.image);
  assert.equal((await getPhoto("Chris Lake", { flags,
    fetchImpl: route(() => jsonRes({}, false, 404), itunesArt) })).status, "ok");
  // iTunes off: wiki error -> down, wiki miss -> empty (config, not failure).
  assert.equal((await getPhoto("Chris Lake",
    { fetchImpl: async () => { throw new Error("x"); } })).status, "down");
  assert.equal((await getPhoto("Chris Lake",
    { fetchImpl: async () => jsonRes({}, false, 404) })).status, "empty");
  // Generic fail-closed -> empty, zero fetches (asserted above too).
  assert.equal((await getPhoto("Ghost", { flags,
    fetchImpl: async () => { throw new Error("must not fetch"); } })).status, "empty");
});

// TTL seam guards (zz-photo-ttl-audit F1/F3/F5): totals are
// s-maxage + stale-while-revalidate, the window a shared cache may
// actually serve stale for — not s-maxage alone.
const totalWindow = (header) => {
  const grab = (name) => Number(header.match(new RegExp(`${name}=(\\d+)`))?.[1] ?? 0);
  return grab("s-maxage") + grab("stale-while-revalidate");
};

test("photo hit totals: capped <=86400, generic <=604800, 30d restore cannot reach generic", () => {
  assert.ok(totalWindow(CACHE_PHOTO_HIT_CAPPED) <= 86400,
    `non-generic total ${totalWindow(CACHE_PHOTO_HIT_CAPPED)} exceeds the 86400 cap`);
  // Rule-6 generic-positive ceiling is 7d total; the documented 30d
  // (2592000) restore applies to CACHE_PHOTO_HIT_CAPPED only. If a
  // future edit raises the generic constant toward 30d, this fails.
  assert.ok(totalWindow(CACHE_PHOTO_GENERIC_HIT) <= 604800,
    `generic total ${totalWindow(CACHE_PHOTO_GENERIC_HIT)} exceeds rule-6 604800`);
  assert.ok(totalWindow(CACHE_PHOTO_GENERIC_HIT) < 2592000);
  assert.equal(totalWindow(CACHE_PHOTO_DEGRADED_3600), 3600);
  assert.ok(!CACHE_PHOTO_DEGRADED_3600.includes("stale-while-revalidate"));
});

test("photos route: degraded header pinned at explicit 3600 (F5)", async () => {
  const realFetch = globalThis.fetch;
  // Wikipedia errored + iTunes artwork = degraded; route must serve
  // CACHE_PHOTO_DEGRADED_3600, never the hit cap.
  globalThis.fetch = async (url) => String(url).includes("wikipedia")
    ? jsonRes({}, false, 503)
    : String(url).includes("entity=musicArtist")
      ? jsonRes({ results: [{ artistId: 9, artistName: "Chris Lake", primaryGenreName: "Dance" }] })
      : jsonRes({ results: [{ wrapperType: "collection", collectionName: "Album", collectionId: 2,
          releaseDate: "2024-01-01", artworkUrl100: "https://img.example/100x100bb.jpg" }] });
  try {
    const env = { ENCORE_ENABLE_ITUNES_PREVIEWS: "true" };
    const res = await photosRoute({ env,
      request: new Request("https://x/api/photos?artist=Chris%20Lake&fp=i1d0s1b1&pv=1") });
    const body = await res.json();
    assert.equal(body.status, "degraded");
    assert.ok(body.image);
    assert.equal(res.headers.get("cache-control"), CACHE_PHOTO_DEGRADED_3600);
    assert.equal(res.headers.get("cache-control"), "public, max-age=60, s-maxage=3600");
  } finally { globalThis.fetch = realFetch; }
});

test("photos route: generic override positive uses generic constant, not hit cap (F3)", async () => {
  // PHOTO_OVERRIDES is checked before the generic gate, so a
  // corrected-URL override for a generic name is today's reachable
  // generic positive; it must land on CACHE_PHOTO_GENERIC_HIT.
  PHOTO_OVERRIDES.set("cece", "https://img.example/cece-corrected.jpg");
  try {
    const res = await photosRoute({ env: {},
      request: new Request("https://x/api/photos?artist=CeCe&fp=i0d0s1b1&pv=1") });
    const body = await res.json();
    assert.equal(body.status, "ok");
    assert.equal(body.source, "override");
    assert.equal(res.headers.get("cache-control"), CACHE_PHOTO_GENERIC_HIT);
    assert.ok(totalWindow(res.headers.get("cache-control")) <= 604800);
  } finally { PHOTO_OVERRIDES.delete("cece"); }
});

test("wikipedia role guard: non-musician exact-title pages fail closed", async () => {
  // Substring/full-extract matching used to pass all of these:
  // "band" in husband, "dj" in adjust, film producer, visual
  // artist, and a music mention buried later in the extract.
  const page = (title, description, extract) => async () => jsonRes({
    type: "standard", title, description, extract,
    thumbnail: { source: "https://upload.wikimedia.org/stranger.jpg" } });
  assert.equal(await wikipediaPhoto("Jordan Ellis", { fetchImpl: page(
    "Jordan Ellis", "American film producer",
    "Jordan Ellis is an American film producer and husband of a singer.") }), null);
  assert.equal(await wikipediaPhoto("Jordan Ellis", { fetchImpl: page(
    "Jordan Ellis", "American visual artist",
    "Jordan Ellis is a visual artist known to adjust large installations.") }), null);
  assert.equal(await wikipediaPhoto("Jordan Ellis", { fetchImpl: page(
    "Jordan Ellis", "American actor",
    "Jordan Ellis is an actor. He once played a singer in a film about a band.") }), null);
  // Real music roles in description/first sentence still pass.
  assert.match(await wikipediaPhoto("Chris Lake", { fetchImpl: page(
    "Chris Lake", "British DJ", "Chris Lake is a DJ.") }), /stranger\.jpg/);
  assert.match(await wikipediaPhoto("Metallica", { fetchImpl: page(
    "Metallica", "American heavy metal band", "Metallica is a band.") }), /stranger\.jpg/);
});

test("wikipedia title guard: feat. collab billing does not resolve as lead artist", async () => {
  const fetchImpl = async () => jsonRes({ type: "standard", title: "Chris Lake",
    description: "British DJ", extract: "Chris Lake is a DJ.",
    thumbnail: { source: "https://upload.wikimedia.org/cl.jpg" } });
  assert.equal(await wikipediaPhoto("Chris Lake feat. Someone Else", { fetchImpl }), null);
  assert.match(await wikipediaPhoto("Chris Lake", { fetchImpl }), /cl\.jpg/);
});
