import { apiError, json } from "../../lib/http.js";
import {
  handleAdminDoorReview, handleAdminQueue, handleAdminReview,
  handleAdminStats, handleAdminSubscribers, handleAdminVenueInfoCrawl,
  handleAdminVenueInfoReview,
} from "../../lib/admin-stats.js";
import {
  approvedDoorDisplay, doorReportsOff, storeDoorReport,
  validateDoorReport,
} from "../../lib/door-reports.js";
import { ensureVenueInfoForView, resolveVenueInfo, runVenueInfoCrawl } from "../../lib/venue-info.js";
import {
  gatherSignals, isDuplicateShow, scoreVerification, storeClaim,
  venueSubmitOff,
} from "../../lib/venue-verify.js";
import { cleanSecret, cronAuthorized, runUpdatesCheck, sendConfirmationIfDue, sendWelcomeUpdate } from "../../lib/updates-check.js";
import { readCityCache, warmCityCache } from "../../lib/city-cache.js";
import { canonicalizeSourceQuery } from "../../lib/source-canonical.js";
import { runUsageReport, countStats } from "../../lib/usage-meter.js";
import { validSourceBucket } from "../../lib/source-bucket.js";
import { isBotUserAgent } from "../../lib/out-click.js";
import { getSourceEvents } from "../../lib/zz-source-adapters.js";
import { runDiscovery } from "../../lib/venue-discovery.js";
import { venueInfoFor } from "../../lib/venue-calendars.js";
import {
  storeSubmission, validateClaim, validateSubmission,
} from "../../lib/submit-show.js";
import {
  callerWindowId, chargeWindowCounter,
} from "../../lib/rate-limit.js";
import {
  handleAdminOutreach, recordOutreachOptOut,
} from "../../lib/venue-outreach.js";
import {
  confirmSubscription, redisCmd, sha256Hex, subscribe, unsubscribe,
  updatesStore, validateSubscribe,
} from "../../lib/updates.js";

// Saved Shows stay localStorage-only (no server rows, no owner
// column — see encore-saved-local). This route additionally rides
// the email-updates signup (12-function Hobby cap: no new file):
//   GET  /api/saved?updates=status        -> {configured, sendingConfigured}
//   POST /api/saved?updates=subscribe     -> capture subscription
//   GET  /api/saved?updates=confirm&token= -> confirm page (no mutation)
//   POST /api/saved?updates=confirm       -> activate (token in body)
//   GET  /api/saved?updates=unsubscribe&token= -> confirm page
//   POST /api/saved?updates=unsubscribe   -> delete (token in body)
//   GET  /api/saved?updates=admin-stats   -> aggregate counters,
//        admin bearer token only (lib/admin-stats.js)
// Emails live only in the Upstash store (lib/updates.js); without
// its env vars every updates action 503s and the client prompt
// never appears. Nothing here logs or returns an email address.
//
// Subscribe abuse posture (audit HIGH 1): double opt-in in
// lib/updates.js (a POST alone can never cause digest email),
// constant {ok:true} response (no count/status oracle for
// enumerating whether an address is subscribed), same-site
// Origin/Referer + JSON content type required, and Redis-backed
// rate limits per IP and per email-hash. Fail-closed when the
// counter store errors: the subscription store is the same
// Redis, so a counter outage means subscribe could not persist
// honestly anyway.

const unconfigured = () =>
  apiError(503, "updates_unconfigured", "Email updates aren't set up yet");

const rateLimited = (retryAfterSec) => json(
  { error: { code: "rate_limited", message: "Too many requests; try again later.", retryAfterSec } },
  { status: 429, cache: "no-store", headers: { "Retry-After": String(retryAfterSec) } },
);

const htmlPage = (body) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>Encore — email updates</title></head>` +
      `<body style="background:#121212;color:#fff;font-family:system-ui,sans-serif;padding:2rem">${body}</body></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; form-action 'self'; style-src 'unsafe-inline'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    },
  );

