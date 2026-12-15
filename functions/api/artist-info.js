import { json, requireParams, outcomeCache, CACHE_POSITIVE_DAY } from "../../lib/http.js";
import { getArtistInfoDetailed, storefront } from "../../lib/itunes.js";
import { providerFlags, flagsFingerprint } from "../../lib/provider-flags.js";
import { getArtistSchedule } from "../../lib/zz-source-adapters.js";
import {
  cacheStore, freshnessOf, readCityCache, refilterBody, writeCityCache,
} from "../../lib/city-cache.js";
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
  // Global artist schedule rides this function (?schedule=1) — Vercel
  // Hobby caps at 12 serverless functions and the tree is at the cap.
  // Exact-name Songkick resolution; ambiguous/no-exact returns
  // candidates, the pick re-asks with id+slug. Body status is the
  // contract (ok|empty|ambiguous|no_exact_match|down|timeout).
  if (new URL(request.url).searchParams.get("schedule") === "1") {
    const { params, response } = requireParams(request, {
      artist: { max: 120 }, schedule: { max: 2 },
      id: { required: false, max: 20 },
      slug: { required: false, max: 120 },
    });
    if (response) return response;
    // Shared cache (lib/city-cache.js): schedules change slowly;
    // same 24h TTL / fresh window / date re-filter as city pools.
    const store = cacheStore(env);
    const schedKey = `schedule|${params.artist.trim().toLowerCase()}|${params.id ?? ""}|${params.slug ?? ""}`;
    const nowMs = Date.now();
    if (store) {
      const hit = await readCityCache(store, schedKey, { nowMs });
      if (hit?.body && freshnessOf(hit.entry, nowMs).fresh) {
        const body = refilterBody(hit.body, { nowMs });
        return json({ ...body, cacheAgeSeconds:
          Math.max(0, Math.floor((nowMs - hit.entry.storedAt) / 1000)) }, {
          cache: outcomeCache({
            failed: false, empty: body.status !== "ok",
            positive: CACHE_POSITIVE_DAY,
          }),
          headers: { "X-Encore-Cache": "hit" },
        });
      }
    }
    const result = await getArtistSchedule(params.artist, {
      artistId: params.id ?? null,
      artistSlug: params.slug ?? null,
    });
    if (store)
      await writeCityCache(store, schedKey, result, {}, { nowMs });
    return json(result, {
      headers: { "X-Encore-Cache": store ? "miss" : "off" },
      cache: outcomeCache({
        failed: result.status === "down" || result.status === "timeout",
        empty: result.status !== "ok",
        positive: CACHE_POSITIVE_DAY,
      }),
    });
  }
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
