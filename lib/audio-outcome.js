// Audio leg outcome typing (zz-audio-breaker-1735.md §4-§6, hosting
// slice). One discriminated outcome per provider leg, so "provider
// down", "genuinely no match", "identity gate rejected it" and
// "kill-switch off" stop collapsing into the same null/[]/empty.
//
// Hosting reality today: only the iTunes leg is built
// (lib/itunes.js); Deezer/SoundCloud/Bandcamp have flags
// (lib/provider-flags.js, all false in prod) but no adapters. Their
// outcomes here are therefore `disabled` until an adapter lands —
// and any future adapter MUST fetch through fetchAudioJson below
// (the shared path: same-host redirect policy, single attempt, no
// blind 403/429 retry, typed outcome) rather than a raw fetch.
// That retires the artifact's Bandcamp raw-fetch bypass by
// construction: there is no other sanctioned way to call a provider.
//
// The breaker state machine itself (§3) lives in
// lib/audio-breaker.js, wired via lib/audio-breaker-live.js.
// Outcomes carry `breakerVote`
// ("hard" | "soft" | "permanent" | "none") + `voteWeight` so that
// slice can count legs without re-deriving classification.
// Web-standard only. fetchImpl injectable for tests.
import { fetchSameHost } from "./safe-fetch.js";
import { normalizeFlags } from "./provider-flags.js";

/**
 * @typedef {"itunes"|"deezer"|"soundcloud"|"bandcamp"} ProviderId
 * @typedef {{kind:"ok", tracks:number, usable?:number,
 *   partialFailure?:object, breakerVote:"none", resetStreak:true}
 *  | {kind:"empty", reason?:string, breakerVote:"none", resetStreak:true}
 *  | {kind:"rejected", reason:"no_exact"|"generic_uncorroborated"|
 *      "ambiguous_exact"|"identity_gate",
 *      breakerVote:"none", resetStreak:true}
 *  | {kind:"disabled", reason?:string, breakerVote:"none", resetStreak:false}
 *  | {kind:"transient", failure:"rate_limited"|"blocked"|"upstream_5xx"|
 *      "timeout"|"network"|"parse"|"breaker_open",
 *      status?:number, retryAfterMs?:number,
 *      breakerVote:"hard"|"soft"|"none", voteWeight?:number, resetStreak:false}
 *  | {kind:"permanent", failure:"endpoint_gone"|"auth_config"|"schema_drift",
 *      status?:number, breakerVote:"permanent", resetStreak:false}
 * } LegOutcome
 */

export const AUDIO_PROVIDERS = ["itunes", "deezer", "soundcloud", "bandcamp"];

const freeze = (o) => Object.freeze(o);

export const okOutcome = (tracks, { usable, partialFailure } = {}) => freeze({
  kind: "ok", tracks, ...(usable !== undefined ? { usable } : {}),
  ...(partialFailure ? { partialFailure } : {}),
  breakerVote: "none", resetStreak: true,
});
export const emptyOutcome = (reason) => freeze({
  kind: "empty", ...(reason ? { reason } : {}),
  breakerVote: "none", resetStreak: true,
});
export const rejectedOutcome = (reason) => freeze({
  kind: "rejected", reason, breakerVote: "none", resetStreak: true,
});
export const disabledOutcome = (reason) => freeze({
  kind: "disabled", ...(reason ? { reason } : {}),
  breakerVote: "none", resetStreak: false,
});
export const transientOutcome = (failure, { status, retryAfterMs, breakerVote = "soft", voteWeight } = {}) => freeze({
  kind: "transient", failure,
  ...(status !== undefined ? { status } : {}),
  ...(retryAfterMs !== undefined && retryAfterMs !== null ? { retryAfterMs } : {}),
  breakerVote, ...(voteWeight !== undefined ? { voteWeight } : {}),
  resetStreak: false,
});
export const permanentOutcome = (failure, { status } = {}) => freeze({
  kind: "permanent", failure,
  ...(status !== undefined ? { status } : {}),
  breakerVote: "permanent", resetStreak: false,
});

// Retry-After: delta-seconds or HTTP-date -> ms from nowMs, else null.
export function parseRetryAfterMs(raw, nowMs = Date.now()) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const v = raw.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null;
}

// Classify a non-2xx provider response (§5.1). `endpoint:"fixed"` is
// the provider's search/autocomplete/lookup endpoint itself (a
// 404/410 there means the contract moved); `endpoint:"resource"` is
// a per-artist resource (404/410 there is a coherent empty).
// Returns null for 2xx — the caller classifies the parsed body.
export function classifyAudioHttp(provider, status, { retryAfterMs = null, endpoint = "fixed" } = {}) {
  if (status >= 200 && status < 300) return null;
  if (status === 429)
    return transientOutcome("rate_limited", { status, retryAfterMs, breakerVote: "hard" });
  if (status === 403) {
    // TODO(fixture-capture): iTunes auth-shaped 403 bodies would be
    // permanent/auth_config (§5.2) — do not guess the body shape;
    // until a real 403 body is captured, every iTunes 403 is the
    // throttling reading (transient/blocked, hard vote).
    // SoundCloud 403 = bot wall (hard); Deezer 403 ambiguous (soft);
    // Bandcamp 403 may be a transient WAF call (double-soft: weight
    // 2, so the next slice's threshold sees two within its window).
    const vote = provider === "itunes" || provider === "soundcloud"
      ? { breakerVote: "hard" }
      : provider === "bandcamp"
        ? { breakerVote: "soft", voteWeight: 2 }
        : { breakerVote: "soft" };
    return transientOutcome("blocked", { status, retryAfterMs, ...vote });
  }
  if (status === 401) return permanentOutcome("auth_config", { status });
  if (status === 404 || status === 410)
    return endpoint === "resource"
      ? emptyOutcome("resource_gone")
      : permanentOutcome("endpoint_gone", { status });
  // Soft-vote statuses carry Retry-After (S0 §3.1): the breaker
  // honors it if this leg opens / fails a probe. Not carried on
  // 400 (vote none, nothing consumes it) or permanent 401/404/410.
  if (status >= 500)
    return transientOutcome("upstream_5xx", { status, retryAfterMs });
  if (status === 400)
    // Our constructed request is wrong: degraded for caching, but
    // no breaker vote and no streak reset (§5.1 "our bug" row).
    return transientOutcome("blocked", { status, breakerVote: "none" });
  // Other 4xx (405/406/409/422...): uncertainty fails toward pausing.
  return transientOutcome("blocked", { status, retryAfterMs });
}

