import { json, requireParams, outcomeCache, CACHE_POSITIVE_DAY } from "../../lib/http.js";
import { getSamplerDetailed, storefront } from "../../lib/itunes.js";
import { providerFlags, flagsFingerprint } from "../../lib/provider-flags.js";
// Stage A: all providers default OFF in prod (lib/provider-flags.js);
// with iTunes off this returns tracks:[] + sourcesChecked:[] and makes
// no upstream request. Degrade-don't-error: upstream failure = 200
// coverage:"none" + link-outs + sourcesUnavailable.
// Cache: client fp (from /api/health) only selects the cache bucket and
// is validated against server env — match keeps the cache headers,
// missing/mismatch is no-store so a stale/foreign bucket can never be
// poisoned or served after a flag flip. Gating never trusts fp.
// Header by body.status via the lib/http.js ladder
// (zz-sampler-cache-headers-1730): down (failure-empty incl.
// malformed upstream 200) 60s/no-SWR, empty (genuine/config) 3600s,
// partial/ok positive day. Failure-first in outcomeCache, so a
// populated-but-degraded body can never inherit the day TTL. This
// supersedes the audio-outcome 120s degraded tier on this route;
// legOutcomes remain the breaker-vote channel, not the TTL source.
export async function onRequestGet({ request, env }) {
  const { params, response } = requireParams(request, {
    artist: {}, city: { required: false }, country: { required: false, max: 2 },
    limit: { required: false, max: 2 }, fp: { required: false, max: 16 },
  });
  if (response) return response;
  const flags = providerFlags(env);
  const limit = Math.min(5, Math.max(1, Number(params.limit) || 5));
  const { body } = await getSamplerDetailed(params.artist, { country: storefront(params.country), limit, flags });
  const cache = params.fp !== flagsFingerprint(flags)
    ? "no-store"
    : outcomeCache({
        failed: body.status === "down",
        empty: body.status === "empty",
        positive: CACHE_POSITIVE_DAY,
      });
  return json(body, { cache });
}
