import {
  json, requireParams, rateLimited, CACHE_FAIL_60, CACHE_EMPTY_3600,
  CACHE_PHOTO_HIT_CAPPED, CACHE_PHOTO_GENERIC_HIT, CACHE_PHOTO_DEGRADED_3600,
} from "../../lib/http.js";
import { chargeCaller } from "../../lib/rate-limit.js";
import { getPhoto } from "../../lib/photos.js";
import { isGenericArtistName } from "../../lib/generic-gate.js";
import { providerFlags, flagsFingerprint } from "../../lib/provider-flags.js";
import {
  cachedResolution, resolutionKeyText,
} from "../../lib/resolution-cache.js";

// Shared resolution cache wrapper: photo URL positive 7d, genuine
// empty 1d, down/degraded never cached here (CDN ladder bounds
// those). fetchedAt is stamped at serve time, never cached.
async function resolvePhoto(env, artist, flags) {
  const { body, cacheState } = await cachedResolution(env,
    resolutionKeyText("photo", artist, { fp: flagsFingerprint(flags) }),
    () => getPhoto(artist, { flags }),
    (b) => b.status === "ok" && b.image ? "positive"
      : b.status === "empty" ? "negative" : null);
  return { body, cacheState };
}
// One artist/call; hotlink provider CDN, never proxy bytes.
// Negative-cache TTL ladder (zz-negative-cache-fix-1645 sections 3-4),
// keyed on getPhoto's status discriminator (failure != empty):
//   down     (no image, >=1 provider errored)  -> CACHE_FAIL_60
//   empty    (all consulted providers answered, no image; incl.
//             generic fail-closed)             -> CACHE_EMPTY_3600
//   degraded (iTunes artwork, Wikipedia errored)
//                                  -> CACHE_PHOTO_DEGRADED_3600 (explicit,
//             not empty fallthrough; same 3600 value by design)
//   ok       (clean hit, non-generic) -> CACHE_PHOTO_HIT_CAPPED:
//             total window s-maxage+SWR capped at 86400 until the
//             purge drill passes on the production hostname class;
//             only then restore 2592000 (30d total incl. SWR).
//   ok       (clean hit, generic) -> CACHE_PHOTO_GENERIC_HIT: split
//             constant, rule-6 ceiling 604800 total, so the 30d
//             restore can never apply to a generic positive.
//             Reachable today only via PHOTO_OVERRIDES (checked
//             before the generic gate in getPhoto); a future
//             corroboration path lands on this branch too.
// Rule-6 reconciliation (F4): generic negative stays 3600 (= rule-6
// 1h), but the NON-generic negative is also 3600 here, not rule-6's
// 7d — deliberate: the neg-cache ladder is the newer authority and
// 3600 is the safer/fresher direction, not a bug. Likewise the 86400
// total cap supersedes rule-6's 7d/30d positives until the gate lifts.
// Purge: the shim sends pv=<PHOTO_EPOCH> (src/encore-api-shim.js);
// the route ignores pv's value — it exists only to mint fresh CDN +
// browser keys when the epoch is bumped. See README purge runbook.
export async function onRequestGet({ request, env }) {
  const { params, response } = requireParams(request, {
    artist: {}, city: { required: false }, fp: { required: false, max: 16 },
    pv: { required: false, max: 8 },
  });
  if (response) return response;
  const flags = providerFlags(env);
  const { body, cacheState } = await resolvePhoto(env, params.artist, flags);
  // fp mismatch/missing overrides the ladder with no-store: a positive
  // branch must never serve/poison a bucket from another provider-flag
  // state (e.g. iTunes artwork after a kill).
  const cache = params.fp !== flagsFingerprint(flags)
    ? "no-store"
    : body.status === "down"
      ? CACHE_FAIL_60
      : body.status === "degraded"
        ? CACHE_PHOTO_DEGRADED_3600
        : body.status === "ok" && body.image
          ? (isGenericArtistName(params.artist)
            ? CACHE_PHOTO_GENERIC_HIT
            : CACHE_PHOTO_HIT_CAPPED)
          : CACHE_EMPTY_3600; // empty (incl. ok-without-image, impossible today)
  // fetchedAt: additive per-invocation marker so cache hits/refills and
  // the purge drill are provable from the body.
  return json({ ...body, fetchedAt: new Date().toISOString() },
    { cache, headers: { "X-Encore-Cache": cacheState } });
}

// Batch card images: one POST for a grid instead of per-card
// fan-out; pool of 4 over the shared resolution cache.
// Body {artists: string[<=36]} -> {images:[{artist,image}]}
export async function onRequestPost({ request, env, now }) {
  let payload;
  try { payload = await request.json(); } catch { payload = null; }
  const artists = Array.isArray(payload?.artists)
    ? [...new Set(payload.artists
        .filter((a) => typeof a === "string" && a.trim())
        .map((a) => a.trim().slice(0, 120)))].slice(0, 36)
    : [];
  if (!artists.length) return json({ images: [] }, { cache: "no-store" });
  const gate = await chargeCaller(request, "scrape",
    Math.ceil(artists.length / 3), env, now ?? Date.now());
  if (!gate.allowed) return rateLimited(gate.retryAfterSec);
  const flags = providerFlags(env);
  const out = new Array(artists.length).fill(null);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, artists.length) }, async () => {
      while (next < artists.length) {
        const i = next++;
        try {
          const { body } = await resolvePhoto(env, artists[i], flags);
          if (body?.image) out[i] = { artist: artists[i], image: body.image };
        } catch { /* fallback tile */ }
      }
    }));
  return json({ images: out.filter(Boolean) }, { cache: "no-store" });
}
