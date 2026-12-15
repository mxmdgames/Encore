// Rate-limit canonicalization hosting slice (zz-rate-limit-spec-1715
// §9 subset): deterministic, stubbed upstream, fake clock via the
// routes' `now` injection. No network, no personal info (test IPs are
// documentation-range / synthetic).
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { onRequestGet as sourceRoute, onRequestHead as sourceHead }
  from "../functions/api/source/[name].js";
import { onRequestGet as geocodeRoute } from "../functions/api/geocode.js";
import { canonicalizeSourceQuery } from "./source-canonical.js";
import {
  LIMITS, attemptRecord, callerBucketKey, chargeBucket, chargeCaller,
  chargeGlobalFanout, fanoutCost, gateDecision, ipPrefix,
  outcomeSchedule, recordAttempt, singleflight, trustedClientIp,
  _attemptCountForTest, _attemptKeysForTest, _bucketKeysForTest,
  _inflightKeysForTest, _rateLimitStatsForTest, _resetRateLimitForTest,
} from "./rate-limit.js";
import { _resetForceGateForTest } from "./force-refresh.js";
import { snapshotCounters, resetCountersForTest } from "./observability.js";
import { getSourceEvents, _resetStateForTest } from "./zz-source-adapters.js";
import { adapt } from "./vercel-adapter.js";
import * as sourceModule from "../functions/api/source/[name].js";

const NOW = Date.parse("2026-12-14T18:00:00Z");
const ENV = { ENCORE_RATE_LIMIT_SECRET: "test-secret-not-real" };
const emptyLane = `<script>window.__SERVER_DATA__ = ${
  JSON.stringify({ search_data: { events: { results: [] } } })};</script>`;
const upstreamRes = (status, text, headers) => ({
  status, ok: status === 200, body: null,
  headers: { get: (n) => headers?.[n.toLowerCase()] ?? null },
  text: async () => text,
  json: async () => JSON.parse(text),
});

