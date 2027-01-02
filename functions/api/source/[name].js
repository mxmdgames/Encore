// GET /api/source/<name>?city=&state=&start=&end=&q=&lat=&lng=&force=1
// One source per invocation (free tier: 10ms CPU / 50 subrequests); the
// client fans out in parallel and merges/dedupes (encore-api-shim.js).
// Adapters: lib/zz-source-adapters.js (Songkick/Ticketmaster/Eventbrite/
// StubHub/JamBase+festival-finder+suburbs/Dice, ported from the live app).
//
// Rate-limit / canonicalization layers (zz-rate-limit-spec-1715.md):
//  1. Canonicalize before keying (lib/source-canonical.js): unknown
//     params, param order, city/state spelling variants and coord
//     spellings collapse to one canonical key; invalid input (unknown
//     source incl. constructor/__proto__, impossible dates, end<start,
//     >180d horizon, empty-slug city, unallowlisted state) is refused
//     before any upstream work or key minting.
//  2. Per-caller budgets (lib/rate-limit.js): cost-weighted origin-miss
//     bucket + force bucket, keyed by ephemeral HMAC of the platform-
//     trusted client IP prefix; invalid traffic has its own bucket.
//     Cache/attempt hits charge 0. No IP is stored or logged.
//  3. Per-canonical-key attempt record + singleflight + outcome
//     backoff, composed with the 60s per-client force floor in
//     lib/force-refresh.js. Force=1 is the only force signal, is
//     consumed here, and can shorten a clean TTL after the 5m per-key
//     cooldown but never a degradation backoff (spec I3). Suppressed
//     force -> 429 force_refresh_suppressed + Retry-After (the shim
//     falls back to the normal cacheable lane); applied force ->
//     no-store + forceRefresh:"applied".
//  4. Global cold fan-out budget per isolate + the adapters' 403/429
//     circuit breaker (all six sources). Global exhaustion serves
//     stale / empty-degraded, never an error and never a fan-out.
// In-isolate scope honesty: no KV/DO store is provisioned yet, so
// layers 2-4 bound per isolate/PoP; platform edge ceilings (spec
// Tier A) remain a deploy-time rule. See zz-ratelimit-impl-2350.md.
//
// Honest-degrade contract: body always carries status ok|empty|down|
// timeout + notes. All statuses -> 200; the contract lives in body
// status, not HTTP status (zz-negative-cache-fix-1645 section 1).
// down/timeout -> CACHE_FAIL_60 (public, max-age=0, s-maxage=60): the
// outage is shared-cached for 60s instead of re-scraped per visitor,
// and the shim treats a fulfilled down/timeout lane exactly like a
// rejected one (sourcesFailed, no events) so it can never render as
// "no shows". Route + shim must ship together (new route + old shim
// would render an outage as empty); rollback is route-first to 502.
// Uptime checks must assert on body status, not HTTP status (use
// /api/health for liveness). Partial failure -> 200 degraded:true;
// the shim names it in sourcesDegraded. Gated/stale serves add
// retryAfterSeconds (and stale:true) so clients count down instead
// of spinning; fetchedAt always stays the real fetch time.
import {
  json, requireParams, apiError, methodNotAllowed, CACHE_FAIL_60,
} from "../../../lib/http.js";
import { getSourceEvents, SOURCES } from "../../../lib/zz-source-adapters.js";
import { is2dpCoord } from "../../../lib/geo.js";
import { checkForce, clientAddress, forceKeysFor } from "../../../lib/force-refresh.js";
import { canonicalizeSourceQuery } from "../../../lib/source-canonical.js";
import {
  apiDegraded, chargeCaller, chargeGlobalFanoutShared, fanoutCost,
  gateDecision, limiterMode, recordAttempt, refundCaller,
  refundGlobalFanout, singleflight,
} from "../../../lib/rate-limit.js";
import { incrementCounter } from "../../../lib/observability.js";
import { countUsage } from "../../../lib/usage-meter.js";
import { unknownLaneBounds } from "../../../lib/search-bounds.js";
import {
  acquireRefreshLock, cacheStore, freshnessOf, readCityCache,
  refilterBody, touchRecent, writeCityCache,
} from "../../../lib/city-cache.js";

const CACHE_CLEAN =
  "public, max-age=60, s-maxage=900, stale-while-revalidate=3600";
const CACHE_DEGRADED =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
const CACHE_STALE =
  "public, max-age=0, s-maxage=60, stale-while-revalidate=300";

// HEAD never fans out (spec §2.3): answered without upstream work.
export const onRequestHead = () => methodNotAllowed("GET");

