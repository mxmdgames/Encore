// Hosting rate-limit layers 2-4 (zz-rate-limit-spec-1715.md), minimal
// in-isolate form. Layer 1 (canonicalization) lives in
// lib/source-canonical.js; layer 3's force floor contract lives in
// lib/force-refresh.js and is composed by the source route.
//
// Scope: caller buckets and the global fan-out counter are backed
// by the shared Upstash store (lib/shared-store.js) whenever it is
// configured — one atomic Lua token bucket per caller/class, so
// serverless isolate spread cannot multiply the budget (the audit
// finding behind "34 rapid invalid requests, zero 429s": per-
// isolate buckets + a spoofable client-IP header). Attempt records
// stay isolate-lifetime memory, exactly like the adapters' circuit
// breaker. With no store configured (local dev / store outage),
// buckets fall back to in-isolate memory: that bounds the common
// case per isolate/PoP and is NOT a hard global limit; overshoot
// bound then is isolates x burst, stated not hidden.
//
// Privacy (spec I4): a client IP is processed transiently and never
// stored, logged or returned. Caller buckets are keyed by
// HMAC-SHA256(secret, "rl:v1:{epoch}:{class}:{ipPrefix}") truncated
// to 128 bits — epoch and route class are inside the MAC message,
// not just the plaintext key prefix, so the stored MAC suffix is
// unlinkable across hours and across bucket classes (zz-hash-sinks-
// audit.md); IPv6 is reduced to its /64 prefix first. The secret
// is ENCORE_RATE_LIMIT_SECRET when provisioned; otherwise a random
// per-isolate secret is generated (buckets then die with the isolate
// and are unmatchable across isolates — weaker limiting, same privacy).
// Only platform-set headers are trusted, and only on the platform
// that sets them: when Vercel markers are present (x-vercel-id /
// x-vercel-forwarded-for), x-vercel-forwarded-for is the sole
// source and cf-connecting-ip / x-forwarded-for are client-
// supplied and ignored (Vercel does not set cf-connecting-ip, so
// trusting it there let clients mint fresh buckets per request).
// Off Vercel, cf-connecting-ip (set by Cloudflare, which strips
// client copies) is trusted. A client-supplied x-forwarded-for
// chain is never read here. No trusted header (local dev / tests)
// => no caller bucket; per-key + global caps still apply.
//
// Failure posture (spec I6): limiter errors fail open to the per-key
// attempt gate + global budget, never to unbounded fan-out and never
// to a 500. ENCORE_RATE_LIMIT_MODE=off|shadow|enforce (default
// enforce; shadow counts would-be denials and serves normally, for the
// spec §8 rollout week). ENCORE_API_DEGRADED=1 is the kill switch the
// routes check before any upstream work.

import { redisCmd, storeFromEnv } from "./shared-store.js";

export const LIMITS = {
  // Spec §4 row 2: origin-miss cost units (charged only on fan-out).
  cost: { capacity: 120, refillPerMin: 20 },
  // Row 3: force-refreshes per caller.
  force: { capacity: 6, refillPerMin: 6 },
  // Row 4: geocode / reverse per caller.
  geocode: { capacity: 30, refillPerMin: 30 },
  // Row 8: invalid (400/404) per caller.
  invalid: { capacity: 30, refillPerMin: 30 },
  // Row 6: global cold fan-outs (shared Redis bucket when the
  // store is configured; per isolate otherwise, spec §7).
  globalFanout: { capacity: 30, refillPerMin: 30 },
  // Scrape routes outside /api/source (lineup, prices/verify,
  // vlogs, artist schedule + POST batches, photos batch, sampler):
  // one shared per-caller budget, cost-weighted per route. Sized
  // for a real browse (prices enrich up to 24 cards, two 36-artist
  // batches, sampler plays) with headroom, far below scrape volume.
  scrape: { capacity: 180, refillPerMin: 60 },
};

// Fan-out cost units (spec §4): JamBase up to 8 upstream fetches,
// other sources 2, +1 when a geocode resolve is triggered (no state),
// force charges double.
export function fanoutCost(name, { geocode = false, force = false } = {}) {
  const base = (name === "jambase" ? 8 : 2) + (geocode ? 1 : 0);
  return force ? base * 2 : base;
}

