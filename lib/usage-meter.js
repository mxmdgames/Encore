// SoundCloud daily usage meter + circuit breaker + daily usage
// report (2026-12-15).
//
// Why: SoundCloud's official API caps stream requests at
// 1,500/day. Encore self-limits below that (default 1,400/day,
// ENCORE_SC_DAILY_CAP overrides): when the day's SoundCloud
// stream resolutions approach the cap — or SoundCloud starts
// erroring/429ing repeatedly — a circuit breaker flips and new
// track resolutions go preview-first (iTunes 30s previews;
// Bandcamp full tracks still allowed). Playlists keep playing,
// previews stay honestly labeled, nobody is dropped. The breaker
// resets at Phoenix midnight (cap) or after a cooldown (errors).
//
// Metering: aggregate counters only, one Redis hash per Phoenix day
// (encore:usage:YYYY-MM-DD, 400-day TTL matching encore:stats —
// one small hash per day, so 14-day admin views and weekly
// scorecards never read expired zeros; days written before the
// TTL extension keep their old 8-day expiry). No user identifiers, no
// coordinates, no artist names, no emails in keys or values.
// Every function here fails open: Redis down/unconfigured means
// "breaker closed, nothing counted" — metering must never block
// or break playback.
//
// Daily report: the existing 9 AM Phoenix cron
// (/api/saved?updates=check) calls runUsageReport for yesterday
// in America/Phoenix. Recipient comes from USAGE_REPORT_TO (never hardcoded);
// sending needs RESEND_API_KEY + UPDATES_FROM like the updates
// digests. Anything missing -> dry-run: report text is logged to
// a capped Redis list, nothing is emailed. One report per day
// (SET NX guard), aggregate numbers only.
// Mirror of cleanSecret in updates-check.js: extract the
// Resend token (re_...) from any paste wrapper (quotes,
// "Bearer ", "RESEND_API_KEY=", backticks, trailing text).
const cleanSecret = (v) => {
  const s = String(v ?? "").trim();
  const tokens = s.match(/re_[A-Za-z0-9_-]{8,}/g);
  if (tokens?.length)
    return tokens.sort((a, b) => b.length - a.length)[0];
  const m = s.match(/^(["'`])([\s\S]*)\1$/);
  return (m ? m[2] : s).trim()
    .replace(/^[A-Za-z_][A-Za-z0-9_]*\s*=\s*/, "")
    .replace(/^Bearer\s+/i, "")
    .trim();
};


import { storeFromEnv, redisCmd } from "./shared-store.js";

export const SC_DAILY_CAP_DEFAULT = 1400;
export const SC_ERROR_THRESHOLD = 3; // errors in window -> trip
export const SC_ERROR_WINDOW_SEC = 600;
export const SC_ERROR_COOLDOWN_SEC = 1800;
export const USAGE_TTL_SEC = 400 * 24 * 3600;
export const STATS_TTL_SEC = 400 * 24 * 3600;
const DRYRUN_CAP = 14;

export const ADMIN_TIME_ZONE = "America/Phoenix";
// Existing date-named hashes were UTC buckets through the evening
// of 2026-12-21 Phoenix. Writers now use the Phoenix calendar date
// in the same keys, so totals are preserved rather than reset.
// Honest transition: the 2026-12-21 bucket also contains
// 2026-12-20 evening (5 PM-midnight Phoenix) from its UTC period,
// and 2026-12-22 contains 2026-12-21 evening counted before this
// deploy. Buckets from 2026-12-23 onward are pure Phoenix days;
// earlier buckets are legacy UTC days (5 PM Phoenix to 5 PM).
export const DAY_BASIS_CUTOVER_DAY = "2026-12-21";
export const DAY_BASIS_TRANSITION_NOTE =
  "Day basis changed from UTC to America/Phoenix on 2026-12-21. " +
  "Earlier buckets are legacy UTC days. The 2026-12-21 and " +
  "2026-12-22 buckets each include some prior-evening counts " +
  "from the transition; 2026-12-23 onward are pure Phoenix days.";
const phoenixDayFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: ADMIN_TIME_ZONE, year: "numeric", month: "2-digit",
  day: "2-digit",
});
/** Calendar date (YYYY-MM-DD) in America/Phoenix. Intl applies
 * the zone rules for the instant (Arizona stays on MST year-round,
 * unlike DST-observing Mountain Time zones). */
export function phoenixDay(nowMs = Date.now()) {
  const parts = Object.fromEntries(phoenixDayFormat
    .formatToParts(new Date(nowMs))
    .filter((part) => part.type !== "literal")
    .map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
export const usageDay = phoenixDay;
/** Add calendar days to a YYYY-MM-DD day without timezone drift. */
export function addDaysToDay(day, delta) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta, 12))
    .toISOString().slice(0, 10);
}
/** Basis label for a stored counter bucket. */
export function dayBasisFor(day) {
  if (day < DAY_BASIS_CUTOVER_DAY) return "legacy-utc";
  if (day <= "2026-12-22") return "transition";
  return ADMIN_TIME_ZONE;
}
export const usageKey = (day) => `encore:usage:${day}`;
export const statsKey = (day) => `encore:stats:${day}`;
export async function countStats(store, fields, { nowMs = Date.now(), fetchImpl } = {}) {
  if (!store) return false;
  try { const key = statsKey(usageDay(nowMs));
    for (const [f,v] of Object.entries(fields)) if (v) await redisCmd(store,["HINCRBY",key,f,String(v)],fetchImpl);
    await redisCmd(store,["EXPIRE",key,String(STATS_TTL_SEC)],fetchImpl); return true;
  } catch { return false; }
}
export async function readStatsDay(store, day, { fetchImpl } = {}) {
  if (!store) return {};
  try { const raw = await redisCmd(store,["HGETALL",statsKey(day)],fetchImpl); const out={};
    if (Array.isArray(raw)) for(let i=0;i+1<raw.length;i+=2) out[raw[i]]=Number(raw[i+1])||0;
    return out; } catch { return {}; }
}
const COOLDOWN_KEY = "encore:usage:sc-cooldown-until";
const ERR_WINDOW_KEY = "encore:usage:sc-err-window";

