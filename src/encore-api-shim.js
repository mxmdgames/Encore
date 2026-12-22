// Encore frontend API shim — hosting port.
//
// Drop-in replacement for the artifact's client/src/api.ts
// (createActionClient RPC): same method names/signatures App.tsx calls,
// plain fetch underneath, so the UI diff is the import line + Saved wiring.
//
// Transport reality (functions/api/* on Cloudflare, api/* on Vercel;
// see the Hosting section of README.md): Cloudflare
// Pages Functions, unversioned, same-origin, ONE source/artist per call
// (free-tier 10ms CPU / 50 subrequests). So batch/aggregate artifact
// actions fan out here in the browser and merge client-side:
//   getEvents      -> GET /api/source/<name> x6, dedupeEvents() merge,
//                     reserve-tier selection + coverage (encore-select.js)
//   getArtistAudio -> GET /api/sampler + /api/artist-info (parallel)
//   getLineupAudio / getArtistImages / getArtistMeta / enrichPrices
//                  -> per-artist/per-item fan-out, bounded concurrency
//   getVlogs       -> GET /api/vlogs
//   listSaved/toggleSaved -> localStorage (encore-saved-local.js), no route
//   geocode -> GET /api/geocode; reverseGeocode -> POST /api/geocode/reverse
//     (2dp cell in the JSON body, never the URL — geo-privacy step 5)
//   getLineup -> GET /api/lineup (built both hosts; additive
//     status/reason/lineupCount/fetchedAt pass through, reading the
//     body on 502 down/timeout, so the UI can say "couldn't check"
//     instead of claiming headliner-only — never throws, never
//     fabricates a place/lineup).
//
// Honesty rules preserved: degrade-don't-error (partial data + disclosure
// fields), unknown price stays absent. Source adapters are wired: a
// down/timeout source returns a 200 envelope (60s CDN negative cache,
// zz-negative-cache-fix-1645 section 1) whose body status lands it in
// sourcesFailed, never mistaken for "no shows exist" — a non-200 lane
// (validation/404/501/network, or a pre-fix 502 deploy) is failed too
// (unknown). No /api/source/* route returns 501; if one regresses to a
// stub it still lands in sourcesFailed, never "no shows".
// VITE_API_BASE is the only frontend env var
// (public, build-time; unset in production = same-origin).

import {
  artistMatchTier, effectiveArtistQuery, rankArtistMatches,
} from "../lib/artist-search.js";
import {
  buildSearchBounds, lanePoolTruncated,
} from "../lib/search-bounds.js";
import {
  NOT_COVERED_REASONS, classifyEnvelopeState,
} from "../lib/source-state-vocab.js";
import { normalizeProviders } from "./provider-copy.js";
import { dedupeEvents, norm, stripThe } from "./encore-merge.js";
import { selectWithCoverage } from "./encore-select.js";
import { listSaved, toggleSaved } from "./encore-saved-local.js";
import { aggregateRadius } from "./encore-radius-copy.js";

const API_BASE =
  (typeof import.meta !== "undefined" && import.meta.env?.VITE_API_BASE) || "/api";

