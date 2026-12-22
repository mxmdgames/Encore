import { json, requireParams, apiError, outcomeCache, CACHE_POSITIVE_DAY, rateLimited } from "../../lib/http.js";
import { getSamplerDetailed, storefront } from "../../lib/itunes.js";
import { providerFlags, flagsFingerprint, nativeFlags } from "../../lib/provider-flags.js";
import {
  soundcloudAudio, bandcampAudio, parseStreamPageUrl, resolveNativeStream,
  isStreamHostOk,
} from "../../lib/embeds.js";
import { withSamplerCors, samplerPreflight } from "../../lib/cors.js";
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
// Cross-origin DJ deck (mxmdgames.github.io/Dj-deck, artifact
// previews) searches + remixes through this route: public catalog
// JSON and public stream bytes, no credentials — CORS wildcard in
// lib/cors.js, applied to every response below incl. errors.
export function onRequestOptions() {
  return samplerPreflight();
}

export async function onRequestGet({ request, env, now }) {
  return withSamplerCors(await samplerGet({ request, env, now }));
}

async function samplerGet({ request, env, now }) {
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
    if (!flags[parsed.provider] || !nativeFlags(env)[parsed.provider] || apiDegraded(env))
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
    // Byte-proxy mode (DJ remix/chop): a cross-origin fetch()
    // cannot follow the 302 into a no-CORS CDN, and WebAudio
    // decode needs the actual bytes — so when the caller is
    // cross-origin (Origin != this origin) or asks proxy=1, we
    // fetch the CDN file server-side and stream it back with
    // CORS. Encore's own <audio> plays send no Origin and keep
    // the cheap 302. SoundCloud is HLS-only for many tracks now:
    // proxy mode assembles plain (unencrypted) HLS fMP4 segments
    // into one decodable MP4 — see assembleHls below.
    const origin = request.headers.get("origin");
    const wantProxy =
      raw.get("proxy") === "1" ||
      (origin !== null && origin !== new URL(request.url).origin);
    const stream = await resolveNativeStream(parsed.pageUrl, {
      onUpstreamError: parsed.provider === "soundcloud"
        ? () => { recordScError(store, { nowMs: now ?? Date.now() }); }
        : undefined,
    }).catch(() => null);
    if (!stream) return apiError(502, "upstream", "Stream unavailable");
    if (!wantProxy)
      return new Response(null, {
        status: 302,
        headers: { Location: stream.url, "Cache-Control": "private, no-store" },
      });
    return proxyStreamBytes(stream, request, parsed, store, now);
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
      { fp: flagsFingerprint(flags), extra: `${storefront(params.country)}|${limit}|n${nativeFlags(env).soundcloud?1:0}${nativeFlags(env).bandcamp?1:0}` }),
    () => resolveSampler(params, flags, limit, env, now),
    // Breaker-open bodies are preview-first degradations: never
    // cement them in the 7-day resolution cache.
    (b) => b.status === "down" || b.scBreakerOpen || b.sourcesUnavailable?.length ? null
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

