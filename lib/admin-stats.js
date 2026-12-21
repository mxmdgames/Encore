// Secure admin stats endpoint (aggregate counters only).
//
// Rides GET /api/saved?updates=admin-stats (12-function Hobby cap:
// no new api/ file). Server-side caller only: no CORS headers are
// added (lib/http.js json() defaults stay same-origin), responses
// are Cache-Control: no-store with Vary: Authorization.
//
// Auth: Authorization: Bearer <admin token from env>, a secret
// separate from the cron secret. The configured token is trimmed
// and must be at least 32 chars; unset, too short, missing, and
// wrong all return the same uniform 401 unauthorized (no oracle
// for whether/how the endpoint is configured). Comparison hashes
// both sides with SHA-256 and compares the fixed-length digests
// in constant time, so neither length nor prefix leaks via timing.
//
// Data: aggregate daily hashes only (encore:stats:YYYY-MM-DD and
// encore:usage:YYYY-MM-DD via lib/usage-meter.js readers). The
// response is built from an explicit field allowlist: stray hash
// fields never pass through, click fields count only when seller
// and surface are in the lib/out-click.js enums, and every value
// is numerically coerced. No personal info, emails, or IPs appear
// in the response; nothing here logs.
//
// Abuse posture: a pre-auth per-caller window-counter gate
// (120/hour, hashed caller id via lib/rate-limit.js, same shape
// as the subscribe gate in functions/api/saved.js) so token
// guessing burns budget. Fail-closed on store error: if the
// counter store cannot answer, stats are not served either (the
// same store holds the counters). No global cap beyond the
// per-caller bucket; callers with no trusted platform IP collapse
// to one shared "unknown" bucket, mirroring saved.js.

import { json } from "./http.js";
import { OUT_SELLERS, OUT_SURFACES } from "./out-click.js";
import { callerWindowId, chargeWindowCounter } from "./rate-limit.js";
import { storeFromEnv } from "./shared-store.js";
import {
  readStatsDay, readUsageDay, scDailyCap, usageDay,
} from "./usage-meter.js";

export const ADMIN_TOKEN_MIN_LENGTH = 32;
export const ADMIN_STATS_RATE_LIMIT = { limit: 120, windowSec: 3600 };
export const ADMIN_STATS_DAYS_DEFAULT = 7;
export const ADMIN_STATS_DAYS_MAX = 14;

const STAT_FIELDS = [
  "browses", "detail_views", "saves", "unsaves",
  "signups_submitted", "signups_confirmed",
  "email_sent", "email_failed",
  "email_confirm_sent", "email_confirm_not_due",
  "email_confirm_failed", "email_confirm_no_pending",
  "email_confirm_unconfigured", "email_confirm_threw",
  "email_failed_fetch", "email_failed_400", "email_failed_401",
  "email_failed_403", "email_failed_422", "email_failed_429",
  "email_failed_500",
];
const USAGE_FIELDS = [
  "sc_streams", "sc_resolutions", "sc_errors",
  "breaker_trips_cap", "breaker_trips_errors", "breaker_fallbacks",
  "bandcamp_fulls", "itunes_previews",
  "city_cache_hits", "city_cache_misses",
];
// Click fields are stored as clicks_<seller>_<surface>[_bot] with
// the seller slug's hyphen folded to an underscore (vivid_seats).
// Parse against the known enums, longest seller first, never by
// naive underscore splitting.
const STORED_SELLERS = Object.keys(OUT_SELLERS)
  .map((slug) => slug.replaceAll("-", "_"))
  .sort((a, b) => b.length - a.length);
const SURFACES = new Set(OUT_SURFACES);

// Aggregate counters only ever increment; anything non-finite or
// negative in the hash is corruption, coerced to 0 rather than
// propagated into derived percentages.
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const round1 = (n) => Math.round(n * 10) / 10;

/** days query param: optional, default 7, clamped to 1..14. */
export function clampAdminStatsDays(raw) {
  if (raw === null || raw === undefined || raw === "")
    return ADMIN_STATS_DAYS_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return ADMIN_STATS_DAYS_DEFAULT;
  return Math.min(ADMIN_STATS_DAYS_MAX, Math.max(1, Math.floor(n)));
}

