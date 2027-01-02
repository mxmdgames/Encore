// Shared server-side city cache (2026-12-15): a city scraped
// today is cached in Upstash so every other user reuses it instead
// of re-scraping six sources per visitor. Entries expire after
// 24h; the next search re-scrapes. The daily 9 AM Phoenix cron
// (email checker) also warms recently-searched cities.
//
// Layering: CDN (s-maxage 900) -> in-isolate attempt gate (15m) ->
// THIS shared cache -> live scrape. Redis down/unconfigured falls
// back to exactly the pre-cache behavior; cache faults never break
// browse and never surface as errors.
//
// Freshness vs savings: Redis TTL is the owner's 24h. Inside it, a clean
// payload is "fresh" for 6h (1h for genuine empty — a new show
// appearing in an empty city matters sooner). Past fresh but inside
// 24h it serves stale-labeled (X-Encore-Cache: stale + body
// cacheAgeSeconds; fetchedAt stays the real scrape time) while one
// lock-holder refreshes in the background. Date-sensitive filtering
// re-applies at serve time: events that have ended are dropped, so
// yesterday's "tonight" can never render as tonight. Prices/sold-out
// can lag up to the fresh window — the same honesty class as the
// existing 15m CDN + 1h SWR, widened deliberately for CPU savings;
// force-refresh still bypasses.
//
// Privacy: keys are SHA-256 of the canonical query key (which can
// carry 2dp coords / q) — no plaintext coords, no user identifiers,
// no emails anywhere in keys or values. The value carries the
// public query echo (city/state/dates/q, never coords) plus the
// adapter query needed for cron warming; coords inside it are the
// already-public 2dp centroid the client itself sent. Recent-city
// index is a sorted set of entry hashes + last-access scores only.
//
// Size: Phoenix's six sources are ~407KB raw JSON, ~40KB gzipped.
// Values are gzip+base64, capped at 512KB stored; oversize payloads
// simply aren't cached. At ~40KB/city-day, 250MB free tier holds
// thousands of city-days; 24h TTL + 7d index prune keep it bounded
// with eviction off.
import { updatesStore } from "./updates.js";
import { canonicalizeSourceQuery } from "./source-canonical.js";

export const CACHE_TTL_SEC = 24 * 3600; // owner-set: expire after 24h
export const CACHE_FRESH_MS = 6 * 3600_000; // clean payload fresh window
export const CACHE_FRESH_EMPTY_MS = 3600_000; // genuine empty: 1h
export const CACHE_MAX_VALUE_BYTES = 512 * 1024;
export const RECENT_KEY = "encore:cache:recent";
// Hard cap on the recent index: cache minting (many distinct
// city/query keys) must not grow it without bound (audit
// MEDIUM 5). Oldest-access entries fall off by rank.
export const RECENT_CAP = 500;
export const RECENT_WINDOW_MS = 7 * 24 * 3600_000;
export const WARM_CAPS = { entries: 24, budgetMs: 15_000 };

// Standing prewarm metros (optimization batch): first visitor of
// the day to a major city should never pay a scrape. Phoenix warms
// daily (default place); three more rotate by day-of-year so the
// whole list cycles within existing caps/budget — recently-searched
// entries always go first. Centroids are public 2dp city centers
// (same shape geocode mints); a user whose geocode centroid differs
// simply misses this entry and scrapes/caches their own key.
export const PREWARM_CITIES = [
  { city: "Phoenix", state: "AZ", lat: "33.45", lng: "-112.07" },
  { city: "Los Angeles", state: "CA", lat: "34.05", lng: "-118.24" },
  { city: "New York", state: "NY", lat: "40.71", lng: "-74.01" },
  { city: "Chicago", state: "IL", lat: "41.88", lng: "-87.63" },
  { city: "Austin", state: "TX", lat: "30.27", lng: "-97.74" },
  { city: "Nashville", state: "TN", lat: "36.16", lng: "-86.78" },
  { city: "Denver", state: "CO", lat: "39.74", lng: "-104.99" },
  { city: "Seattle", state: "WA", lat: "47.61", lng: "-122.33" },
  { city: "Atlanta", state: "GA", lat: "33.75", lng: "-84.39" },
  { city: "Miami", state: "FL", lat: "25.76", lng: "-80.19" },
];
export const PREWARM_SOURCES = [
  "songkick", "eventbrite", "stubhub", "jambase", "dice", "ticketweb",
];
export function prewarmCitiesForDay(nowMs) {
  const day = Math.floor(nowMs / 86_400_000);
  const rest = PREWARM_CITIES.slice(1);
  const start = ((day * 3) % rest.length + rest.length) % rest.length;
  const rotated = [0, 1, 2].map((i) => rest[(start + i) % rest.length]);
  return [PREWARM_CITIES[0], ...rotated];
}

const entryKey = (hash) => `encore:cache:v1:${hash}`;
const lockKey = (hash) => `encore:cache:lock:${hash}`;

