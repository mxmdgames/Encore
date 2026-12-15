// Force-refresh floor + source-handler contract
// (zz-force-refresh-hosted-1645.md §5.2): node --test lib/force-refresh.test.mjs
// Hash hardening (zz-analytics-audit.md §2): the floor key is aligned
// with lib/rate-limit.js — HMAC-SHA256/128-bit, hourly epoch, same
// secret handling — with gate behavior unchanged. Test IPs are
// documentation-range / synthetic; no real personal info.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FORCE_FLOOR_MS, checkForce, clientAddress, forceKeyFor, forceKeysFor,
  hashClient, _forceGateKeysForTest, _resetForceGateForTest,
} from "./force-refresh.js";
import { callerBucketKey } from "./rate-limit.js";
import { onRequestGet } from "../functions/api/source/[name].js";

const ENV = { ENCORE_RATE_LIMIT_SECRET: "force-test-secret" };
const HOUR = 3_600_000;
const T0 = 1_700_000_000_000;

test("floor: first force allowed, repeat inside 60s suppressed with Retry-After seconds", async () => {
  _resetForceGateForTest();
  const at = (nowMs) => forceKeysFor({
    name: "songkick", params: { city: "Phoenix", state: "AZ" },
    client: "203.0.113.7", env: ENV, nowMs,
  });
  assert.deepEqual(checkForce(await at(T0), T0), { allowed: true, retryAfterSec: null });
  assert.deepEqual(checkForce(await at(T0 + 1_000), T0 + 1_000), { allowed: false, retryAfterSec: 59 });
  assert.deepEqual(
    checkForce(await at(T0 + FORCE_FLOOR_MS - 1), T0 + FORCE_FLOOR_MS - 1),
    { allowed: false, retryAfterSec: 1 });
  // Suppressed attempts do not extend the floor.
  assert.deepEqual(
    checkForce(await at(T0 + FORCE_FLOOR_MS), T0 + FORCE_FLOOR_MS),
    { allowed: true, retryAfterSec: null });
});

test("floor key: normalized variants share a bucket; client/source/query separate it", async () => {
  const base = {
    name: "songkick", params: { city: "Phoenix", state: "AZ" },
    client: "203.0.113.7", env: ENV, nowMs: T0,
  };
  const key = await forceKeyFor(base);
  assert.match(key, /^fr:v1:\d+:[0-9a-f]{32}:[0-9a-f]{32}$/);
  assert.equal(await forceKeyFor({ ...base, params: { city: " phoenix ", state: "az" } }), key);
  // Junk/extra params cannot mint a fresh bucket.
  assert.equal(
    await forceKeyFor({ ...base, params: { ...base.params, junk: "x", force: "1" } }), key);
  assert.notEqual(await forceKeyFor({ ...base, client: "203.0.113.8" }), key);
  assert.notEqual(await forceKeyFor({ ...base, name: "dice" }), key);
  assert.notEqual(
    await forceKeyFor({ ...base, params: { city: "Austin", state: "TX" } }), key);
  assert.notEqual(
    await forceKeyFor({ ...base, params: { ...base.params, lat: "33.45", lng: "-112.07" } }),
    key);
  // Raw client address / city / coords never appear in the key.
  const withCoords = await forceKeyFor({
    ...base, params: { ...base.params, lat: "33.45", lng: "-112.07", q: "zzqueryzz" },
  });
  for (const raw of ["203.0.113.7", "phoenix", "33.45", "-112.07", "zzqueryzz"])
    assert.ok(!withCoords.includes(raw), `key leaks ${raw}`);
  assert.equal(await hashClient("", ENV, T0), await hashClient("unknown", ENV, T0));
});

