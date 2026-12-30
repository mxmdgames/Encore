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
import { SOURCE_BUCKETS } from "./source-bucket.js";
import { callerWindowId, chargeWindowCounter } from "./rate-limit.js";
import { storeFromEnv } from "./shared-store.js";
import {
  confirmAttempts, isUndeliverableEmail, listSubscriptions,
  pendingSubscriptions,
} from "./updates.js";
import {
  ADMIN_TIME_ZONE, DAY_BASIS_TRANSITION_NOTE, STATS_TTL_SEC,
  USAGE_TTL_SEC, addDaysToDay, dayBasisFor, phoenixDay,
  readStatsDay, readUsageDay, scDailyCap,
} from "./usage-meter.js";
import { venueWatchlist } from "./venue-calendars.js";
import { discoveryAdminSummary } from "./venue-discovery.js";
import { pendingSubmissionCount } from "./submit-show.js";
import {
  AUDIT_KEY, PENDING_KEY, listClaims, listJson, reviewSubmission,
} from "./venue-verify.js";
import {
  DOOR_AUDIT_KEY, DOOR_PENDING_KEY, listDoorReports, reviewDoorReport,
} from "./door-reports.js";
import {
  VI_APPROVED_KEY, VI_AUDIT_KEY, VI_LIVE_KEY, VI_PENDING_KEY,
  listVenueInfoRows, reviewVenueInfoCandidate, runVenueInfoCrawl,
} from "./venue-info.js";
import {
  OUTREACH_AUDIT_KEY, OUTREACH_DAILY_CAP, OUTREACH_RECIPIENTS,
  listOutreachOptOuts,
} from "./venue-outreach.js";

export const ADMIN_TOKEN_MIN_LENGTH = 32;
export const ADMIN_STATS_RATE_LIMIT = { limit: 120, windowSec: 3600 };
export const ADMIN_STATS_DAYS_DEFAULT = 7;
export const ADMIN_STATS_DAYS_MAX = 14;