export async function cacheHash(text) {
  const buf = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function cacheStore(env) {
  return updatesStore(env); // same Upstash store/env names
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

// gzip+base64 via web-standard streams (Node 24 + Cloudflare both
// provide CompressionStream); plain fallback if unavailable.
async function encodeBody(body) {
  const raw = JSON.stringify(body);
  try {
    const stream = new Blob([raw]).stream()
      .pipeThrough(new CompressionStream("gzip"));
    const buf = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000)
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { enc: "gz", data: btoa(bin) };
  } catch {
    return { enc: "raw", data: raw };
  }
}

async function decodeBody(entry) {
  if (entry.enc === "raw") return JSON.parse(entry.data);
  const bin = atob(entry.data);
  const buf = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const stream = new Blob([buf]).stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text());
}

/** Successful outcomes cache, degraded included: a degraded body
 *  is a real fetch with real events, and its envelope carries the
 *  degraded flag + notes verbatim, so a cache serve discloses the
 *  partial lane exactly like a live serve does. Refusing degraded
 *  bodies made structurally-degraded lanes unrefreshable (StubHub
 *  coordless drops, JamBase suburb parse notes, one dead venue
 *  feed): their entries could never be (re)written, so they sat
 *  permanently missing/stale in the SEO lane accounting and a
 *  flagship guide page pinned at "partial, stale" (2027-01-01).
 *  Down/timeout bodies still never cache: they carry no events,
 *  and their 60s CDN negative cache + attempt backoff already
 *  handle outages. */
export const cacheableBody = (body) =>
  body && (body.status === "ok" || body.status === "empty") &&
  Array.isArray(body.events);

/** Drop events that have ended by serve time. Event dates are
 *  venue-local YYYY-MM-DD; drop only when endDate/date is before
 *  yesterday (UTC) so a timezone edge can never kill tonight's
 *  show early — the client applies its own same-day rules. Also
 *  honor an explicit query start. Returns a copy; count recomputed. */
export function refilterBody(body, { nowMs, start = null } = {}) {
  const yesterday = new Date(nowMs - 86_400_000).toISOString().slice(0, 10);
  const floor = start && start > yesterday ? start : yesterday;
  const events = body.events.filter((e) => {
    const end = e.endDate || e.date;
    return !end || end >= floor;
  });
  if (events.length === body.events.length) return body;
  return { ...body, events, count: events.length };
}

export function freshnessOf(entry, nowMs) {
  const ageMs = nowMs - entry.storedAt;
  const freshMs = entry.bodyStatus === "empty"
    ? CACHE_FRESH_EMPTY_MS : CACHE_FRESH_MS;
  return {
    ageMs, freshMs,
    // Time left in the fresh window (<=0 once stale): lets callers cap
    // downstream CDN s-maxage so an edge copy can never outlive the
    // fresh window it was minted in.
    remainingFreshMs: freshMs - ageMs,
    fresh: ageMs < freshMs, expired: ageMs >= CACHE_TTL_SEC * 1000,
  };
}

/** Read entry for canonical key. -> {hash, entry, body} | null.
 *  Any store fault -> null (fall back to live scrape). */
export async function readCityCache(store, canonKey, { fetchImpl, nowMs } = {}) {
  if (!store) return null;
  try {
    const hash = await cacheHash(canonKey);
    const raw = await redis(store, ["GET", entryKey(hash)], fetchImpl);
    if (!raw) return { hash, entry: null, body: null };
    const entry = JSON.parse(raw);
    if (!entry || typeof entry.storedAt !== "number" || !entry.data)
      return { hash, entry: null, body: null };
    const { expired } = freshnessOf(entry, nowMs ?? Date.now());
    if (expired) return { hash, entry: null, body: null };
    return { hash, entry, body: await decodeBody(entry) };
  } catch {
    return null;
  }
}

/** Write entry + touch recent index. Silent on any fault/oversize.
 *  meta: {source, query} — adapter query for cron warming. */
