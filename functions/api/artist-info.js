import { json, requireParams, outcomeCache, CACHE_POSITIVE_DAY, rateLimited } from "../../lib/http.js";
import { chargeCaller } from "../../lib/rate-limit.js";
import { getArtistInfoDetailed, storefront } from "../../lib/itunes.js";
import { providerFlags, flagsFingerprint } from "../../lib/provider-flags.js";
import { getArtistSchedule } from "../../lib/zz-source-adapters.js";
import {
  cacheStore, freshnessOf, readCityCache, refilterBody, writeCityCache,
} from "../../lib/city-cache.js";
import {
  cachedResolution, resolutionKeyText,
  IDENTITY_POSITIVE_TTL_SEC, IDENTITY_NEGATIVE_TTL_SEC,
} from "../../lib/resolution-cache.js";
import { resolveListenMore } from "../../lib/listen-more.js";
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
export async function onRequestGet({ request, env, now }) {
  // Listen-more direct profiles ride this function (?listen=1) — same
  // 12-function cap. Exact/dominance iTunes -> Apple direct; identity
  // chain (Wikidata Apple-ID join -> MusicBrainz, plus a
  // MusicBrainz-direct fallback corroborated by the same Apple ID)
  // -> Spotify oEmbed exact -> Spotify direct; anything
  // uncorroborated is a search fallback (lib/listen-more.js,
  // lib/artist-identity.js). Always 200 with usable links; degraded
  // (upstream failure behind a missing direct link) short-caches and
  // is never stored in the shared resolution cache. Identity
  // resolutions cache 30d positive / 7d negative in the shared
  // store (info/sampler keep 7d/1d); the multi-leg chain, including
  // rate-limited MusicBrainz, runs once per artist per TTL window,
  // never per page load beyond this existing route behavior.
  if (new URL(request.url).searchParams.get("listen") === "1") {
    const { params, response } = requireParams(request, {
      artist: { max: 120 }, listen: { max: 2 },
      country: { required: false, max: 2 },
    });
    if (response) return response;
    const gate = await chargeCaller(request, "scrape", 2, env, now ?? Date.now());
    if (!gate.allowed) return rateLimited(gate.retryAfterSec);
    const flags = providerFlags(env);
    const fingerprint = flagsFingerprint(flags);
    const { body, cacheState } = await cachedResolution(env,
      resolutionKeyText("listen", params.artist,
        { fp: fingerprint, extra: storefront(params.country) }),
      () => resolveListenMore(params.artist,
        { country: storefront(params.country), flags }),
      (b) => b.degraded ? null
        : b.status === "ok" ? "positive" : "negative",
      { positiveTtlSec: IDENTITY_POSITIVE_TTL_SEC,
        negativeTtlSec: IDENTITY_NEGATIVE_TTL_SEC });
    return json(body, {
      cache: outcomeCache({
        failed: body.degraded,
        empty: body.status !== "ok",
        positive: CACHE_POSITIVE_DAY,
      }),
      headers: { "X-Encore-Cache": cacheState },
    });
  }
  // Global artist schedule rides this function (?schedule=1) — Vercel
  // Hobby caps at 12 serverless functions and the tree is at the cap.
  // Exact-name Songkick+JamBase union; ambiguous returns
  // candidates, the pick re-asks with id+slug. Body status is the
  // contract (ok|empty|ambiguous|no_exact_match|down|timeout).
  if (new URL(request.url).searchParams.get("schedule") === "1") {
    const { params, response } = requireParams(request, {
      artist: { max: 120 }, schedule: { max: 2 },
      id: { required: false, max: 20 },
      slug: { required: false, max: 120 },
    });
    if (response) return response;
    const gate = await chargeCaller(request, "scrape", 6, env, now ?? Date.now());
    if (!gate.allowed) return rateLimited(gate.retryAfterSec);
    // Shared cache (lib/city-cache.js): schedules change slowly;
    // same 24h TTL / fresh window / date re-filter as city pools.
    const store = cacheStore(env);
    const schedKey = `schedule2|${params.artist.trim().toLowerCase()}|${params.id ?? ""}|${params.slug ?? ""}`;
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
      env,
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
  const { body, cacheState } = await cachedResolution(env,
    resolutionKeyText("info", params.artist,
      { fp: fingerprint, extra: storefront(params.country) }),
    () => getArtistInfoDetailed(params.artist,
      { country: storefront(params.country), flags }),
    (b) => b.status === "ok" ? "positive"
      : b.status === "empty" ? "negative" : null);
  const { info, status } = body;
  return json({ info, status, providers: flags, flagsFingerprint: fingerprint }, {
    cache: params.fp !== fingerprint
      ? "no-store"
      : outcomeCache({
          failed: status === "down",
          empty: status === "empty" || status === "degraded",
          positive: CACHE_POSITIVE_DAY,
        }),
    headers: { "X-Encore-Cache": cacheState },
  });
}

// Batch card meta (optimization batch): one POST for a grid of
// artists instead of per-card fan-out. Server-side pool of 4 over
// the shared resolution cache, so repeat grids are Redis reads.
// Body: {artists: string[<=36]} -> {meta:[{artist,genre,artwork}]}
// (only found entries, same contract as shim getArtistMeta).
export async function onRequestPost({ request, env, now }) {
  let payload;
  try { payload = await request.json(); } catch { payload = null; }
  const artists = Array.isArray(payload?.artists)
    ? [...new Set(payload.artists
        .filter((a) => typeof a === "string" && a.trim())
        .map((a) => a.trim().slice(0, 120)))].slice(0, 36)
    : [];
  if (!artists.length)
    return json({ meta: [] }, { cache: "no-store" });
  const gate = await chargeCaller(request, "scrape",
    Math.ceil(artists.length / 3), env, now ?? Date.now());
  if (!gate.allowed) return rateLimited(gate.retryAfterSec);
  const flags = providerFlags(env);
  const fingerprint = flagsFingerprint(flags);
  const out = new Array(artists.length).fill(null);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, artists.length) }, async () => {
      while (next < artists.length) {
        const i = next++;
        const artist = artists[i];
        try {
          const { body } = await cachedResolution(env,
            resolutionKeyText("info", artist,
              { fp: fingerprint, extra: storefront(null) }),
            () => getArtistInfoDetailed(artist,
              { country: storefront(null), flags }),
            (b) => b.status === "ok" ? "positive"
              : b.status === "empty" ? "negative" : null);
          const info = body?.info;
          if (info && (info.genre || info.artwork))
            out[i] = { artist, genre: info.genre ?? null,
              artwork: info.artwork ?? null };
        } catch { /* card keeps fallback */ }
      }
    }));
  return json({ meta: out.filter(Boolean), providers: flags,
    flagsFingerprint: fingerprint }, { cache: "no-store" });
}
