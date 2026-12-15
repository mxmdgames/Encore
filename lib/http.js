import { ENCORE_BUILD } from "./build-id.generated.js";

// Shared Pages Functions helpers. Web-standard only (no Node APIs) so handlers
// stay portable to Vercel. Envelope contract: degrade, don't error
// for upstream failures; errors only for validation/rate-limit/internal.
// Negative-cache TTL ladder (zz-negative-cache-fix-1645): failure 60s <
// genuine empty 3600s <= positive. No SWR on negatives (it would extend
// the outage/miss past its TTL). max-age=0 on failures so a same-browser
// retry can re-ask; the shared CDN entry enforces the 60s bound.
export const CACHE_FAIL_60 = "public, max-age=0, s-maxage=60";
export const CACHE_EMPTY_3600 = "public, max-age=60, s-maxage=3600";
export const CACHE_POSITIVE_DAY =
  "public, max-age=60, s-maxage=86400, stale-while-revalidate=3600";
// Failure wins over empty wins over positive — the precedence is the
// invariant that keeps the negative-cache inversion from recurring
// when a body is ever both populated and degraded
// (zz-sampler-cache-headers-1730 §4). Callers pass their positive
// tier; omitting it yields undefined, which json() defaults to
// no-store rather than inventing a TTL.
export const outcomeCache = ({ failed = false, empty = false, positive } = {}) =>
  failed ? CACHE_FAIL_60 : empty ? CACHE_EMPTY_3600 : positive;
// Photo clean-hit cap until the purge drill passes on the production
// hostname class (spec section 4.5). The cap is the TOTAL shared-cache
// window, s-maxage + stale-while-revalidate <= 86400 (F1: 86400+86400
// silently allowed ~48h stale). 82800 fresh + 3600 SWR keeps the 1h
// revalidation smoothing other routes use while making 86400 true.
// Restore after the drill is likewise a total: 2592000 (30d) incl.
// SWR (s-maxage=2556000 if SWR stays 3600), never 2592000 + SWR.
export const CACHE_PHOTO_HIT_CAPPED =
  "public, max-age=3600, s-maxage=82800, stale-while-revalidate=3600";
// Generic-positive photo hit (F3): split from the constant above so
// the 30d restore can NEVER apply to a generic name. Rule-6 ceiling
// is 604800 total (7d incl. SWR); held at today's 86400 total (no
// lift) until the generic gate/corroboration decision raises it, and
// then to at most 604800. Reachable today only via a PHOTO_OVERRIDES
// corrected URL (checked before the generic gate); the future
// multi-catalog corroboration path must use this constant too.
export const CACHE_PHOTO_GENERIC_HIT =
  "public, max-age=3600, s-maxage=82800, stale-while-revalidate=3600";
// Degraded photo hit (iTunes artwork while Wikipedia errored, F5):
// explicit constant, not the empty branch's fallthrough, so a ladder
// refactor cannot silently promote it to the hit cap. Same 3600
// value as CACHE_EMPTY_3600 by design (neg-cache spec section 3: a
// recovered Wikipedia must supersede it, so it is not cemented).
export const CACHE_PHOTO_DEGRADED_3600 = "public, max-age=60, s-maxage=3600";

export const json = (body, { status = 200, cache = "no-store", headers: extra } = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      // Extra headers first: core security/cache headers below always win.
      ...(extra ?? {}),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cache,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Encore-Build": ENCORE_BUILD,
    },
  });

// Shared 429 envelope for per-caller rate limits.
export const rateLimited = (retryAfterSec) =>
  json(
    { error: { code: "rate_limited", message: "Too many requests; try again shortly.", retryAfterSec } },
    { status: 429, cache: "no-store", headers: { "Retry-After": String(retryAfterSec) } },
  );

export const apiError = (status, code, message, issues) =>
  json({ error: { code, message, ...(issues ? { issues } : {}) } }, { status });

export const methodNotAllowed = (allow) =>
  new Response(JSON.stringify({ error: { code: "method_not_allowed", message: `Use ${allow}` } }), {
    status: 405,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Allow: allow,
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Encore-Build": ENCORE_BUILD,
    },
  });

// Generic 501 helper for a genuinely unwired optional route: 501 (not
// fake 200 data) so the client/UI can never mistake it for results.
// Currently unused — no route imports it. (/api/source/* is wired and
// returns 200 incl. down/timeout envelopes; /api/saved returns its
// own 501 via apiError above.)
export const notImplemented = (route, detail = {}) =>
  json({ error: { code: "not_implemented", message: `${route} adapter not wired yet` }, route, ...detail }, { status: 501 });

// Returns { params } or { response } (400). Caps mirror artifact zod limits.
export function requireParams(request, spec) {
  const url = new URL(request.url);
  if (url.search.length > 2048) return { response: apiError(400, "validation", "Query string too long") };
  const params = {}, issues = [];
  for (const [name, { required = true, max = 120 } = {}] of Object.entries(spec)) {
    const v = url.searchParams.get(name)?.trim() ?? "";
    if (required && !v) issues.push({ path: name, message: "required" });
    else if (v.length > max) issues.push({ path: name, message: `max ${max} chars` });
    else if (v) params[name] = v;
  }
  return issues.length ? { response: apiError(400, "validation", "Invalid query params", issues) } : { params };
}