export function scDailyCap(env) {
  const n = Number(env?.ENCORE_SC_DAILY_CAP);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : SC_DAILY_CAP_DEFAULT;
}

export const usageStore = storeFromEnv;

/** Increment aggregate counters for a Phoenix day. Fail-open. */
export async function countUsage(store, fields, { nowMs = Date.now(), fetchImpl } = {}) {
  if (!store) return false;
  const entries = Object.entries(fields ?? {})
    .filter(([, v]) => Number.isFinite(v) && v !== 0);
  if (!entries.length) return false;
  try {
    const key = usageKey(usageDay(nowMs));
    for (const [field, v] of entries)
      await redisCmd(store, ["HINCRBY", key, field, String(Math.round(v))], fetchImpl);
    await redisCmd(store, ["EXPIRE", key, String(USAGE_TTL_SEC)], fetchImpl);
    return true;
  } catch { return false; }
}

/**
 * Breaker state for SoundCloud right now.
 * -> { open, reason: "cap"|"errors"|null, streams, cap }
 * Fail-open: any store fault reads as closed.
 */
export async function scBreakerState(store, env, { nowMs = Date.now(), fetchImpl } = {}) {
  const cap = scDailyCap(env);
  if (!store) return { open: false, reason: null, streams: 0, cap };
  try {
    const [streamsRaw, cooldownRaw] = await Promise.all([
      redisCmd(store, ["HGET", usageKey(usageDay(nowMs)), "sc_streams"], fetchImpl),
      redisCmd(store, ["GET", COOLDOWN_KEY], fetchImpl),
    ]);
    const streams = Number(streamsRaw) || 0;
    if (streams >= cap) {
      // Count the cap trip once per day (first observer wins).
      const first = await redisCmd(store,
        ["HSETNX", usageKey(usageDay(nowMs)), "breaker_cap_tripped", "1"], fetchImpl)
        .catch(() => 0);
      if (first === 1)
        await countUsage(store, { breaker_trips_cap: 1 }, { nowMs, fetchImpl });
      return { open: true, reason: "cap", streams, cap };
    }
    if (Number(cooldownRaw) > nowMs)
      return { open: true, reason: "errors", streams, cap };
    return { open: false, reason: null, streams, cap };
  } catch {
    return { open: false, reason: null, streams: 0, cap };
  }
}