function respond(body, { appliedForce = false, stale = false, retryAfterSec = null, cacheState = null, cacheControl = null } = {}) {
  const out = {
    ...body,
    ...(appliedForce ? { forceRefresh: "applied" } : {}),
    ...(stale ? { stale: true, degraded: true } : {}),
    ...(retryAfterSec != null ? { retryAfterSeconds: retryAfterSec } : {}),
  };
  const headers = {
    ...(appliedForce ? { "X-Encore-Force-Refresh": "applied" } : {}),
    ...(retryAfterSec != null ? { "Retry-After": String(retryAfterSec) } : {}),
    ...(cacheState ? { "X-Encore-Cache": cacheState } : {}),
  };
  if (appliedForce) return json(out, { cache: "no-store", headers });
  if (body.status === "down" || body.status === "timeout")
    return json(out, { cache: CACHE_FAIL_60, headers });
  if (stale) return json(out, { cache: CACHE_STALE, headers });
  return json(out, {
    // cacheControl overrides headers only, never the body: a stale
    // city-cache serve must not be re-cached at the edge on clean
    // terms, but it also must not gain stale/degraded body flags
    // (the shim would disclose it as a partial lane).
    cache: cacheControl ??
      (body.status === "ok" && !body.degraded ? CACHE_CLEAN : CACHE_DEGRADED),
    headers,
  });
}

const rateLimited = (retryAfterSec) => json(
  { error: { code: "rate_limited", message: "Too many requests; try again shortly.", retryAfterSec } },
  { status: 429, cache: "no-store", headers: { "Retry-After": String(retryAfterSec) } },
);

const forceSuppressed = (retryAfterSec) => json(
  { error: {
    code: "force_refresh_suppressed",
    message: "Listings were just refreshed; try again shortly.",
    retryAfterSec,
  } },
  { status: 429, cache: "no-store", headers: { "Retry-After": String(retryAfterSec) } },
);