export class ApiError extends Error {
  constructor(status, code, message, path, body = null, retryAfterSec = null) {
    super(message || `Encore API ${status} on ${path}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.path = path;
    // Parsed JSON body when present: /api/lineup's 502 down/timeout
    // body is the honest-state contract, not an error envelope.
    this.body = body;
    // 429 floor (force refresh): seconds until retry, from the
    // Retry-After header / error body; null when the server said none.
    this.retryAfterSec = retryAfterSec;
  }
}

const headerOf = (res, name) => {
  try { return res?.headers?.get?.(name) ?? null; } catch { return null; }
};
const parseRetryAfterSec = (res, body) => {
  const raw = headerOf(res, "retry-after");
  const fromHeader = raw != null && /^\d+$/.test(String(raw).trim())
    ? Number(raw) : null;
  const fromBody = Number.isInteger(body?.error?.retryAfterSec)
    ? body.error.retryAfterSec : null;
  const v = fromHeader ?? fromBody;
  return v != null && v >= 0 ? v : null;
};

const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v != null && v !== "") p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
};

// Centroid forwarding gate (zz-suburb-center-forward-0155, from
// zz-centroid-forwarding-gate-1633 §1): the ONLY coordinates that may
// ride a /source URL are a public place centroid (DEFAULT_PLACE /
// geocode / reverse placeFrom, already 2dp), asserted by the call
// site as coordSource:"centroid". Returns canonical 2dp strings or
// null; null = omit both params, metro membership stands,
// radiusApplied:false — degrade, never guess a center. Finer than
// 2dp is a raw user coordinate or a bug: omit, never round-and-
// forward (laundering). No throw, no logging of values.
export function canonicalCentroid(lat, lng, coordSource) {
  if (coordSource !== "centroid") return null;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const la = lat.toFixed(2), ln = lng.toFixed(2);
  if (Number(la) !== lat || Number(ln) !== lng) return null; // >2dp tripwire
  if (Number(la) === 0 || Number(ln) === 0) return null; // any-zero sentinel
  return { lat: la, lng: ln };
}

// Overall getLineupAudio deadline (artifact parity): queueing + in-flight
// time for all artists combined, not per-artist/per-wave/per-request.
// Artists unsettled at the deadline return status:"timeout" (retryable in
// App.tsx); settled-with-no-tracks stays "empty".
export const LINEUP_DEADLINE_MS = 15_000;

// Photo cache epoch (purge lever, spec section 4.1): sent as pv= on
// /photos; the route ignores its value. Bumping this + deploying mints
// fresh CDN and browser keys for every artist at once — the portable
// global photo purge. Old bundles keep the old epoch until they update.
export const PHOTO_EPOCH = 2;

// Combine a caller signal (e.g. the lineup deadline) with the per-request
// timeout: EITHER aborting cancels the fetch. (Choosing init.signal alone
// would silently disable the per-request timeout.) Plain controller +
// setTimeout, not AbortSignal.timeout/any, so it works on older Safari.
// Caller must cleanup() once the request settles (clears the timer).
function combinedSignal(externalSignal, timeoutMs) {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) onExternalAbort();
  else externalSignal?.addEventListener?.("abort", onExternalAbort, { once: true });
  const ms = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 15_000;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, ms);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener?.("abort", onExternalAbort);
    },
  };
}

// Non-throwing raw seam (1622 §2 / 1645 §2): getEvents classification
// needs {httpStatus, body, transport} — a 502 down/timeout envelope and
// a client-abort timeout must not be discarded by req()'s throw.
// transport: "timeout" iff THIS seam's timer fired (flag, not err.name,
// which is engine-dependent); any other reject is "network".
async function reqRaw(path, { timeoutMs = 15_000, fetchImpl, observeBuild, observeFreshness, headers: callerHeaders, ...init } = {}) {
  const doFetch = fetchImpl ?? globalThis.fetch;
  const { signal, cleanup, timedOut } = combinedSignal(init.signal, timeoutMs);
  let res;
  try {
    res = await doFetch(`${API_BASE}${path}`, {
      ...init,
      // Merge, never replace: caller headers (e.g. content-type on the
      // reverse POST) must not drop the default accept.
      headers: { accept: "application/json", ...(callerHeaders ?? {}) },
      signal,
    });
  } catch (err) {
    cleanup();
    return {
      httpStatus: 0, body: null, parseOk: false,
      transport: timedOut() ? "timeout" : "network",
      errorMessage: err?.message ?? String(err), retryAfterSec: null,
    };
  }
  if (observeBuild) {
    try { observeBuild(headerOf(res, "x-encore-build")); } catch { /* observer must not break transport */ }
  }
  if (observeFreshness) {
    try {
      const ageRaw = headerOf(res, "age");
      observeFreshness({
        receivedAtMs: Date.now(),
        ageSec: ageRaw != null && /^\d+$/.test(String(ageRaw).trim())
          ? Number(ageRaw) : null,
        cacheStatus:
          headerOf(res, "cf-cache-status") ?? headerOf(res, "x-vercel-cache"),
      });
    } catch { /* observer must not break transport */ }
  }
  let body = null, parseOk = true;
  try {
    body = await res.json();
  } catch {
    parseOk = false; /* non-JSON (e.g. SPA shell misroute) */
  }
  cleanup();
  return {
    httpStatus: res.status, body, parseOk, transport: null,
    errorMessage: null, retryAfterSec: parseRetryAfterSec(res, body),
  };
}

async function req(path, opts = {}) {
  const raw = await reqRaw(path, opts);
  if (raw.transport)
    throw new ApiError(0, "network", `Encore API unreachable on ${path}: ${raw.errorMessage}`, path);
  if (raw.httpStatus < 200 || raw.httpStatus >= 300) {
    throw new ApiError(
      raw.httpStatus,
      raw.body?.error?.code ?? "http_error",
      raw.body?.error?.message ?? `Encore API ${raw.httpStatus} on ${path}`,
      path,
      raw.body,
      raw.retryAfterSec,
    );
  }
  if (raw.body == null) throw new ApiError(raw.httpStatus, "bad_json", `Non-JSON response on ${path}`, path);
  return raw.body;
}

// Bounded-concurrency map; per-item failures are the caller's to handle.
async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

const uniqArtists = (artists, cap) => {
  const seen = new Set();
  const out = [];
  for (const a of artists ?? []) {
    const name = String(a ?? "").trim();
    if (!name || seen.has(stripThe(name))) continue;
    seen.add(stripThe(name));
    out.push(name);
    if (out.length >= cap) break;
  }
  return out;
};

// Display names must match the artifact's SourceName enum; route segment is
// the lowercase form functions/api/source/[name].js accepts.
export const EVENT_SOURCES = [
  ["songkick", "Songkick"],
  // Ticketmaster removed 2026-12-15: www.ticketmaster.com 403-blocks
  // Vercel's datacenter IPs (works from residential IPs). Re-add if a
  // Discovery API key is provisioned (app.ticketmaster.com, free tier).
  ["eventbrite", "Eventbrite"],
  ["stubhub", "StubHub"],
  ["jambase", "JamBase"],
  ["dice", "Dice"],
  ["ticketweb", "TicketWeb"],
  ["venue", "Venue calendars"],
];

// Scope-limit reasons + classification precedence live in
// lib/source-state-vocab.js, shared with observability's counter
// mapping (zz-state-vocab-audit.md M2/M3) — re-exported here so
// existing importers keep working. Never copy the set back in.
export { NOT_COVERED_REASONS };
// placeCity/placeState (1645 §4): envelope query is the authority
// (state may have been geocode-resolved server-side), shim params are
// the fallback. placeState is rendered in copy, so it is validated to
// exactly two letters; anything else is discarded down the chain.
const validState = (v) => {
  if (typeof v !== "string") return null;
  const t = v.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(t) ? t : null;
};
const nonEmptyTrimmed = (v) =>
  typeof v === "string" && v.trim() ? v.trim() : null;
const placeOf = (body, city, state) => ({
  placeCity: nonEmptyTrimmed(body?.query?.city) ?? nonEmptyTrimmed(city),
  placeState: validState(body?.query?.state) ?? validState(state),
});
// suburbLanes (zz-coverage-persource-spec §4.4): per attempted JamBase
// allowlist city ("City|ST" -> ok|empty|failed|timeout), threaded
// adapter -> envelope -> coverage.suburbLanes. Whole-record validation
// only: any violation omits the field entirely (a half-valid record is
// unknown, not half-known) and, on a fulfilled 2xx, joins the
// malformed-200 predicate. Absence means fan-out not attempted or
// unknown (legacy envelope included) — never "all empty", never {}.
const SUBURB_LANE_STATES = new Set(["ok", "empty", "failed", "timeout"]);
const validSuburbLanes = (v) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const entries = Object.entries(v);
  if (entries.length < 1 || entries.length > 8) return null;
  for (const [key, value] of entries) {
    if (!/^[^|]{1,60}\|[A-Z]{2}$/.test(key)) return null;
    if (!SUBURB_LANE_STATES.has(value)) return null;
  }
  return Object.fromEntries(entries);
};

// Disclosure copy (1645 §6 + 1622 §5), keyed on (state, reason, notes,
// resolved poolTruncated) only — App.tsx consumes this, never
// re-derives classification, and raw reason/note codes (incl. the
// dropped state/count inside wrong_state_rows:OR:4) never render.
// Truncation copy keys on entry.poolTruncated, the per-lane resolved
// value (lib/search-bounds.js lanePoolTruncated, stamped in getEvents
// for answered lanes; the same value searchBounds/coverage project),
// never on the capped_200 note: a bounds-only lane and a legacy
// note-only lane select the identical line, and a stale entry without
// the resolved field degrades to the generic partial line. Returns
// null for ok/empty and for down/timeout/unknown (App groups those by
// state). The grouped state_required line is emitted by
// sourceDisclosureLines below.
export function sourceStateCopy(entry, fallbackCity = null) {
  if (!entry) return null;
  const label = entry.label ?? entry.source ?? "This source";
  const city = nonEmptyTrimmed(entry.placeCity) ?? nonEmptyTrimmed(fallbackCity) ?? "this city";
  const st = validState(entry.placeState);
  const notes = Array.isArray(entry.notes) ? entry.notes : [];
  const has = (re) => notes.some((n) => typeof n === "string" && re.test(n));
  const unavailable = st
    ? `${label} listings for ${city}, ${st} aren't available here yet.`
    : `${label} listings for ${city} aren't available here yet.`;
  if (entry.state === "not-covered") {
    // Rows in hand beside an "aren't available" claim would be false
    // (stale entry); silence is the weaker, honest copy.
    if ((entry.count ?? 0) > 0) return null;
    if (entry.reason === "slug_state_mismatch") return unavailable;
    // Label-bound templates: identical for the licensed producer
    // (Songkick/Dice), never naming another source if a scope reason
    // lands on the wrong lane.
    if (entry.reason === "no_metro")
      return `${label} doesn't have a metro area for ${city} yet.`;
    if (entry.reason === "no_dice_city")
      return `${label} doesn't have a listings area near ${city} yet.`;
    if (entry.reason === "state_required")
      // Guard (1645 §6.5): "add a state" only when no state is known;
      // with a placeState present that advice would be false.
      return st ? unavailable : null; // null => grouped line
    return unavailable;
  }
  if (entry.state === "partial") {
    // Mixed survivors outrank impure/unavailable: an "aren't
    // available" claim beside rendered events would be false.
    if ((entry.count ?? 0) > 0 && has(/^wrong_state_rows:[A-Z]{2}:[1-9]\d*$/))
      return `Some ${label} listings near ${city} are filed under another state and were left out — some nearby shows may be missing.`;
    if (entry.reason === "slug_state_mismatch" && !(entry.count > 0))
      return st
        ? `${label} listings for ${city}, ${st} aren't available here yet, and part of its listings couldn't be checked — some shows may be missing.`
        : `${label} listings for ${city} aren't available here yet, and part of its listings couldn't be checked — some shows may be missing.`;
    if (has(/^festival_lane_/))
      return `${label} festival listings couldn't be loaded — some festivals may be missing.`;
    if (has(/^browse_/))
      return `${label}'s main listings couldn't be loaded — some shows may be missing.`;
    if (has(/^suburb_/))
      return `Some nearby suburb listings on ${label} couldn't be loaded.`;
    if (has(/^oversized_partial$/))
      return `${label} returned more listings than we could read — some may be missing.`;
    if (entry.poolTruncated === true)
      return `${label} had more listings than we can show at once — narrow the date range to see later shows.`;
    return `${label} returned incomplete listings — some of its shows may be missing.`;
  }
  return null;
}

const joinNames = (names) =>
  names.length <= 1 ? (names[0] ?? "")
  : names.length === 2 ? `${names[0]} and ${names[1]}`
  : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

// Grouped disclosure lines for a sourceStates array: banner lines
// (partial/down/timeout/unknown), not-covered footnotes, and the
// genuinely-searched ("checked") labels. Pure not-covered lines stay
// footnotes even when another source earns the banner (1645 §6).
export function sourceDisclosureLines(sourceStates, fallbackCity = null) {
  const states = Array.isArray(sourceStates) ? sourceStates : [];
  const by = (kind) => states.filter((e) => e?.state === kind);
  // Deduped: stale duplicate entries never double-disclose a name.
  const labels = (list) =>
    [...new Set(list.map((e) => e.label ?? e.source).filter(Boolean))];
  const banner = [];
  const down = labels(by("down")), timedOut = labels(by("timeout")),
    unknown = labels(by("unknown"));
  if (down.length)
    banner.push(`${joinNames(down)} didn't respond, so shows listed only there won't appear.`);
  if (timedOut.length)
    banner.push(`${joinNames(timedOut)} took too long to respond, so shows listed only there won't appear.`);
  if (unknown.length)
    banner.push(`We couldn't check ${joinNames(unknown)}, so shows listed only there won't appear.`);
  for (const e of by("partial")) {
    const line = sourceStateCopy(e, fallbackCity);
    if (line) banner.push(line);
  }
  const footnotes = [];
  const stateRequired = [];
  for (const e of by("not-covered")) {
    const line = sourceStateCopy(e, fallbackCity);
    if (line) footnotes.push(line);
    // Null groups only the licensed state_required/no-state case;
    // a suppressed line (rows in hand) stays silent, never grouped.
    else if (e.reason === "state_required" && !((e.count ?? 0) > 0))
      stateRequired.push(e.label ?? e.source);
  }
  if (stateRequired.length)
    footnotes.push(`We couldn't check ${joinNames([...new Set(stateRequired)])} without a state — add one to include them.`);
  return {
    // Deduped: one disclosure per fact, even from stale duplicates.
    banner: [...new Set(banner)], footnotes: [...new Set(footnotes)],
    checked: labels(by("empty")),
    searched: labels(states.filter((e) => e?.state === "ok" || e?.state === "empty")),
    hasBanner: banner.length > 0,
  };
}

// lineupDeadlineMs is an internal test override only; App.tsx never
// passes it and the public getLineupAudio({artists}) signature is fixed.
export function createApi({ fetchImpl, lineupDeadlineMs } = {}) {
  const lineupDeadline =
    Number.isFinite(lineupDeadlineMs) && lineupDeadlineMs > 0
      ? lineupDeadlineMs
      : LINEUP_DEADLINE_MS;
  const get = (path, opts) => req(path, { fetchImpl, ...opts });

  // Stage A cache fingerprint: lazily fetch /api/health once (memoized;
  // health is no-store) and append &fp=<fp> to provider-derived routes
  // (/sampler, /artist-info, /photos) so a provider-flag flip orphans
  // edge entries cached under the old fingerprint. Health failure =>
  // proceed without fp (server still gates; capability stays unknown
  // until a response reports it). The server validates fp against its
  // own env; fp never decides content.
  let fingerprintPromise = null;
  function fingerprint(signal) {
    if (!fingerprintPromise) {
      fingerprintPromise = get("/health", { timeoutMs: 5_000 })
        .then((r) =>
          typeof r?.flagsFingerprint === "string" &&
          /^i[01]d[01]s[01]b[01]$/.test(r.flagsFingerprint)
            ? r.flagsFingerprint
            : null,
        )
        .catch(() => null);
    }
    if (!signal) return fingerprintPromise;
    // A caller deadline (lineup) must not wait on a hung health leg:
    // aborting resolves fp to null and the legs proceed (and fail on
    // the same signal) exactly as before.
    return Promise.race([
      fingerprintPromise,
      new Promise((resolve) => {
        if (signal.aborted) resolve(null);
        else signal.addEventListener?.("abort", () => resolve(null), { once: true });
      }),
    ]);
  }
  const stringList = (v) =>
    Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : [];

  async function getEvents({ city, state = null, startDate = null, endDate = null, artistQuery = "", forceRefresh = false, lat = null, lng = null, coordSource = null } = {}) {
    // Public centroid only, behind the gate above; null omits both
    // params and the lane runs metro membership (radiusApplied:false).
    const centroid = canonicalCentroid(lat, lng, coordSource);
    // Search-bounds slice 1 (§§3-4): only an applied query (>=2
    // normalized chars) is sent/filtered; sub-threshold input is
    // unsearched browse on this surface exactly as on the client.
    const effectiveQuery = effectiveArtistQuery(artistQuery);
    // Server buildId: stamp observed on the source responses themselves
    // (X-Encore-Build header), first valid in EVENT_SOURCES order. Never
    // the client constant (tautological) and never cached with the data;
    // null when no source response carried a valid stamp.
    const observedBuilds = new Map();
    // Per-lane freshness snapshot (headers at receipt); the fallback
    // lane below overwrites a suppressed force attempt's snapshot, so
    // only the response whose data is merged is ever described.
    const laneFreshness = new Map();
    let refreshSuppressed = false;
    let retryAfterSec = null;
    const fetchLane = (slug, force) =>
      reqRaw(
        `/source/${slug}${qs({ city, state, start: startDate, end: endDate, q: effectiveQuery || null, lat: centroid?.lat ?? null, lng: centroid?.lng ?? null, force: force ? 1 : null })}`,
        {
          fetchImpl,
          timeoutMs: 20_000,
          // reload still bypasses the browser copy; force=1 is the
          // server-visible signal the Function consumes and gates
          // (60s floor, no-store answer) — reload alone never was.
          ...(force ? { cache: "reload" } : {}),
          observeBuild: (stamp) => {
            if (typeof stamp === "string" && /^encore-\d{8}-[0-9a-f]{12}$/.test(stamp))
              observedBuilds.set(slug, stamp);
          },
          observeFreshness: (snap) => laneFreshness.set(slug, snap),
        },
      );
    const settled = await Promise.all(
      EVENT_SOURCES.map(async ([slug]) => {
        if (!forceRefresh) return fetchLane(slug, false);
        const raw = await fetchLane(slug, true);
        // Server floor: not a source failure. Fall back to the normal
        // cacheable lane so the user keeps honest (possibly cached)
        // listings, and disclose the suppression.
        if (raw.httpStatus !== 429 ||
            raw.body?.error?.code !== "force_refresh_suppressed")
          return raw;
        refreshSuppressed = true;
        if (raw.retryAfterSec != null)
          retryAfterSec = Math.max(retryAfterSec ?? 0, raw.retryAfterSec);
        return fetchLane(slug, false);
      }),
    );
    const buildId =
      EVENT_SOURCES.map(([slug]) => observedBuilds.get(slug)).find(Boolean) ?? null;
    const sourcesUsed = [];
    const sourcesFailed = [];
    const sourcesDegraded = [];
    const sourceStates = [];
    // Fulfilled-2xx lane count (freshness denominator) plus each such
    // lane's radius envelope for aggregateRadius below. Down/timeout/
    // non-2xx lanes leave their slot undefined and claim nothing;
    // a bare-array body records null (stale, counts not-applied).
    let radiusAnswered = 0;
    const radiusEnvelopes = EVENT_SOURCES.map(() => undefined);
    // Fulfilled-2xx lanes whose rows merged (incl. malformed): their
    // proven pool truncation stands in searchBounds/coverage even when
    // classification left them unanswered. Down/timeout/non-2xx lanes
    // return early below and never set this. poolTruncated itself is
    // resolved once, in buildSearchBounds (lib/search-bounds.js
    // lanePoolTruncated); coverage projects it, never re-derives it.
    const laneContributed = EVENT_SOURCES.map(() => false);
    // Per-lane resolved poolTruncated (lanePoolTruncated, tri-state),
    // resolved once for fulfilled-2xx lanes below: it makes truncation
    // material for classification and is stamped on answered lanes'
    // sourceStates entries, where banner copy selection reads it.
    // Early-return lanes stay null — stray flags on a down/timeout/
    // non-2xx body claim nothing.
    const laneTruncated = EVENT_SOURCES.map(() => null);
    // perSource.returned (persource spec §1/§3): rows admitted to the
    // merge pool per lane, counted from the fulfilled-2xx events array
    // at admission (duplicates included, pre-dedupe, never body.count).
    // Early-return lanes (transport/down/timeout/non-2xx) stay 0:
    // their rows never merge, even if a body carried events.
    const laneReturned = EVENT_SOURCES.map(() => 0);
    // Validated JamBase suburbLanes record, or null = absent/unknown.
    let suburbLanes = null;
    // Freshness honesty (§5.1): per answering lane, data time is the
    // EARLIER of the envelope fetchedAt and receipt-minus-Age, clamped
    // to receipt — "Updated/Listings as of" can never run past the
    // data. A lane with neither signal is unknown-time and vetoes the
    // aggregate timestamp (null) rather than letting a newer lane
    // speak for it. Down/timeout/rejected lanes carry no data and
    // never contribute a time (all-down => fetchedAt null, no claim).
    const sourceFreshness = [];
    let freshLanes = 0, cachedLanes = 0, unknownLanes = 0, oldestDataMs = null;
    const all = [];
    // Classification precedence (1645 §3): the shared
    // classifyEnvelopeState in lib/source-state-vocab.js (degraded/
    // material beats not-covered), same function observability maps
    // to counter outcomes. One pass, EVENT_SOURCES order; disclosure
    // lists are projections of the same per-lane state, so they
    // cannot drift. Not surviving-filtered: disclosure holds even
    // if every event is later deduped/filtered/capped out.
    settled.forEach((raw, i) => {
      const [slug, label] = EVENT_SOURCES[i];
      const body = raw.body && typeof raw.body === "object" && !Array.isArray(raw.body)
        ? raw.body : null;
      const notes = stringList(body?.notes);
      const reason = typeof body?.reason === "string" ? body.reason : null;
      const envStatus = typeof body?.status === "string" ? body.status : null;
      const envDegraded = body?.degraded === true;
      const count = body && typeof body.count === "number" && Number.isFinite(body.count)
        ? body.count : null;
      const entry = {
        slug, label, source: label, state: "unknown",
        httpStatus: raw.httpStatus, count,
        degraded: envDegraded, reason, notes,
        // Resolved below for answered lanes; null = no claim.
        poolTruncated: null,
        status: envStatus, ...placeOf(body, city, state),
      };
      const record = (state) => {
        entry.state = state;
        sourceStates.push(entry);
        // Only the two lists App reads are projected here; every other
        // per-state grouping derives from sourceStates (disclosure).
        if (state === "partial") sourcesDegraded.push(label);
        else if (state === "down" || state === "timeout" || state === "unknown")
          sourcesFailed.push(label);
      };
      const noDataFreshness = () =>
        sourceFreshness.push({ source: label, fetchedAt: null, ageSec: null, cacheStatus: null, cached: false });

      // Rows 1-4: transport / down / timeout / non-200-no-envelope.
      if (raw.transport === "timeout") { record("timeout"); noDataFreshness(); return; }
      if (raw.transport) { record("unknown"); noDataFreshness(); return; }
      if (envStatus === "timeout" || envStatus === "down") {
        // 502 envelope, or 200 negative-cache envelope: same honesty,
        // events never merge, degraded:true never partial-listed.
        // A valid suburbLanes still contributes (persource §4.4): the
        // fan-out evidence is real even though no rows merged. A
        // malformed one is omitted; lane status does not change.
        if (slug === "jambase" && body && "suburbLanes" in body)
          suburbLanes = validSuburbLanes(body.suburbLanes);
        record(envStatus); noDataFreshness(); return;
      }
      if (raw.httpStatus < 200 || raw.httpStatus >= 300) {
        record("unknown"); noDataFreshness(); return;
      }
      // Fulfilled 2xx. Events in hand always render (row 5 included).
      const bareArray = Array.isArray(raw.body);
      const events = bareArray ? raw.body
        : Array.isArray(body?.events) ? body.events : [];
      if (events.length > 0) sourcesUsed.push(label);
      // Resolved truncation is material however it was signalled
      // (laneBounds, capped_200 note, or reason) — the note already
      // was; a bounds-only lane must not classify ok/empty and go
      // silent in the banner while searchBounds claims truncation.
      laneTruncated[i] = lanePoolTruncated({
        laneBounds: body?.laneBounds, notes, reason,
      });
      // suburbLanes rides only the JamBase envelope (persource §4.4):
      // present-but-invalid omits the field and joins row 5 below,
      // like bad count/notes/degraded shapes; absent (legacy) is clean.
      const suburbLanesPresent =
        slug === "jambase" && body != null && "suburbLanes" in body;
      if (suburbLanesPresent)
        suburbLanes = validSuburbLanes(body.suburbLanes);
      // Row 5: malformed 200 — never not-covered/empty/ok, even with a
      // scope reason; partial iff usable events are in hand.
      const malformed = bareArray || !body || !Array.isArray(body.events) ||
        (suburbLanesPresent && suburbLanes === null) ||
        (envStatus !== "ok" && envStatus !== "empty") ||
        (envStatus === "ok" && events.length === 0) ||
        (envStatus === "empty" && events.length > 0) ||
        (body && "count" in body && count !== events.length) ||
        (body && "reason" in body && body.reason != null && typeof body.reason !== "string") ||
        (body && "notes" in body && (!Array.isArray(body.notes) ||
          body.notes.some((n) => typeof n !== "string"))) ||
        (body && "degraded" in body && typeof body.degraded !== "boolean") ||
        (body && body.source != null && body.source !== label);
      if (malformed) record(events.length > 0 ? "partial" : "unknown");
      // Rows 6-10 (impure scope / pure scope / ok contract
      // violation / genuinely searched): shared precedence; resolved
      // truncation rides in as the caller-resolved material fact.
      // Non-malformed here means envStatus is ok|empty, so the
      // classifier cannot return null/down/timeout on this path.
      else record(classifyEnvelopeState({
        status: envStatus, degraded: envDegraded, reason, notes,
        material: laneTruncated[i] === true,
      }));

      {
        const snap = laneFreshness.get(slug);
        const receivedMs = snap?.receivedAtMs ?? Date.now();
        const envMs = body && typeof body.fetchedAt === "string" &&
          Number.isFinite(Date.parse(body.fetchedAt))
          ? Date.parse(body.fetchedAt) : null;
        const ageMs = snap?.ageSec != null ? receivedMs - snap.ageSec * 1000 : null;
        const candidates = [envMs, ageMs].filter((v) => v != null);
        const dataMs = candidates.length
          ? Math.min(...candidates, receivedMs) : null;
        const cacheStatus = typeof snap?.cacheStatus === "string"
          ? snap.cacheStatus.toUpperCase() : null;
        const cached = cacheStatus === "HIT" || cacheStatus === "STALE" ||
          (dataMs != null && receivedMs - dataMs > 25_000);
        if (dataMs == null) unknownLanes += 1;
        else if (cached) cachedLanes += 1;
        else freshLanes += 1;
        if (dataMs != null)
          oldestDataMs = oldestDataMs == null ? dataMs : Math.min(oldestDataMs, dataMs);
        sourceFreshness.push({
          source: label,
          fetchedAt: dataMs != null ? new Date(dataMs).toISOString() : null,
          ageSec: dataMs != null
            ? Math.max(0, Math.round((receivedMs - dataMs) / 1000)) : null,
          cacheStatus,
          cached,
        });
      }
      radiusAnswered += 1;
      radiusEnvelopes[i] = bareArray ? null : body;
      laneContributed[i] = true;
      laneReturned[i] = events.length;
      // Credited-source tag at admission (persource §3.1): the
      // envelope lane's slug, never the row's own source string (a
      // malformed row claiming source:"Dice" in another lane earns
      // that lane's credit, not Dice's), overwriting any _srcs the
      // envelope carried. Rows are cloned so tagging mutates no
      // envelope/shared object; _srcs is stripped before return.
      all.push(...events.map((e) =>
        e && typeof e === "object" && !Array.isArray(e)
          ? { ...e, _srcs: [slug] } : e));
    });
    let events = dedupeEvents(all);
    if (startDate) events = events.filter((e) => (e.endDate ?? e.date) >= startDate);
    if (endDate) events = events.filter((e) => e.date <= endDate);
    // Search bounds (slice 2, §2): searchedCount is the deduped pool
    // actually searched; match/venue-only counts are pre-select (the
    // 120 reserve cap below), so searchTruncated names what the cap
    // hid. Lane bounds come from the envelopes (paired with their
    // events through CDN/stale serves); failed or legacy lanes
    // contribute unknown, never false.
    const searchedCount = events.length;
    // Shared artist-search matcher (lib/artist-search.js): query-side
    // stylization aliases (churches -> CHVRCHES), search-only. Venue is
    // a first-class match field, ranked below artist matches, and the
    // filter+rank runs BEFORE the cap below so venue-only matches
    // beyond the browse cap are reachable (§3).
    let matchCount = null;
    let venueOnlyMatchCount = null;
    if (effectiveQuery) {
      events = rankArtistMatches(events, effectiveQuery);
      matchCount = events.length;
      venueOnlyMatchCount = events.filter(
        (e) => artistMatchTier(e, effectiveQuery) === 2).length;
    }
    const boundsLanes = settled.map((raw, i) => ({
      label: EVENT_SOURCES[i][1],
      answered: ["ok", "empty", "partial", "not-covered"]
        .includes(sourceStates[i]?.state),
      contributed: laneContributed[i],
      // notes/reason ride along as legacy aliases of the same capped
      // fact laneBounds.poolTruncated states (lanePoolTruncated).
      notes: sourceStates[i]?.notes,
      reason: sourceStates[i]?.reason,
      laneBounds: raw.body && !Array.isArray(raw.body)
        ? raw.body.laneBounds : undefined,
    }));
    // Stamp the resolved value banner copy selects on: answered lanes
    // only. A lane that never answered (down/timeout/unknown, incl.
    // malformed with no usable rows) claims nothing per-source, even
    // when its contributed rows let the aggregate stand.
    boundsLanes.forEach((lane, i) => {
      if (lane.answered && sourceStates[i])
        sourceStates[i].poolTruncated = laneTruncated[i];
    });
    const searchBounds = buildSearchBounds({
      artistQuery,
      searchedCount,
      matchCount,
      venueOnlyMatchCount,
      lanes: boundsLanes,
    });
    // perSource credited counts (persource §3.3-3.4): postFilter over
    // the exact selection pool (post-dedupe/date/artist), surviving
    // over the capped list, both by _srcs union membership. Assembled
    // here joining laneReturned + sourceStates status verbatim (one
    // classifier; encore-select.js never learns lane status).
    const creditedCounts = (list) => {
      const counts = Object.fromEntries(
        EVENT_SOURCES.map(([slug]) => [slug, 0]));
      for (const e of list) {
        if (!Array.isArray(e?._srcs)) continue;
        for (const slug of new Set(e._srcs))
          if (slug in counts) counts[slug] += 1;
      }
      return counts;
    };
    const postFilter = creditedCounts(events);
    // Reserve tiers + visibility coverage (encore-select.js): core 80
    // -> festival/suburb/Dice reserves -> fill, hard cap 120, with
    // tier pick counts and eligible/remaining/exit per reserve tier.
    // Replaces the old first-100 + <=40-festivals slice (<=140).
    const selected = selectWithCoverage(events, city);
    events = selected.events;
    const survivingCredited = creditedCounts(events);
    const perSource = Object.fromEntries(EVENT_SOURCES.map(([slug], i) => [
      slug,
      {
        returned: laneReturned[i],
        postFilter: postFilter[slug],
        surviving: survivingCredited[slug],
        status: sourceStates.find((e) => e.slug === slug)?.state ?? "unknown",
      },
    ]));
    // Radius aggregate over the lanes whose rows survive into the
    // displayed list (zz-radius-copy-1735: every contributing source
    // must report a measured applied radius; a mixed list is
    // partial/metro, never a blanket mileage). Empty list: every
    // fulfilled envelope speaks. Centroid forwarding (H1/H2) makes
    // applied the normal product aggregate; metro/partial now mean
    // a lane genuinely didn't apply.
    const radius = aggregateRadius(events.length > 0
      ? EVENT_SOURCES.flatMap(([slug], i) =>
          survivingCredited[slug] > 0 ? [radiusEnvelopes[i]] : [])
      : radiusEnvelopes.filter((e) => e !== undefined));
    // Strip internal credit tags before return: _srcs must never reach
    // the result payload, Saved/localStorage, or logs (persource §3.3).
    for (const e of events)
      if (e && typeof e === "object") delete e._srcs;
    // Tri-state projection of the one aggregate, verbatim: the
    // reserve count frame prints an exact pool total only on proven
    // false; unknown (null) must read "of at least", never collapse
    // to false and claim completeness the bounds do not prove.
    const coverage = {
      ...selected.coverage,
      poolTruncated: searchBounds.poolTruncated,
      perSource,
      // Present iff the JamBase fan-out was attempted and a valid
      // record arrived; absent key (never {}) otherwise.
      ...(suburbLanes ? { suburbLanes } : {}),
    };
    const surviving = new Set(events.map((e) => e.source));
    return {
      events,
      coverage,
      searchBounds,
      sourcesUsed: sourcesUsed.filter((n) => surviving.has(n)),
      sourcesFailed,
      sourcesDegraded,
      // Header count honesty (1730): searched = lanes that answered
      // (ok/empty/partial); empty = searched, completed, contributed 0.
      // Not-covered/down/timeout/unknown are neither — never searched.
      sourcesSearched: sourceStates
        .filter((e) => ["ok", "empty", "partial"].includes(e.state))
        .map((e) => e.label),
      sourcesEmpty: sourceStates
        .filter((e) => e.state === "empty").map((e) => e.label),
      // 1641 §3: pure scope limits are not-covered (not failed, not
      // partial, aggregate degraded untouched); sourceStates carries
      // per-source classification + envelope place for copy, and is
      // the only per-state projection (no duplicate name lists).
      sourceStates,
      degraded: sourcesFailed.length > 0 || sourcesDegraded.length > 0,
      buildId,
      // Oldest answering source's data time (see sourceFreshness);
      // null when no lane answered or any answering lane's time is
      // unknown — the footer then makes no time claim at all.
      fetchedAt: radiusAnswered > 0 && unknownLanes === 0 && oldestDataMs != null
        ? new Date(oldestDataMs).toISOString() : null,
      // Tri-state, replacing the old hardcoded boolean: fresh = every
      // answering lane provably live, cached = every one a stored
      // copy, mixed = both, unknown = no proof either way.
      freshness: radiusAnswered === 0 ? "unknown"
        : cachedLanes > 0 && (freshLanes > 0 || unknownLanes > 0) ? "mixed"
        : cachedLanes > 0 ? "cached"
        : unknownLanes > 0 ? "unknown" : "fresh",
      // Compat boolean, now true exactly when some merged data is a
      // proven stored copy (freshness cached|mixed).
      fromCache: cachedLanes > 0,
      sourceFreshness,
      // Force contract outcome: requested / suppressed by the server
      // floor (fallback data above) / seconds until a force can apply.
      forceRefresh: Boolean(forceRefresh),
      refreshSuppressed,
      retryAfterSec,
      // Measured radius aggregate (encore-radius-copy.js): applied /
      // partial / metro with nullable mileages, centerBasis, scope.
      // Never a hardcoded tier.
      ...radius,
    };
  }

  // internal (lineup only): {signal, timeoutMs} bounds both legs by the
  // lineup deadline. Standalone calls pass nothing and keep the 15s-per-leg
  // bound with no lineup deadline.
  async function getArtistAudio({ artist }, internal = {}) {
    const legOpts = { signal: internal.signal, timeoutMs: internal.timeoutMs ?? 15_000 };
    const fp = await fingerprint(internal.signal);
    if (internal.signal?.aborted) {
      // Deadline fired while bootstrapping fp: no leg fetch may start
      // after it. Unavailable, never checked-empty.
      return {
        info: null, tracks: [], sourcesUsed: [],
        providers: null, flagsFingerprint: fp,
        sourcesChecked: [], sourcesUnavailable: ["iTunes"],
      };
    }
    const [sampler, info] = await Promise.allSettled([
      // v=2: native-stream tracks (2026-12-15) — busts day-cached
      // embed-only sampler bodies from before the iOS autoplay fix.
      get(`/sampler${qs({ artist, fp, v: 2 })}`, legOpts),
      get(`/artist-info${qs({ artist, fp })}`, legOpts),
    ]);
    const tracks =
      sampler.status === "fulfilled"
        ? (sampler.value.tracks ?? (Array.isArray(sampler.value) ? sampler.value : []))
        : [];
    const artistInfo =
      info.status === "fulfilled" ? (info.value.info ?? info.value ?? null) : null;
    const sourcesUsed = [
      ...new Set([
        ...(sampler.status === "fulfilled" ? (sampler.value.sourcesUsed ?? []) : []),
        ...tracks.map((t) => t.source).filter(Boolean),
      ]),
    ];
    // Capability contract (Stage A): pass through providers /
    // flagsFingerprint / sourcesChecked / sourcesUnavailable. A
    // rejected sampler leg is unavailable, never checked-empty; both
    // legs failing means capability unknown (providers: null), so copy
    // names nobody.
    const samplerBody = sampler.status === "fulfilled" ? sampler.value : null;
    const infoBody = info.status === "fulfilled" ? info.value : null;
    const providers =
      normalizeProviders(samplerBody?.providers) ??
      normalizeProviders(infoBody?.providers);
    const flagsFingerprint =
      [samplerBody?.flagsFingerprint, infoBody?.flagsFingerprint].find(
        (v) => typeof v === "string" && /^i[01]d[01]s[01]b[01]$/.test(v),
      ) ?? null;
    return {
      info: artistInfo?.name ? artistInfo : null,
      tracks,
      sourcesUsed,
      providers,
      flagsFingerprint,
      sourcesChecked: stringList(samplerBody?.sourcesChecked),
      sourcesUnavailable:
        sampler.status === "rejected"
          ? ["iTunes"]
          : stringList(samplerBody?.sourcesUnavailable),
    };
  }

  return {
    health: () => get("/health"),

    getEvents,

    // Route exists on both hosts; on failure degrade exactly like the
    // artifact handler's .catch(): empty place/candidates, honest copy.
    geocode: async ({ query }) => {
      try {
        const r = await get(`/geocode${qs({ query })}`);
        const candidates = Array.isArray(r.candidates) ? r.candidates : [];
        // §4.3 status pass-through. A missing/invalid status (e.g. an
        // older deploy) proves nothing about an empty result, so it
        // degrades to "unavailable" — never "not_found", which would
        // falsely declare the city unknown. Candidates in hand do
        // prove "ok".
        const status = ["ok", "not_found", "unavailable"].includes(r.status)
          ? r.status
          : candidates.length > 0 ? "ok" : "unavailable";
        return { status, place: r.place ?? null, candidates };
      } catch {
        return { status: "unavailable", place: null, candidates: [] };
      }
    },
    reverseGeocode: async ({ lat, lng }) => {
      // Coords arrive already rounded to 2dp by the caller (App.tsx);
      // round again defensively so precise coords never leave the
      // device, and send them in a POST body — never a URL query
      // string, where they would land in cache keys/access logs.
      const r2 = (n) => {
        const v = Math.round(Number(n) * 100) / 100;
        return v === 0 ? 0 : v; // normalise -0
      };
      try {
        const r = await req("/geocode/reverse", {
          fetchImpl,
          method: "POST",
          cache: "no-store",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lat: r2(lat), lng: r2(lng) }),
        });
        // Status discriminator pass-through (ok|not_found|unavailable);
        // missing/invalid proves nothing -> unavailable, unless a place
        // is in hand, which proves ok. Additive: place/message unchanged.
        const status = ["ok", "not_found", "unavailable"].includes(r.status)
          ? r.status
          : r.place ? "ok" : "unavailable";
        return { status, place: r.place ?? null, message: r.message ?? null };
      } catch {
        return { status: "unavailable", place: null, message: "Location lookup failed — search a city instead." };
      }
    },

    // Global artist schedule (/api/artist-info?schedule=1): exact-name
    // Songkick resolution server-side; ambiguous/no-exact returns
    // candidates, pick re-asks with id+slug. Any transport/shape
    // failure degrades to down — never empty (no-tour) by accident.
    getArtistSchedule: async ({ artist, id = null, slug = null }) => {
      const STATUSES = ["ok", "empty", "ambiguous", "no_exact_match", "down", "timeout"];
      try {
        const r = await get(`/artist-info${qs({ artist, id, slug, schedule: 1 })}`);
        const events = Array.isArray(r?.events) ? r.events : [];
        const status = STATUSES.includes(r?.status)
          ? r.status : events.length > 0 ? "ok" : "down";
        return {
          status,
          artist: r?.artist ?? null,
          candidates: Array.isArray(r?.candidates) ? r.candidates : [],
          events,
          degraded: Boolean(r?.degraded) || status === "down" || status === "timeout",
          sources: Array.isArray(r?.sources) ? r.sources : [],
          incompleteSources: Array.isArray(r?.incompleteSources) ? r.incompleteSources : [],
          notes: Array.isArray(r?.notes) ? r.notes : [],
        };
      } catch {
        return { status: "down", artist: null, candidates: [], events: [], degraded: true, sources: [], incompleteSources: [], notes: [] };
      }
    },

    getArtistAudio: ({ artist }) => getArtistAudio({ artist }),

    getLineupAudio: async ({ artists }) => {
      const startedAt = Date.now();
      const list = uniqArtists(artists, 18);
      if (list.length === 0) return { results: [] };
      const controller = new AbortController();
      const settled = new Array(list.length);
      let deadlineFired = false;
      let timer;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => {
          deadlineFired = true;
          controller.abort(); // cancel in-flight legs; stop dequeuing below
          resolve();
        }, lineupDeadline);
      });
      let next = 0;
      const workers = Array.from({ length: Math.min(4, list.length) }, async () => {
        while (!deadlineFired) {
          const i = next++;
          if (i >= list.length) break;
          const remaining = lineupDeadline - (Date.now() - startedAt);
          if (remaining <= 0) break; // no fetch may start at/after deadline
          const artist = list[i];
          try {
            const r = await getArtistAudio(
              { artist },
              { signal: controller.signal, timeoutMs: Math.min(15_000, remaining) },
            );
            // Late completion (signal ignored): discard, never mutate the
            // already-returned timeout placeholder.
            if (!deadlineFired) {
              settled[i] = {
                artist,
                tracks: r.tracks,
                status: r.tracks.length > 0 ? "ok" : "empty",
                genre: r.info?.genre ?? null,
                artwork: r.info?.artwork ?? null,
                providers: r.providers ?? null,
                flagsFingerprint: r.flagsFingerprint ?? null,
                sourcesChecked: r.sourcesChecked ?? [],
                sourcesUnavailable: r.sourcesUnavailable ?? [],
              };
            }
          } catch {
            if (!deadlineFired)
              settled[i] = {
                artist, tracks: [], status: "empty", genre: null, artwork: null,
                providers: null, flagsFingerprint: null,
                sourcesChecked: [], sourcesUnavailable: ["iTunes"],
              };
          }
        }
      });
      const pool = Promise.all(workers);
      pool.catch(() => {}); // late workers must not surface unhandled
      // Race bounds the return even if a fetch ignores the abort signal.
      await Promise.race([pool, deadline]);
      clearTimeout(timer);
      return {
        results: list.map(
          (artist, i) =>
            settled[i] ?? {
              artist, tracks: [], status: "timeout", genre: null, artwork: null,
              providers: null, flagsFingerprint: null,
              sourcesChecked: [], sourcesUnavailable: [],
            },
        ),
      };
    },

    getArtistImages: async ({ artists }) => {
      const list = uniqArtists(artists, 36);
      if (!list.length) return { images: [] };
      // UNOPTIMIZED (the owner, 2026-12-15): batch/resolution-cached photo
      // path broke rendering on iPhone; back to the pre-optimization
      // per-artist GET fan-out that worked. Working photos beat
      // efficient photos.
      const fp = await fingerprint();
      const found = await mapPool(list, 4, async (artist) => {
        try {
          const r = await get(`/photos${qs({ artist, fp, pv: PHOTO_EPOCH })}`);
          const image =
            r.image ?? r.images?.find((x) => x.artist === artist)?.image ?? r.images?.[0]?.image ?? null;
          return image ? { artist, image } : null;
        } catch {
          return null;
        }
      });
      return { images: found.filter(Boolean) };
    },

    getArtistMeta: async ({ artists }) => {
      const list = uniqArtists(artists, 36);
      if (!list.length) return { meta: [] };
      try {
        const r = await req("/artist-info", {
          fetchImpl, method: "POST", cache: "no-store",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ artists: list }),
        });
        if (Array.isArray(r.meta)) return { meta: r.meta };
      } catch { /* fall through */ }
      const fp = await fingerprint();
      const found = await mapPool(list, 4, async (artist) => {
        try {
          const r = await get(`/artist-info${qs({ artist, fp })}`);
          const info = r.info ?? r;
          return info && (info.genre || info.artwork)
            ? { artist, genre: info.genre ?? null, artwork: info.artwork ?? null }
            : null;
        } catch {
          return null;
        }
      });
      return { meta: found.filter(Boolean) };
    },

    // /api/lineup backfill (§8.5 passthrough): additive
    // status/reason/lineupCount/degraded/fetchedAt surface to the UI,
    // reading the body on 502 so down/timeout is distinguishable from
    // genuine empty (headliner-only). Closed sets are validated here;
    // an unknown/missing status proves nothing, so <2 artists without
    // a valid status degrades to down — never empty. Reason codes are
    // for logic/diagnostics; the UI must not render them raw.
    getLineup: async ({ url, source, name = "", venue = "", isFestival = false }) => {
      const STATUSES = ["ok", "empty", "unsupported", "down", "timeout"];
      const REASONS = [
        "http_403", "http_429", "http_5xx", "http_other", "challenge",
        "parse", "truncated", "redirect_blocked", "circuit_open",
        "upstream_timeout", "unsupported_source",
      ];
      const normalize = (r) => {
        const artists = stringList(r?.artists).slice(0, 120);
        const status = STATUSES.includes(r?.status)
          ? r.status
          : artists.length >= 2 ? "ok" : "down";
        return {
          artists,
          lineupStatus: ["listed", "partial", "headliner-only"].includes(r?.lineupStatus)
            ? r.lineupStatus
            : artists.length >= 2 ? "listed" : "headliner-only",
          lineupSources: stringList(r?.lineupSources),
          lineupCount:
            Number.isInteger(r?.lineupCount) && r.lineupCount >= 0
              ? r.lineupCount
              : null,
          status,
          degraded: status === "down" || status === "timeout",
          reason: REASONS.includes(r?.reason) ? r.reason : null,
          fetchedAt:
            typeof r?.fetchedAt === "string" && Number.isFinite(Date.parse(r.fetchedAt))
              ? r.fetchedAt
              : null,
        };
      };
      try {
        return normalize(
          await get(`/lineup${qs({ url, source, name, venue, festival: isFestival ? "1" : null })}`),
        );
      } catch (err) {
        // 502 body is the contract for down/timeout; anything else
        // (network, 400/404, non-JSON, a body claiming ok on an error)
        // is an unchecked lineup: down, with no invented reason/time.
        if (err?.body?.status === "down" || err?.body?.status === "timeout")
          return normalize(err.body);
        return normalize(null);
      }
    },

    getVlogs: async ({ festival, city = "", editionYear = null, state = null }) => {
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(
        `${festival} ${editionYear ?? ""} vlog`.trim(),
      )}`;
      try {
        const r = await get(
          `/vlogs${qs({ festival, year: editionYear, city: city || null, state })}`,
        );
        return { videos: r.videos ?? [], searchUrl: r.searchUrl ?? searchUrl };
      } catch {
        return { videos: [], searchUrl };
      }
    },

    // Per-item fan-out (artifact batch cap 24); only found prices return,
    // unknown stays unknown. Dedupe identical artist/date/city lookups.
    enrichPrices: async ({ items }) => {
      const list = (items ?? []).slice(0, 24);
      const cache = new Map();
      const prices = await mapPool(list, 3, async (item) => {
        const key = `${stripThe(item.artist)}|${item.date}|${norm(item.city)}`;
        if (!cache.has(key)) {
          cache.set(
            key,
            get(`/prices${qs({ artist: item.artist, city: item.city, date: item.date, state: item.state })}`)
              .then((r) => {
                const hit =
                  r.price != null
                    ? r
                    : (r.prices?.find((p) => p.id === item.id) ?? r.prices?.[0] ?? null);
                return hit && typeof hit.price === "number" && hit.url
                  ? { price: hit.price, url: hit.url }
                  : null;
              })
              .catch(() => null),
          );
        }
        const hit = await cache.get(key);
        return hit ? { id: item.id, ...hit } : null;
      });
      return { prices: prices.filter(Boolean) };
    },

    // Live sold-out/price verification for one event detail
    // (2026-12-15): server re-fetches the source page bypassing
    // city cache, caches the result 30m per event. Closed status
    // set validated here; anything unrecognized is "unknown"
    // (couldn't verify), never available/sold-out by default.
    verifyEvent: async ({ url, source, artist, date, city, state, venue }) => {
      const unknown = {
        status: "unknown", price: null, priceSource: null, priceUrl: null,
        resaleAvailable: false, cancelled: false, postponed: false,
        source, checkedAt: null, cache: "miss",
      };
      try {
        const r = await get(`/prices${qs({
          verify: "1", url, source, artist, date, city, state, venue,
        })}`);
        return {
          status: ["available", "sold_out", "unknown"].includes(r?.status)
            ? r.status : "unknown",
          price: typeof r?.price === "number" && r.price > 0 ? r.price : null,
          priceSource: typeof r?.priceSource === "string" ? r.priceSource : null,
          priceUrl: typeof r?.priceUrl === "string" ? r.priceUrl : null,
          resaleAvailable: r?.resaleAvailable === true,
          cancelled: r?.cancelled === true,
          postponed: r?.postponed === true,
          source,
          checkedAt:
            typeof r?.checkedAt === "string" &&
            Number.isFinite(Date.parse(r.checkedAt)) ? r.checkedAt : null,
          cache: ["hit", "miss", "off"].includes(r?.cache) ? r.cache : "miss",
        };
      } catch {
        return unknown;
      }
    },

    // Saved Shows: localStorage only (see encore-saved-local.js).
    listSaved: async () => listSaved(),
    toggleSaved: async ({ event }) => toggleSaved({ event }),
  };
}

export const api = createApi();
export default api;