export async function writeCityCache(store, canonKey, body, meta,
  { fetchImpl, nowMs } = {}) {
  if (!store || !cacheableBody(body)) return false;
  try {
    const hash = await cacheHash(canonKey);
    const { enc, data } = await encodeBody(body);
    const entry = {
      storedAt: nowMs ?? Date.now(),
      bodyStatus: body.status,
      source: meta?.source ?? null,
      query: meta?.query ?? null,
      canonKey, // needed to re-key on warm; hashed at rest in key,
      // value holds only public query fields + 2dp centroid
      enc, data,
    };
    const value = JSON.stringify(entry);
    if (value.length > CACHE_MAX_VALUE_BYTES) return false;
    await redis(store,
      ["SET", entryKey(hash), value, "EX", String(CACHE_TTL_SEC)], fetchImpl);
    await redis(store,
      ["ZADD", RECENT_KEY, String(entry.storedAt), hash], fetchImpl);
    await redis(store,
      ["ZREMRANGEBYRANK", RECENT_KEY, "0", String(-RECENT_CAP - 1)], fetchImpl)
      .catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** Touch recent index on a hit (keeps popular cities warmable).
 *  Fire-and-forget safe; silent on fault. */
export async function touchRecent(store, hash, { fetchImpl, nowMs } = {}) {
  if (!store || !hash) return;
  try {
    await redis(store,
      ["ZADD", RECENT_KEY, String(nowMs ?? Date.now()), hash], fetchImpl);
    await redis(store,
      ["ZREMRANGEBYRANK", RECENT_KEY, "0", String(-RECENT_CAP - 1)], fetchImpl);
  } catch { /* silent */ }
}

/** Single-refresh lock for stale-while-revalidate. */
export async function acquireRefreshLock(store, hash, { fetchImpl } = {}) {
  if (!store || !hash) return false;
  try {
    const res = await redis(store,
      ["SET", lockKey(hash), "1", "NX", "EX", "120"], fetchImpl);
    return res === "OK";
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Daily-cron warming: refresh recently-searched entries (last 7d)
 *  that are past their fresh window, most-recent first, jittered,
 *  capped by count AND wall-clock budget so the email checker's
 *  runtime stays sane. Prunes the recent index past 7d. Expired
 *  entries self-delete via Redis TTL. sourceImpl(name, query, opts)
 *  is getSourceEvents. Returns counts only. */
export async function warmCityCache({
  store, env = {}, fetchImpl = fetch, now = Date.now(),
  sourceImpl, sleepImpl = sleep, randomImpl = Math.random,
  caps = WARM_CAPS,
} = {}) {
  const stats = { warmed: 0, skippedFresh: 0, pruned: 0, failures: 0, capped: false, prewarmed: 0 };
  if (!store || !sourceImpl) return stats;
  const started = Date.now();
  try {
    stats.pruned = await redis(store,
      ["ZREMRANGEBYSCORE", RECENT_KEY, "-inf",
       String(now - RECENT_WINDOW_MS)], fetchImpl) ?? 0;
    // Bounded read: warming examines at most 4x its entry cap
    // (fresh/expired skips included), never the whole index.
    await redis(store,
      ["ZREMRANGEBYRANK", RECENT_KEY, "0", String(-RECENT_CAP - 1)], fetchImpl)
      .catch(() => {});
    const hashes = await redis(store,
      ["ZRANGE", RECENT_KEY, "0", String(caps.entries * 4 - 1), "REV"],
      fetchImpl) ?? [];
    let first = true;
    for (const hash of hashes) {
      if (stats.warmed + stats.failures >= caps.entries ||
          Date.now() - started > caps.budgetMs) {
        stats.capped = true;
        break;
      }
      let entry = null;
      try {
        const raw = await redis(store, ["GET", entryKey(hash)], fetchImpl);
        entry = raw ? JSON.parse(raw) : null;
      } catch { entry = null; }
      if (!entry?.source || !entry?.query || !entry?.canonKey) {
        // Entry expired (TTL) but index lingered: drop from index.
        await redis(store, ["ZREM", RECENT_KEY, hash], fetchImpl).catch(() => {});
        continue;
      }
      if (freshnessOf(entry, now).fresh) { stats.skippedFresh++; continue; }
      if (!first) await sleepImpl(250 + randomImpl() * 500);
      first = false;
      try {
        const body = await sourceImpl(entry.source, entry.query,
          { fetchImpl, now, env });
        if (cacheableBody(body)) {
          await writeCityCache(store, entry.canonKey, body,
            { source: entry.source, query: entry.query },
            { fetchImpl, nowMs: now });
          stats.warmed++;
        } else stats.failures++;
      } catch { stats.failures++; }
    }
    // Standing-metro prewarm with whatever budget remains.
    for (const place of prewarmCitiesForDay(now)) {
      for (const source of PREWARM_SOURCES) {
        if (stats.warmed + stats.prewarmed + stats.failures >= caps.entries ||
            Date.now() - started > caps.budgetMs) {
          stats.capped = true;
          return stats;
        }
        const canon = canonicalizeSourceQuery(source, { ...place });
        if (canon.error || canon.unknownSource) continue;
        const hit = await readCityCache(store, canon.key,
          { fetchImpl, nowMs: now }).catch(() => null);
        if (hit?.body && freshnessOf(hit.entry, now).fresh) {
          stats.skippedFresh++;
          continue;
        }
        if (!first) await sleepImpl(250 + randomImpl() * 500);
        first = false;
        try {
          const body = await sourceImpl(source, canon.query,
            { fetchImpl, now, env });
          if (cacheableBody(body)) {
            await writeCityCache(store, canon.key, body,
              { source, query: canon.query }, { fetchImpl, nowMs: now });
            stats.prewarmed++;
          } else stats.failures++;
        } catch { stats.failures++; }
      }
    }
  } catch {
    stats.failures++;
  }
  return stats;
}