export async function onRequestGet({ request, params, env, now, waitUntil }) {
  const nowMs = now ?? Date.now();
  const mode = limiterMode(env);
  const name = String(params.name || "").toLowerCase();

  // Invalid/unknown traffic budget (spec §4 row 8): charged on the
  // way out; exhaustion turns further 400/404s into 429s. Valid
  // traffic is unaffected (separate bucket).
  const invalid = async (response) => {
    const gate = await chargeCaller(request, "invalid", 1, env, nowMs);
    return gate.allowed ? response : rateLimited(gate.retryAfterSec);
  };

  if (!Object.hasOwn(SOURCES, name))
    return invalid(apiError(404, "not_found", `Unknown source: ${name}`));
  const { params: q, response } = requireParams(request, {
    city: { max: 80 },
    state: { required: false, max: 2 },
    start: { required: false, max: 10 },
    end: { required: false, max: 10 },
    q: { required: false, max: 80 },
    lat: { required: false, max: 12 },
    lng: { required: false, max: 12 },
    force: { required: false, max: 1 },
  });
  if (response) return invalid(response);
  if (q.lat != null && q.lng != null) {
    // >2dp is refused (400), never silently re-rounded (1622 §3): a
    // precise coordinate must not traverse logs/CDN keys. Only a
    // canonical 2dp public centroid may ride this URL.
    if (!is2dpCoord(q.lat) || !is2dpCoord(q.lng))
      return invalid(apiError(400, "validation", "lat/lng must be rounded to 2 decimal places",
        [{ path: "lat", message: "2dp max" }, { path: "lng", message: "2dp max" }]));
    const lat = Number(q.lat), lng = Number(q.lng);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
        !Number.isFinite(lng) || lng < -180 || lng > 180)
      return invalid(apiError(400, "validation", "lat/lng out of range",
        [{ path: "lat", message: "-90..90 / -180..180" }]));
  }

  // Layer 1: canonicalize (dates, state allowlist, city slug/suffix,
  // q/coord normalization, force consumption) before any keying.
  const canon = canonicalizeSourceQuery(name, q);
  if (canon.unknownSource)
    return invalid(apiError(404, "not_found", `Unknown source: ${name}`));
  if (canon.error)
    return invalid(apiError(400, "validation", canon.error.message, canon.error.issues));
  const { key, query, force } = canon;

  // Kill switch (spec §7): zero upstream, honest down envelope.
  // Counted per request turned away on its own series — not a lane
  // outcome (pre-gate/pre-singleflight; see lib/observability.js).
  // name is validated above, so it is always a LANES enum value.
  if (apiDegraded(env)) {
    incrementCounter("encore_api_degraded_total",
      { lane: name, surface: "hosting" });
    return json({
      source: SOURCES[name], status: "down", events: [], count: 0,
      degraded: true, reason: "api_degraded", notes: [],
      // Lane never ran: explicit all-null bounds paired with the
      // empty events served — unknown, never false/0 completeness
      // (search-bounds §2.1/D8). No-store, never attempt-recorded.
      laneBounds: unknownLaneBounds(),
      radiusApplied: false, latencyMs: 0,
      fetchedAt: new Date(nowMs).toISOString(),
      query: {
        city: query.city, state: query.state ?? null,
        start: query.start ?? null, end: query.end ?? null,
        q: query.q ?? null,
      },
    }, { cache: "no-store" });
  }

  // Layer 3 gate: fresh payload, stale-inside-backoff, force refusal,
  // or fan-out. A refused force keeps the 1645 contract (429 +
  // shim fallback to this same lane's cached payload).
  const gate = gateDecision(key, { force }, nowMs);
  if (gate.action === "refuse-force")
    return forceSuppressed(gate.retryAfterSec);
  // A clean/empty fresh gate payload serves immediately. A
  // down/degraded (or stale) gate record must never shadow a
  // fresh shared-cache entry another isolate/user already
  // scraped (audit MEDIUM 4): check Redis first, and only serve
  // the gate record when Redis has nothing.
  const gateBody = gate.action === "serve" ? gate.record.body : null;
  const gateShadows = gateBody &&
    (gate.stale || gateBody.status === "down" ||
     gateBody.status === "timeout" || gateBody.degraded);
  if (gateBody && !gateShadows)
    return respond(gateBody, {
      stale: gate.stale, retryAfterSec: gate.retryAfterSec,
      cacheState: "isolate",
    });

  // Shared server-side city cache (lib/city-cache.js): another
  // user's scrape of this city today serves here with zero fan-out
  // (charge 0, like a gate serve). Force bypasses the read.
  const store = cacheStore(env);
  if (store && !force) {
    const hit = await readCityCache(store, key, { nowMs });
    // Aggregate daily usage counters (lib/usage-meter.js);
    // fail-open, counts only.
    countUsage(store,
      hit?.body ? { city_cache_hits: 1 } : { city_cache_misses: 1 },
      { nowMs }).catch(() => {});
    if (hit?.body) {
      const { ageMs, fresh, remainingFreshMs } =
        freshnessOf(hit.entry, nowMs);
      const body = {
        ...refilterBody(hit.body, { nowMs, start: query.start ?? null }),
        cacheAgeSeconds: Math.max(0, Math.floor(ageMs / 1000)),
      };
      recordAttempt(key, hit.body, hit.entry.storedAt);
      touchRecent(store, hit.hash, { nowMs });
      if (!fresh) {
        // Stale-while-revalidate: serve now; one lock-holder
        // refreshes in the background. Register with waitUntil
        // (Cloudflare context / Vercel adapter) so the platform
        // keeps the invocation alive past the response — a bare
        // fire-and-forget promise is routinely killed on
        // serverless, leaving the stale entry (and its 120s lock)
        // in place. Daily cron warming stays the backstop.
        const refresh = (async () => {
          if (!(await acquireRefreshLock(store, hit.hash))) return;
          const freshBody = await getSourceEvents(name, query,
            { now: Date.now(), env });
          recordAttempt(key, freshBody, Date.now());
          await writeCityCache(store, key, freshBody,
            { source: name, query }, { nowMs: Date.now() });
        })().catch(() => {});
        if (typeof waitUntil === "function") waitUntil(refresh);
      }
      return respond(body, {
        cacheState: fresh ? "hit" : "stale",
        // Fresh hit: cap edge lifetime at the remaining fresh
        // window so the CDN copy cannot serve past it (then SWR
        // for up to 1h on top). A degraded hit (cached with its
        // flag, lib/city-cache.js) keeps CACHE_DEGRADED terms —
        // never clean terms for a partial lane. Stale serve:
        // CACHE_STALE terms — previously this fell through to
        // CACHE_CLEAN (s-maxage=900 + SWR=3600), re-caching a
        // >6h-old body at the edge as fresh and suppressing the
        // origin hits that trigger revalidation; with fetchedAt =
        // oldest lane (min), one such lane made the whole city
        // read stale.
        cacheControl: fresh
          ? hit.body.degraded
            ? CACHE_DEGRADED
            : `public, max-age=60, s-maxage=${Math.max(0, Math.min(900, Math.floor(remainingFreshMs / 1000)))}, stale-while-revalidate=3600`
          : CACHE_STALE,
      });
    }
  }
  if (gateBody)
    return respond(gateBody, {
      stale: gate.stale, retryAfterSec: gate.retryAfterSec,
      cacheState: "isolate",
    });

  // Fan-out, singleflighted per canonical key. The claim is
  // synchronous; budget checks run inside the leader so followers
  // share the leader's outcome (including a denial) instead of each
  // charging or fanning out.
  const { outcome } = singleflight(key, async () => {
    // Layer 2: per-caller cost (+ force) buckets. Charged only here,
    // on an actual origin miss; gated serves above charged 0 (I5).
    const cost = fanoutCost(name, { geocode: !query.state, force });
    const charged = []; // [routeClass, units] for refund on later denial
    const charge = async (routeClass, units) => {
      const res = await chargeCaller(request, routeClass, units, env, nowMs);
      if (res.allowed && mode === "enforce")
        charged.push([routeClass, units]);
      return res;
    };
    const refund = async () => {
      for (const [routeClass, units] of charged)
        await refundCaller(request, routeClass, units, env, nowMs)
          .catch(() => {});
      charged.length = 0;
    };
    const staleOr = (retryAfterSec, makeResponse) =>
      gate.record?.body
        ? respond(gate.record.body, { stale: true, retryAfterSec })
        : makeResponse();

    if (force) {
      const forceGate = await charge("force", 1);
      if (!forceGate.allowed)
        return staleOr(forceGate.retryAfterSec,
          () => rateLimited(forceGate.retryAfterSec));
    }
    const costGate = await charge("cost", cost);
    if (!costGate.allowed) {
      await refund();
      return staleOr(costGate.retryAfterSec,
        () => rateLimited(costGate.retryAfterSec));
    }
    // Layer 4: global cold fan-out budget. Exhaustion degrades to
    // stale / empty-degraded, never an error (spec §4 row 6).
    const globalGate = await chargeGlobalFanoutShared(nowMs, env);
    if (!globalGate.allowed) {
      await refund();
      // Stale serve keeps the recorded envelope's own laneBounds
      // paired with its events; only the synthetic empty below gets
      // explicit all-null bounds (lane never ran: unknown, never
      // false/0 — the shim reads this partial lane as answered, so
      // the nulls are what veto aggregate completeness).
      return staleOr(globalGate.retryAfterSec, () => json({
        source: SOURCES[name], status: "empty", events: [], count: 0,
        degraded: true, reason: "rate_limited", notes: ["global_budget"],
        laneBounds: unknownLaneBounds(),
        radiusApplied: false, latencyMs: 0,
        fetchedAt: new Date(nowMs).toISOString(),
        query: {
          city: query.city, state: query.state ?? null,
          start: query.start ?? null, end: query.end ?? null,
          q: query.q ?? null,
        },
        retryAfterSeconds: globalGate.retryAfterSec,
      }, { cache: "no-store",
           headers: { "Retry-After": String(globalGate.retryAfterSec) } }));
    }
    if (force) {
      // 60s per-client floor (lib/force-refresh.js), stamped only
      // once the fan-out is actually going ahead. Keys are epoch-
      // scoped HMACs (current + previous epoch, so hourly rotation
      // cannot shorten the floor); no raw IP/coords are stored.
      const floor = checkForce(await forceKeysFor({
        name, params: query, client: clientAddress(request), env, nowMs,
      }), nowMs);
      if (!floor.allowed) {
        await refund();
        // Global slot was consumed by a fan-out that will not run;
        // refund it the same way.
        await refundGlobalFanout(nowMs, env).catch(() => {});
        return forceSuppressed(floor.retryAfterSec);
      }
    }

    const body = await getSourceEvents(name, query, { now: nowMs, env });
    const record = recordAttempt(key, body, nowMs);
    // Populate the shared cache for the next user (successful
    // outcomes, degraded included — the flag rides the body;
    // silent on fault/oversize).
    if (store)
      await writeCityCache(store, key, body, { source: name, query }, { nowMs });
    const retryAfterSec = record.nextRetryAt > nowMs
      ? Math.max(1, Math.ceil((record.nextRetryAt - nowMs) / 1000))
      : null;
    return respond(body, {
      appliedForce: force, retryAfterSec,
      cacheState: force ? "bypass" : store ? "miss" : "off",
    });
  });
  // Followers receive a clone: a Response body can be read once, and
  // each request needs its own.
  const shared = await outcome;
  return shared.clone();
}