test("hashClient: stable per IP+epoch, rotates hourly, differs per IP and per secret", async () => {
  const a = await hashClient("203.0.113.7", ENV, T0);
  assert.match(a, /^[0-9a-f]{32}$/); // 128 bits, rate-limit truncation
  // Same IP, later in the same hourly epoch: identical.
  const epochStart = Math.floor(T0 / HOUR) * HOUR;
  assert.equal(await hashClient("203.0.113.7", ENV, epochStart), a);
  assert.equal(await hashClient("203.0.113.7", ENV, epochStart + HOUR - 1), a);
  // Epoch rotation changes the hash (unlinkable across hours).
  assert.notEqual(await hashClient("203.0.113.7", ENV, epochStart + HOUR), a);
  assert.notEqual(await hashClient("203.0.113.7", ENV, epochStart - 1), a);
  // Different IPs differ; surrounding whitespace is normalized as before.
  assert.notEqual(await hashClient("203.0.113.8", ENV, T0), a);
  assert.equal(await hashClient(" 203.0.113.7 ", ENV, T0), a);
  // Same secret handling as rate-limit: provisioned secret keys the
  // hash; without one, the per-isolate ephemeral secret is stable
  // within the isolate.
  assert.notEqual(
    await hashClient("203.0.113.7", { ENCORE_RATE_LIMIT_SECRET: "other-secret" }, T0), a);
  assert.equal(
    await hashClient("203.0.113.7", undefined, T0),
    await hashClient("203.0.113.7", {}, T0));
  // Domain separation: the force hash is not the rate-limit bucket
  // MAC for the same client/secret/epoch, so the two gates' stored
  // keys cannot be linked to each other.
  const bucket = await callerBucketKey(
    { headers: new Headers({ "cf-connecting-ip": "203.0.113.7" }) },
    "force", ENV, T0);
  assert.match(bucket, /^rl:v1:\d+:force:[0-9a-f]{32}$/);
  assert.notEqual(bucket.split(":").at(-1), a);
});

test("gate fixture sequence: behavior unchanged, incl. across the epoch boundary", async () => {
  _resetForceGateForTest();
  const boundary = Math.floor(T0 / HOUR) * HOUR + HOUR;
  const press = async (nowMs, over = {}) => checkForce(await forceKeysFor({
    name: "songkick", params: { city: "Phoenix", state: "AZ" },
    client: "203.0.113.7", env: ENV, nowMs, ...over,
  }), nowMs);
  // [offset from boundary, overrides, expected] — the exact pre-
  // hardening floor semantics: 60s per (client, source, query),
  // suppressed presses do not extend it, other clients/queries free.
  const seq = [
    [-10_000, {}, { allowed: true, retryAfterSec: null }],
    // Next hourly epoch, 20s later: rotation must not lift the floor.
    [+10_000, {}, { allowed: false, retryAfterSec: 40 }],
    [+10_000, { client: "203.0.113.8" }, { allowed: true, retryAfterSec: null }],
    [+10_000, { params: { city: "Austin", state: "TX" } },
      { allowed: true, retryAfterSec: null }],
    [+49_999, {}, { allowed: false, retryAfterSec: 1 }],
    [+50_000, {}, { allowed: true, retryAfterSec: null }],
    [+50_001, {}, { allowed: false, retryAfterSec: 60 }],
    [+110_000, {}, { allowed: true, retryAfterSec: null }],
  ];
  for (const [offset, over, expected] of seq)
    assert.deepEqual(await press(boundary + offset, over), expected,
      `offset ${offset} ${JSON.stringify(over)}`);
});

test("stored structure + logs: no raw IP, city, coords, or query anywhere", async () => {
  _resetForceGateForTest();
  const logged = [];
  const methods = ["log", "info", "warn", "error", "debug"];
  const originals = Object.fromEntries(methods.map((m) => [m, console[m]]));
  for (const m of methods) console[m] = (...args) => logged.push(args.join(" "));
  try {
    const keys = await forceKeysFor({
      name: "songkick",
      params: { city: "Phoenix", state: "AZ", lat: "33.45", lng: "-112.07", q: "zzqueryzz" },
      client: "203.0.113.7", env: ENV, nowMs: T0,
    });
    assert.equal(checkForce(keys, T0).allowed, true);
    assert.equal(checkForce(keys, T0 + 1_000).allowed, false);
  } finally {
    for (const m of methods) console[m] = originals[m];
  }
  assert.deepEqual(logged, []); // gate never logs
  const stored = _forceGateKeysForTest().join("\n");
  assert.ok(stored.length > 0);
  for (const raw of ["203.0.113.7", "phoenix", "Phoenix", "33.45", "-112.07", "zzqueryzz"])
    assert.ok(!stored.includes(raw), `stored keys leak ${raw}`);
});