const STAT_FIELDS = [
  "browses", "detail_views", "saves", "unsaves",
  "signups_submitted", "signups_confirmed", "unsubscribes",
  "shows_submitted", "door_reports_submitted",
  "email_sent", "email_failed",
  "email_confirm_sent", "email_confirm_not_due",
  "email_confirm_failed", "email_confirm_no_pending",
  "email_confirm_unconfigured", "email_confirm_threw",
  "email_confirm_suppressed", "email_confirm_expired",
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

// Source-attribution fields: <event>_src_<bucket> for count events
// and clicks_src_<bucket> for ticket clicks. Allowlisted buckets
// only; anything else in the hash is ignored like stray fields.
const SOURCE_EVENTS = [
  "browses", "detail_views", "saves", "unsaves", "signups_submitted",
];
function buildSources(raw) {
  const sources = {};
  for (const bucket of SOURCE_BUCKETS) {
    const entry = { ticket_clicks: num(raw?.[`clicks_src_${bucket}`]) };
    for (const event of SOURCE_EVENTS)
      entry[event] = num(raw?.[`${event}_src_${bucket}`]);
    entry.net_saves = Math.max(0, entry.saves - entry.unsaves);
    // Attributed intent excludes confirmed signups: confirmation
    // happens from email with no session bucket, so claiming a
    // source for it would be invented attribution.
    entry.intent_actions = entry.ticket_clicks + entry.net_saves;
    sources[bucket] = entry;
  }
  return sources;
}

function buildStats(raw) {
  const stats = {};
  for (const field of STAT_FIELDS) stats[field] = num(raw?.[field]);
  stats.sources = buildSources(raw);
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
  const netSaves = Math.max(0, stats.saves - stats.unsaves);
  return {
    // Daily intent (net saves floored per day). The weekly north
    // star floors net saves per week instead — see weeklyIntent.
    net_saves: netSaves,
    intent_actions: stats.clicks_total + netSaves +
      stats.signups_confirmed,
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
  return {
    day, basis: dayBasisFor(day), stats, usage,
    derived: buildDerived(stats, usage, cap),
  };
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
  stats.sources = {};
  for (const bucket of SOURCE_BUCKETS) {
    const entry = { ticket_clicks: 0 };
    for (const event of SOURCE_EVENTS) entry[event] = 0;
    for (const d of days) {
      entry.ticket_clicks += d.stats.sources[bucket].ticket_clicks;
      for (const event of SOURCE_EVENTS)
        entry[event] += d.stats.sources[bucket][event];
    }
    entry.net_saves = Math.max(0, entry.saves - entry.unsaves);
    entry.intent_actions = entry.ticket_clicks + entry.net_saves;
    stats.sources[bucket] = entry;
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

/**
 * Weekly Intent Actions (north star): non-bot ticket clicks +
 * net saves (saves - unsaves, floored at 0 per week) + confirmed
 * signups, rolling 7 Phoenix days ending today, components always
 * shown, with the prior 7 days for comparison. Pure: takes up to
 * 14 day objects oldest-first (fewer = partial prior window,
 * labeled via prior.days). Source buckets attribute browses /
 * clicks / saves; confirmed signups stay unattributed (email
 * confirmation carries no session bucket).
 */
export function buildWeeklyIntent(days14) {
  const windowOf = (slice) => {
    const sum = (f) => slice.reduce((a, d) => a + f(d.stats), 0);
    const ticketClicks = sum((s) => s.clicks_total);
    const saves = sum((s) => s.saves);
    const unsaves = sum((s) => s.unsaves);
    const netSaves = Math.max(0, saves - unsaves);
    const confirmedSignups = sum((s) => s.signups_confirmed);
    const sources = {};
    for (const bucket of SOURCE_BUCKETS) {
      const b = (f) => slice.reduce(
        (a, d) => a + f(d.stats.sources[bucket]), 0);
      const browses = b((e) => e.browses);
      const srcNetSaves = Math.max(0, b((e) => e.saves) - b((e) => e.unsaves));
      const intent = b((e) => e.ticket_clicks) + srcNetSaves;
      sources[bucket] = {
        browses,
        detail_views: b((e) => e.detail_views),
        ticket_clicks: b((e) => e.ticket_clicks),
        saves: b((e) => e.saves),
        unsaves: b((e) => e.unsaves),
        net_saves: srcNetSaves,
        signups_submitted: b((e) => e.signups_submitted),
        intent_actions: intent,
        browse_to_intent_pct: browses > 0
          ? round1((intent / browses) * 100) : null,
      };
    }
    const total = ticketClicks + netSaves + confirmedSignups;
    const browses = sum((s) => s.browses);
    const attributed = Object.values(sources)
      .reduce((a, e) => a + e.intent_actions, 0);
    return {
      days: slice.length,
      from: slice[0]?.day ?? null,
      to: slice[slice.length - 1]?.day ?? null,
      browses,
      detail_views: sum((s) => s.detail_views),
      signups_submitted: sum((s) => s.signups_submitted),
      ticket_clicks: ticketClicks,
      saves, unsaves, net_saves: netSaves,
      confirmed_signups: confirmedSignups,
      unsubscribes: sum((s) => s.unsubscribes),
      total,
      browse_to_intent_pct: browses > 0
        ? round1((total / browses) * 100) : null,
      // Attribution honesty: source intent covers bucketed clicks
      // + net saves only. The remainder is confirmed signups (no
      // session bucket by design) plus any unbucketed clicks/saves
      // (pre-attribution days, DNT, email-surface) — never silently
      // assigned to a channel.
      attributed_intent: attributed,
      unattributed_intent: Math.max(0, total - attributed),
      attribution_coverage_pct: total > 0
        ? round1((attributed / total) * 100) : null,
      sources,
    };
  };
  const current = windowOf(days14.slice(-7));
  const prior = windowOf(days14.slice(-14, -7));
  return {
    definition: "ticket clicks (non-bot) + net saves (floored at 0 " +
      "per week) + confirmed signups, rolling 7 America/Phoenix days",
    window_days: 7,
    ...current,
    prior,
    // Per-day intent series (daily net-save floor) for sparklines;
    // the headline total floors net saves per week, so the series
    // can sum slightly above it when a day net-unsaves.
    daily: days14.slice(-7).map((d) => ({
      day: d.day,
      ticket_clicks: d.stats.clicks_total,
      net_saves: d.derived.net_saves,
      confirmed_signups: d.stats.signups_confirmed,
      total: d.derived.intent_actions,
      browses: d.stats.browses,
    })),
    prior_partial: prior.days < 7,
    delta: current.total - prior.total,
    delta_pct: prior.total > 0 && prior.days >= 7
      ? round1(((current.total - prior.total) / prior.total) * 100)
      : null,
    component_delta: {
      ticket_clicks: current.ticket_clicks - prior.ticket_clicks,
      net_saves: current.net_saves - prior.net_saves,
      confirmed_signups:
        current.confirmed_signups - prior.confirmed_signups,
      browses: current.browses - prior.browses,
    },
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

// Shared admin gate: pre-auth per-caller rate limit (fail-closed
// on store error), then uniform-401 auth. -> { store } | { error }
export async function adminGate({ request, env, fetchImpl, nowMs, scope }) {
  const store = storeFromEnv(env);
  if (store) {
    let gate;
    try {
      const id = await callerWindowId(request, scope, env, nowMs)
        ?? "unknown";
      gate = await chargeWindowCounter(
        store, `${scope}:ip:${id}`, ADMIN_STATS_RATE_LIMIT, fetchImpl);
    } catch {
      return { error: adminError(503, "store_unavailable", "Stats unavailable") };
    }
    if (!gate.allowed)
      return { error: adminJson(
        { error: {
          code: "rate_limited",
          message: "Too many requests; try again later.",
          retryAfterSec: gate.retryAfterSec,
        } },
        { status: 429, headers: { "Retry-After": String(gate.retryAfterSec) } },
      ) };
  }
  const auth = await adminAuthorized(request, env);
  if (!auth.ok)
    return { error: adminError(401, "unauthorized", "Unauthorized") };
  if (!store)
    return { error: adminError(503, "store_unavailable", "Stats unavailable") };
  return { store };
}

/**
 * GET /api/saved?updates=admin-stats[&days=N] handler.
 * Order: pre-auth rate gate (fail-closed on store error), then
 * auth, then days parsing, then counter reads.
 */
export async function handleAdminStats({
  request, env = {}, fetchImpl, nowMs = Date.now(),
} = {}) {
  const { store, error } = await adminGate(
    { request, env, fetchImpl, nowMs, scope: "admin-stats" });
  if (error) return error;

  const url = new URL(request.url);
  const dayCount = clampAdminStatsDays(url.searchParams.get("days"));
  const cap = scDailyCap(env);
  const todayName = phoenixDay(nowMs);
  // Always read 14 Phoenix days: weeklyIntent needs the rolling
  // 7 plus the prior 7 even when the caller asked for fewer.
  const readCount = Math.max(dayCount, 14);
  const dayNames = Array.from({ length: readCount }, (_, i) =>
    addDaysToDay(todayName, i - (readCount - 1)));
  const allDays = await Promise.all(dayNames.map(async (day) => {
    const [statsRaw, usageRaw] = await Promise.all([
      readStatsDay(store, day, { fetchImpl }),
      readUsageDay(store, day, { fetchImpl }),
    ]);
    return buildAdminStatsDay(day, statsRaw, usageRaw, cap);
  }));
  const days = allDays.slice(-dayCount);

  // Venue coverage watchlist: known local rooms and whether a
  // structured calendar feeds them, so silent coverage holes are a
  // number in the dashboard instead of a Reddit comment. Aggregate
  // only; submission contact info never appears here.
  const watchlist = venueWatchlist(env);
  return adminJson({
    ok: true,
    generatedAt: new Date(nowMs).toISOString(),
    dayBasis: ADMIN_TIME_ZONE,
    timeZone: ADMIN_TIME_ZONE,
    todayDate: todayName,
    todayLabel: new Intl.DateTimeFormat("en-US", {
      timeZone: ADMIN_TIME_ZONE, weekday: "long", month: "long",
      day: "numeric", year: "numeric",
    }).format(new Date(nowMs)),
    transitionNote: DAY_BASIS_TRANSITION_NOTE,
    cap,
    today: days[days.length - 1],
    yesterday: days.length > 1 ? days[days.length - 2] : null,
    days,
    totals: totalAdminStatsDays(days, cap),
    weeklyIntent: buildWeeklyIntent(allDays),
    counterRetentionDays: {
      stats: Math.round(STATS_TTL_SEC / 86400),
      usage: Math.round(USAGE_TTL_SEC / 86400),
    },
    venueCoverage: {
      venues: watchlist,
      liveFeed: watchlist.filter((v) => v.status === "live-feed").length,
      noFeed: watchlist.filter((v) => v.status === "no-feed-submit-only").length,
      pendingSubmissions: await pendingSubmissionCount(store, fetchImpl),
      // Auto-discovery audit: mode/canary, candidate counts,
      // accepted/rejected venues with reasons, recent transitions.
      // Failure here never breaks stats (summary is fail-open).
      discovery: await discoveryAdminSummary({ store, env, fetchImpl })
        .catch(() => ({ mode: "off", cities: [], counts: null,
          error: "store_unavailable" })),
    },
  });
}

// Subscriber list (owner admin only, fetched on explicit button
// press in the dashboard, never part of the stats payload).
// Allowlist per record: email, status, createdAt, confirmedAt,
// confirmSentAt, confirmation health (attempts/failures/
// suppressed/expired + last error status/name), favorites.
// Token hashes and every other record field never leave the
// store. Favorites merge confirmed subs (confirmed: true)
// with pending subs (confirmed: false).
const cleanStr = (v, max = 160) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

function adminFavorite(sub, confirmed) {
  const name = cleanStr(sub?.name);
  if (!name) return null;
  return {
    kind: sub?.kind === "venue" ? "venue" : "artist",
    name,
    city: cleanStr(sub?.city, 80),
    state: cleanStr(sub?.state, 8),
    confirmed,
  };
}

/** One subscriber row from a raw record. Pure; null if no email. */
export function buildAdminSubscriber(record) {
  const email = cleanStr(record?.email, 254);
  if (!email) return null;
  const active = record?.status === "active";
  const favorites = [
    ...(active ? record.subscriptions ?? [] : [])
      .map((s) => adminFavorite(s, true)),
    ...pendingSubscriptions(record).map((s) => adminFavorite(s, false)),
  ].filter(Boolean);
  const lastErr = record?.lastConfirmError;
  return {
    email,
    status: active ? "active" : "pending",
    createdAt: cleanStr(record?.createdAt, 40),
    confirmedAt: cleanStr(record?.confirmedAt, 40),
    confirmSentAt: cleanStr(record?.confirmSentAt, 40),
    confirmAttempts: confirmAttempts(record),
    confirmFailures: Math.max(0, Math.floor(Number(record?.confirmFailures) || 0)),
    // Suppressed = stored stamp, or an address that can never
    // receive mail (reserved/invalid) the checker will stamp
    // on its next run — shown honestly either way.
    suppressed: Boolean(record?.confirmSuppressedAt) ||
      isUndeliverableEmail(email),
    confirmSuppressedAt: cleanStr(record?.confirmSuppressedAt, 40),
    pendingExpiredAt: cleanStr(record?.pendingExpiredAt, 40),
    lastConfirmError: lastErr && typeof lastErr === "object" ? {
      status: Math.floor(Number(lastErr.status) || 0),
      errorName: cleanStr(lastErr.errorName, 48),
      at: cleanStr(lastErr.at, 40),
    } : null,
    favorites,
  };
}

/**
 * GET /api/saved?updates=admin-subscribers handler.
 * Same gate/auth/no-store posture as admin-stats. Sorted active
 * first, then newest signup first.
 */
export async function handleAdminSubscribers({
  request, env = {}, fetchImpl, nowMs = Date.now(),
} = {}) {
  const { store, error } = await adminGate(
    { request, env, fetchImpl, nowMs, scope: "admin-subscribers" });
  if (error) return error;

  let records;
  try {
    records = await listSubscriptions(store, fetchImpl);
  } catch {
    return adminError(503, "store_unavailable", "Stats unavailable");
  }
  const subscribers = records
    .map(({ record }) => buildAdminSubscriber(record))
    .filter(Boolean)
    .sort((a, b) =>
      (a.status === b.status ? 0 : a.status === "active" ? -1 : 1) ||
      String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
  return adminJson({
    ok: true,
    generatedAt: new Date(nowMs).toISOString(),
    count: subscribers.length,
    active: subscribers.filter((s) => s.status === "active").length,
    pending: subscribers.filter((s) => s.status === "pending").length,
    suppressed: subscribers.filter((s) => s.suppressed).length,
    subscribers,
  });
}

// ------------------------------------------------ venue review queue
// GET  ?updates=admin-queue   pending shows + claims + recent audit
// POST ?updates=admin-review  {id, action: approve|reject, note?}
// Same admin gate as stats. Contact emails ARE shown here: this is
// the owner-only review surface (press-to-reveal in the dashboard),
// never part of any public payload. Approval is the only publish
// path for submitted shows.
export async function handleAdminQueue({
  request, env = {}, fetchImpl, nowMs = Date.now(),
} = {}) {
  const { store, error } = await adminGate(
    { request, env, fetchImpl, nowMs, scope: "admin-queue" });
  if (error) return error;
  const [pending, claims, audit, doorReports, doorAudit,
    venueInfoCandidates, venueInfoApproved, venueInfoAudit,
    venueInfoLive, outreachAuditAll, outreachOptOuts] = await Promise.all([
    listJson(store, PENDING_KEY, fetchImpl).catch(() => []),
    listClaims(store, fetchImpl).catch(() => []),
    listJson(store, AUDIT_KEY, fetchImpl, 50).catch(() => []),
    listDoorReports(store, DOOR_PENDING_KEY, fetchImpl).catch(() => []),
    listDoorReports(store, DOOR_AUDIT_KEY, fetchImpl, 50).catch(() => []),
    listVenueInfoRows(store, VI_PENDING_KEY, fetchImpl).catch(() => []),
    listVenueInfoRows(store, VI_APPROVED_KEY, fetchImpl).catch(() => []),
    listVenueInfoRows(store, VI_AUDIT_KEY, fetchImpl, 50).catch(() => []),
    listVenueInfoRows(store, VI_LIVE_KEY, fetchImpl).catch(() => []),
    // Outreach audit is read at its full stored depth (the list
    // is LTRIM-capped at 1000 by the send path) so counts.sent
    // covers every recorded send, not just the displayed page.
    listJson(store, OUTREACH_AUDIT_KEY, fetchImpl, 1000).catch(() => []),
    listOutreachOptOuts(store, fetchImpl).catch(() => []),
  ]);
  const tierRank = { verified: 0, strong: 1, review: 2, weak: 3 };
  pending.sort((a, b) =>
    (tierRank[a.verification?.tier] ?? 4) - (tierRank[b.verification?.tier] ?? 4) ||
    String(a.date).localeCompare(String(b.date)));
  return adminJson({
    ok: true, generatedAt: new Date(nowMs).toISOString(),
    pendingCount: pending.length, pending, claims, audit,
    // Door reports (stage 3): pending attendee reports awaiting the
    // same human review; decisions POST to admin-door-review. No
    // submitter identity exists in these rows (none is collected).
    doorReportsPendingCount: doorReports.length, doorReports, doorAudit,
    // Venue info candidates (layer 2): verbatim policy quotes the
    // site's crawler pulled from venues' own websites, awaiting the
    // same human review; decisions POST to admin-venue-info-review.
    // Approved rows are the reviewed overlay; unpublish removes one.
    // venueInfoLive rows are click-crawled statements already on
    // display before review (Kim's click rule): rejecting their
    // pending twin — or unpublishing the live row itself — retracts
    // them from the site.
    venueInfoPendingCount: venueInfoCandidates.length, venueInfoCandidates,
    venueInfoApproved, venueInfoAudit, venueInfoLive,
    // Venue outreach (lib/venue-outreach.js): recent send audit
    // (newest first, display-capped at 50; counts.sent is computed
    // over the full stored list), allowlisted recipients with a
    // permanent opt-out on file, and headline counts. Read-only:
    // sends still go through POST admin-outreach only. Each read
    // degrades independently, like the sections above.
    outreach: {
      audit: outreachAuditAll.slice(0, 50),
      optOuts: outreachOptOuts,
      counts: {
        allowlist: Object.keys(OUTREACH_RECIPIENTS).length,
        sent: outreachAuditAll
          .filter((e) => e?.outcome === "sent").length,
        optOutCount: outreachOptOuts.length,
        cap: OUTREACH_DAILY_CAP,
      },
    },
  });
}

// POST ?updates=admin-door-review  {id, action: approve|reject, note?}
// Same admin gate as the show queue. Approval is the only path for a
// door report to become public (lib/door-reports.js display rules).
export async function handleAdminDoorReview({
  request, env = {}, fetchImpl, nowMs = Date.now(), body,
} = {}) {
  const { store, error } = await adminGate(
    { request, env, fetchImpl, nowMs, scope: "admin-door-review" });
  if (error) return error;
  const result = await reviewDoorReport(store, {
    id: typeof body?.id === "string" ? body.id : "",
    action: body?.action, note: body?.note,
  }, fetchImpl).catch(() => ({ error: "store unavailable" }));
  if (result.error)
    return adminError(result.error === "bad action" ? 400 : 404,
      "review_failed", result.error);
  return adminJson({ ok: true, ...result });
}

// POST ?updates=admin-venue-info-review
//   {id, action: approve|reject|unpublish, note?}
// Same admin gate. Approve publishes the candidate's verbatim quote
// into the live venue-info overlay; unpublish removes an approved
// row from the overlay (registry fallback shows again).
export async function handleAdminVenueInfoReview({
  request, env = {}, fetchImpl, nowMs = Date.now(), body,
} = {}) {
  const { store, error } = await adminGate(
    { request, env, fetchImpl, nowMs, scope: "admin-venue-info-review" });
  if (error) return error;
  const result = await reviewVenueInfoCandidate(store, {
    id: typeof body?.id === "string" ? body.id : "",
    action: body?.action, note: body?.note,
  }, fetchImpl).catch(() => ({ error: "store unavailable" }));
  if (result.error)
    return adminError(result.error === "bad action" ? 400 : 404,
      "review_failed", result.error);
  return adminJson({ ok: true, ...result });
}

// POST ?updates=admin-venue-info-crawl  {slugs?: string[], force?: boolean}
// Manual crawl trigger (the third due-rule exception): crawls the
// named registry venues now, or every due venue when no slugs are
// given. force:true re-crawls even inside the staleness window.
// Candidates still land in the review queue — a crawl never
// publishes anything by itself.
export async function handleAdminVenueInfoCrawl({
  request, env = {}, fetchImpl, nowMs = Date.now(), body,
} = {}) {
  const { store, error } = await adminGate(
    { request, env, fetchImpl, nowMs, scope: "admin-venue-info-crawl" });
  if (error) return error;
  const slugs = Array.isArray(body?.slugs)
    ? body.slugs.filter((s) => typeof s === "string" && s).slice(0, 120)
    : null;
  const stats = await runVenueInfoCrawl({
    store, env, fetchImpl, nowMs,
    slugs: slugs?.length ? slugs : null,
    force: body?.force === true,
    limit: 120,
  }).catch(() => ({ skipped: "run_failed" }));
  return adminJson({ ok: true, crawl: stats });
}

export async function handleAdminReview({
  request, env = {}, fetchImpl, nowMs = Date.now(), body,
} = {}) {
  const { store, error } = await adminGate(
    { request, env, fetchImpl, nowMs, scope: "admin-review" });
  if (error) return error;
  const result = await reviewSubmission(store, {
    id: typeof body?.id === "string" ? body.id : "",
    action: body?.action, note: body?.note,
  }, fetchImpl).catch(() => ({ error: "store unavailable" }));
  if (result.error)
    return adminError(result.error === "bad action" ? 400 : 404,
      "review_failed", result.error);
  return adminJson({ ok: true, ...result });
}