let realFetch, calls, upstream;
beforeEach(() => {
  _resetRateLimitForTest();
  _resetForceGateForTest();
  _resetStateForTest();
  realFetch = globalThis.fetch;
  calls = [];
  upstream = async () => upstreamRes(200, emptyLane); // genuine empty lane
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    return upstream(url, init);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const call = (name, qs, { now = NOW, env = ENV, ip } = {}) => sourceRoute({
  request: new Request(`https://x/api/source/${name}?${qs}`, {
    headers: ip ? { "cf-connecting-ip": ip } : {},
  }),
  params: { name }, env, now,
});

// ---- Layer 1: canonicalization (§9.1, §9.2) ----

test("canonical: spelling/order/unknown-param variants share one key", () => {
  const a = canonicalizeSourceQuery("eventbrite",
    { city: "Phoenix", state: "AZ", lat: "33.4", lng: "-112.07", q: "  Foo   Bar " });
  const b = canonicalizeSourceQuery("eventbrite",
    { city: " phoenix, arizona ", lat: "33.40", lng: "-112.070".slice(0, 7), q: "foo bar" });
  assert.equal(a.key, b.key);
  assert.equal(a.query.state, "AZ");
  assert.equal(b.query.city, "phoenix");
  const c = canonicalizeSourceQuery("eventbrite", { city: "Phoenix, AZ" });
  const d = canonicalizeSourceQuery("eventbrite", { city: "PHOENIX", state: "az" });
  assert.equal(c.key, d.key);
  // force is consumed, never keyed; different q is a different key
  // (server-side q filtering precedes the cap — see module header).
  assert.equal(
    canonicalizeSourceQuery("dice", { city: "Phoenix", force: "1" }).key,
    canonicalizeSourceQuery("dice", { city: "Phoenix" }).key);
  assert.notEqual(
    canonicalizeSourceQuery("dice", { city: "Phoenix", q: "a" }).key,
    canonicalizeSourceQuery("dice", { city: "Phoenix", q: "b" }).key);
});

test("canonical: invalid input mints no key", () => {
  for (const q of [
    { city: "Phoenix", start: "2026-99-99" },
    { city: "Phoenix", start: "2026-02-30" },
    { city: "Phoenix", start: "2026-12-20", end: "2026-12-19" },
    { city: "Phoenix", start: "2026-01-01", end: "2026-12-31" }, // >180d
    { city: "!!!" },
    { city: "Phoenix", state: "ZZ" },
    { city: "Phoenix", force: "2" },
    { city: "Phoenix", lat: "33.45" },
  ]) assert.ok(canonicalizeSourceQuery("dice", q).error, JSON.stringify(q));
  assert.ok(canonicalizeSourceQuery("constructor", { city: "Phoenix" }).unknownSource);
  assert.ok(canonicalizeSourceQuery("__proto__", { city: "Phoenix" }).unknownSource);
});

test("route: minting variants collapse to one fan-out; invalid never fans out", async () => {
  const r1 = await call("eventbrite", "city=Phoenix&state=AZ&x=1");
  assert.equal(r1.status, 200);
  const afterFirst = calls.length;
  assert.ok(afterFirst >= 1);
  for (const qs of [
    "state=AZ&city=Phoenix&x=2",           // reordered + unknown param
    "city=%20phoenix%2C%20AZ%20",         // padded, suffix state
    "city=Phoenix%2C%20Arizona",          // full state name suffix
    "city=PHOENIX&state=az&junk=%3Cscript%3E",
  ]) {
    const r = await call("eventbrite", qs, { now: NOW + 60_000 });
    assert.equal(r.status, 200, qs);
    assert.equal((await r.json()).status, "empty", qs);
  }
  assert.equal(calls.length, afterFirst); // one fan-out total

  for (const [name, qs] of [
    ["constructor", "city=Phoenix"],
    ["__proto__", "city=Phoenix"],
    ["nope", "city=Phoenix"],
    ["eventbrite", "city=Phoenix&start=2026-99-99"],
    ["eventbrite", "city=Phoenix&state=ZZ"],
    ["eventbrite", "city=%21%21%21"],
    ["eventbrite", "city=Phoenix&force=2"],
  ]) {
    const r = await call(name, qs);
    assert.ok(r.status === 400 || r.status === 404, `${name} ${qs} -> ${r.status}`);
  }
  assert.equal(calls.length, afterFirst); // still zero extra upstream
});

// ---- Layer 2: caller identity + budgets (§9.4-9.6) ----

test("identity: trusted headers only, IPv6 /64, HMAC bucket form, no IP stored", async () => {
  const spoof = new Request("https://x/", {
    headers: { "x-forwarded-for": "203.0.113.9" },
  });
  assert.equal(trustedClientIp(spoof), null); // forgeable chain ignored
  assert.equal(await callerBucketKey(spoof, "cost", ENV, NOW), null);

  assert.equal(ipPrefix("203.0.113.9"), "203.0.113.9");
  assert.equal(ipPrefix("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
  assert.equal(ipPrefix("2001:db8:1:2:ffff:ffff:ffff:ffff"), "2001:db8:1:2::/64");
  assert.equal(ipPrefix("2001:db8:1:3::1"), "2001:db8:1:3::/64");
  assert.equal(ipPrefix("not-an-ip"), null);
  assert.equal(ipPrefix("999.1.1.1"), null);

  const req = (ip) => new Request("https://x/", {
    headers: { "cf-connecting-ip": ip },
  });
  const k1 = await callerBucketKey(req("2001:db8:1:2::1"), "cost", ENV, NOW);
  const k2 = await callerBucketKey(req("2001:db8:1:2:dead:beef::9"), "cost", ENV, NOW);
  assert.equal(k1, k2); // host-bit rotation shares one bucket
  assert.match(k1, /^rl:v1:\d+:cost:[0-9a-f]{32}$/);
  assert.ok(!k1.includes("2001"));
  const later = await callerBucketKey(req("2001:db8:1:2::1"), "cost", ENV, NOW + 3_600_000);
  assert.notEqual(k1, later); // hourly epoch rotation
  // Epoch + class are inside the MAC message, not just the plaintext
  // prefix: the MAC suffix itself rotates hourly and differs per
  // route class, so stored keys are unlinkable across both
  // (zz-hash-sinks-audit.md).
  const mac = (k) => k.split(":").at(-1);
  assert.notEqual(mac(k1), mac(later));
  const otherClass = await callerBucketKey(req("2001:db8:1:2::1"), "force", ENV, NOW);
  assert.notEqual(mac(k1), mac(otherClass));
  // Same caller/class/epoch stays stable (bucket identity unchanged).
  assert.equal(await callerBucketKey(req("2001:db8:1:2::1"), "cost", ENV, NOW + 60_000), k1);
});

test("buckets: cost weights, exhaustion, shadow counts without refusing", async () => {
  assert.equal(fanoutCost("jambase"), 8);
  assert.equal(fanoutCost("dice"), 2);
  assert.equal(fanoutCost("dice", { geocode: true }), 3);
  assert.equal(fanoutCost("jambase", { force: true }), 16);

  const key = "rl:v1:0:cost:test";
  assert.equal(chargeBucket(key, LIMITS.cost, 120, NOW).allowed, true);
  const denied = chargeBucket(key, LIMITS.cost, 2, NOW);
  assert.equal(denied.allowed, false);
  assert.ok(denied.retryAfterSec >= 1);
  // Refill: 20/min, so +60s affords a 2-unit fan-out again.
  assert.equal(chargeBucket(key, LIMITS.cost, 2, NOW + 60_000).allowed, true);

  const shadowKey = "rl:v1:0:cost:shadow";
  chargeBucket(shadowKey, LIMITS.cost, 120, NOW, "shadow");
  const shadowed = chargeBucket(shadowKey, LIMITS.cost, 2, NOW, "shadow");
  assert.equal(shadowed.allowed, true);
  assert.equal(shadowed.shadow, true);
  assert.equal(_rateLimitStatsForTest().shadowDenied, 1);
});

test("route: cost exhaustion 429s cold keys, warm keys still serve free", async () => {
  const ip = "203.0.113.7";
  const warm = await call("eventbrite", "city=Phoenix&state=AZ", { ip });
  assert.equal(warm.status, 200);
  // Drain the caller's remaining cost budget directly.
  const req = new Request("https://x/", { headers: { "cf-connecting-ip": ip } });
  await chargeCaller(req, "cost", 118, ENV, NOW); // warm fan-out charged 2
  const cold = await call("eventbrite", "city=Tucson&state=AZ", { ip });
  assert.equal(cold.status, 429);
  assert.equal((await cold.json()).error.code, "rate_limited");
  assert.ok(cold.headers.get("retry-after"));
  assert.equal(cold.headers.get("cache-control"), "no-store");
  const stillWarm = await call("eventbrite", "city=Phoenix&state=AZ",
    { ip, now: NOW + 1000 });
  assert.equal(stillWarm.status, 200); // attempt hit charges 0 (I5)
  // A different caller is unaffected.
  const other = await call("eventbrite", "city=Tucson&state=AZ",
    { ip: "203.0.113.8" });
  assert.equal(other.status, 200);
});

test("route: invalid-traffic budget turns repeat 400s into 429, valid unaffected", async () => {
  const ip = "203.0.113.11";
  await call("eventbrite", "city=Phoenix&state=AZ", { ip }); // warm
  let last;
  for (let i = 0; i < 31; i++)
    last = await call("eventbrite", "city=Phoenix&start=2026-99-99", { ip });
  assert.equal(last.status, 429);
  const valid = await call("eventbrite", "city=Phoenix&state=AZ",
    { ip, now: NOW + 1000 });
  assert.equal(valid.status, 200);
});

// ---- Layer 3: attempt record, backoff, force (§9.7, §9.11) ----

test("schedule: clean/empty/degraded/down shapes and escalation", () => {
  const body = (status, degraded = false) => ({ status, degraded });
  assert.deepEqual(
    (({ freshMs, backoffMs }) => [freshMs, backoffMs])(
      outcomeSchedule(body("ok"), null, "k")), [900_000, 0]);
  assert.equal(outcomeSchedule(body("empty"), null, "k").freshMs, 300_000);
  assert.equal(
    outcomeSchedule(body("empty"), { consecutiveEmpty: 1 }, "k").freshMs, 900_000);
  const d1 = outcomeSchedule(body("ok", true), null, "k");
  assert.ok(d1.backoffMs >= 240_000 && d1.backoffMs <= 360_000); // 5m +-20%
  const d2 = outcomeSchedule(body("ok", true), { consecutiveBad: 1 }, "k");
  assert.ok(d2.backoffMs >= 480_000 && d2.backoffMs <= 720_000); // escalates x2
  const down1 = outcomeSchedule(body("down"), null, "k");
  assert.ok(down1.backoffMs >= 480_000 && down1.backoffMs <= 720_000); // 10m +-20%
  assert.equal(down1.freshMs, 60_000);
  const downMany = outcomeSchedule(body("timeout"), { consecutiveBad: 9 }, "k");
  assert.ok(downMany.backoffMs <= 3_600_000 * 1.2); // capped at 60m base
  // Clean success resets the counters.
  assert.equal(outcomeSchedule(body("ok"), { consecutiveBad: 3 }, "k").bad, 0);
});

test("schedule jitter: seeded, not enumerable from the canonical key", () => {
  // The canonical key can carry 2dp coords/city/q and the jitter is
  // observable via Retry-After, so it must not be the unsalted
  // FNV-1a(key#count) an enumerator could recompute offline
  // (zz-hash-sinks-audit.md). Over many coord-bearing keys the
  // observed backoff should match the unsalted prediction only at
  // chance (~1/1000), while staying deterministic within the
  // isolate and inside the +-20% band.
  const unsalted = (key, count) => {
    let h = 0x811c9dc5;
    const s = `${key}#${count}`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return 600_000 * (0.8 + ((h % 1000) / 1000) * 0.4);
  };
  let matches = 0;
  for (let i = 0; i < 200; i++) {
    const key = `source:eventbrite:v2|phoenix|AZ|||33.${40 + (i % 10)},-112.${i % 10}0|q${i}`;
    const { backoffMs } = outcomeSchedule({ status: "down" }, null, key);
    assert.ok(backoffMs >= 480_000 && backoffMs <= 720_000);
    assert.equal(outcomeSchedule({ status: "down" }, null, key).backoffMs, backoffMs);
    if (backoffMs === unsalted(key, 1)) matches++;
  }
  assert.ok(matches < 10, `jitter matches unsalted FNV ${matches}/200 times`);
});

test("route: down outcome is negative-gated; repeat + force make zero fan-outs", async () => {
  upstream = async () => upstreamRes(500, "err");
  const r1 = await call("eventbrite", "city=Phoenix&state=AZ");
  assert.equal(r1.status, 200); // negative-cache contract: body status rules
  assert.match(r1.headers.get("cache-control"), /s-maxage=60/);
  const b1 = await r1.json();
  assert.equal(b1.status, "down");
  assert.ok(b1.retryAfterSeconds > 300);
  const afterFirst = calls.length;

  const r2 = await call("eventbrite", "city=Phoenix&state=AZ&x=mint",
    { now: NOW + 120_000 }); // past 60s CDN negative, inside backoff
  assert.equal((await r2.json()).status, "down");
  assert.equal(calls.length, afterFirst);

  const forced = await call("eventbrite", "city=Phoenix&state=AZ&force=1",
    { now: NOW + 120_000 });
  assert.equal(forced.status, 429); // force never shortens backoff (I3)
  assert.equal((await forced.json()).error.code, "force_refresh_suppressed");
  assert.equal(calls.length, afterFirst);
  const key = canonicalizeSourceQuery("eventbrite",
    { city: "Phoenix", state: "AZ" }).key;
  assert.equal(attemptRecord(key).consecutiveBad, 1); // unchanged by force
});

test("route: force inside 5m cooldown suppressed; after cooldown applied once", async () => {
  await call("eventbrite", "city=Phoenix&state=AZ");
  const afterFirst = calls.length;
  const early = await call("eventbrite", "city=Phoenix&state=AZ&force=1",
    { now: NOW + 120_000 });
  assert.equal(early.status, 429);
  assert.equal(calls.length, afterFirst);

  const applied = await call("eventbrite", "city=Phoenix&state=AZ&force=1",
    { now: NOW + 301_000 });
  assert.equal(applied.status, 200);
  assert.equal(applied.headers.get("cache-control"), "no-store");
  assert.equal((await applied.json()).forceRefresh, "applied");
  assert.ok(calls.length > afterFirst);

  const again = await call("eventbrite", "city=Phoenix&state=AZ&force=1",
    { now: NOW + 302_000 });
  assert.equal(again.status, 429); // new cooldown from the applied force
});

test("singleflight: 20 concurrent cold requests share one fan-out", async () => {
  upstream = async () => {
    await new Promise((r) => setTimeout(r, 25));
    return upstreamRes(200, emptyLane);
  };
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    call("eventbrite", `city=Phoenix&state=AZ&x=${i}`)));
  for (const r of results) assert.equal(r.status, 200);
  const bodies = await Promise.all(results.map((r) => r.json()));
  assert.ok(bodies.every((b) => b.fetchedAt === bodies[0].fetchedAt));
  // One lane execution: eventbrite empty browse is a single page fetch.
  assert.equal(calls.length, 1);
});

test("attempt/singleflight keys: keyed digest at rest, no canonical field stored", async () => {
  // The canonical key can carry 2dp coords + q; the stored map key
  // must be an opaque digest (zz-singleflight-key-hardening-0104.md),
  // while every public entry point still takes the canonical key.
  const key = canonicalizeSourceQuery("eventbrite", {
    city: "Phoenix", state: "AZ", start: "2026-12-20",
    lat: "33.45", lng: "-112.07", q: "secretquery",
  }).key;
  recordAttempt(key, { status: "down" }, NOW);
  const stored = _attemptKeysForTest();
  assert.equal(stored.length, 1);
  assert.match(stored[0], /^attempt:v1:[0-9a-f]{32}$/);
  for (const field of ["phoenix", "AZ", "2026-12-20", "33.45", "-112.07",
    "secretquery", "eventbrite"])
    assert.ok(!stored[0].includes(field), field);
  // Same canonical key resolves through every entry point; a
  // different q/coords key is a different record (no merging).
  assert.equal(attemptRecord(key).consecutiveBad, 1);
  assert.equal(gateDecision(key, {}, NOW + 1000).action, "serve");
  const other = canonicalizeSourceQuery("eventbrite", {
    city: "Phoenix", state: "AZ", lat: "33.46", lng: "-112.07",
    q: "secretquery",
  }).key;
  assert.equal(attemptRecord(other), null);
  assert.equal(gateDecision(other, {}, NOW + 1000).action, "fanout");

  // Inflight lease is digest-keyed too, followers still share one
  // leader, and the lease is released on settle.
  let runs = 0, release;
  const run = () => { runs++; return new Promise((r) => { release = r; }); };
  const leader = singleflight(key, run);
  const follower = singleflight(key, run);
  assert.equal(leader.leader, true);
  assert.equal(follower.leader, false);
  assert.deepEqual(_inflightKeysForTest(), stored); // same digest
  release("done");
  assert.equal(await leader.outcome, "done");
  assert.equal(await follower.outcome, "done");
  assert.equal(runs, 1);
  assert.deepEqual(_inflightKeysForTest(), []);

  // Reset rotates the per-isolate secret: the same canonical key
  // re-records under an unrelated digest (old records are gone).
  _resetRateLimitForTest();
  assert.equal(attemptRecord(key), null);
  recordAttempt(key, { status: "down" }, NOW);
  assert.notEqual(_attemptKeysForTest()[0], stored[0]);
});

test("attempt prune/cap: 2h idle pruned on next record, inflight protected, 500 cap", async () => {
  const clean = { status: "ok", degraded: false };
  const keyA = "source:dice:v2|phoenix|AZ||||";
  recordAttempt(keyA, clean, NOW);
  // Idle >2h: pruned when a later attempt is recorded (no timer).
  recordAttempt("source:dice:v2|tucson|AZ||||", clean, NOW + 2 * 3_600_000 + 1);
  assert.equal(attemptRecord(keyA), null);
  // ...but not while its singleflight lease is held.
  recordAttempt(keyA, clean, NOW);
  let release;
  const lease = singleflight(keyA,
    () => new Promise((r) => { release = r; }));
  recordAttempt("source:dice:v2|mesa|AZ||||", clean, NOW + 2 * 3_600_000 + 1);
  assert.ok(attemptRecord(keyA));
  release(null);
  await lease.outcome;
  // Cap: 501 distinct keys keep the newest 500, oldest evicted,
  // and every stored key is a distinct digest.
  _resetRateLimitForTest();
  for (let i = 0; i < 501; i++)
    recordAttempt(`source:dice:v2|city${i}|AZ||||q${i}`, clean, NOW + i);
  assert.equal(_attemptCountForTest(), 500);
  assert.equal(new Set(_attemptKeysForTest()).size, 500);
  assert.equal(attemptRecord("source:dice:v2|city0|AZ||||q0"), null);
  assert.ok(attemptRecord("source:dice:v2|city500|AZ||||q500"));
});

// ---- Layer 4: global budget + breaker (§9.9, §9.11) ----

test("route: global exhaustion serves empty-degraded, never fans out or errors", async () => {
  for (let i = 0; i < 30; i++)
    assert.equal(chargeGlobalFanout(NOW, "enforce").allowed, true);
  const r = await call("eventbrite", "city=Phoenix&state=AZ");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.status, "empty");
  assert.equal(body.degraded, true);
  assert.equal(body.reason, "rate_limited");
  assert.ok(body.retryAfterSeconds >= 1);
  assert.equal(calls.length, 0);
});

test("breaker: 403 opens it for Songkick too (all-six extension)", async () => {
  let fetches = 0;
  const fetchImpl = async () => { fetches++; return upstreamRes(403, "blocked"); };
  const r1 = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r1.status, "down");
  const before = fetches;
  const r2 = await getSourceEvents("songkick",
    { city: "Phoenix", state: "AZ" }, { fetchImpl, now: NOW });
  assert.equal(r2.status, "down");
  assert.equal(r2.reason, "circuit_open");
  assert.equal(fetches, before);
});