test("crypto failure: fail-closed shared bucket, never ungated, never throws", async () => {
  _resetForceGateForTest();
  const realSign = crypto.subtle.sign;
  crypto.subtle.sign = async () => { throw new Error("synthetic crypto failure"); };
  try {
    assert.equal(await hashClient("203.0.113.7", ENV, T0), null);
    const k1 = await forceKeysFor({
      name: "songkick", params: { city: "Phoenix" },
      client: "203.0.113.7", env: ENV, nowMs: T0,
    });
    const k2 = await forceKeysFor({
      name: "dice", params: { city: "Austin" },
      client: "198.51.100.9", env: ENV, nowMs: T0,
    });
    // Both collapse to the shared unknown bucket (as an absent client
    // address did before), so the second force is still floored.
    assert.equal(k1[0], k2[0]);
    assert.ok(!k1[0].includes("203.0.113.7"));
    assert.equal(checkForce(k1, T0).allowed, true);
    assert.equal(checkForce(k2, T0 + 1_000).allowed, false);
  } finally {
    crypto.subtle.sign = realSign;
  }
});

test("clientAddress: platform-gated trusted IP, spoofed headers ignored on Vercel", () => {
  const req = (headers) => ({ headers: new Headers(headers) });
  // Cloudflare: cf-connecting-ip is platform-set.
  assert.equal(clientAddress(req({ "cf-connecting-ip": "203.0.113.1" })), "203.0.113.1");
  // Vercel: x-vercel-forwarded-for wins; client-supplied
  // cf-connecting-ip / x-forwarded-for cannot mint fresh buckets.
  assert.equal(clientAddress(req({
    "x-vercel-id": "iad1::abc",
    "x-vercel-forwarded-for": "198.51.100.2, 10.0.0.1",
    "cf-connecting-ip": "203.0.113.99",
    "x-forwarded-for": "203.0.113.98",
  })), "198.51.100.2");
  assert.equal(clientAddress(req({
    "x-vercel-forwarded-for": "198.51.100.2",
    "cf-connecting-ip": "203.0.113.99",
  })), "198.51.100.2");
  // x-forwarded-for alone is never trusted.
  assert.equal(clientAddress(req({ "x-forwarded-for": "198.51.100.2" })), "unknown");
  assert.equal(clientAddress(req({})), "unknown");
  assert.equal(clientAddress(null), "unknown");
});

const handlerReq = (qs, headers = {}) => ({
  request: new Request(`https://example.test/api/source/songkick${qs}`, { headers }),
  params: { name: "songkick" },
  env: ENV,
});

test("handler: force values other than 1 are 400, never a silent cache variant", async () => {
  _resetForceGateForTest();
  for (const qs of ["?city=Phoenix&force=0", "?city=Phoenix&force=2", "?city=Phoenix&force=yes"]) {
    const res = await onRequestGet(handlerReq(qs));
    assert.equal(res.status, 400, qs);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("handler: suppressed force is 429 + Retry-After + no-store, upstream never reached", async () => {
  _resetForceGateForTest();
  // Pre-stamp the exact bucket the handler will compute (no IP headers
  // => shared "unknown" client), so the force is inside the floor.
  // Previous-epoch key is checked too, so this holds even if the hour
  // rolls over between the stamp and the request.
  const keys = await forceKeysFor({
    name: "songkick", params: { city: "Phoenix", state: "AZ" },
    client: "unknown", env: ENV,
  });
  assert.equal(checkForce(keys).allowed, true);
  const res = await onRequestGet(handlerReq("?city=Phoenix&state=AZ&force=1"));
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const retry = Number(res.headers.get("retry-after"));
  assert.ok(retry >= 1 && retry <= 60, `retry-after ${retry}`);
  const body = await res.json();
  assert.equal(body.error.code, "force_refresh_suppressed");
  assert.equal(body.error.retryAfterSec, retry);
  // Case-variant city hits the same bucket (no minting around the floor).
  const res2 = await onRequestGet(handlerReq("?city=phoenix&state=az&force=1"));
  assert.equal(res2.status, 429);
});
