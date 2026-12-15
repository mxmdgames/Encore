// Generic-gate parity + hosting fail-closed tests
// (zz-generic-gate-strengthen-1755.md §§7-8).
// node --test lib/generic-gate.test.mjs  (mock fetch, no network)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  GATE_VERSION, classifyArtistName, isGenericArtistName, titleStrength,
  isCommonTitle, normalizeTitle, corroborationEdges, admitSources,
  uniquelyCorroboratedCandidate, validateGateEnvelope,
} from "./generic-gate.js";
import { getSampler, getArtistInfo } from "./itunes.js";
import { getPhoto, wikipediaPhoto } from "./photos.js";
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

const vectors = JSON.parse(readFileSync(new URL("./generic-gate.vectors.json", import.meta.url), "utf8"));
const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
const ON = { flags: { itunes: true } };

test("parity vectors: gate version + classifier", () => {
  assert.equal(vectors.gateVersion, GATE_VERSION);
  assert.ok(vectors.classifier.length >= 20, "classifier vectors shrank");
  assert.ok(vectors.titles.length >= 14, "title vectors shrank");
  assert.ok(vectors.admission.length >= 6, "admission vectors shrank");
  assert.ok(vectors.uniqueness.length >= 2, "uniqueness vectors shrank");
  for (const v of vectors.classifier) {
    assert.equal(classifyArtistName(v.artist).tier, v.tier, v.artist);
    assert.equal(isGenericArtistName(v.artist), v.tier === "generic", v.artist);
  }
  assert.equal(isGenericArtistName(null), true); // empty fails closed
  assert.equal(isGenericArtistName("12345"), true);
});

test("parity vectors: title strength / common titles never corroborate", () => {
  for (const v of vectors.titles) {
    assert.equal(titleStrength(v.title), v.strength, v.title);
    assert.equal(isCommonTitle(v.title), v.strength === "common", v.title);
  }
  assert.equal(normalizeTitle("The Act of Illusion (feat. X)"), "act of illusion");
});

test("parity vectors: admission (per-source, catalog endpoint, least-privilege)", () => {
  for (const v of vectors.admission) {
    const r = admitSources(v.sources);
    assert.deepEqual([...r.admitted].sort(), [...v.admitted].sort(), v.name);
    assert.equal(r.reason, v.reason, v.name);
    for (const [src, release] of Object.entries(v.release ?? {}))
      assert.equal(r.admission[src].release, release, `${v.name}: ${src}`);
  }
  const edges = corroborationEdges({ itunes: ["Velvetine Harbor", "Quasar Meadow"], bandcamp: ["Velvetine Harbor", "Quasar Meadow"] });
  assert.ok(edges.get("itunes").has("bandcamp") && edges.get("bandcamp").has("itunes"));
});

test("parity vectors: uniqueness guard", () => {
  for (const v of vectors.uniqueness)
    assert.equal(uniquelyCorroboratedCandidate(v.candidates, v.reference), v.expected, v.name);
});

test("cache envelope: stale/unadmitted generic entries are a miss", () => {
  assert.equal(validateGateEnvelope({ gateVersion: GATE_VERSION - 1, admittedSources: ["itunes"] }, "Ghost"), false);
  assert.equal(validateGateEnvelope({ gateVersion: GATE_VERSION, admittedSources: [] }, "Ghost"), false);
  assert.equal(validateGateEnvelope({ gateVersion: GATE_VERSION, admittedSources: ["bandcamp", "soundcloud"] }, "Ghost"), false);
  assert.equal(validateGateEnvelope({ gateVersion: GATE_VERSION, admittedSources: ["itunes"] }, "Ghost"), true);
  assert.equal(validateGateEnvelope({ gateVersion: GATE_VERSION, admittedSources: [] }, "Chris Lake"), true);
  assert.equal(validateGateEnvelope(null, "Chris Lake"), false);
});

