// Security-audit regression tests (2026-12-15): subscribe abuse,
// rate-limiter platform gating + shared buckets, verify cache
// keying, attempt-gate shadowing, recent-index cap, share-link
// coordinate drop. Fake Redis only; no network, no personal info.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  chargeCaller, chargeWindowCounter, trustedClientIp,
  _resetRateLimitForTest,
} from "./rate-limit.js";
import { onRequestGet as savedGet, onRequestPost as savedPost }
  from "../functions/api/saved.js";
import { onRequestGet as lineupGet } from "../functions/api/lineup.js";
import { onRequestGet as sourceGet }
  from "../functions/api/source/[name].js";
import { canonicalizeSourceQuery } from "./source-canonical.js";
import { recordAttempt } from "./rate-limit.js";
import { writeCityCache, RECENT_CAP } from "./city-cache.js";
import { validateVerifyUrl, verifyKeyText } from "./verify.js";
import { decodeNightParams } from "../src/encore-tonight.js";

const NOW = Date.parse("2026-12-15T18:00:00Z");
const ENV = {
  ENCORE_RATE_LIMIT_SECRET: "audit-test-secret",
  KV_REST_API_URL: "https://redis.fake",
  KV_REST_API_TOKEN: "t",
};

// Fake Upstash REST: GET/SET/DEL/INCR/EXPIRE/TTL/ZADD/ZRANGE/
// ZREMRANGEBYRANK/ZREMRANGEBYSCORE/ZREM + EVAL token bucket
// (JS mirror of the Lua semantics: refill, deduct or deny).
function fakeRedis() {
  const kv = new Map(), zsets = new Map(), buckets = new Map();
  const commands = [];
  const fetchImpl = async (url, opts) => {
    const cmd = JSON.parse(opts.body);
    commands.push(cmd);
    const [op, key, ...rest] = cmd;
    let result = null;
    if (op === "GET") result = kv.get(key) ?? null;
    else if (op === "SET") {
      if (rest.includes("NX") && kv.has(key)) result = null;
      else { kv.set(key, rest[0]); result = "OK"; }
    } else if (op === "DEL") result = [key, ...rest].filter((k) => kv.delete(k)).length;
    else if (op === "INCR") {
      const n = Number(kv.get(key) ?? 0) + 1;
      kv.set(key, String(n)); result = n;
    } else if (op === "EXPIRE") result = 1;
    else if (op === "TTL") result = 1800;
    else if (op === "ZADD") {
      const z = zsets.get(key) ?? new Map();
      z.set(rest[1], Number(rest[0])); zsets.set(key, z); result = 1;
    } else if (op === "ZREMRANGEBYRANK") {
      const z = zsets.get(key) ?? new Map();
      const sorted = [...z.entries()].sort((a, b) => a[1] - b[1]);
      const stop = Number(rest[1]) < 0 ? sorted.length + Number(rest[1]) : Number(rest[1]);
      let n = 0;
      sorted.forEach(([m], i) => { if (i >= Number(rest[0]) && i <= stop) { z.delete(m); n++; } });
      result = n;
    } else if (op === "ZREMRANGEBYSCORE") result = 0;
    else if (op === "ZRANGE") {
      const z = zsets.get(key) ?? new Map();
      const sorted = [...z.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
      result = sorted.slice(Number(rest[0]), Number(rest[1]) + 1);
    } else if (op === "ZREM") result = zsets.get(key)?.delete(rest[0]) ? 1 : 0;
    else if (op === "EVAL") {
      // cmd: EVAL script 1 key cap refill cost now
      const [, , , bucketKey, cap, refill, cost, now] =
        [cmd[0], cmd[1], cmd[2], cmd[3], ...cmd.slice(4).map(Number)];
      const b = buckets.get(bucketKey) ?? { tokens: cap, updated: now };
      b.tokens = Math.min(cap, b.tokens + Math.max(0, now - b.updated) / 60000 * refill);
      b.updated = now;
      let allowed = 0, retry = 0;
      if (b.tokens >= cost) { b.tokens = Math.min(cap, b.tokens - cost); allowed = 1; }
      else retry = Math.max(1, Math.ceil((cost - b.tokens) / refill * 60));
      buckets.set(bucketKey, b);
      result = [allowed, retry];
    }
    return { ok: true, json: async () => ({ result }) };
  };
  return { kv, zsets, buckets, commands, fetchImpl };
}

let realFetch;
beforeEach(() => { _resetRateLimitForTest(); realFetch = globalThis.fetch; });
afterEach(() => { globalThis.fetch = realFetch; });

test("trustedClientIp: Vercel markers gate out spoofed cf/xff", () => {
  const req = (headers) => new Request("https://x/", { headers });
  assert.equal(trustedClientIp(req({
    "x-vercel-id": "iad1::1",
    "x-vercel-forwarded-for": "198.51.100.7",
    "cf-connecting-ip": "203.0.113.1",
    "x-forwarded-for": "203.0.113.2",
  })), "198.51.100.7");
  // Vercel marker without forwarded-for: no fallback to spoofable.
  assert.equal(trustedClientIp(req({
    "x-vercel-id": "iad1::1", "cf-connecting-ip": "203.0.113.1",
  })), null);
  // Cloudflare (no Vercel markers): cf-connecting-ip trusted.
  assert.equal(trustedClientIp(req({
    "cf-connecting-ip": "203.0.113.1",
  })), "203.0.113.1");
});

test("chargeCaller: shared Redis bucket exhausts across isolates", async () => {
  const fake = fakeRedis();
  const req = () => new Request("https://x/", {
    headers: { "x-vercel-forwarded-for": "198.51.100.7" },
  });
  // invalid bucket: capacity 30. 34 rapid charges (the audit
  // probe) must produce denials, not zero 429s.
  let denied = 0;
  for (let i = 0; i < 34; i++) {
    const gate = await chargeCaller(req(), "invalid", 1, ENV, NOW, fake.fetchImpl);
    if (!gate.allowed) { denied++; assert.ok(gate.retryAfterSec >= 1); }
  }
  assert.equal(denied, 4);
  // Spoofed cf header does not mint a fresh bucket on Vercel.
  const spoof = new Request("https://x/", {
    headers: {
      "x-vercel-forwarded-for": "198.51.100.7",
      "cf-connecting-ip": "203.0.113.55",
    },
  });
  assert.equal(
    (await chargeCaller(spoof, "invalid", 1, ENV, NOW, fake.fetchImpl)).allowed,
    false);
});

test("chargeWindowCounter: limit, TTL retry, hashed keys only", async () => {
  const fake = fakeRedis();
  const store = { url: "https://redis.fake", token: "t" };
  for (let i = 0; i < 3; i++)
    assert.equal((await chargeWindowCounter(store, "subscribe:ip:abc",
      { limit: 3, windowSec: 3600 }, fake.fetchImpl)).allowed, true);
  const denied = await chargeWindowCounter(store, "subscribe:ip:abc",
    { limit: 3, windowSec: 3600 }, fake.fetchImpl);
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterSec, 1800);
});

