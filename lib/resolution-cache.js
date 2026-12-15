// Shared artist-resolution cache (Kim optimization batch, 2026-12-15):
// identity match, genre, photo URL, and sampler track lists barely
// change, so resolve once in Upstash and share across every user
// instead of re-asking iTunes/SoundCloud/Bandcamp/Wikipedia per
// visitor. Signed stream URLs are NEVER stored: sampler bodies carry
// only the /api/sampler?stream=1 redirect (page URL), which
// re-resolves fresh at play time.
//
// TTLs: positive 7d (identity/genre/photo/tracklist), genuine
// negative ("checked, nothing found") 1d, failures (down/degraded)
// are not cached here at all — the CDN negative ladder already
// bounds those, and cementing an outage for a day would be a lie.
// Keys are SHA-256 of kind|flagsFingerprint|normalized artist|extra
// so a provider-flag flip orphans old entries exactly like the CDN
// fp buckets. No user data in keys or values. Any store fault falls
// back to live resolution; cache faults never break playback.
import { cacheHash, cacheStore } from "./city-cache.js";

export const RESOLUTION_POSITIVE_TTL_SEC = 7 * 24 * 3600;
export const RESOLUTION_NEGATIVE_TTL_SEC = 24 * 3600;
export const RESOLUTION_MAX_VALUE_BYTES = 256 * 1024;

const entryKey = (hash) => `encore:resolve:v1:${hash}`;

export const normalizeArtistKey = (artist) =>
  String(artist ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export function resolutionKeyText(kind, artist, { fp = "", extra = "" } = {}) {
  return `resolve:${kind}|${fp}|${normalizeArtistKey(artist)}|${extra}`;
}

async function redis(store, command, fetchImpl = fetch) {
  const res = await fetchImpl(store.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${store.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!res.ok) throw new Error(`store ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error("store error");
  return data.result;
}

/** -> {body, negative, ageSec} | null. Fault/miss/expired -> null. */
export async function readResolution(store, keyText, { fetchImpl, nowMs } = {}) {
  if (!store) return null;
  try {
    const hash = await cacheHash(keyText);
    const raw = await redis(store, ["GET", entryKey(hash)], fetchImpl);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || typeof entry.storedAt !== "number" || !("body" in entry))
      return null;
    const ttlMs = (entry.negative
      ? RESOLUTION_NEGATIVE_TTL_SEC
      : RESOLUTION_POSITIVE_TTL_SEC) * 1000;
    const ageMs = (nowMs ?? Date.now()) - entry.storedAt;
    if (ageMs >= ttlMs) return null;
    return {
      body: entry.body,
      negative: Boolean(entry.negative),
      ageSec: Math.max(0, Math.floor(ageMs / 1000)),
    };
  } catch {
    return null;
  }
}

/** Silent on fault/oversize. negative=true uses the 1d TTL. */
export async function writeResolution(store, keyText, body,
  { negative = false, fetchImpl, nowMs } = {}) {
  if (!store || body == null) return false;
  try {
    const hash = await cacheHash(keyText);
    const value = JSON.stringify({
      storedAt: nowMs ?? Date.now(), negative: Boolean(negative), body,
    });
    if (value.length > RESOLUTION_MAX_VALUE_BYTES) return false;
    const ttl = negative
      ? RESOLUTION_NEGATIVE_TTL_SEC : RESOLUTION_POSITIVE_TTL_SEC;
    await redis(store,
      ["SET", entryKey(hash), value, "EX", String(ttl)], fetchImpl);
    return true;
  } catch {
    return false;
  }
}

/** Read-through helper: classify(body) -> "positive"|"negative"|null
 *  (null = don't cache, e.g. down/degraded). Returns
 *  {body, cacheState: "hit"|"miss"|"off"}. */
export async function cachedResolution(env, keyText, resolve, classify,
  { fetchImpl, nowMs } = {}) {
  const store = cacheStore(env);
  if (!store) return { body: await resolve(), cacheState: "off" };
  const hit = await readResolution(store, keyText, { fetchImpl, nowMs });
  if (hit) return { body: hit.body, cacheState: "hit" };
  const body = await resolve();
  const kind = classify(body);
  if (kind)
    await writeResolution(store, keyText, body,
      { negative: kind === "negative", fetchImpl, nowMs });
  return { body, cacheState: "miss" };
}