// Classify a thrown fetch/parse error. An error already carrying a
// typed outcome (thrown by a leg wrapper) passes through unchanged.
export function classifyAudioError(provider, err) {
  if (err?.audioOutcome) return err.audioOutcome;
  if (err?.name === "TimeoutError" || err?.name === "AbortError")
    return transientOutcome("timeout");
  if (err?.reason === "redirect")
    // Off-host/downgrade redirect refused by safe-fetch: the
    // endpoint's behavior changed under us; pause, don't follow.
    return transientOutcome("blocked");
  if (err instanceof SyntaxError || err?.name === "SyntaxError")
    return transientOutcome("parse");
  return transientOutcome("network");
}

// Error carrying a typed outcome, for leg wrappers that still throw
// internally (lib/itunes.js) so status/retry-after survive the catch.
export function audioLegError(provider, outcome) {
  const err = new Error(`${provider} ${outcome.kind}${outcome.status ? ` ${outcome.status}` : ""}`);
  err.audioOutcome = outcome;
  if (outcome.status !== undefined) err.status = outcome.status;
  return err;
}

// THE shared provider fetch path. Every audio leg — iTunes today,
// Deezer/SoundCloud/Bandcamp when their adapters land — goes
// through here; no raw provider fetch anywhere else.
//
// - Flag gate: when `flags` is supplied and the provider is not
//   literally true, returns disabled with ZERO network calls.
//   (Callers that already gated may omit flags.)
// - Single attempt, always: NO blind retry on 403/429/5xx. The
//   artifact's fetchJson retry doubled load against a provider
//   that just said "slow down"; hosting never had it and this
//   wrapper is where that stays true (asserted by call-count tests).
// - Same-host HTTPS redirect policy via fetchSameHost; caller init
//   (method/body/headers/cf) passes through unchanged, so a future
//   Bandcamp autocomplete POST keeps its body/headers verbatim.
// - Never throws for upstream causes: resolves { outcome, body,
//   status }; body is the parsed JSON on 2xx, else null. A 2xx
//   whose body is not JSON is transient/parse. Shape validation of
//   a parsed body stays with the leg (it knows its contract), which
//   maps a wrong shape to transient/parse — see lib/itunes.js.
//   TODO(fixture-capture): Deezer quota-error-inside-200 and
//   SoundCloud challenge-HTML-200 are NOT coded here blind (§5.2);
//   until real bodies are captured, a Deezer 200 without its data
//   array classifies transient/parse at the leg (soft, still
//   protective), and zero-link SoundCloud pages stay empty.
export async function fetchAudioJson(provider, url, {
  fetchImpl = fetch, flags, init = {}, timeoutMs = 6000, endpoint = "fixed",
} = {}) {
  if (flags !== undefined && !normalizeFlags(flags)[provider])
    return { outcome: disabledOutcome("provider_disabled"), body: null, status: null };
  let res;
  try {
    ({ res } = await fetchSameHost(fetchImpl, url, {
      ...init,
      signal: init.signal ?? (typeof AbortSignal !== "undefined" && AbortSignal.timeout
        ? AbortSignal.timeout(timeoutMs) : undefined),
    }));
  } catch (err) {
    return { outcome: classifyAudioError(provider, err), body: null, status: null };
  }
  if (!res.ok) {
    let retryAfterMs = null;
    try { retryAfterMs = parseRetryAfterMs(res.headers?.get?.("retry-after")); }
    catch { /* unparseable header: classification stands without it */ }
    return {
      outcome: classifyAudioHttp(provider, res.status, { retryAfterMs, endpoint }),
      body: null, status: res.status,
    };
  }
  try {
    return { outcome: null, body: await res.json(), status: res.status };
  } catch (err) {
    return { outcome: classifyAudioError(provider, err), body: null, status: res.status };
  }
}

// A leg outcome degrades the merged result when the provider failed
// (transient/permanent) or only partially answered (ok with a
// failed sub-call). Empty/rejected/disabled are coherent answers.
export const isDegradedOutcome = (o) =>
  !!o && (o.kind === "transient" || o.kind === "permanent" ||
    (o.kind === "ok" && !!o.partialFailure));

// Outcomes for providers with no adapter in this tree yet: disabled
// whether the flag is off (prod) or on-but-unbuilt (honest reason,
// never a silent empty). The built leg's outcome overrides its slot.
export function legOutcomeMap(builtProvider, builtOutcome, flags) {
  const providers = normalizeFlags(flags);
  const map = {};
  for (const p of AUDIO_PROVIDERS)
    map[p] = p === builtProvider
      ? builtOutcome
      : disabledOutcome(providers[p] ? "adapter_not_built" : "provider_disabled");
  return map;
}