const subscribeReq = (body, headers = {}) => new Request(
  "https://encore.example/api/saved?updates=subscribe", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://encore.example",
      "x-vercel-forwarded-for": "198.51.100.9",
      ...headers,
    },
    body: JSON.stringify(body),
  });
const subBody = {
  email: "fan@encoretest.dev", scope: "artist", artist: "Khruangbin",
  city: "Phoenix", state: "AZ",
};

test("subscribe route: constant {ok:true}, origin + content-type gates", async () => {
  const fake = fakeRedis();
  globalThis.fetch = fake.fetchImpl;
  const first = await savedPost({ request: subscribeReq(subBody), env: ENV });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { ok: true });
  // Repeat (existing record): byte-identical response, no oracle.
  const second = await savedPost({ request: subscribeReq(subBody), env: ENV });
  assert.deepEqual(await second.json(), { ok: true });
  // Cross-site Origin refused; missing Origin refused.
  const cross = await savedPost({
    request: subscribeReq(subBody, { Origin: "https://evil.example" }), env: ENV,
  });
  assert.equal(cross.status, 403);
  const noOrigin = new Request("https://encore.example/api/saved?updates=subscribe", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(subBody),
  });
  assert.equal((await savedPost({ request: noOrigin, env: ENV })).status, 403);
  // Non-JSON content type refused (form-post CSRF shape).
  const form = await savedPost({
    request: subscribeReq(subBody, { "Content-Type": "text/plain" }), env: ENV,
  });
  assert.equal(form.status, 415);
});

test("subscribe route: per-IP rate limit trips (invalid attempts count)", async () => {
  const fake = fakeRedis();
  globalThis.fetch = fake.fetchImpl;
  let last;
  for (let i = 0; i < 11; i++)
    last = await savedPost({
      request: subscribeReq({ email: "not-an-email", scope: "artist", artist: "X" }),
      env: ENV,
    });
  assert.equal(last.status, 429);
  assert.ok(last.headers.get("retry-after"));
});

test("status exposes sendingConfigured for honest UI copy", async () => {
  const off = await savedGet({
    request: new Request("https://x/api/saved?updates=status"), env: ENV,
  });
  assert.deepEqual(await off.json(), { configured: true, sendingConfigured: false });
  const on = await savedGet({
    request: new Request("https://x/api/saved?updates=status"),
    env: { ...ENV, RESEND_API_KEY: "rk" },
  });
  assert.deepEqual(await on.json(), { configured: true, sendingConfigured: true });
});