/**
 * Record a SoundCloud upstream error (429/5xx/network). Repeated
 * errors inside the window trip the breaker for a cooldown;
 * recovery is automatic when the cooldown key expires.
 */
export async function recordScError(store, { nowMs = Date.now(), fetchImpl } = {}) {
  if (!store) return { tripped: false };
  await countUsage(store, { sc_errors: 1 }, { nowMs, fetchImpl });
  try {
    const n = await redisCmd(store, ["INCR", ERR_WINDOW_KEY], fetchImpl);
    if (n === 1)
      await redisCmd(store, ["EXPIRE", ERR_WINDOW_KEY, String(SC_ERROR_WINDOW_SEC)], fetchImpl);
    if (n >= SC_ERROR_THRESHOLD) {
      await redisCmd(store,
        ["SET", COOLDOWN_KEY, String(nowMs + SC_ERROR_COOLDOWN_SEC * 1000),
         "EX", String(SC_ERROR_COOLDOWN_SEC)], fetchImpl);
      await redisCmd(store, ["DEL", ERR_WINDOW_KEY], fetchImpl);
      await countUsage(store, { breaker_trips_errors: 1 }, { nowMs, fetchImpl });
      return { tripped: true };
    }
  } catch { /* fail-open */ }
  return { tripped: false };
}

/** Read one day's counters as numbers. Fault -> {}. */
export async function readUsageDay(store, day, { fetchImpl } = {}) {
  if (!store) return {};
  try {
    const raw = await redisCmd(store, ["HGETALL", usageKey(day)], fetchImpl);
    const out = {};
    if (Array.isArray(raw))
      for (let i = 0; i + 1 < raw.length; i += 2)
        out[raw[i]] = Number(raw[i + 1]) || 0;
    else if (raw && typeof raw === "object")
      for (const [k, v] of Object.entries(raw)) out[k] = Number(v) || 0;
    return out;
  } catch { return {}; }
}

/** Plain-text daily report. Aggregate numbers only. */
// Ticket-click fields are clicks_<seller>_<surface>[_bot];
// clicks_src_<bucket> is source attribution for the same clicks,
// never an additional click. Counting both double-counted every
// attributed click in this report.
export function ticketClickTotals(stats = {}) {
  let total = 0, detail = 0; const bySeller = {};
  for (const [k, v] of Object.entries(stats)) {
    if (!k.startsWith("clicks_") || k.startsWith("clicks_src_") ||
        k.endsWith("_bot")) continue;
    const n = Number(v) || 0; total += n;
    if (k.endsWith("_detail")) detail += n;
    const seller = k.split("_")[1];
    bySeller[seller] = (bySeller[seller] || 0) + n;
  }
  return { total, detail, bySeller };
}
// Weekly Intent over raw daily stats hashes (oldest-first, up to
// 14): same definition as lib/admin-stats.js buildWeeklyIntent.
export function weeklyIntentFromRaw(daysRaw = []) {
  const win = (slice) => {
    const sum = (f) => slice.reduce((a, d) => a + (Number(d?.[f]) || 0), 0);
    const clicks = slice.reduce((a, d) => a + ticketClickTotals(d).total, 0);
    const netSaves = Math.max(0, sum("saves") - sum("unsaves"));
    const confirmed = sum("signups_confirmed");
    return { days: slice.length, ticket_clicks: clicks,
      net_saves: netSaves, confirmed_signups: confirmed,
      total: clicks + netSaves + confirmed };
  };
  const current = win(daysRaw.slice(-7));
  const prior = win(daysRaw.slice(-14, -7));
  return { ...current, prior, delta: current.total - prior.total,
    delta_pct: prior.total > 0
      ? Math.round(((current.total - prior.total) / prior.total) * 1000) / 10
      : null };
}

