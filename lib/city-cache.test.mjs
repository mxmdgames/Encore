import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CACHE_FRESH_MS, CACHE_TTL_SEC, acquireRefreshLock, cacheHash,
  cacheableBody, freshnessOf, readCityCache, refilterBody,
  warmCityCache, writeCityCache,
} from "./city-cache.js";

// Fake Upstash REST: in-memory map + sorted set, command-array API.
function fakeRedis() {
  const kv = new Map(), zsets = new Map(), ttls = new Map();
  const fetchImpl = async (url, opts) => {
    const cmd = JSON.parse(opts.body);
    const [op, key, ...rest] = cmd;
    let result = null;
    if (op === "GET") result = kv.get(key) ?? null;
    else if (op === "SET") {
      if (rest.includes("NX") && kv.has(key)) result = null;
      else {
        kv.set(key, rest[0]); result = "OK";
        const ex = rest.indexOf("EX");
        if (ex >= 0) ttls.set(key, Number(rest[ex + 1]));
      }
    } else if (op === "ZADD") {
      const z = zsets.get(key) ?? new Map();
      z.set(rest[1], Number(rest[0])); zsets.set(key, z); result = 1;
    } else if (op === "ZREMRANGEBYSCORE") {
      const z = zsets.get(key) ?? new Map(); let n = 0;
      for (const [m, s] of z) if (s <= Number(rest[1])) { z.delete(m); n++; }
      result = n;
    } else if (op === "ZRANGE") {
      const z = zsets.get(key) ?? new Map();
      result = [...z.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
    } else if (op === "ZREM") {
      result = (zsets.get(key)?.delete(rest[0])) ? 1 : 0;
    }
    return { ok: true, json: async () => ({ result }) };
  };
  return { store: { url: "https://fake", token: "t" }, fetchImpl, kv, zsets, ttls };
}

const body = (over = {}) => ({
  source: "Songkick", status: "ok", degraded: false, count: 1,
  events: [{ name: "A", date: "2027-01-10", endDate: null }],
  fetchedAt: "2026-12-15T11:00:00.000Z", ...over,
});
const KEY = "source:songkick:v2|phoenix|AZ|||33.45,-111.07|";
const NOW = Date.parse("2026-12-15T12:00:00Z");

test("key is hashed: no plaintext city/coords in redis key", async () => {
  const { store, fetchImpl, kv } = fakeRedis();
  await writeCityCache(store, KEY, body(),
    { source: "songkick", query: { city: "Phoenix", state: "AZ" } },
    { fetchImpl, nowMs: NOW });
  const keys = [...kv.keys()];
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^encore:cache:v1:[a-f0-9]{64}$/);
  assert.ok(!keys[0].includes("phoenix") && !keys[0].includes("33.45"));
});

test("round-trip + 24h TTL set + recent index touched", async () => {
  const { store, fetchImpl, ttls, zsets } = fakeRedis();
  const ok = await writeCityCache(store, KEY, body(),
    { source: "songkick", query: { city: "Phoenix", state: "AZ" } },
    { fetchImpl, nowMs: NOW });
  assert.equal(ok, true);
  assert.equal([...ttls.values()][0], CACHE_TTL_SEC);
  assert.equal(zsets.get("encore:cache:recent").size, 1);
  const hit = await readCityCache(store, KEY, { fetchImpl, nowMs: NOW + 1000 });
  assert.equal(hit.body.events[0].name, "A");
  assert.equal(freshnessOf(hit.entry, NOW + 1000).fresh, true);
});

test("fresh window: stale after 6h, expired after 24h, empty fresh 1h", async () => {
  const { store, fetchImpl } = fakeRedis();
  await writeCityCache(store, KEY, body(), {}, { fetchImpl, nowMs: NOW });
  const hit = await readCityCache(store, KEY,
    { fetchImpl, nowMs: NOW + CACHE_FRESH_MS + 1 });
  assert.equal(freshnessOf(hit.entry, NOW + CACHE_FRESH_MS + 1).fresh, false);
  const gone = await readCityCache(store, KEY,
    { fetchImpl, nowMs: NOW + CACHE_TTL_SEC * 1000 + 1 });
  assert.equal(gone.body, null);
  const empty = { storedAt: NOW, bodyStatus: "empty" };
  assert.equal(freshnessOf(empty, NOW + 3600_000 + 1).fresh, false);
  // remainingFreshMs caps downstream CDN s-maxage: positive inside
  // the window, <=0 once stale (never a fresh edge copy of stale).
  assert.equal(
    freshnessOf(hit.entry, NOW + 1000).remainingFreshMs,
    CACHE_FRESH_MS - 1000);
  assert.ok(
    freshnessOf(hit.entry, NOW + CACHE_FRESH_MS + 1).remainingFreshMs <= 0);
});