// Same-site check for browser POSTs: Origin (always sent by
// browsers on POST fetch) or Referer must name this host.
function sameSite(request) {
  const host = new URL(request.url).host;
  for (const name of ["origin", "referer"]) {
    const value = request.headers.get(name);
    if (!value) continue;
    try {
      return new URL(value).host === host;
    } catch {
      return false;
    }
  }
  return false;
}

// Window-counter gate. bucketId is a hash (callerWindowId /
// email-hash / token-hash), never a raw identifier. Unknown IP
// collapses to one shared bucket rather than no limit.
async function windowGate(store, request, scope, env, { limit, windowSec }, fetchImpl) {
  const id = await callerWindowId(request, scope, env, Date.now())
    ?? "unknown";
  return chargeWindowCounter(store, `${scope}:ip:${id}`, { limit, windowSec }, fetchImpl);
}

export async function onRequestGet({ request, env, fetchImpl }) {
  const url = new URL(request.url);
  const action = url.searchParams.get("updates");
  if (action === "admin-stats")
    return handleAdminStats({ request, env, fetchImpl });
  if (action === "admin-subscribers")
    return handleAdminSubscribers({ request, env, fetchImpl });
  if (action === "admin-queue")
    return handleAdminQueue({ request, env, fetchImpl });
  if (action === "door-reports") {
    // Public display data for one venue's APPROVED door reports
    // (evidence-only summary built by lib/door-reports.js; pending
    // and rejected reports are never returned here, and no
    // submitter data exists to return). Unconfigured store or an
    // unknown venue simply means no reports to show.
    const store = updatesStore(env);
    if (!store) return json({ ok: true, display: null });
    const venue = url.searchParams.get("venue") ?? "";
    const display = await approvedDoorDisplay(store, venue, fetchImpl)
      .catch(() => null);
    return json({ ok: true, display });
  }
  if (action === "venue-info") {
    // Public resolved venue info for one venue: registry `info`
    // merged under the click-crawled live list, merged under the
    // human-approved overlay (lib/venue-info.js), with per-field
    // provenance in `sources`. CLICK PATH (Kim, 2026-12-29): when
    // the venue has no resolved door info and its crawl state is
    // due, this read crawls THAT venue at that moment — its own
    // site, the only source tier (there is no web-search
    // fallback: no sanctioned search provider is configured) —
    // and the extracted statements
    // display immediately while also entering the review queue
    // (admin reject/unpublish retracts them). When the site
    // finds nothing, `search` carries the persisted search record
    // so the client can show what was looked through. Repeat
    // reads serve stored data only; the 45-day crawl-state window
    // is the negative cache. Unconfigured store = registry only.
    const venue = url.searchParams.get("venue") ?? "";
    const store = updatesStore(env);
    if (!store) return json({ ok: true, info: venueInfoFor(venue), settled: true });
    let allowCrawl = true;
    try {
      const gate = await windowGate(store, request, "venue-info-crawl",
        env, { limit: 60, windowSec: 3600 }, fetchImpl);
      allowCrawl = Boolean(gate?.allowed);
    } catch { allowCrawl = false; }
    const result = await ensureVenueInfoForView(store, {
      name: venue,
      siteHint: url.searchParams.get("site"),
      city: url.searchParams.get("city"),
    }, { fetchImpl, env, allowCrawl }).catch(() => null);
    if (!result) {
      const info = await resolveVenueInfo(store, venue, fetchImpl)
        .catch(() => venueInfoFor(venue));
      return json({ ok: true, info, settled: true });
    }
    return json({ ok: true, ...result });
  }
  if (action === "check") {
    // Daily cron only (vercel.json). Requires CRON_SECRET env;
    // Vercel cron sends it as a Bearer token. Never public.
    const auth = cronAuthorized(request, env);
    if (!auth.ok)
      return apiError(auth.reason === "cron_unconfigured" ? 503 : 401,
        auth.reason, "Checker not available");
    const store = updatesStore(env);
    if (!store) return unconfigured();
    try {
      const stats = await runUpdatesCheck({ store, env });
      // Same daily run warms recently-searched cities — time-boxed
      // inside warmCityCache so total cron runtime stays sane.
      // Skipped when the checker spent its time budget, so the
      // route answers inside the platform timeout instead of
      // stacking warm-up on a long check (2026-12-21 timeout).
      const cache = stats.timedOut
        ? { warmed: 0, failures: 0, skipped: "checker_time_budget" }
        : await warmCityCache({
          store, env, sourceImpl: getSourceEvents,
        }).catch(() => ({ warmed: 0, failures: 1 }));
      // Same daily run: aggregate usage report for yesterday
      // (SoundCloud cap/breaker/fallbacks/cache/subscribers).
      // Dry-run logs to Redis until USAGE_REPORT_TO +
      // RESEND_API_KEY are set; never blocks the checker.
      const usage = await runUsageReport({
        store, env, subscribers: stats.subscribers,
      }).catch(() => ({ usageReport: "error" }));
      // Venue auto-discovery (lib/venue-discovery.js): budgeted
      // inside this same daily run, skipped when the checker spent
      // its time budget, never blocks the checker. Audit mode (the
      // unset default) probes + writes audit rows and publishes
      // nothing; serving needs ENCORE_VENUE_DISCOVERY=on.
      const discovery = stats.timedOut
        ? { skipped: "checker_time_budget" }
        : await runDiscovery({
          store, env,
          // Mine the shared city cache (Songkick+JamBase bodies
          // SEO/app traffic already warmed), never live lane calls
          // inside the checker budget.
          poolImpl: async (slug, place) => {
            const events = [];
            for (const source of ["songkick", "jambase"]) {
              const canon = canonicalizeSourceQuery(source, { ...place });
              if (canon.error || canon.unknownSource) continue;
              const hit = await readCityCache(store, canon.key, {})
                .catch(() => null);
              if (hit?.body?.events) events.push(...hit.body.events);
            }
            return events;
          },
        }).catch(() => ({ skipped: "run_failed" }));
      // Venue info crawl (lib/venue-info.js, layer 2): on-need only
      // (Kim, 2026-12-29) — this daily run touches just the venues
      // that are DUE (never attempted, or last attempt older than
      // the 45-day staleness window), capped per run so a backlog
      // drains incrementally. It never runs on page load; reads
      // serve registry + approved overlay only. Nothing the crawl
      // finds auto-publishes: verbatim quotes queue for review.
      const venueInfo = stats.timedOut
        ? { skipped: "checker_time_budget" }
        : await runVenueInfoCrawl({ store, env, limit: 36 })
          .catch(() => ({ skipped: "run_failed" }));
      return json({ ok: true, ...stats, cache, ...usage, discovery, venueInfo });
    } catch {
      return apiError(502, "check_failed", "Check failed");
    }
  }
  if (action === "status") {
    // Aggregate last-attempt diagnostic (status/errorName only,
    // no address/subject/body) so a silent send failure is
    // visible without dashboard access. Omitted when none yet.
    let lastEmailAttempt = null;
    const store = updatesStore(env);
    if (store && typeof fetchImpl === "function") {
      try {
        const raw = await Promise.race([
          redisCmd(store, ["GET", "encore:updates:last-send"], fetchImpl),
          new Promise((r) => setTimeout(() => r(null), 800)),
        ]);
        const d = raw ? JSON.parse(raw) : null;
        if (d && typeof d === "object") lastEmailAttempt = {
          at: String(d.at ?? ""), ok: Boolean(d.ok),
          status: Number(d.status) || 0,
          errorName: typeof d.errorName === "string" ? d.errorName : null,
          retriedDefaultFrom: Boolean(d.retriedDefaultFrom),
          fromCustom: Boolean(d.fromCustom),
        };
      } catch { /* diagnostic only; status must still answer */ }
    }
    return json({
      configured: Boolean(store),
      // UI copy honesty: only promise a confirmation email when
      // sending is actually configured (quoted/blank key is not).
      sendingConfigured: Boolean(cleanSecret(env?.RESEND_API_KEY)),
      ...(lastEmailAttempt ? { lastEmailAttempt } : {}),
    });
  }
  if (action === "outreach-optout") {
    // Signed-link confirm page; GET never mutates (scanners).
    const id = (url.searchParams.get("id") ?? "").replace(/[^a-z0-9-]/gi, "");
    const token = (url.searchParams.get("token") ?? "").replace(/[^a-f0-9]/gi, "");
    return htmlPage(
      `<h1 style="font-size:1.25rem">Stop Encore venue outreach?</h1>` +
        `<form method="post" action="/api/saved?updates=outreach-optout">` +
        `<input type="hidden" name="id" value="${id}">` +
        `<input type="hidden" name="token" value="${token}">` +
        `<button type="submit" style="background:#1db954;border:0;border-radius:999px;padding:.6rem 1.2rem;font-weight:700">Opt out</button>` +
        `</form>`,
    );
  }
  if (action === "unsubscribe" || action === "confirm") {
    const token = (url.searchParams.get("token") ?? "").replace(/[^a-f0-9]/gi, "");
    // Confirm page: GET never mutates (mail scanners prefetch links).
    const confirm = action === "confirm";
    return htmlPage(
      `<h1 style="font-size:1.25rem">${confirm
        ? "Confirm Encore email updates?"
        : "Stop Encore email updates?"}</h1>` +
        `<form method="post" action="/api/saved?updates=${action}">` +
        `<input type="hidden" name="token" value="${token}">` +
        `<button type="submit" style="background:#1db954;border:0;border-radius:999px;padding:.6rem 1.2rem;font-weight:700">${confirm ? "Confirm updates" : "Unsubscribe"}</button>` +
        `</form>`,
    );
  }
  if (!env?.ENCORE_CACHE) return apiError(501, "not_implemented", "Saved sync disabled (no ENCORE_CACHE binding); use localStorage");
  return json({ saved: [], note: "KV read not wired yet" });
}

