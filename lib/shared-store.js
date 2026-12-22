// Shared Upstash Redis REST store (one store, several tenants:
// email updates, city/resolution/verify caches, rate-limit
// buckets). Env names accepted: UPSTASH_REDIS_REST_URL/TOKEN
// (Upstash direct) or KV_REST_API_URL/TOKEN (Vercel Marketplace
// integration injects these). No env -> null -> every tenant
// degrades honestly (signup 503s, caches fall back to live
// scrape, limiter falls back to in-isolate buckets).
// Extracted from lib/updates.js so lib/rate-limit.js can share
// the store without an import cycle.

export function storeFromEnv(env) {
  const url = env?.UPSTASH_REDIS_REST_URL || env?.KV_REST_API_URL;
  const token = env?.UPSTASH_REDIS_REST_TOKEN || env?.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return { url: String(url).replace(/\/$/, ""), token };
}

/** One Redis command via Upstash REST. Throws on any fault. */
export async function redisCmd(store, command, fetchImpl = fetch) {
  const res = await fetchImpl(store.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${store.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    // Playback path must fail open fast, never hang on a store.
    signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(2500) : undefined,
  });
  if (!res.ok) throw new Error(`store ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error("store error");
  return data.result;
}
