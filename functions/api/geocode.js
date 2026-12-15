import { json, requireParams, methodNotAllowed } from "../../lib/http.js";
import { geocode } from "../../lib/geo.js";
import { apiDegraded, chargeCaller } from "../../lib/rate-limit.js";
// Typed city/ZIP -> Place + ambiguity candidates.
// Nominatim, US-scoped. Private/no-store for every status (geo-privacy
// step 3): typed text can be a home ZIP/neighbourhood, so it must never
// sit in a shared CDN or browser cache key; upstream cf caching is
// likewise off in lib/geo. This also subsumes the §4.3 rule that an
// "unavailable" body must never be cached. Residual: the query still
// travels in a GET query string, so host access-log retention remains
// a hosting-checklist item, not something this header can fix.
// HEAD never fans out (zz-rate-limit-spec-1715 §2.3).
export const onRequestHead = () => methodNotAllowed("GET");

export async function onRequestGet({ request, env, now }) {
  const { params, response } = requireParams(request, { query: {} });
  if (response) return response;
  // Per-caller geocode budget (spec §4 row 4) + kill switch (§7).
  // No caching/singleflight here by design: typed text must never be
  // stored, so the budget is the minting defense. Exhaustion returns
  // the degraded envelope, not an error, with a countdown.
  const nowMs = now ?? Date.now();
  if (apiDegraded(env))
    return json({ status: "unavailable", place: null, candidates: [],
      fetchedAt: new Date(nowMs).toISOString() },
      { cache: "private, no-store" });
  const gate = await chargeCaller(request, "geocode", 1, env, nowMs);
  if (!gate.allowed)
    return json({ status: "unavailable", place: null, candidates: [],
      retryAfterSeconds: gate.retryAfterSec,
      fetchedAt: new Date(nowMs).toISOString() },
      { cache: "private, no-store",
        headers: { "Retry-After": String(gate.retryAfterSec) } });
  // fetchedAt: per-invocation marker (additive) so a refill is provable
  // from the body; status discriminator rides through unchanged.
  return json({ ...(await geocode(params.query)), fetchedAt: new Date().toISOString() },
    { cache: "private, no-store" });
}