export function limiterMode(env) {
  const m = String(env?.ENCORE_RATE_LIMIT_MODE ?? "").trim().toLowerCase();
  return m === "off" || m === "shadow" ? m : "enforce";
}
export const apiDegraded = (env) =>
  String(env?.ENCORE_API_DEGRADED ?? "").trim() === "1";

// ------------------------------------------------------------------
// Token buckets. One Map, key = rl:v1:{epoch}:{class}:{hmac128} for
// caller buckets (spec §3) or a fixed internal key for the global
// bucket. Records hold only {tokens, updatedAt}; expired/full buckets
// are pruned on access and the map is hard-capped (oldest evicted) so
// key minting cannot grow memory without bound.
const buckets = new Map();
const MAX_BUCKETS = 5_000;
const stats = { shadowDenied: 0, denied: 0, storeErrors: 0 };
export const _rateLimitStatsForTest = () => ({ ...stats });
export const _bucketKeysForTest = () => [...buckets.keys()];

function pruneBuckets(nowMs) {
  for (const [key, b] of buckets) {
    // A bucket idle for 2h is indistinguishable from a fresh one.
    if (nowMs - b.updatedAt > 2 * 3_600_000) buckets.delete(key);
  }
  while (buckets.size > MAX_BUCKETS)
    buckets.delete(buckets.keys().next().value);
}

// Charge `cost` tokens. Returns {allowed, retryAfterSec} where
// retryAfterSec is seconds until enough tokens refill (>=1, jittered
// +-20% per spec §4 so clients do not resynchronize; deterministic
// when jitterSeed is supplied, for tests).
export function chargeBucket(key, { capacity, refillPerMin }, cost, nowMs, mode = "enforce") {
  try {
    pruneBuckets(nowMs);
    let b = buckets.get(key);
    if (!b) {
      b = { tokens: capacity, updatedAt: nowMs };
      buckets.set(key, b);
    }
    const refill = ((nowMs - b.updatedAt) / 60_000) * refillPerMin;
    b.tokens = Math.min(capacity, b.tokens + Math.max(0, refill));
    b.updatedAt = nowMs;
    if (mode === "off") return { allowed: true, retryAfterSec: null };
    if (b.tokens >= cost) {
      // Shadow deducts too, so would-be denials are counted against a
      // realistically draining bucket; it just never refuses.
      b.tokens = Math.min(capacity, b.tokens - cost);
      return { allowed: true, retryAfterSec: null };
    }
    const waitSec = ((cost - b.tokens) / refillPerMin) * 60;
    const jitter = 0.8 + Math.random() * 0.4;
    const retryAfterSec = Math.max(1, Math.ceil(waitSec * jitter));
    if (mode === "shadow") {
      stats.shadowDenied++;
      return { allowed: true, retryAfterSec, shadow: true };
    }
    stats.denied++;
    return { allowed: false, retryAfterSec };
  } catch {
    // I6: a limiter fault must not 500 or block servable traffic; the
    // per-key gate and negative cache still bound fan-out.
    stats.storeErrors++;
    return { allowed: true, retryAfterSec: null };
  }
}

export const chargeGlobalFanout = (nowMs, mode) =>
  chargeBucket("global:fanout", LIMITS.globalFanout, 1, nowMs, mode);

// ------------------------------------------------------------------
// Caller identity (Tier B). Returns the bucket-key prefix for a route
// class, or null when no trusted platform header is present.
let ephemeralSecret = null;
async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function resolveSecret(env) {
  const secret = String(env?.ENCORE_RATE_LIMIT_SECRET ?? "");
  if (secret) return secret;
  if (!ephemeralSecret)
    ephemeralSecret = [...crypto.getRandomValues(new Uint8Array(32))]
      .map((x) => x.toString(16).padStart(2, "0")).join("");
  return ephemeralSecret;
}

