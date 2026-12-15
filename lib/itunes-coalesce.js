// iTunes shared-resolve coalescer (zz-itunes-shared-resolve-0141.md).
//
// One artist page used to mint up to 6 iTunes calls: sampler, artist-
// info and the photos artwork fallback each ran their own artist
// search, and info + photos each ran the same album lookup. This
// module coalesces the two duplicated sub-calls per isolate —
// resolve (search) and album lookup — so a page is search + song
// lookup + album lookup = 3 calls, and an unresolved/ambiguous page
// is 1. The song lookup is sampler-only and is never shared.
//
// Semantics (packet §3): in-flight sharing plus a short settled memo
// for SUCCESSES only. The memo exists because the photos leg reaches
// iTunes only after its Wikipedia await, by which time the sampler/
// info search flight has usually settled; pure singleflight would
// miss it. Failures are shared in-flight (one observation, one
// breaker vote — the legs own vote downgrading) but never memoized:
// a later leg retries with fresh evidence instead of inheriting a
// stale down. TTL 60 s is deliberately far below the layers already
// above it (route positive day, cf upstream day): it covers page
// assembly and lineup/meta/images overlap, nothing more.
//
// Per-isolate memory only, like the breaker and lib/rate-limit.js:
// legs landing on different isolates still duplicate (the cf cache
// on identical upstream URLs is the cross-isolate layer). No flag
// is read here — legs consult this only after their flag-on +
// generic + breaker gates, so flag-off never touches it, and the
// half-open probe bypasses it in the legs (a probe must be fresh
// network evidence, never a memo hit).
//
// Keys carry the exact artist string (not normalized): the page
// legs pass the identical string, and a spelling variant simply
// misses coalescing and behaves as today — sharing across variants
// could change which candidates Apple's top-10 search surfaces.
// Artist strings are public search terms already present in edge
// cache keys; entries are bounded, short-lived, never logged, and
// never a counter label (enum-only events, house discipline).
import { incrementCounter } from "./observability.js";

export const ITUNES_COALESCE_PARAMS = Object.freeze({
  ttlMs: 60_000,     // settled-success memo; failures never memoized
  maxEntries: 256,   // per kind; oldest settled evicted, in-flight exempt
});

export const itunesResolveKey = ({ artist, country, fp }) =>
  `r|${fp}|${country}|${artist}`;
export const itunesAlbumKey = ({ artistId, country, fp }) =>
  `a|${fp}|${country}|${artistId}`;

export function createItunesCoalescer({ now = Date.now, ttlMs, maxEntries, onEvent } = {}) {
  if (typeof now !== "function")
    throw new TypeError("createItunesCoalescer: now must be a function");
  const ttl = ttlMs ?? ITUNES_COALESCE_PARAMS.ttlMs;
  const cap = maxEntries ?? ITUNES_COALESCE_PARAMS.maxEntries;
  if (!Number.isFinite(ttl) || ttl <= 0)
    throw new TypeError("createItunesCoalescer: ttlMs must be a positive number");
  if (!Number.isInteger(cap) || cap < 1)
    throw new TypeError("createItunesCoalescer: maxEntries must be a positive integer");

  const maps = { resolve: new Map(), album: new Map() };
  const counts = { owner: 0, joined_inflight: 0, joined_memo: 0, evicted: 0, expired: 0 };
  const emit = (event) => { try { onEvent?.(event); } catch { /* observability never breaks a leg */ } };

  const live = (map, key) => {
    const entry = map.get(key);
    if (!entry) return null;
    if (entry.settledAt !== null && now() - entry.settledAt >= ttl) {
      map.delete(key);
      counts.expired++;
      return null;
    }
    return entry;
  };

  function prune(map) {
    for (const [key, entry] of map)
      if (entry.settledAt !== null && now() - entry.settledAt >= ttl) {
        map.delete(key);
        counts.expired++;
      }
    // Hard cap against key-minting growth (rate-limit precedent):
    // oldest settled first; in-flight entries are never evicted —
    // their count is bounded by concurrent legs, and evicting one
    // would orphan its joiners into duplicate fetches.
    while (map.size > cap) {
      let evicted = false;
      for (const [key, entry] of map) {
        if (entry.settledAt !== null) {
          map.delete(key);
          counts.evicted++;
          evicted = true;
          break;
        }
      }
      if (!evicted) break;
    }
  }

  // share(kind, key, run) -> { promise, owner, joined }
  // Synchronous check-and-set (no await between get and set), so
  // concurrent legs in this isolate share one run. The owner runs
  // the fetch; joiners await the same promise. `owner` drives the
  // legs' breaker-vote accounting: one network observation votes
  // once, pure joiners record vote-"none".
  function share(kind, key, run) {
    const map = maps[kind];
    if (!map) throw new TypeError(`itunesCoalescer.share: unknown kind ${JSON.stringify(kind)}`);
    const existing = live(map, key);
    if (existing) {
      const joined = existing.settledAt !== null ? "memo" : "inflight";
      counts[joined === "memo" ? "joined_memo" : "joined_inflight"]++;
      emit({ kind, role: joined === "memo" ? "joined_memo" : "joined_inflight" });
      return Object.freeze({ promise: existing.promise, owner: false, joined });
    }
    const entry = { promise: null, settledAt: null };
    entry.promise = (async () => {
      const value = await run();
      entry.settledAt = now();
      return value;
    })();
    // Failure is never memoized: drop the entry so the next leg
    // retries fresh. Attached before any awaiter, so removal runs
    // before joiners resume; also keeps an abandoned shared promise
    // from surfacing as an unhandled rejection.
    entry.promise.catch(() => { if (map.get(key) === entry) map.delete(key); });
    map.set(key, entry);
    prune(map);
    counts.owner++;
    emit({ kind, role: "owner" });
    return Object.freeze({ promise: entry.promise, owner: true, joined: null });
  }

  return Object.freeze({
    shareResolve: (key, run) => share("resolve", key, run),
    shareAlbum: (key, run) => share("album", key, run),
    // For the future limiter slice (zz-itunes-proactive-limiter-
    // 0131.md §7.2 amendment): a peek hit must not be charged or
    // shed — the call is already paid for. Read-only; an expired
    // entry peeks null (and is dropped).
    peek: (kind, key) => {
      const map = maps[kind];
      if (!map) throw new TypeError(`itunesCoalescer.peek: unknown kind ${JSON.stringify(kind)}`);
      const entry = live(map, key);
      return entry ? (entry.settledAt !== null ? "memo" : "inflight") : null;
    },
    snapshot: () => Object.freeze({
      resolveEntries: maps.resolve.size, albumEntries: maps.album.size, ...counts,
    }),
    reset() {
      maps.resolve.clear();
      maps.album.clear();
      counts.owner = counts.joined_inflight = counts.joined_memo = 0;
      counts.evicted = counts.expired = 0;
    },
  });
}

// Live singleton: one per isolate, like the audio breaker. Enum-only
// counter forwarding; the artist string is never a label. Note
// lib/youtube.js imports normName from lib/itunes.js, so this also
// constructs on that route — one object, no timers, no I/O.
export const itunesCoalescer = createItunesCoalescer({
  onEvent: ({ kind, role }) =>
    incrementCounter("encore_itunes_coalesce_total", { kind, role, surface: "hosting" }),
});
export const _resetItunesCoalescerForTest = () => itunesCoalescer.reset();