async function sha256Digest(text) {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/**
 * Admin auth. -> { ok: true } | { ok: false, reason: "unauthorized" }
 * Uniform failure for unset / too-short configured token and for
 * missing / malformed / wrong bearer token alike. Both sides are
 * always hashed and the digests compared in constant time, even
 * when the endpoint is unconfigured, so the failure path does the
 * same work either way.
 */
export async function adminAuthorized(request, env) {
  const configured = String(env?.ENCORE_ADMIN_TOKEN ?? "").trim();
  const header = request?.headers?.get?.("authorization") ?? "";
  const presented = header.startsWith("Bearer ")
    ? header.slice("Bearer ".length).trim()
    : "";
  const [a, b] = await Promise.all([
    sha256Digest(presented), sha256Digest(configured),
  ]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  const ok = configured.length >= ADMIN_TOKEN_MIN_LENGTH && diff === 0;
  return ok ? { ok: true } : { ok: false, reason: "unauthorized" };
}

// Parse one clicks_* field name against the seller/surface enums.
// -> { seller, surface, bot } | null (not allowlisted: ignored
// entirely, including from totals, so breakdowns always sum to
// clicks_total).
function parseClickField(field) {
  if (!field.startsWith("clicks_")) return null;
  let rest = field.slice("clicks_".length);
  const bot = rest.endsWith("_bot");
  if (bot) rest = rest.slice(0, -"_bot".length);
  for (const seller of STORED_SELLERS) {
    if (!rest.startsWith(`${seller}_`)) continue;
    const surface = rest.slice(seller.length + 1);
    return SURFACES.has(surface) ? { seller, surface, bot } : null;
  }
  return null;
}

function buildStats(raw) {
  const stats = {};
  for (const field of STAT_FIELDS) stats[field] = num(raw?.[field]);
  stats.clicks_total = 0;
  stats.clicks_bot_total = 0;
  stats.clicks_by_seller = {};
  stats.clicks_by_surface = {};
  for (const [field, value] of Object.entries(raw ?? {})) {
    const parsed = parseClickField(field);
    if (!parsed) continue;
    const n = num(value);
    if (parsed.bot) {
      stats.clicks_bot_total += n;
      continue;
    }
    stats.clicks_total += n;
    stats.clicks_by_seller[parsed.seller] =
      (stats.clicks_by_seller[parsed.seller] ?? 0) + n;
    stats.clicks_by_surface[parsed.surface] =
      (stats.clicks_by_surface[parsed.surface] ?? 0) + n;
  }
  return stats;
}

function buildUsage(raw) {
  const usage = {};
  for (const field of USAGE_FIELDS) usage[field] = num(raw?.[field]);
  return usage;
}

// CTR is detail-surface clicks over detail views only: clicks
// from other surfaces (price pill, schedule, email) did not come
// from a detail view, so folding them in would inflate the rate.
// sc_cap_pct is SoundCloud streams against the daily cap; for a
// multi-day total the denominator is cap * days (average daily
// cap utilization), passed in as capDenominator.
function buildDerived(stats, usage, capDenominator) {
  const detailClicks = stats.clicks_by_surface.detail ?? 0;
  return {
    ctr_detail_to_click_pct: stats.detail_views > 0
      ? round1((detailClicks / stats.detail_views) * 100)
      : null,
    sc_cap_pct: capDenominator > 0
      ? round1((usage.sc_streams / capDenominator) * 100)
      : 0,
  };
}

/** One day object from raw stats/usage hashes. Pure. */
export function buildAdminStatsDay(day, statsRaw, usageRaw, cap) {
  const stats = buildStats(statsRaw);
  const usage = buildUsage(usageRaw);
  return { day, stats, usage, derived: buildDerived(stats, usage, cap) };
}

/** Totals over day objects: same shape minus `day`. Pure. */
export function totalAdminStatsDays(days, cap) {
  const stats = {};
  for (const field of [...STAT_FIELDS, "clicks_total", "clicks_bot_total"])
    stats[field] = days.reduce((sum, d) => sum + d.stats[field], 0);
  stats.clicks_by_seller = {};
  stats.clicks_by_surface = {};
  for (const d of days) {
    for (const [k, v] of Object.entries(d.stats.clicks_by_seller))
      stats.clicks_by_seller[k] = (stats.clicks_by_seller[k] ?? 0) + v;
    for (const [k, v] of Object.entries(d.stats.clicks_by_surface))
      stats.clicks_by_surface[k] = (stats.clicks_by_surface[k] ?? 0) + v;
  }
  const usage = {};
  for (const field of USAGE_FIELDS)
    usage[field] = days.reduce((sum, d) => sum + d.usage[field], 0);
  return {
    stats,
    usage,
    derived: buildDerived(stats, usage, cap * days.length),
  };
}

const adminJson = (body, { status = 200, headers } = {}) =>
  json(body, {
    status,
    cache: "no-store",
    headers: { Vary: "Authorization", ...(headers ?? {}) },
  });

const adminError = (status, code, message, headers) =>
  adminJson({ error: { code, message } }, { status, headers });

/**
 * GET /api/saved?updates=admin-stats[&days=N] handler.
 * Order: pre-auth rate gate (fail-closed on store error), then
 * auth, then days parsing, then counter reads.
 */
export async function handleAdminStats({
  request, env = {}, fetchImpl, nowMs = Date.now(),
} = {}) {
  const store = storeFromEnv(env);
  if (store) {
    let gate;
    try {
      const id = await callerWindowId(request, "admin-stats", env, nowMs)
        ?? "unknown";
      gate = await chargeWindowCounter(
        store, `admin-stats:ip:${id}`, ADMIN_STATS_RATE_LIMIT, fetchImpl);
    } catch {
      return adminError(503, "store_unavailable", "Stats unavailable");
    }
    if (!gate.allowed)
      return adminJson(
        { error: {
          code: "rate_limited",
          message: "Too many requests; try again later.",
          retryAfterSec: gate.retryAfterSec,
        } },
        { status: 429, headers: { "Retry-After": String(gate.retryAfterSec) } },
      );
  }

  const auth = await adminAuthorized(request, env);
  if (!auth.ok)
    return adminError(401, "unauthorized", "Unauthorized");

  // Authenticated from here. Without the counter store there are
  // no stats to serve; say so instead of returning fake zeros.
  if (!store)
    return adminError(503, "store_unavailable", "Stats unavailable");

  const url = new URL(request.url);
  const dayCount = clampAdminStatsDays(url.searchParams.get("days"));
  const cap = scDailyCap(env);
  const dayNames = Array.from({ length: dayCount }, (_, i) =>
    usageDay(nowMs - (dayCount - 1 - i) * 86_400_000));
  const days = await Promise.all(dayNames.map(async (day) => {
    const [statsRaw, usageRaw] = await Promise.all([
      readStatsDay(store, day, { fetchImpl }),
      readUsageDay(store, day, { fetchImpl }),
    ]);
    return buildAdminStatsDay(day, statsRaw, usageRaw, cap);
  }));

  return adminJson({
    ok: true,
    generatedAt: new Date(nowMs).toISOString(),
    dayBasis: "UTC",
    cap,
    today: days[days.length - 1],
    days,
    totals: totalAdminStatsDays(days, cap),
  });
}
