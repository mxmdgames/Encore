import { json, requireParams, apiError, outcomeCache, CACHE_POSITIVE_DAY, rateLimited } from "../../lib/http.js";
import { getSamplerDetailed, storefront } from "../../lib/itunes.js";
import { providerFlags, flagsFingerprint } from "../../lib/provider-flags.js";
import {
  soundcloudAudio, bandcampAudio, parseStreamPageUrl, resolveNativeStream,
} from "../../lib/embeds.js";
import { apiDegraded, chargeCaller } from "../../lib/rate-limit.js";
import { normName } from "../../lib/itunes.js";
import { cachedResolution, resolutionKeyText } from "../../lib/resolution-cache.js";
import {
  countUsage, recordScError, scBreakerState, usageStore,
} from "../../lib/usage-meter.js";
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
export async function onRequestGet({ request, env, now }) {
  // Native-stream redirect (iOS autoplay fix): full tracks carry
  // audioUrl=/api/sampler?stream=1&url=<track page>; signed stream
  // URLs expire in hours while sampler bodies cache a day, so each
  // play re-resolves fresh here and 302s to the platform CDN.
  // parseStreamPageUrl is the SSRF/open-redirect guard (exact
  // SoundCloud/Bandcamp track-page shapes only; final host
  // allowlisted in lib/embeds.js). Provider flags gate it like the
  // sampler itself; failure is a plain 502 the client's audio error
  // path turns into the embed fallback.
  const raw = new URL(request.url).searchParams;
  if (raw.get("stream") === "1") {
    const parsed = parseStreamPageUrl(raw.get("url") ?? "");
    if (!parsed) return apiError(400, "validation", "Invalid stream url");
    const flags = providerFlags(env);
    if (!flags[parsed.provider] || apiDegraded(env))
      return apiError(404, "not_found", "Stream unavailable");
    const gate = await chargeCaller(request, "cost", 2, env, now ?? Date.now());
    if (!gate.allowed)
      return json(
        { error: { code: "rate_limited", message: "Slow down" } },
        { status: 429, headers: { "Retry-After": String(gate.retryAfterSec) } },
      );
    // SoundCloud daily-cap circuit breaker (lib/usage-meter.js):
    // open = no new SC stream resolutions today; the client's
    // audio-error path falls to embed/preview twins/next track,
    // so the playlist never goes silent. Bandcamp unaffected.
    // Metering fails open — Redis trouble never blocks playback.
    const store = usageStore(env);
    if (parsed.provider === "soundcloud") {
      const breaker = await scBreakerState(store, env,
        { nowMs: now ?? Date.now() });
      if (breaker.open) {
        await countUsage(store, { breaker_fallbacks: 1 },
          { nowMs: now ?? Date.now() });
        return apiError(502, "upstream", "Stream unavailable");
      }
      await countUsage(store, { sc_streams: 1 },
        { nowMs: now ?? Date.now() });
    }
    const stream = await resolveNativeStream(parsed.pageUrl, {
      onUpstreamError: parsed.provider === "soundcloud"
        ? () => { recordScError(store, { nowMs: now ?? Date.now() }); }
        : undefined,
    }).catch(() => null);
    if (!stream) return apiError(502, "upstream", "Stream unavailable");
    return new Response(null, {
      status: 302,
      headers: { Location: stream.url, "Cache-Control": "private, no-store" },
    });
  }
  const { params, response } = requireParams(request, {
    artist: {}, city: { required: false }, country: { required: false, max: 2 },
    limit: { required: false, max: 2 }, fp: { required: false, max: 16 },
  });
  if (response) return response;
  const gate = await chargeCaller(request, "scrape", 2, env, now ?? Date.now());
  if (!gate.allowed) return rateLimited(gate.retryAfterSec);
  const flags = providerFlags(env);
  const limit = Math.min(5, Math.max(1, Number(params.limit) || 5));
  // Shared resolution cache: track list (page URLs only, stream
  // redirects re-resolve at play) shared across users for 7d;
  // genuine empty 1d; down never cached here.
  const { body, cacheState } = await cachedResolution(env,
    resolutionKeyText("sampler", params.artist,
      { fp: flagsFingerprint(flags), extra: `${storefront(params.country)}|${limit}` }),
    () => resolveSampler(params, flags, limit, env, now),
    // Breaker-open bodies are preview-first degradations: never
    // cement them in the 7-day resolution cache.
    (b) => b.status === "down" || b.scBreakerOpen ? null
      : b.tracks.length ? "positive" : "negative");
  const cache = params.fp !== flagsFingerprint(flags) || body.scBreakerOpen
    ? "no-store"
    : outcomeCache({
        failed: body.status === "down",
        empty: body.status === "empty",
        positive: CACHE_POSITIVE_DAY,
      });
  return json(body, { cache, headers: { "X-Encore-Cache": cacheState } });
}