export function composeUsageReport(day, u, { cap, subscribers, stats = {}, weekClicks, weeklyIntent } = {}) {
  const n = (k) => u?.[k] ?? 0;
  const pct = cap ? Math.round((n("sc_streams") / cap) * 100) : 0;
  const lines = [
    `Encore usage — ${day} (America/Phoenix)`,
    "",
    `SoundCloud streams: ${n("sc_streams")} / ${cap} cap (${pct}%)`,
    `SoundCloud resolutions: ${n("sc_resolutions")}`,
    `SoundCloud errors: ${n("sc_errors")}`,
    `Breaker trips: ${n("breaker_trips_cap")} cap, ${n("breaker_trips_errors")} errors`,
    `Preview-first fallbacks (breaker open): ${n("breaker_fallbacks")}`,
    `Bandcamp full tracks resolved: ${n("bandcamp_fulls")}`,
    `iTunes preview tracks resolved: ${n("itunes_previews")}`,
    `City cache: ${n("city_cache_hits")} hits, ${n("city_cache_misses")} misses`,
  ];
  const { total: clicks, detail: detailClicks, bySeller } =
    ticketClickTotals(stats);
  const browses = stats.browses||0, details = stats.detail_views||0;
  lines.push("", "Analytics (aggregate, no user data):",
    `Browses (visits): ${browses}`, `Detail views: ${details}`,
    `Ticket clicks: ${clicks}${Object.keys(bySeller).length?` (${Object.entries(bySeller).map(([k,v])=>`${k} ${v}`).join(", ")})`:""}`,
    `CTR detail->click: ${details?((detailClicks/details)*100).toFixed(1)+"%":"n/a"} (${detailClicks} detail-surface clicks)`,
    `Plays resolved: SC streams ${n("sc_streams")}, Bandcamp fulls ${n("bandcamp_fulls")}, iTunes previews ${n("itunes_previews")}`,
    `Saves: ${stats.saves||0} (unsaves ${stats.unsaves||0})`,
    `Signups: ${stats.signups_submitted||0} submitted, ${stats.signups_confirmed||0} confirmed, ${stats.unsubscribes||0} unsubscribed`,
    `Intent actions (day): ${clicks + Math.max(0,(stats.saves||0)-(stats.unsaves||0)) + (stats.signups_confirmed||0)} = ${clicks} ticket clicks + ${Math.max(0,(stats.saves||0)-(stats.unsaves||0))} net saves + ${stats.signups_confirmed||0} confirmed signups`);
  const srcBrowses = ["organic","youtube","instagram","tiktok","facebook","share","email","direct","venue"]
    .map((b)=>[b, stats[`browses_src_${b}`]||0]).filter(([,v])=>v>0);
  if (srcBrowses.length)
    lines.push(`Browses by source: ${srcBrowses.map(([b,v])=>`${b} ${v}`).join(", ")}`);
  if (weekClicks != null) lines.push(`Ticket clicks last 7 days: ${weekClicks}`);
  if (weeklyIntent) lines.push("",
    `Weekly Intent Actions (north star, rolling 7 Phoenix days): ${weeklyIntent.total} = ${weeklyIntent.ticket_clicks} ticket clicks + ${weeklyIntent.net_saves} net saves + ${weeklyIntent.confirmed_signups} confirmed signups`,
    `Prior 7 days: ${weeklyIntent.prior.total} (delta ${weeklyIntent.delta >= 0 ? "+" : ""}${weeklyIntent.delta}${weeklyIntent.delta_pct != null ? `, ${weeklyIntent.delta_pct >= 0 ? "+" : ""}${weeklyIntent.delta_pct}%` : ", no prior baseline"})`);
  if (subscribers != null)
    lines.push(`Email subscribers: ${subscribers}`);
  lines.push("", "Aggregate counts only — no user data.");
  return {
    subject: `Encore analytics ${day}: ${clicks} ticket clicks, ${browses} browses`,
    text: lines.join("\n"),
  };
}