// Fetch the resolved CDN file and stream its bytes back. Guards:
// final URL (after redirects) must stay https on the stream-host
// allowlist; HLS playlists and oversize bodies are refused; Range
// is forwarded so audio-element seeking works through the proxy.
// The caller already passed provider flags, rate limit, and the
// SoundCloud circuit breaker in samplerGet.
const MAX_PROXY_BYTES = 80 * 1024 * 1024;
async function proxyStreamBytes(stream, request, parsed, store, now) {
  if (stream.streamType === "hls")
    return assembleHls(stream, parsed, store, now);
  const range = request.headers.get("range");
  const upstream = await fetch(stream.url, {
    headers: {
      "user-agent": "Mozilla/5.0 (compatible; EncoreSampler/1.0)",
      accept: "audio/*,*/*;q=0.8",
      ...(range ? { range } : {}),
    },
    signal: AbortSignal.timeout ? AbortSignal.timeout(25000) : undefined,
  }).catch(() => null);
  if (!upstream || (upstream.status !== 200 && upstream.status !== 206)) {
    if (parsed.provider === "soundcloud" && upstream &&
        (upstream.status === 429 || upstream.status >= 500))
      recordScError(store, { nowMs: now ?? Date.now() });
    return apiError(502, "upstream", "Stream unavailable");
  }
  let finalHost = "";
  try {
    const u = new URL(upstream.url || stream.url);
    if (u.protocol === "https:") finalHost = u.hostname;
  } catch { /* finalHost stays empty -> refused below */ }
  const contentType = upstream.headers.get("content-type") ?? "";
  const length = Number(upstream.headers.get("content-length")) || 0;
  if (
    !isStreamHostOk(finalHost) ||
    /mpegurl|vnd\.apple/i.test(contentType) ||
    length > MAX_PROXY_BYTES ||
    !upstream.body
  )
    return apiError(502, "upstream", "Stream unavailable");
  const headers = {
    "Content-Type": /^audio\//i.test(contentType) ? contentType : "audio/mpeg",
    "Cache-Control": "private, no-store",
    "Accept-Ranges": upstream.headers.get("accept-ranges") ?? "bytes",
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
  };
  for (const h of ["content-length", "content-range"]) {
    const v = upstream.headers.get(h);
    if (v) headers[h] = v;
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

// Plain-HLS assembly for the DJ byte proxy: SoundCloud serves
// many tracks only as unencrypted fMP4 HLS (init segment + .m4s
// media segments). Concatenated in playlist order they form one
// valid MP4 that decodeAudioData reads directly. Encrypted
// playlists (#EXT-X-KEY — DRM) are refused outright, every
// segment host must pass the stream allowlist, and segment count
// / total bytes are capped. This is the same plain stream the
// redirect mode already hands to <audio> on iOS, just assembled
// server-side because a playlist alone cannot decode cross-origin.
async function assembleHls(stream, parsed, store, now) {
  const fail = () => apiError(502, "upstream", "Stream unavailable");
  const playlistRes = await fetch(stream.url, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; EncoreSampler/1.0)" },
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
  }).catch(() => null);
  if (!playlistRes?.ok) {
    if (parsed.provider === "soundcloud" && playlistRes &&
        (playlistRes.status === 429 || playlistRes.status >= 500))
      recordScError(store, { nowMs: now ?? Date.now() });
    return fail();
  }
  const text = await playlistRes.text().catch(() => "");
  if (!text.includes("#EXTM3U") || text.includes("#EXT-X-KEY")) return fail();
  const urls = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#EXT-X-MAP:")) {
      const uri = trimmed.match(/URI="([^"]+)"/)?.[1];
      if (!uri) return fail();
      urls.push(uri);
    } else if (trimmed && !trimmed.startsWith("#")) {
      urls.push(trimmed);
    }
  }
  if (!urls.length || urls.length > 240) return fail();
  const absolute = [];
  for (const u of urls) {
    let parsedUrl;
    try { parsedUrl = new URL(u, stream.url); } catch { return fail(); }
    if (parsedUrl.protocol !== "https:" || !isStreamHostOk(parsedUrl.hostname))
      return fail();
    absolute.push(parsedUrl.href);
  }
  const chunks = new Array(absolute.length);
  let total = 0;
  for (let i = 0; i < absolute.length; i += 8) {
    const batch = await Promise.all(
      absolute.slice(i, i + 8).map(async (u) => {
        const res = await fetch(u, {
          headers: { "user-agent": "Mozilla/5.0 (compatible; EncoreSampler/1.0)" },
          signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
        }).catch(() => null);
        if (!res?.ok) return null;
        return new Uint8Array(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
      }),
    );
    for (let j = 0; j < batch.length; j++) {
      if (!batch[j]?.length) return fail();
      total += batch[j].length;
      if (total > MAX_PROXY_BYTES) return fail();
      chunks[i + j] = batch[j];
    }
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "audio/mp4",
      "Content-Length": String(total),
      "Cache-Control": "private, no-store",
      "Accept-Ranges": "none",
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
    },
  });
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
    const unavailable = [];
    // Deadline: previews are already in hand; a slow full-track leg
    // must never hold them hostage past the function budget.
    const byDeadline = (promise, name) => Promise.race([
      promise,
      new Promise((resolve) => setTimeout(() => { unavailable.push(name); resolve([]); }, 6000)),
    ]);
    const [sc, bc] = await Promise.all([
      flags.soundcloud && !breaker.open
        ? byDeadline(soundcloudAudio(params.artist, {
            onUpstreamError: () => { unavailable.push("SoundCloud"); recordScError(store, { nowMs }); },
          }).catch(() => { unavailable.push("SoundCloud"); return []; }), "SoundCloud")
        : [],
      flags.bandcamp ? byDeadline(bandcampAudio(params.artist, known).catch(() => { unavailable.push("Bandcamp"); return []; }), "Bandcamp") : [],
    ]);
    if (unavailable.length) body.sourcesUnavailable = [...new Set(unavailable)];
    // Native kill switch: drop native audioUrl, keep official embed.
    const native = nativeFlags(env);
    if (!native.soundcloud) for (const t of sc) { t.audioUrl = null; t.altAudioUrl = null; }
    if (!native.bandcamp) for (const t of bc) { t.audioUrl = null; t.altAudioUrl = null; }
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
    const twinPreview = new Map(body.tracks.filter((t) => t.kind === "preview" && t.audioUrl).map((t) => [normName(t.title), t.audioUrl]));
    for (const t of [...sc, ...bc]) {
      if (!t.durationSec && twinDuration.has(normName(t.title)))
        t.durationSec = twinDuration.get(normName(t.title));
      // Never silence: exact-title iTunes preview is the fallback
      // if the native full stream dies at play time.
      if (t.audioUrl && !t.altAudioUrl && twinPreview.has(normName(t.title))) {
        t.altAudioUrl = twinPreview.get(normName(t.title));
        t.altSource = "iTunes";
      }
    }
    // No twin in the preview set: one targeted iTunes title lookup
    // per full track (exact artist + exact title, parallel, cached
    // with the day-TTL body). Still no match = duration stays null
    // and the client simply runs no end timer for that track.
    if (flags.itunes && Date.now() - nowMs < 8000) {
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