async function resolveSampler(params, flags, limit, env, now) {
  const store = usageStore(env);
  const nowMs = now ?? Date.now();
  const { body } = await getSamplerDetailed(params.artist, { country: storefront(params.country), limit, flags });
  // Artifact parity: SoundCloud/Bandcamp full-track embeds append after
  // iTunes previews (exact-artist guarded in lib/embeds.js).
  if (flags.soundcloud || flags.bandcamp) {
    const known = new Set(body.tracks.map((t) => normName(t.title)));
    // Circuit breaker: open -> skip the SoundCloud leg entirely;
    // iTunes previews (already in body) + Bandcamp fulls carry
    // the sampler, previews honestly labeled kind:"preview".
    const breaker = flags.soundcloud
      ? await scBreakerState(store, env, { nowMs })
      : { open: false };
    if (breaker.open) body.scBreakerOpen = true;
    const [sc, bc] = await Promise.all([
      flags.soundcloud && !breaker.open
        ? soundcloudAudio(params.artist, {
            onUpstreamError: () => { recordScError(store, { nowMs }); },
          }).catch(() => [])
        : [],
      flags.bandcamp ? bandcampAudio(params.artist, known).catch(() => []) : [],
    ]);
    await countUsage(store, {
      sc_resolutions: flags.soundcloud && !breaker.open ? 1 : 0,
      breaker_fallbacks: breaker.open ? 1 : 0,
      bandcamp_fulls: bc.filter((t) => t.kind === "full").length,
      itunes_previews: body.tracks.filter(
        (t) => t.source === "iTunes" && t.kind === "preview").length,
    }, { nowMs });
    const seen = new Set(body.tracks.map((t) => `${normName(t.title)}|${t.kind}`));
    // Full-track durations: Bandcamp/SoundCloud embeds expose none,
    // and the client needs duration to auto-advance the playlist
    // chain (Bandcamp has no end event). The iTunes twin of the
    // same recording carries trackTimeMillis — fill from it by
    // exact normalized title. No twin = stays null, no guessing.
    const twinDuration = new Map(
      body.tracks
        .filter((t) => t.durationSec > 0)
        .map((t) => [normName(t.title), t.durationSec]),
    );
    for (const t of [...sc, ...bc]) {
      if (!t.durationSec && twinDuration.has(normName(t.title)))
        t.durationSec = twinDuration.get(normName(t.title));
    }
    // No twin in the preview set: one targeted iTunes title lookup
    // per full track (exact artist + exact title, parallel, cached
    // with the day-TTL body). Still no match = duration stays null
    // and the client simply runs no end timer for that track.
    if (flags.itunes) {
      await Promise.all(
        [...sc, ...bc]
          .filter((t) => !t.durationSec)
          .map(async (t) => {
            try {
              const q = new URLSearchParams({
                term: `${params.artist} ${t.title}`,
                entity: "song", limit: "5",
                country: storefront(params.country),
              });
              const res = await fetch(`https://itunes.apple.com/search?${q}`, {
                signal: AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined,
              });
              if (!res.ok) return;
              const data = await res.json();
              const hit = (data.results ?? []).find(
                (r) =>
                  normName(r.trackName) === normName(t.title) &&
                  normName(r.artistName) === normName(params.artist) &&
                  r.trackTimeMillis > 0,
              );
              if (hit) t.durationSec = Math.round(hit.trackTimeMillis / 1000);
            } catch {
              // duration is an enhancement, never a failure
            }
          }),
      );
    }
    for (const t of [...sc, ...bc]) {
      const k = `${normName(t.title)}|${t.kind}`;
      if (seen.has(k)) continue;
      seen.add(k);
      body.tracks.push(t);
      if (!body.sourcesUsed.includes(t.source)) body.sourcesUsed.push(t.source);
    }
    if (body.tracks.length && body.status === "empty") body.status = "partial";
    if (body.tracks.length && body.coverage === "none") body.coverage = "partial";
  } else {
    await countUsage(store, {
      itunes_previews: body.tracks.filter(
        (t) => t.source === "iTunes" && t.kind === "preview").length,
    }, { nowMs });
  }
  return body;
}