/**
 * Compose + send (or dry-run log) yesterday's report. Called by
 * the daily cron. Returns counts/status only.
 * Sending requires USAGE_REPORT_TO + RESEND_API_KEY; otherwise
 * dry-run. One report per day via SET NX.
 */
export async function runUsageReport({
  store, env = {}, fetchImpl = fetch, nowMs = Date.now(), subscribers,
} = {}) {
  const day = addDaysToDay(phoenixDay(nowMs), -1); // yesterday, Phoenix
  const cap = scDailyCap(env);
  const usage = await readUsageDay(store, day, { fetchImpl });
  const statsDay = await readStatsDay(store, day, { fetchImpl });
  const raw14 = [];
  for (let i=13;i>=0;i--)
    raw14.push(await readStatsDay(store, addDaysToDay(day, -i), { fetchImpl }));
  const weeklyIntent = weeklyIntentFromRaw(raw14);
  const report = composeUsageReport(day, usage,
    { cap, subscribers, stats: statsDay,
      weekClicks: weeklyIntent.ticket_clicks, weeklyIntent });
  const to = String(env.USAGE_REPORT_TO ?? "").trim();
  const canSend = Boolean(to && cleanSecret(env.RESEND_API_KEY));
  const stats = {
    usageDay: day, usageScStreams: usage.sc_streams ?? 0,
    usageCap: cap, usageReport: canSend ? "sent" : "dry-run",
  };
  if (!store) { stats.usageReport = "no-store"; return stats; }
  try {
    const guard = await redisCmd(store,
      ["SET", `encore:usage:report:${day}`, canSend ? "sent" : "dry-run",
       "NX", "EX", String(3 * 24 * 3600)], fetchImpl);
    if (guard !== "OK") { stats.usageReport = "already-reported"; return stats; }
    if (!canSend) {
      await redisCmd(store, ["LPUSH", "encore:usage:dryrun",
        JSON.stringify({ day, at: new Date(nowMs).toISOString(), text: report.text })],
        fetchImpl);
      await redisCmd(store, ["LTRIM", "encore:usage:dryrun", "0", String(DRYRUN_CAP - 1)],
        fetchImpl);
      return stats;
    }
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanSecret(env.RESEND_API_KEY)}`,
        "User-Agent": "Encore/1.0 (+https://encoreroo.com)",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: (env.UPDATES_FROM?.trim() && !env.UPDATES_FROM.includes("is-a.dev")) ? env.UPDATES_FROM.trim() : "Encore <hello@encoreroo.com>",
        reply_to: "hello@encoreroo.com",
        to: [to], subject: report.subject, text: report.text,
        tags: [{ name: "kind", value: "usage-report" }],
      }),
    });
    if (!res.ok) {
      // Release the guard so tomorrow's run (or a manual re-run)
      // can retry; never mark unsent as sent.
      await redisCmd(store, ["DEL", `encore:usage:report:${day}`], fetchImpl)
        .catch(() => {});
      stats.usageReport = "send-failed";
    }
  } catch {
    // Fetch throw after SET NX must not mark the day sent.
    if (store) await redisCmd(store,
      ["DEL", `encore:usage:report:${day}`], fetchImpl).catch(() => {});
    stats.usageReport = "error";
  }
  return stats;
}
