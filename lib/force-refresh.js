// Server-side force-refresh floor (zz-force-refresh-hosted-1645.md §5.2).
//
// Contract: GET /api/source/<name>?...&force=1 is the ONLY force signal.
// The handler consumes it (never forwards it upstream), answers
// no-store (so a CDN can never store the force variant and serve it
// back as a silent no-refresh), and gates it here: one applied force
// per (client, source, normalized query) per FORCE_FLOOR_MS — the
// artifact's 60s per-key precedent. A suppressed force gets
// 429 + Retry-After; the shim falls back to the normal (cacheable)
// lane and discloses the suppression instead of spinning into
// identical data under a newer "Updated" time.
//
// Scope honesty: this map is isolate-lifetime memory, like the
// adapters' circuit breaker. On Cloudflare/Vercel a cold isolate (or a
// different PoP) re-allows one force, so this bounds the common
// hammering case, it is not a hard global rate limit — that still
// needs an edge rate-limit rule in front of /api/source/*. Normal
// (non-force) traffic is deliberately NOT gated here: it is the
// CDN-cacheable path shared by every visitor to a city.
//
// Privacy: aligned with lib/rate-limit.js (zz-analytics-audit.md §2).
// The client address and the normalized query are each HMAC-SHA256
// hashed (128-bit truncation, hourly epoch in the MAC message, same
// ENCORE_RATE_LIMIT_SECRET / per-isolate ephemeral secret handling via
// keyedHash128) before anything touches the map; neither is ever
// logged or returned. The map holds only
// "fr:v1:{epoch}:{clientMac}:{queryMac}" -> timestamp, pruned on
// access — no raw IP, city, coords, or query text is stored, and the
// domain-separated MACs are unlinkable to the rate-limit bucket key
// for the same client and across hourly epochs.
import { keyedHash128 } from "./rate-limit.js";

export const FORCE_FLOOR_MS = 60_000;
const MAX_ENTRIES = 5_000;
const EPOCH_MS = 3_600_000; // hourly, matching lib/rate-limit.js
const epochOf = (nowMs) => Math.floor(nowMs / EPOCH_MS);

// Keyed client hash for one hourly epoch: stable within the epoch,
// rotates with it. Empty/absent collapses to the shared "unknown"
// bucket exactly as before (fail-closed). Returns null on crypto
// failure; callers substitute the shared bucket rather than skipping
// the floor.
export async function hashClient(value, env, nowMs = Date.now()) {
  const s = String(value ?? "").trim() || "unknown";
  try {
    return await keyedHash128(`fr:v1:client:${epochOf(nowMs)}:${s}`, env);
  } catch {
    return null;
  }
}

// Client address for the floor bucket. cf-connecting-ip is set by
// Cloudflare; x-forwarded-for's first hop is what Vercel presents.
// Off-platform both are spoofable, which only weakens a quota floor
// (never an auth decision). Absent all: one shared "unknown" bucket,
// fail-closed rather than ungated.
export function clientAddress(request) {
  const h = request?.headers;
  const get = (name) => {
    try { return h?.get?.(name) ?? null; } catch { return null; }
  };
  const cf = get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const xff = get("x-forwarded-for")?.split(",")[0]?.trim();
  if (xff) return xff;
  return get("x-real-ip")?.trim() || "unknown";
}

// Normalized floor key: whitelisted query fields only, fixed order,
// case/space-normalized so trivial variants share one bucket (junk
// params the handler ignores cannot mint fresh buckets). `force`
// itself is never part of the key. Both halves are epoch-scoped
// keyed hashes, so the stored key carries no raw client address,
// city, coords, or query text. Crypto failure on either half falls
// back to the shared "unknown" component (fail-closed: forces share
// one floor instead of going ungated).
async function forceKeyAtEpoch({ name, params, client, env }, epoch) {
  const norm = (v) => String(v ?? "").trim().toLowerCase();
  const query = JSON.stringify([
    norm(name),
    norm(params.city),
    norm(params.state),
    norm(params.start),
    norm(params.end),
    norm(params.q),
    norm(params.lat),
    norm(params.lng),
  ]);
  const clientMac = await hashClient(client, env, epoch * EPOCH_MS);
  let queryMac = null;
  try {
    queryMac = await keyedHash128(`fr:v1:query:${epoch}:${query}`, env);
  } catch {
    queryMac = null;
  }
  return `fr:v1:${epoch}:${clientMac ?? "unknown"}:${queryMac ?? "unknown"}`;
}

export async function forceKeyFor(
  { name, params = {}, client = "unknown", env, nowMs = Date.now() } = {},
) {
  return forceKeyAtEpoch({ name, params, client, env }, epochOf(nowMs));
}

// Current + previous epoch keys. Hourly hash rotation must not
// shorten the 60s floor at an epoch boundary (a force stamped at
// 11:59:50 still suppresses at 12:00:10), so checkForce consults
// both and stamps only the current one.
export async function forceKeysFor(
  { name, params = {}, client = "unknown", env, nowMs = Date.now() } = {},
) {
  const epoch = epochOf(nowMs);
  return Promise.all([
    forceKeyAtEpoch({ name, params, client, env }, epoch),
    forceKeyAtEpoch({ name, params, client, env }, epoch - 1),
  ]);
}

const attempts = new Map(); // key -> last applied-force epoch ms

function prune(nowMs) {
  for (const [key, at] of attempts) {
    if (nowMs - at >= FORCE_FLOOR_MS) attempts.delete(key);
  }
  // Hard cap against key-minting memory growth: drop oldest first.
  while (attempts.size > MAX_ENTRIES) {
    attempts.delete(attempts.keys().next().value);
  }
}

// Record-and-check in one step: an allowed force is stamped BEFORE
// the upstream work starts, so concurrent presses see the floor.
// Accepts one key or [currentEpochKey, previousEpochKey] (see
// forceKeysFor): the floor is measured from the latest stamp under
// either, and an allowed force stamps the current-epoch key only.
// Returns { allowed, retryAfterSec } (retryAfterSec null when allowed,
// else ceil seconds until the floor lifts, >= 1).
export function checkForce(keyOrKeys, nowMs = Date.now()) {
  const keys = (Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys])
    .filter((k) => typeof k === "string" && k);
  if (!keys.length) keys.push("fr:v1:unknown"); // fail-closed, never ungated
  prune(nowMs);
  let last = null;
  for (const key of keys) {
    const at = attempts.get(key);
    if (at != null && (last == null || at > last)) last = at;
  }
  if (last != null && nowMs - last < FORCE_FLOOR_MS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((FORCE_FLOOR_MS - (nowMs - last)) / 1000)),
    };
  }
  attempts.set(keys[0], nowMs);
  prune(nowMs);
  return { allowed: true, retryAfterSec: null };
}

export const _resetForceGateForTest = () => attempts.clear();
export const _forceGateSizeForTest = () => attempts.size;
export const _forceGateKeysForTest = () => [...attempts.keys()];
