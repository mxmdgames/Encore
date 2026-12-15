import { json, requireParams, outcomeCache, CACHE_POSITIVE_DAY } from "../../lib/http.js";
import { getArtistInfoDetailed, storefront } from "../../lib/itunes.js";
import { providerFlags, flagsFingerprint } from "../../lib/provider-flags.js";
// iTunes metadata, exact-match only, gated by the iTunes provider flag
// (off by default in prod: info:null, no upstream request). No
// match/upstream fail = 200 {info:null} (shim hides the card) rather
// than spec-06's 404 — same UI outcome, no error noise in the
// per-artist meta fan-out. fp cache-bucket validation as in sampler.js.
// Header by internal status via the lib/http.js ladder
// (zz-sampler-cache-headers-1730): down 60s/no-SWR, empty and
// degraded (info with albums lookup failed) 3600s — degraded never
// inherits the day TTL — ok positive day. Supersedes the
// audio-outcome 120s degraded tier on this route. `status` in the
// body is additive; the shim ignores it.
export async function onRequestGet({ request, env }) {
  const { params, response } = requireParams(request, {
    artist: {}, city: { required: false }, country: { required: false, max: 2 },
    fp: { required: false, max: 16 },
  });
  if (response) return response;
  const flags = providerFlags(env);
  const fingerprint = flagsFingerprint(flags);
  const { info, status } = await getArtistInfoDetailed(params.artist, { country: storefront(params.country), flags });
  return json({ info, status, providers: flags, flagsFingerprint: fingerprint }, {
    cache: params.fp !== fingerprint
      ? "no-store"
      : outcomeCache({
          failed: status === "down",
          empty: status === "empty" || status === "degraded",
          positive: CACHE_POSITIVE_DAY,
        }),
  });
}