// ---- Geocode budget, HEAD, kill switch, mode (§9.13) ----

test("geocode: per-caller budget degrades envelope; HEAD never fans out", async () => {
  upstream = async () => upstreamRes(200, JSON.stringify([{
    lat: "33.4484", lon: "-112.0740",
    address: { city: "Phoenix", state: "Arizona" },
  }]));
  const ip = "203.0.113.21";
  const geo = () => geocodeRoute({
    request: new Request("https://x/api/geocode?query=Phoenix", {
      headers: { "cf-connecting-ip": ip },
    }),
    env: ENV, now: NOW,
  });
  for (let i = 0; i < 30; i++)
    assert.equal((await (await geo()).json()).status, "ok");
  const over = await geo();
  const body = await over.json();
  assert.equal(body.status, "unavailable");
  assert.equal(body.place, null);
  assert.ok(body.retryAfterSeconds >= 1);
  assert.equal(calls.length, 30); // 31st never reached Nominatim

  const before = calls.length;
  assert.equal(sourceHead().status, 405);
  assert.equal(calls.length, before);
});

test("vercel adapter: HEAD gets 405, not a GET fan-out", async () => {
  const handler = adapt(sourceModule, {
    params: () => ({ name: "eventbrite" }), env: ENV,
  });
  let status, ended = false;
  const res = {
    setHeader() {}, end() { ended = true; },
    set statusCode(v) { status = v; }, get statusCode() { return status; },
  };
  await handler(
    { method: "HEAD", url: "/api/source/eventbrite?city=Phoenix&state=AZ",
      headers: { host: "x" } },
    res);
  assert.equal(status, 405);
  assert.ok(ended);
  assert.equal(calls.length, 0);
});