test("confirm: GET page never mutates, POST activates", async () => {
  const fake = fakeRedis();
  globalThis.fetch = fake.fetchImpl;
  await savedPost({ request: subscribeReq(subBody), env: ENV });
  // Mint a confirm index the way the checker commit does.
  const { sha256Hex, prepareToken, commitConfirmToken } =
    await import("./updates.js");
  const emailHash = await sha256Hex("fan@encoretest.dev");
  const record = JSON.parse(fake.kv.get(`encore:updates:sub:${emailHash}`));
  const prepared = await prepareToken();
  await commitConfirmToken({ url: "https://redis.fake", token: "t" },
    emailHash, record, prepared, fake.fetchImpl);
  fake.kv.set(`encore:updates:sub:${emailHash}`, JSON.stringify(record));

  const page = await savedGet({
    request: new Request(
      `https://encore.example/api/saved?updates=confirm&token=${prepared.token}`),
    env: ENV,
  });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Confirm Encore email updates/);
  assert.equal(
    JSON.parse(fake.kv.get(`encore:updates:sub:${emailHash}`)).status,
    "pending"); // scanner prefetch did not confirm

  const post = await savedPost({
    request: new Request("https://encore.example/api/saved?updates=confirm", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "text/html",
        "x-vercel-forwarded-for": "198.51.100.9",
      },
      body: `token=${prepared.token}`,
    }),
    env: ENV,
  });
  assert.equal(post.status, 200);
  assert.match(await post.text(), /You're confirmed/);
  const after = JSON.parse(fake.kv.get(`encore:updates:sub:${emailHash}`));
  assert.equal(after.status, "active");
  assert.equal(after.subscriptions.length, 1);
});

test("scrape routes charge the caller (lineup 429s when drained)", async () => {
  const fake = fakeRedis();
  globalThis.fetch = fake.fetchImpl;
  const req = () => new Request(
    "https://encore.example/api/lineup?url=https%3A%2F%2Fwww.songkick.com%2Fconcerts%2F1&source=Songkick",
    { headers: { "x-vercel-forwarded-for": "198.51.100.11" } });
  // Drain the scrape bucket (capacity 180, lineup costs 4).
  const drain = new Request("https://x/", {
    headers: { "x-vercel-forwarded-for": "198.51.100.11" },
  });
  await chargeCaller(drain, "scrape", 180, ENV, NOW, fake.fetchImpl);
  const res = await lineupGet({ request: req(), env: ENV, now: NOW });
  assert.equal(res.status, 429);
  assert.ok(res.headers.get("retry-after"));
});

test("verify: query stripped, key binds Vivid inputs", () => {
  const checked = validateVerifyUrl(
    "https://dice.fm/event/abc?utm_source=x&artist=evil#frag", "Dice");
  assert.equal(checked.url.href, "https://dice.fm/event/abc");
  const base = { source: "Dice", url: "https://dice.fm/event/abc" };
  assert.notEqual(
    verifyKeyText({ ...base, artist: "A", date: "2027-01-01", city: "Phoenix" }),
    verifyKeyText({ ...base, artist: "B", date: "2027-01-01", city: "Phoenix" }));
  assert.notEqual(
    verifyKeyText({ ...base, artist: "A", venue: "Club One" }),
    verifyKeyText({ ...base, artist: "A", venue: "Club Two" }));
});

test("city cache: recent index capped by rank on write", async () => {
  const fake = fakeRedis();
  const store = { url: "https://redis.fake", token: "t" };
  const z = new Map();
  for (let i = 0; i < RECENT_CAP + 50; i++) z.set(`old${i}`, i);
  fake.zsets.set("encore:cache:recent", z);
  const body = {
    source: "Songkick", status: "ok", degraded: false, count: 0,
    events: [], fetchedAt: new Date(NOW).toISOString(),
  };
  await writeCityCache(store, "source:songkick:v2|phoenix|AZ||||",
    body, { source: "songkick", query: { city: "Phoenix" } },
    { fetchImpl: fake.fetchImpl, nowMs: NOW });
  assert.ok(fake.zsets.get("encore:cache:recent").size <= RECENT_CAP);
  assert.ok(fake.commands.some((c) => c[0] === "ZREMRANGEBYRANK"));
});

test("attempt gate: down record does not shadow fresh Redis hit", async () => {
  const fake = fakeRedis();
  const store = { url: "https://redis.fake", token: "t" };
  const canon = canonicalizeSourceQuery("songkick",
    { city: "Phoenix", state: "AZ" });
  const cleanBody = {
    source: "Songkick", status: "ok", degraded: false, count: 1,
    events: [{ name: "A", date: "2027-01-10", endDate: null }],
    fetchedAt: new Date(NOW).toISOString(),
    query: { city: "phoenix", state: "AZ", start: null, end: null, q: null },
  };
  await writeCityCache(store, canon.key, cleanBody,
    { source: "songkick", query: canon.query },
    { fetchImpl: fake.fetchImpl, nowMs: NOW });
  // This isolate last saw the lane DOWN (fresh inside backoff).
  recordAttempt(canon.key, {
    ...cleanBody, status: "down", events: [], count: 0, degraded: true,
  }, NOW);
  globalThis.fetch = fake.fetchImpl;
  const res = await sourceGet({
    request: new Request(
      "https://encore.example/api/source/songkick?city=Phoenix&state=AZ"),
    params: { name: "songkick" }, env: ENV, now: NOW + 1000,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "ok"); // Redis hit, not gate-stale-down
  assert.equal(body.count, 1);
});

test("share-link decoder drops lat/lng params", () => {
  const decoded = decodeNightParams(
    "?city=Phoenix&state=AZ&lat=33.4484&lng=-112.0740&when=tonight");
  assert.equal(decoded.city, "Phoenix");
  assert.equal(decoded.coords, null);
});