test("date re-filter: ended events dropped, tonight kept", () => {
  const b = body({ count: 3, events: [
    { name: "Yesterday", date: "2026-12-14", endDate: null },
    { name: "OldFest", date: "2026-12-10", endDate: "2026-12-12" },
    { name: "Tonight", date: "2026-12-15", endDate: null },
  ] });
  const out = refilterBody(b, { nowMs: NOW });
  // Yesterday survives server-side (venue-tz safety; client drops
  // it), anything older is gone — stale "tonight" can't persist.
  assert.deepEqual(out.events.map((e) => e.name), ["Yesterday", "Tonight"]);
  assert.equal(out.count, 2);
  const started = refilterBody(b, { nowMs: NOW, start: "2026-12-16" });
  assert.equal(started.events.length, 0);
});

test("only clean outcomes cache; degraded/down refused", async () => {
  assert.equal(cacheableBody(body()), true);
  assert.equal(cacheableBody(body({ status: "empty", events: [] })), true);
  assert.equal(cacheableBody(body({ degraded: true })), false);
  assert.equal(cacheableBody(body({ status: "down", events: [] })), false);
  const { store, fetchImpl, kv } = fakeRedis();
  assert.equal(await writeCityCache(store, KEY,
    body({ degraded: true }), {}, { fetchImpl, nowMs: NOW }), false);
  assert.equal(kv.size, 0);
});

test("fallback: no store / redis fault -> null, never throws", async () => {
  assert.equal(await readCityCache(null, KEY, { nowMs: NOW }), null);
  const boom = async () => { throw new Error("down"); };
  assert.equal(await readCityCache(
    { url: "https://x", token: "t" }, KEY,
    { fetchImpl: boom, nowMs: NOW }), null);
  assert.equal(await writeCityCache(
    { url: "https://x", token: "t" }, KEY, body(), {},
    { fetchImpl: boom, nowMs: NOW }), false);
});

test("size guard: oversize payload not cached", async () => {
  const { store, fetchImpl, kv } = fakeRedis();
  // Incompressible-ish payload >512KB stored.
  const big = body({ events: Array.from({ length: 4000 }, (_, i) => ({
    name: `E${i}`, date: "2027-01-10",
    blob: Array.from({ length: 200 }, () =>
      Math.random().toString(36).slice(2)).join(""),
  })) });
  assert.equal(await writeCityCache(store, KEY, big, {},
    { fetchImpl, nowMs: NOW }), false);
  assert.equal(kv.size, 0);
});

test("refresh lock: one holder only", async () => {
  const { store, fetchImpl } = fakeRedis();
  const hash = await cacheHash(KEY);
  assert.equal(await acquireRefreshLock(store, hash, { fetchImpl }), true);
  assert.equal(await acquireRefreshLock(store, hash, { fetchImpl }), false);
});

test("cron warming: refreshes stale recent, skips fresh, prunes old index", async () => {
  const { store, fetchImpl, zsets } = fakeRedis();
  const staleKey = "source:songkick:v2|phoenix|AZ||||";
  const freshKey = "source:dice:v2|phoenix|AZ||||";
  await writeCityCache(store, staleKey, body(),
    { source: "songkick", query: { city: "Phoenix", state: "AZ" } },
    { fetchImpl, nowMs: NOW - CACHE_FRESH_MS - 1000 });
  await writeCityCache(store, freshKey, body(),
    { source: "dice", query: { city: "Phoenix", state: "AZ" } },
    { fetchImpl, nowMs: NOW });
  // Ancient index entry (>7d) gets pruned.
  zsets.get("encore:cache:recent").set("deadbeef", NOW - 8 * 86400_000);
  let calls = 0;
  const stats = await warmCityCache({
    store, fetchImpl, now: NOW, sleepImpl: async () => {},
    sourceImpl: async () => { calls++; return body(); },
  });
  assert.equal(stats.warmed, 1);
  assert.ok(stats.skippedFresh >= 1);
  assert.equal(stats.pruned, 1);
  // Standing-metro prewarm fills remaining budget (Phoenix daily +
  // rotating metros x six sources, capped at WARM_CAPS.entries).
  assert.ok(stats.prewarmed > 0);
  assert.equal(calls, 1 + stats.prewarmed);
  const hit = await readCityCache(store, staleKey, { fetchImpl, nowMs: NOW });
  assert.equal(freshnessOf(hit.entry, NOW).fresh, true);
});