// §8 hosting vectors: generic name + iTunes exact match exists =>
// empty sampler, null info, null photo, zero upstream fetches (one
// catalog source cannot corroborate; §7.2). Includes the widened
// classifier escapes Equip/Llama/Lazy Summer/Indian School.
test("hosting fail-closed: widened generic names, zero fetches everywhere", async () => {
  let calls = 0;
  const fetchImpl = async (url) => { calls += 1;
    return String(url).includes("wikipedia")
      ? jsonRes({ type: "standard", title: "Equip", description: "American singer",
          extract: "Equip is a singer.", thumbnail: { source: "https://upload.wikimedia.org/stranger.jpg" } })
      : jsonRes({ results: [{ artistId: 7, artistName: "Equip", primaryGenreName: "Pop",
          artistLinkUrl: "https://music.apple.com/equip" }] }); };
  for (const name of ["Equip", "Llama", "Lazy Summer", "Indian School", "CeCe", "CECE", "DONK", "The Masquerade", "Masquerade", "Ghost"]) {
    const s = await getSampler(name, { fetchImpl, ...ON });
    assert.deepEqual(s.tracks, [], name);
    assert.deepEqual(s.sourcesUsed, [], name);
    assert.ok(s.warnings.length, `${name}: reason code surfaces, no silent empty`);
    assert.equal(await getArtistInfo(name, { fetchImpl, ...ON }), null, name);
    const p = await getPhoto(name, { fetchImpl, ...ON });
    assert.equal(p.image, null, name);
    assert.equal(p.source, null, name);
    assert.equal(await wikipediaPhoto(name, { fetchImpl }), null, name);
  }
  assert.equal(calls, 0);
});

// No fetchImpl injected: the gate must fire before the default
// global fetch is ever reached (poisoned-global count stays 0).
test("hosting fail-closed: poisoned global fetch never reached", async () => {
  const orig = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("poisoned global fetch"); };
  try {
    for (const name of ["CeCe", "CECE", "DONK", "Equip", "Llama", "Lazy Summer", "Indian School", "The Masquerade", "Masquerade"]) {
      assert.deepEqual((await getSampler(name, { ...ON })).tracks, [], name);
      assert.equal(await getArtistInfo(name, { ...ON }), null, name);
      assert.equal((await getPhoto(name, { ...ON })).image, null, name);
      assert.equal(await wikipediaPhoto(name), null, name);
    }
  } finally { globalThis.fetch = orig; }
  assert.equal(calls, 0);
});

test("hosting distinctive unchanged: Chris Lake sampler/info/photo resolve", async () => {
  const fetchImpl = async (url) => String(url).includes("wikipedia")
    ? jsonRes({ type: "standard", title: "Chris Lake", description: "British DJ",
        extract: "Chris Lake is a DJ.", thumbnail: { source: "https://upload.wikimedia.org/cl.jpg" } })
    : String(url).includes("entity=musicArtist")
      ? jsonRes({ results: [{ artistId: 9, artistName: "Chris Lake", primaryGenreName: "Dance",
          artistLinkUrl: "https://music.apple.com/cl" }] })
      : String(url).includes("entity=song")
        ? jsonRes({ results: [{ wrapperType: "track", kind: "song", trackId: 1, trackName: "Turn Off The Lights",
            artistName: "Chris Lake", collectionName: "Album", collectionId: 2, trackTimeMillis: 200000,
            previewUrl: "https://audio.example/p.m4a", artworkUrl100: "https://img.example/100x100bb.jpg",
            trackViewUrl: "https://music.apple.com/x" }] })
        : jsonRes({ results: [{ wrapperType: "collection", collectionName: "Album", collectionId: 2,
            releaseDate: "2024-01-01", artworkUrl100: "https://img.example/100x100bb.jpg" }] });
  const s = await getSampler("Chris Lake", { fetchImpl, ...ON });
  assert.equal(s.tracks.length, 1);
  assert.equal((await getArtistInfo("Chris Lake", { fetchImpl, ...ON })).genre, "Dance");
  assert.equal((await getPhoto("Chris Lake", { fetchImpl, ...ON })).source, "wikipedia");
});
