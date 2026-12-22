import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cachedResolution, readResolution, resolutionKeyText, writeResolution,
  RESOLUTION_NEGATIVE_TTL_SEC, RESOLUTION_POSITIVE_TTL_SEC,
  IDENTITY_NEGATIVE_TTL_SEC, IDENTITY_POSITIVE_TTL_SEC,
} from "./resolution-cache.js";
import { prewarmCitiesForDay, PREWARM_CITIES } from "./city-cache.js";
import { readFileSync } from "node:fs";

function fakeRedis() {
  const map = new Map();
  const ttls = new Map();
  const fetchImpl = async (_url, opts) => {
    const cmd = JSON.parse(opts.body);
    let result = null;
    if (cmd[0] === "GET") result = map.get(cmd[1]) ?? null;
    if (cmd[0] === "SET") {
      map.set(cmd[1], cmd[2]);
      ttls.set(cmd[1], Number(cmd[4]));
      result = "OK";
    }
    return { ok: true, json: async () => ({ result }) };
  };
  return { store: { url: "https://redis.test", token: "t" },
    fetchImpl, map, ttls };
}

test("resolution key normalizes artist and separates kind/fp", () => {
  assert.equal(
    resolutionKeyText("info", "  The   National ", { fp: "i1d0s1b1" }),
    resolutionKeyText("info", "the national", { fp: "i1d0s1b1" }));
  assert.notEqual(
    resolutionKeyText("info", "Cake", { fp: "i1d0s1b1" }),
    resolutionKeyText("photo", "Cake", { fp: "i1d0s1b1" }));
  assert.notEqual(
    resolutionKeyText("info", "Cake", { fp: "i1d0s1b1" }),
    resolutionKeyText("info", "Cake", { fp: "i0d0s0b0" }));
});

test("positive round-trip 7d, negative 1d, expiry honored", async () => {
  const { store, fetchImpl, ttls } = fakeRedis();
  const now = 1_700_000_000_000;
  await writeResolution(store, "k1", { genre: "Jazz" },
    { fetchImpl, nowMs: now });
  await writeResolution(store, "k2", { info: null },
    { negative: true, fetchImpl, nowMs: now });
  assert.deepEqual([...ttls.values()].sort((a, b) => a - b),
    [RESOLUTION_NEGATIVE_TTL_SEC, RESOLUTION_POSITIVE_TTL_SEC]);
  const hit = await readResolution(store, "k1",
    { fetchImpl, nowMs: now + 6 * 24 * 3600_000 });
  assert.equal(hit.body.genre, "Jazz");
  assert.equal(await readResolution(store, "k2",
    { fetchImpl, nowMs: now + 25 * 3600_000 }), null);
  assert.equal(await readResolution(store, "k1",
    { fetchImpl, nowMs: now + 8 * 24 * 3600_000 }), null);
});

test("cachedResolution: hit skips resolve, down never caches", async () => {
  const { store, fetchImpl } = fakeRedis();
  const env = { KV_REST_API_URL: store.url, KV_REST_API_TOKEN: "t" };
  let calls = 0;
  const resolve = async () => { calls++; return { status: "ok", n: calls }; };
  const classify = (b) => b.status === "ok" ? "positive" : null;
  const a = await cachedResolution(env, "kx", resolve, classify, { fetchImpl });
  const b = await cachedResolution(env, "kx", resolve, classify, { fetchImpl });
  assert.equal(a.cacheState, "miss");
  assert.equal(b.cacheState, "hit");
  assert.equal(calls, 1);
  const down = async () => { calls++; return { status: "down" }; };
  await cachedResolution(env, "ky", down, classify, { fetchImpl });
  await cachedResolution(env, "ky", down, classify, { fetchImpl });
  assert.equal(calls, 3); // down resolved twice: not cached
});

test("identity TTL override: 30d positive / 7d negative, defaults untouched", async () => {
  const { store, fetchImpl, ttls } = fakeRedis();
  const env = { KV_REST_API_URL: store.url, KV_REST_API_TOKEN: "t" };
  const now = 1_700_000_000_000;
  const classify = (b) => b.status === "ok" ? "positive" : "negative";
  const ttlsOpt = {
    fetchImpl, nowMs: now,
    positiveTtlSec: IDENTITY_POSITIVE_TTL_SEC,
    negativeTtlSec: IDENTITY_NEGATIVE_TTL_SEC,
  };
  await cachedResolution(env, "listen-ok",
    async () => ({ status: "ok" }), classify, ttlsOpt);
  await cachedResolution(env, "listen-miss",
    async () => ({ status: "partial" }), classify, ttlsOpt);
  assert.deepEqual([...ttls.values()].sort((a, b) => a - b),
    [IDENTITY_NEGATIVE_TTL_SEC, IDENTITY_POSITIVE_TTL_SEC]);
  // Positive survives past the 7d default, expires after 30d.
  assert.ok(await readResolution(store, "listen-ok",
    { fetchImpl, nowMs: now + 29 * 24 * 3600_000 }));
  assert.equal(await readResolution(store, "listen-ok",
    { fetchImpl, nowMs: now + 31 * 24 * 3600_000 }), null);
  // Negative survives past the 1d default, expires after 7d.
  assert.ok(await readResolution(store, "listen-miss",
    { fetchImpl, nowMs: now + 6 * 24 * 3600_000 }));
  assert.equal(await readResolution(store, "listen-miss",
    { fetchImpl, nowMs: now + 8 * 24 * 3600_000 }), null);
});

test("prewarm rotation: Phoenix daily + 3 rotating, full cycle covers all", () => {
  const seen = new Set();
  for (let d = 0; d < 9; d++) {
    const cities = prewarmCitiesForDay(d * 86_400_000);
    assert.equal(cities.length, 4);
    assert.equal(cities[0].city, "Phoenix");
    cities.forEach((c) => seen.add(c.city));
  }
  assert.equal(seen.size, PREWARM_CITIES.length);
});

test("PWA: SW never caches /api, manifest installable shape", () => {
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(sw, /pathname\.startsWith\("\/api\/"\)\) return/);
  assert.match(sw, /skipWaiting/);
  assert.match(sw, /clients\.claim/);
  const manifest = JSON.parse(readFileSync(
    new URL("../public/manifest.webmanifest", import.meta.url), "utf8"));
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some((i) => i.sizes === "512x512"));
  assert.ok(manifest.icons.some((i) => i.sizes === "192x192"));
});

test("cachedResolution singleflights concurrent misses; corrupt body is a miss", async () => {
  const { store, fetchImpl, map } = fakeRedis();
  const env = { KV_REST_API_URL: store.url, KV_REST_API_TOKEN: "t" };
  let calls = 0;
  const resolve = async () => { calls++; await new Promise(r => setTimeout(r, 20)); return { status: "ok" }; };
  const classify = () => "positive";
  const out = await Promise.all(Array.from({length:5}, () => cachedResolution(env, "stampede", resolve, classify, { fetchImpl })));
  assert.equal(calls, 1);
  assert.ok(out.every(x => x.body.status === "ok"));
  // Corrupt entry: body null must not be served as a hit.
  const key = [...map.keys()][0];
  map.set(key, JSON.stringify({ storedAt: Date.now(), ttlSec: 3600, body: null }));
  assert.equal(await readResolution(store, "stampede", { fetchImpl }), null);
});