test("kill switch: degraded envelope, zero upstream; bucket audit has no IPs", async () => {
  resetCountersForTest();
  const degradedEnv = { ...ENV, ENCORE_API_DEGRADED: "1" };
  const r = await call("eventbrite", "city=Phoenix&state=AZ",
    { env: degradedEnv, ip: "203.0.113.31" });
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(body.status, "down");
  assert.equal(body.degraded, true);
  assert.equal(body.reason, "api_degraded");
  assert.equal(body.count, 0);
  assert.equal(calls.length, 0);
  // Exactly one series: the dedicated per-request kill-switch counter.
  // No encore_source_lane_* series — this is not a lane attempt and
  // must not enter the attempt denominator or yield/latency buckets.
  assert.deepEqual(snapshotCounters(), [{
    name: "encore_api_degraded_total",
    labels: { lane: "eventbrite", surface: "hosting" },
    value: 1,
  }]);
  // Per-request semantics (pre-gate, no-store, no coalescing): a
  // second turned-away request increments again.
  await call("eventbrite", "city=Phoenix&state=AZ",
    { env: degradedEnv, ip: "203.0.113.31" });
  assert.equal(snapshotCounters()[0].value, 2);
  assert.equal(calls.length, 0);
  // Unknown source with the switch on 404s before the branch and is
  // never counted as a turned-away lane request.
  const unknown = await call("nope", "city=Phoenix&state=AZ",
    { env: degradedEnv, ip: "203.0.113.31" });
  assert.equal(unknown.status, 404);
  assert.deepEqual(snapshotCounters(), [{
    name: "encore_api_degraded_total",
    labels: { lane: "eventbrite", surface: "hosting" },
    value: 2,
  }]);

  await call("eventbrite", "city=Phoenix&state=AZ", { ip: "203.0.113.31" });
  for (const key of _bucketKeysForTest()) {
    assert.ok(!key.includes("203.0.113"), key);
    assert.match(key, /^(rl:v1:\d+:(cost|force|geocode|invalid):[0-9a-f]{32}|global:fanout)$/);
  }
});

test("gateDecision: stale serve inside backoff carries countdown", async () => {
  upstream = async () => upstreamRes(500, "err");
  await call("eventbrite", "city=Phoenix&state=AZ");
  const key = canonicalizeSourceQuery("eventbrite",
    { city: "Phoenix", state: "AZ" }).key;
  const gate = gateDecision(key, {}, NOW + 120_000);
  assert.equal(gate.action, "serve");
  assert.equal(gate.stale, true);
  assert.ok(gate.retryAfterSec > 0);
});