// Shared keyed-hash primitive for abuse gates (this module's caller
// buckets and lib/force-refresh.js's floor): HMAC-SHA256 under the
// same secret handling as above, truncated to 128 bits. Callers
// domain-separate their message (e.g. "fr:v1:...") so hashes from
// different gates are unlinkable even for the same client. Throws on
// crypto failure; each caller applies its own fail posture.
export async function keyedHash128(message, env) {
  return (await hmacHex(resolveSecret(env), message)).slice(0, 32);
}

// IPv6 -> /64 prefix (host bits rotate freely; full-address keying is
// no limit at all). Returns null for anything unparseable. IPv4 is
// returned whole. Zone ids and IPv4-mapped forms are normalized away.
export function ipPrefix(raw) {
  const ip = String(raw ?? "").trim().split("%")[0];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    return ip.split(".").every((o) => Number(o) <= 255) ? ip : null;
  }
  if (!ip.includes(":")) return null;
  let addr = ip.toLowerCase();
  const mapped = addr.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) {
    // ::ffff:a.b.c.d and friends: bucket by the embedded IPv4.
    return ipPrefix(mapped[1]);
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;
  const groups = [
    ...head,
    ...Array(8 - head.length - tail.length).fill("0"),
    ...tail,
  ];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export function trustedClientIp(request) {
  const h = request?.headers;
  const get = (name) => {
    try { return h?.get?.(name) ?? null; } catch { return null; }
  };
  // Platform gate: Vercel stamps x-vercel-id on every function
  // invocation and populates x-vercel-forwarded-for itself (first
  // hop is the client). When either marker is present we are on
  // Vercel, where cf-connecting-ip and x-forwarded-for are whatever
  // the client sent — ignore both, however plausible they look.
  const vercel = get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  if (vercel || get("x-vercel-id")) return vercel || null;
  // Off Vercel (Cloudflare Pages): cf-connecting-ip is set by
  // Cloudflare and client copies are stripped at the edge.
  const cf = get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  return null;
}

// Bucket key for (caller, routeClass), or null when unidentifiable.
// Hourly epoch: prior-epoch buckets are unreachable and pruned. The
// MAC message is domain-separated ("rl:v1:...") and binds epoch +
// routeClass, matching force-refresh's fr:v1 pattern: the same
// caller in another hour or class gets an unrelated MAC suffix, so
// stored bucket keys cannot be linked across either boundary.
export async function callerBucketKey(request, routeClass, env, nowMs) {
  try {
    const prefix = ipPrefix(trustedClientIp(request));
    if (!prefix) return null;
    const epoch = Math.floor(nowMs / 3_600_000);
    const mac = await keyedHash128(
      `rl:v1:${epoch}:${routeClass}:${prefix}`, env); // 128 bits
    return `rl:v1:${epoch}:${routeClass}:${mac}`;
  } catch {
    stats.storeErrors++;
    return null; // fail open to per-key + global caps (I6)
  }
}

// ------------------------------------------------------------------
// Shared (Redis) token bucket: one atomic Lua script, so concurrent
// isolates cannot overspend. Hash fields {t: tokens, u: updatedMs};
// 2h expiry matches the in-isolate prune. Negative cost refunds
// (clamped at capacity). Returns {allowed, retryAfterSec} or throws
// on store fault — callers fall back to the in-isolate bucket.
const BUCKET_LUA = `
local cap = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local now = tonumber(ARGV[4])
local vals = redis.call('HMGET', KEYS[1], 't', 'u')
local tokens = tonumber(vals[1]) or cap
local updated = tonumber(vals[2]) or now
tokens = math.min(cap, tokens + math.max(0, now - updated) / 60000 * refill)
local allowed = 0
local retry = 0
if tokens >= cost then
  tokens = math.min(cap, tokens - cost)
  allowed = 1
else
  retry = math.max(1, math.ceil((cost - tokens) / refill * 60))
end
redis.call('HSET', KEYS[1], 't', tokens, 'u', now)
redis.call('PEXPIRE', KEYS[1], 7200000)
return {allowed, retry}`;

async function chargeSharedBucket(store, key, limit, cost, nowMs, mode, fetchImpl) {
  const res = await redisCmd(store, [
    "EVAL", BUCKET_LUA, "1", `encore:rl:v1:${key}`,
    String(limit.capacity), String(limit.refillPerMin),
    String(cost), String(nowMs),
  ], fetchImpl);
  const allowed = Number(res?.[0]) === 1;
  const retryAfterSec = allowed ? null
    : Math.max(1, Math.ceil((Number(res?.[1]) || 1) * (0.8 + Math.random() * 0.4)));
  if (!allowed && mode === "shadow") {
    stats.shadowDenied++;
    return { allowed: true, retryAfterSec, shadow: true };
  }
  if (!allowed) stats.denied++;
  return { allowed, retryAfterSec };
}

// Charge a named bucket shared-first (Redis when configured),
// in-isolate on store fault (I6: never 500, never unbounded — the
// isolate bucket + per-key gate still bound fan-out).
async function chargeNamedBucket(key, limit, cost, env, nowMs, mode, fetchImpl) {
  const store = storeFromEnv(env);
  if (store) {
    try {
      return await chargeSharedBucket(store, key, limit, cost, nowMs, mode, fetchImpl);
    } catch {
      stats.storeErrors++;
    }
  }
  return chargeBucket(key, limit, cost, nowMs, mode);
}

// Charge a caller budget; unidentifiable callers are not charged
// (local dev / no trusted header — global caps still apply).
export async function chargeCaller(request, routeClass, cost, env, nowMs, fetchImpl) {
  const mode = limiterMode(env);
  if (mode === "off") return { allowed: true, retryAfterSec: null };
  const key = await callerBucketKey(request, routeClass, env, nowMs);
  if (!key) return { allowed: true, retryAfterSec: null };
  return chargeNamedBucket(key, LIMITS[routeClass], cost, env, nowMs, mode, fetchImpl);
}

// Refund a chargeCaller charge (a later gate denied the fan-out).
export const refundCaller = (request, routeClass, cost, env, nowMs, fetchImpl) =>
  chargeCaller(request, routeClass, -cost, env, nowMs, fetchImpl);

// Global cold fan-out budget: shared bucket when the store is
// configured, so the ceiling is global, not per-isolate.
export async function chargeGlobalFanoutShared(nowMs, env, fetchImpl) {
  const mode = limiterMode(env);
  if (mode === "off") return { allowed: true, retryAfterSec: null };
  return chargeNamedBucket(
    "global:fanout", LIMITS.globalFanout, 1, env, nowMs, mode, fetchImpl);
}
export async function refundGlobalFanout(nowMs, env, fetchImpl) {
  if (limiterMode(env) === "off") return { allowed: true, retryAfterSec: null };
  return chargeNamedBucket(
    "global:fanout", LIMITS.globalFanout, -1, env, nowMs, "enforce", fetchImpl);
}

// Fixed-window counter in the shared store (subscribe/unsubscribe
// abuse gates): INCR + EXPIRE on first hit. bucketId must already
// be a hash — never a raw IP/email/token. Throws on store fault;
// the caller chooses fail-open vs fail-closed.
export async function chargeWindowCounter(store, bucketId, { limit, windowSec }, fetchImpl) {
  const key = `encore:rl:win:${bucketId}`;
  const count = Number(await redisCmd(store, ["INCR", key], fetchImpl));
  if (count === 1)
    await redisCmd(store, ["EXPIRE", key, String(windowSec)], fetchImpl);
  if (count <= limit) return { allowed: true, retryAfterSec: null, count };
  let ttl = windowSec;
  try {
    const t = Number(await redisCmd(store, ["TTL", key], fetchImpl));
    if (t > 0) ttl = t;
  } catch { /* window length is a safe upper bound */ }
  return { allowed: false, retryAfterSec: Math.max(1, ttl), count };
}

// Hashed caller identity for window counters (same HMAC handling
// as buckets; domain-separated scope, hourly epoch). Null when no
// trusted platform IP — caller decides the shared-bucket fallback.
export async function callerWindowId(request, scope, env, nowMs) {
  try {
    const prefix = ipPrefix(trustedClientIp(request));
    if (!prefix) return null;
    // Daily epoch (not hourly): the counter window is up to 1h, and
    // an hourly key rotation would let a boundary-straddling burst
    // spend the limit twice in minutes.
    const epoch = Math.floor(nowMs / 86_400_000);
    return await keyedHash128(`rlwin:v1:${epoch}:${scope}:${prefix}`, env);
  } catch {
    stats.storeErrors++;
    return null;
  }
}

// ------------------------------------------------------------------
// Per-canonical-key attempt record + singleflight (layer 3).
// Record: {lastAttemptAt, nextRetryAt, freshUntil, consecutiveBad,
// consecutiveEmpty, lastOutcome, body}. Payload lives here only as
// the origin-side fallback for CDN key fragmentation (spec §2.2.3):
// minted edge entries collapse to one fan-out per window. Bounded:
// 500 keys, oldest evicted; records idle >2h pruned.
//
// Stored map keys are NOT the plaintext canonical key (which can
// carry city/state/dates/q and 2dp lat/lng — the only place those
// coords would otherwise sit in isolate memory past the request,
// since the record body's query echo excludes lat/lng). Both maps
// are keyed by attemptMapKey(): a 128-bit keyed digest (two
// domain-separated SipHash-2-4 lanes) under a random per-isolate
// secret that is never stored elsewhere, logged or returned. The
// derivation is synchronous on purpose: gateDecision ->
// singleflight stays an atomic check-and-set with no await between
// (an async HMAC would force every caller to pre-derive), and the
// public signatures still take the canonical key, so route/test
// semantics are unchanged. SipHash is built for exactly this
// hash-table setting; without the secret the digest is not
// enumerable from candidate coords/queries, and at 128 bits an
// accidental collision among <=500 entries (which would merge two
// queries' records/singleflight) is negligible. Honest limit: a
// full heap dump that also captures the secret could re-derive
// candidate keys — this removes plaintext at rest and accidental
// key exposure, it does not survive total isolate compromise. The
// record body still carries its public query echo (city/state/
// dates/q, never coords), as the served payload must.
const attempts = new Map();
const inflight = new Map(); // digest -> Promise<outcome descriptor>
const MAX_ATTEMPTS = 500;

let attemptSecret = null; // Uint8Array(32), per-isolate, see above
const attemptEncoder = new TextEncoder();
const MASK64 = (1n << 64n) - 1n;
const rotl64 = (x, b) => ((x << b) | (x >> (64n - b))) & MASK64;
function sipHash24(k0, k1, bytes) {
  let v0 = k0 ^ 0x736f6d6570736575n;
  let v1 = k1 ^ 0x646f72616e646f6dn;
  let v2 = k0 ^ 0x6c7967656e657261n;
  let v3 = k1 ^ 0x7465646279746573n;
  const round = () => {
    v0 = (v0 + v1) & MASK64; v1 = rotl64(v1, 13n); v1 ^= v0;
    v0 = rotl64(v0, 32n);
    v2 = (v2 + v3) & MASK64; v3 = rotl64(v3, 16n); v3 ^= v2;
    v0 = (v0 + v3) & MASK64; v3 = rotl64(v3, 21n); v3 ^= v0;
    v2 = (v2 + v1) & MASK64; v1 = rotl64(v1, 17n); v1 ^= v2;
    v2 = rotl64(v2, 32n);
  };
  const word = (off) => {
    let w = 0n;
    for (let i = 7; i >= 0; i--) w = (w << 8n) | BigInt(bytes[off + i]);
    return w;
  };
  let off = 0;
  for (; off + 8 <= bytes.length; off += 8) {
    const m = word(off);
    v3 ^= m; round(); round(); v0 ^= m;
  }
  let last = BigInt(bytes.length) << 56n;
  for (let i = bytes.length - 1; i >= off; i--)
    last |= BigInt(bytes[i]) << BigInt(8 * (i - off));
  v3 ^= last; round(); round(); v0 ^= last;
  v2 ^= 0xffn; round(); round(); round(); round();
  return (v0 ^ v1 ^ v2 ^ v3) & MASK64;
}

function attemptMapKey(key) {
  if (!attemptSecret) {
    try {
      attemptSecret = crypto.getRandomValues(new Uint8Array(32));
    } catch {
      // Same fallback posture as jitterSeed: a weak secret still
      // beats plaintext at rest; never fail the gate over this.
      attemptSecret = Uint8Array.from({ length: 32 },
        () => Math.floor(Math.random() * 256));
    }
  }
  const lane = (half, tag) => {
    const k = attemptSecret.subarray(half * 16, half * 16 + 16);
    const u64 = (o) => {
      let w = 0n;
      for (let i = 7; i >= 0; i--) w = (w << 8n) | BigInt(k[o + i]);
      return w;
    };
    return sipHash24(u64(0), u64(8),
      attemptEncoder.encode(`attempt:v1:${tag}\0${key}`))
      .toString(16).padStart(16, "0");
  };
  return `attempt:v1:${lane(0, "a")}${lane(1, "b")}`;
}

export const FORCE_COOLDOWN_MS = 5 * 60_000; // spec §5, per key, global

function pruneAttempts(nowMs) {
  for (const [key, r] of attempts)
    if (nowMs - r.lastAttemptAt > 2 * 3_600_000 && !inflight.has(key))
      attempts.delete(key);
  while (attempts.size > MAX_ATTEMPTS) {
    const oldest = attempts.keys().next().value;
    if (inflight.has(oldest)) break;
    attempts.delete(oldest);
  }
}

export const attemptRecord = (key) =>
  attempts.get(attemptMapKey(key)) ?? null;

// Deterministic +-20% jitter on hash(key)+count (spec §5), so retry
// times spread without a random source tests cannot pin. The FNV is
// seeded with a random per-isolate secret: the canonical key can
// carry 2dp coords / city / q, and the jitter is observable via
// Retry-After, so an unsalted hash would let anyone enumerate
// candidate coords/queries and match the observed factor
// (zz-hash-sinks-audit.md). Seeded, it stays deterministic within
// the isolate (same key+count, same spread) but is not enumerable
// from outside; the seed is never stored, logged or returned.
let jitterSeed = null;
function jitterFactor(key, count) {
  if (!jitterSeed) {
    try {
      jitterSeed = [...crypto.getRandomValues(new Uint8Array(16))]
        .map((x) => x.toString(16).padStart(2, "0")).join("");
    } catch {
      jitterSeed = String(Math.random());
    }
  }
  let h = 0x811c9dc5;
  const s = `${jitterSeed}:${key}#${count}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 0.8 + ((h % 1000) / 1000) * 0.4;
}

// Backoff/freshness schedule by outcome (spec §5-6). Returns
// {freshMs, backoffMs}: freshMs is how long the payload serves as
// current; backoffMs is how long fan-out (incl. force) is refused.
// Clean: TTL governs freshness, no backoff (force may shorten after
// the 5m cooldown). Genuine empty: fresh 300s, 15m from the 2nd
// consecutive empty, no backoff. Degraded: 5m escalating x2, cap 60m.
// Down/timeout (all-failed for this source): 10m escalating x2, cap
// 60m — empty-because-down is the slowest retry, never the fastest.
export function outcomeSchedule(body, record, key) {
  const bad = (record?.consecutiveBad ?? 0);
  const empty = (record?.consecutiveEmpty ?? 0);
  if (body.status === "ok" && !body.degraded)
    return { outcome: "clean", freshMs: 900_000, backoffMs: 0, bad: 0, empty: 0 };
  if (body.status === "empty" && !body.degraded) {
    const n = empty + 1;
    return { outcome: "empty", freshMs: n >= 2 ? 900_000 : 300_000, backoffMs: 0, bad: 0, empty: n };
  }
  if (body.status === "down" || body.status === "timeout") {
    const n = bad + 1;
    const base = Math.min(3_600_000, 600_000 * 2 ** (n - 1));
    return { outcome: "down", freshMs: 60_000, backoffMs: base * jitterFactor(key, n), bad: n, empty: 0 };
  }
  // ok/empty but degraded: partial failure.
  const n = bad + 1;
  const base = Math.min(3_600_000, 300_000 * 2 ** (n - 1));
  return { outcome: "degraded", freshMs: 300_000, backoffMs: base * jitterFactor(key, n), bad: n, empty: 0 };
}

export function recordAttempt(key, body, attemptStartedAt) {
  const mapKey = attemptMapKey(key);
  const prev = attempts.get(mapKey);
  // Jitter keeps the canonical key: it is already seeded per-isolate
  // (below), so backoff values are bit-identical to before.
  const sched = outcomeSchedule(body, prev, key);
  const record = {
    lastAttemptAt: attemptStartedAt,
    freshUntil: attemptStartedAt + sched.freshMs,
    nextRetryAt: attemptStartedAt + sched.backoffMs,
    consecutiveBad: sched.bad,
    consecutiveEmpty: sched.empty,
    lastOutcome: sched.outcome,
    body,
  };
  attempts.delete(mapKey); // re-insert: Map order = recency for eviction
  attempts.set(mapKey, record);
  pruneAttempts(attemptStartedAt);
  return record;
}

// Decide what a request for `key` may do at `nowMs`:
//  {action:"serve", record, stale, retryAfterSec} — payload in hand
//    (fresh, or stale inside backoff / force cooldown).
//  {action:"fanout"} — caller should claim the singleflight lease.
//  {action:"refuse-force", retryAfterSec, record} — force inside the
//    5m per-key cooldown or a backoff window (I3: force never
//    shortens backoff, never resets consecutiveBad).
export function gateDecision(key, { force = false } = {}, nowMs) {
  const record = attempts.get(attemptMapKey(key)) ?? null;
  if (!record) return { action: "fanout", record: null };
  const backoffLeft = record.nextRetryAt - nowMs;
  if (force) {
    const cooldownLeft = record.lastAttemptAt + FORCE_COOLDOWN_MS - nowMs;
    const wait = Math.max(cooldownLeft, backoffLeft);
    if (wait > 0)
      return {
        action: "refuse-force", record,
        retryAfterSec: Math.max(1, Math.ceil(wait / 1000)),
      };
    return { action: "fanout", record };
  }
  if (nowMs < record.freshUntil)
    return {
      action: "serve", record, stale: false,
      // A fresh down/degraded payload is still inside its backoff:
      // surface the countdown so clients do not spin against it.
      retryAfterSec: backoffLeft > 0
        ? Math.max(1, Math.ceil(backoffLeft / 1000)) : null,
    };
  if (backoffLeft > 0)
    return {
      action: "serve", record, stale: true,
      retryAfterSec: Math.max(1, Math.ceil(backoffLeft / 1000)),
    };
  return { action: "fanout", record };
}

// Singleflight claim: synchronous check-and-set (no await between),
// so concurrent requests in this isolate share one fan-out. The
// leader runs `run()`; followers await the same outcome descriptor.
// A leader that dies mid-flight rejects the shared promise and the
// lease is released — no wedge (adapter timeouts bound the wait).
export function singleflight(key, run) {
  const mapKey = attemptMapKey(key);
  const existing = inflight.get(mapKey);
  if (existing) return { leader: false, outcome: existing };
  const outcome = (async () => {
    try { return await run(); }
    finally { inflight.delete(mapKey); }
  })();
  inflight.set(mapKey, outcome);
  return { leader: true, outcome };
}

export const _resetRateLimitForTest = () => {
  buckets.clear();
  attempts.clear();
  inflight.clear();
  ephemeralSecret = null;
  attemptSecret = null; // maps are empty: rotating orphans nothing
  stats.shadowDenied = 0;
  stats.denied = 0;
  stats.storeErrors = 0;
};
export const _attemptCountForTest = () => attempts.size;
// Digest keys only (never plaintext): lets tests assert no canonical
// field is stored, mirroring _bucketKeysForTest/_forceGateKeysForTest.
export const _attemptKeysForTest = () => [...attempts.keys()];
export const _inflightKeysForTest = () => [...inflight.keys()];