async function readToken(request, url) {
  let token = url.searchParams.get("token") ?? "";
  if (!token) {
    const text = await request.text().catch(() => "");
    token = new URLSearchParams(text).get("token") ?? "";
    if (!token) {
      try { token = JSON.parse(text)?.token ?? ""; } catch { /* form body */ }
    }
  }
  return token;
}

export async function onRequestPost({ request, env, fetchImpl }) {
  const url = new URL(request.url);
  const action = url.searchParams.get("updates");
  const store = updatesStore(env);
  if (action === "count") {
    if (!sameSite(request)) return apiError(403, "forbidden", "Cross-site refused");
    const body = await request.json().catch(() => ({}));
    const k = ["browses","detail_views","saves","unsaves"].includes(body?.k) ? body.k : null;
    // Source bucket enum only (Weekly Intent attribution); the raw
    // referrer/URL never reaches the server. DNT/GPC not counted.
    const s = validSourceBucket(body?.s);
    // Weekly Intent integrity: bot UAs never count (matching
    // ticket clicks), and a generous per-caller ceiling stops
    // scripted save/browse inflation. Gate faults skip counting
    // only; the response stays ok so UX never breaks on analytics.
    if (k && store && request.headers.get("dnt") !== "1" &&
        request.headers.get("sec-gpc") !== "1" &&
        !isBotUserAgent(request.headers.get("user-agent"))) {
      const gate = await windowGate(store, request, "count", env,
        { limit: 240, windowSec: 3600 }, fetchImpl).catch(() => null);
      if (gate?.allowed)
        await countStats(store,
          s ? { [k]: 1, [`${k}_src_${s}`]: 1 } : { [k]: 1 }, { fetchImpl });
    }
    return json({ ok: true });
  }
  if (action === "admin-review") {
    const body = await request.json().catch(() => ({}));
    return handleAdminReview({ request, env, fetchImpl, body });
  }
  if (action === "admin-door-review") {
    const body = await request.json().catch(() => ({}));
    return handleAdminDoorReview({ request, env, fetchImpl, body });
  }
  if (action === "admin-venue-info-review") {
    const body = await request.json().catch(() => ({}));
    return handleAdminVenueInfoReview({ request, env, fetchImpl, body });
  }
  if (action === "admin-venue-info-crawl") {
    const body = await request.json().catch(() => ({}));
    return handleAdminVenueInfoCrawl({ request, env, fetchImpl, body });
  }
  if (action === "door-report") {
    // Attendee door report (stage 3): lands in the admin review
    // queue; nothing is public until approved there. No account,
    // no submitter identity collected. Same spam posture as
    // submit-show: same-site + JSON only, per-IP window limit,
    // honeypot, strict validation (lib/door-reports.js).
    if (!store) return unconfigured();
    if (doorReportsOff(env))
      return apiError(503, "submissions_off", "Reports are paused");
    if (!sameSite(request))
      return apiError(403, "forbidden", "Cross-site refused");
    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? ""))
      return apiError(415, "validation", "Content-Type must be application/json");
    try {
      const gate = await windowGate(store, request, "door-report", env,
        { limit: 5, windowSec: 3600 }, fetchImpl);
      if (!gate.allowed) return rateLimited(gate.retryAfterSec);
    } catch {
      return apiError(502, "store_unavailable", "Couldn't save that — try again");
    }
    let body;
    try { body = await request.json(); }
    catch { return apiError(400, "validation", "Invalid JSON"); }
    const valid = validateDoorReport(body);
    if (valid.honeypot) return json({ ok: true }); // silent drop
    if (valid.error) return apiError(400, "validation", valid.error);
    try {
      await storeDoorReport(store, valid.report, fetchImpl);
      await countStats(store, { door_reports_submitted: 1 }, { fetchImpl }).catch(() => {});
      return json({ ok: true, status: "pending-review" });
    } catch {
      return apiError(502, "store_unavailable", "Couldn't save that — try again");
    }
  }
  if (action === "admin-outreach") {
    // Allowlisted-ledger venue outreach, admin token only,
    // server-composed copy (lib/venue-outreach.js).
    const body = await request.json().catch(() => ({}));
    return handleAdminOutreach({ request, env, fetchImpl, body });
  }
  if (action === "outreach-optout") {
    if (!store) return unconfigured();
    const text = await request.text().catch(() => "");
    const params = new URLSearchParams(text);
    let id = params.get("id") ?? "", token = params.get("token") ?? "";
    if (!id) {
      try { const b = JSON.parse(text); id = b?.id ?? ""; token = b?.token ?? ""; }
      catch { /* form body */ }
    }
    // RFC 8058 one-click POSTs carry the signed link in the URL.
    id = id || (url.searchParams.get("id") ?? "");
    token = token || (url.searchParams.get("token") ?? "");
    const done = await recordOutreachOptOut(
      { env, store, fetchImpl, id, token }).catch(() => false);
    if ((request.headers.get("accept") ?? "").includes("text/html"))
      return htmlPage(`<p>${done
        ? "You're opted out. No more Encore outreach emails."
        : "That link didn't match. Reply no to the email and we'll stop."}</p>`);
    return json({ ok: true, optedOut: done });
  }
  if (action === "venue-claim" || action === "submit-show") {
    // Venue claim + show submission for review: verification
    // signals are gathered and scored (lib/venue-verify.js), a
    // human approves in the admin queue, only then does a show
    // publish. Contact info never public.
    if (!store) return unconfigured();
    if (venueSubmitOff(env))
      return apiError(503, "submissions_off", "Submissions are paused");
    if (!sameSite(request))
      return apiError(403, "forbidden", "Cross-site refused");
    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? ""))
      return apiError(415, "validation", "Content-Type must be application/json");
    try {
      const gate = await windowGate(store, request, "submit-show", env,
        { limit: 5, windowSec: 3600 }, fetchImpl);
      if (!gate.allowed) return rateLimited(gate.retryAfterSec);
    } catch {
      return apiError(502, "store_unavailable", "Couldn't save that — try again");
    }
    let body;
    try { body = await request.json(); }
    catch { return apiError(400, "validation", "Invalid JSON"); }
    if (action === "venue-claim") {
      const valid = validateClaim(body);
      if (valid.honeypot) return json({ ok: true }); // silent drop
      if (valid.error) return apiError(400, "validation", valid.error);
      try {
        const checks = await gatherSignals(
          { claim: valid.claim, show: null }, fetchImpl).catch(() => ({}));
        const claim = { ...valid.claim,
          verification: scoreVerification(checks) };
        await storeClaim(store, claim, fetchImpl);
        await countStats(store, { venue_claims: 1 }, { fetchImpl }).catch(() => {});
        return json({ ok: true, status: "pending-review",
          claimId: claim.id, tier: claim.verification.tier,
          signals: claim.verification.signals });
      } catch {
        return apiError(502, "store_unavailable", "Couldn't save that — try again");
      }
    }
    const valid = validateSubmission(body);
    if (valid.honeypot) return json({ ok: true }); // silent drop
    if (valid.error) return apiError(400, "validation", valid.error);
    try {
      const sub = valid.submission;
      const duplicate = await isDuplicateShow(store, sub, fetchImpl)
        .catch(() => false);
      const checks = await gatherSignals({
        claim: { venue: sub.venue, contactEmail: sub.contact,
          officialSite: sub.officialSite, calendarUrl: sub.calendarUrl },
        show: sub, duplicate,
      }, fetchImpl).catch(() => ({}));
      sub.verification = scoreVerification(checks);
      await storeSubmission(store, sub, fetchImpl);
      await countStats(store, { shows_submitted: 1 }, { fetchImpl }).catch(() => {});
      return json({ ok: true, status: "pending-review",
        tier: sub.verification.tier, signals: sub.verification.signals });
    } catch {
      return apiError(502, "store_unavailable", "Couldn't save that — try again");
    }
  }
  if (action === "subscribe") {
    if (!store) return unconfigured();
    if (!sameSite(request))
      return apiError(403, "forbidden", "Cross-site subscribe refused");
    const contentType = request.headers.get("content-type") ?? "";
    if (!/^application\/json\b/i.test(contentType))
      return apiError(415, "validation", "Content-Type must be application/json");
    try {
      // Per-IP first (counts invalid attempts too, so probing
      // burns the same budget), then per-email-hash.
      const ipGate = await windowGate(store, request, "subscribe", env,
        { limit: 10, windowSec: 3600 }, fetchImpl);
      if (!ipGate.allowed) return rateLimited(ipGate.retryAfterSec);
    } catch {
      return apiError(502, "store_unavailable", "Couldn't save that — try again");
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return apiError(400, "validation", "Invalid JSON");
    }
    const valid = validateSubscribe(body);
    if (valid.error) return apiError(400, "validation", valid.error);
    try {
      const emailHash = await sha256Hex(valid.email);
      const emailGate = await chargeWindowCounter(store,
        `subscribe:email:${emailHash.slice(0, 32)}`,
        { limit: 5, windowSec: 3600 }, fetchImpl);
      if (!emailGate.allowed) return rateLimited(emailGate.retryAfterSec);
      const subResult = await subscribe(store, valid, fetchImpl);
      const signupBucket = validSourceBucket(body?.s);
      // Count a submitted signup only when it created/changed a
      // record: repeat submits of the same favorites are not new
      // intent and would inflate source conversion. The response
      // stays constant either way (no enumeration oracle).
      if (subResult?.created || subResult?.changed)
        await countStats(store, signupBucket
          ? { signups_submitted: 1, [`signups_submitted_src_${signupBucket}`]: 1 }
          : { signups_submitted: 1 }, { fetchImpl }).catch(() => {});
      // Confirmation goes out immediately (UI says "check your
      // email"); cadence-gated inside, daily checker is the
      // retry path. Failure never changes the constant response.
      const confirmOutcome = await sendConfirmationIfDue({
        store, env, email: valid.email, fetchImpl,
      }).catch(() => "threw");
      // Aggregate outcome counter (no address): a silent
      // not_due/failed must be visible in stats, not just ok:true.
      await countStats(store, { [`email_confirm_${confirmOutcome}`]: 1 },
        { fetchImpl }).catch(() => {});
      // Constant response: created/existing/active/pending and
      // subscription count are never revealed (enumeration oracle).
      return json({ ok: true });
    } catch {
      return apiError(502, "store_unavailable", "Couldn't save that — try again");
    }
  }
  if (action === "confirm" || action === "unsubscribe") {
    if (!store) return unconfigured();
    // Token is the credential; no Origin gate (mail clients and
    // one-click unsubscribe POSTs send none). Rate-limited per IP
    // and per token-hash; counter faults fail open here — the
    // token check against the same store still gates the action,
    // and blocking a legitimate unsubscribe is the worse failure.
    try {
      // One-click unsubscribe POSTs come from mail-provider
      // shared IPs (RFC 8058), so unsubscribe gets a higher IP
      // ceiling; the per-token gate below still bounds abuse.
      const ipGate = await windowGate(store, request, action, env,
        { limit: action === "unsubscribe" ? 100 : 20, windowSec: 3600 },
        fetchImpl);
      if (!ipGate.allowed) return rateLimited(ipGate.retryAfterSec);
    } catch { /* fail open, see above */ }
    const token = await readToken(request, url);
    try {
      if (typeof token === "string" && /^[a-f0-9]{32,}$/.test(token)) {
        const tokenGate = await chargeWindowCounter(store,
          `${action}:token:${(await sha256Hex(token)).slice(0, 32)}`,
          { limit: 10, windowSec: 3600 }, fetchImpl).catch(() => null);
        if (tokenGate && !tokenGate.allowed)
          return rateLimited(tokenGate.retryAfterSec);
      }
      const wantsHtml = (request.headers.get("accept") ?? "").includes("text/html");
      if (action === "confirm") {
        const { confirmed, emailHash } = await confirmSubscription(store, token, fetchImpl);
        let welcome = "none";
        if (confirmed) {
          await countStats(store,{signups_confirmed:1},{fetchImpl}).catch(()=>{});
          // Immediate update: current upcoming dates for the
          // just-confirmed favorites, right now. Failure keeps
          // welcomePending set; the daily checker retries.
          welcome = await sendWelcomeUpdate({
            store, env, emailHash, fetchImpl,
          }).catch(() => "threw");
          await countStats(store, { [`email_welcome_${welcome}`]: 1 },
            { fetchImpl }).catch(() => {});
        }
        if (wantsHtml)
          return htmlPage(`<p>${confirmed
            ? welcome === "sent"
              ? "You're confirmed — check your email for the current upcoming dates for your favorites. We'll also email new-date alerts and a weekly favorites reminder."
              : "You're confirmed — we'll email you the current upcoming dates for your favorites, new-date alerts as they are announced, and a weekly favorites reminder."
            : "That link didn't match a pending subscription — it may already be confirmed."}</p>`);
        return json({ ok: true, confirmed });
      }
      const { removed } = await unsubscribe(store, token, fetchImpl);
      // Aggregate unsubscribe counter (was uncounted): only a real
      // removal counts, never a bad/already-used token.
      if (removed)
        await countStats(store, { unsubscribes: 1 }, { fetchImpl }).catch(() => {});
      if (wantsHtml) {
        return htmlPage(
          `<p>${removed ? "You're unsubscribed. No more Encore emails." : "That link didn't match a subscription — you may already be unsubscribed."}</p>`,
        );
      }
      return json({ ok: true, removed });
    } catch {
      return apiError(502, "store_unavailable",
        action === "confirm"
          ? "Couldn't confirm — try again"
          : "Couldn't unsubscribe — try again");
    }
  }
  return apiError(404, "not_found", "Unknown action");
}

export const onRequestPut = () => apiError(501, "not_implemented", "Saved sync write not wired yet");
