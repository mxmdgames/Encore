// Audio provider circuit breaker state machine
// (zz-audio-breaker-1735.md §3 + §5.3 + §7, hosting slice).
//
// WIRED FLAG-OFF (S2+S3, §3.4): the only prod importer is
// lib/audio-breaker-live.js (singleton + fail-open wrappers), whose
// only prod importers are the iTunes/photos legs — both exact sets
// are asserted by the wired guards in lib/audio-breaker.test.mjs
// (the former dark guard, retired at wiring). Provider flags stay
// OFF in prod (lib/provider-flags.js; check-flags) until a recorded
// legal decision, so flag-off legs short-circuit before any network
// and the only prod effect is the disabled reset. It consumes the
// typed leg outcomes from
// lib/audio-outcome.js (breakerVote / voteWeight / resetStreak) and
// re-derives no classification of its own. No network, no console,
// no Node APIs; clock and jitter source are injectable for tests.
//
// Shape (§3.1): closed -> open -> half-open -> closed|open, plus
// permanent-open (60 min flat) for provider-scope permanent votes
// and parse-streak schema drift (§5.3). One leg = at most one vote
// (§2.1); only provider-scope transient/permanent outcomes count
// (§2.2); ok/empty/rejected reset streaks; disabled and
// breaker_open fast-fails never move counters or timers.
//
// Ambiguities in the spec, resolved here (documented choices):
// - Soft-streak window: 5 min for iTunes/Deezer/SoundCloud (§3.2
//   table); 10 min for Bandcamp, because its double-soft 403 rule
//   is "2 within 10 min" and a 5-min window would silently halve
//   that. SoundCloud's table row states no window; §8.3's window
//   decay is applied uniformly.
// - Cooldown jitter (±10% on the expiry instant, §3.1) applies
//   after the max-cooldown cap and to permanent-open too, so an
//   expiry can land up to 10% past the nominal cap/flat 60 min.
//   snapshot().cooldownMs is the pre-jitter capped value. The
//   expiry is floored at the capped Retry-After instant: jitter
//   may delay a probe past Retry-After, never advance it before
//   (the cap itself still applies — a Retry-After beyond
//   maxCooldownMs is honored only to the cap, §3.2).
// - A real upstream outcome recorded while already open (leg was
//   in flight when the breaker opened) does not extend the
//   cooldown and does not add to the soft streak — otherwise a
//   fan-out batch already in flight could push expiry out
//   indefinitely. Exceptions: a permanent vote upgrades open ->
//   permanent-open (but never extends permanent-open), and parse
//   outcomes still feed the §5.3 parse streak in any state.
// - A coherent outcome while open resets streaks but does not
//   close the breaker early: only the half-open probe closes it,
//   so a Retry-After pause is honored in full.
// - Opening resets the soft streak to 0; a failed probe reopens
//   by rule (doubled cooldown), not by re-reaching the threshold.
// - Probe lease: if a half-open probe never records (crash /
//   abandoned leg), a new probe may be granted after 60 s (leg
//   timeouts are 4-6 s, lineup deadline 15 s), so half-open can
//   never wedge shut. A probe recording disabled / vote-"none"
//   (e.g. our-bug 400, §5.1) releases the probe slot and stays
//   half-open; the next leg probes again, but only
//   PROBE_RELEASE_LIMIT consecutive such releases are allowed —
//   the next one reopens by the soft rule (trigger probe_soft)
//   instead of releasing, so a provider that 400s every probe
//   cannot be probed at request rate. Probe identity: each
//   probe grant mints a probeId and only a record carrying that
//   exact id may resolve/release half-open, and only while its
//   60 s lease is live: a record from a stale probe — superseded
//   after lease lapse, or itself arriving after lease lapse with
//   no intervening acquire — is counted for volume (and parse
//   streak) but moves no state and releases nothing; the next
//   acquire re-grants. Leg timeouts are 4-6 s, so a post-lease
//   record is stale evidence, never a slow leg. A concurrent
//   fast-fail recording its breaker_open outcome (probeId null)
//   is likewise volume-only (wiring packet §2).
// - Flag-off (§3.3 kill switch): acquire/record with flags where
//   the provider is not literally true resets that provider to
//   closed/zeroed and counts no vote, so re-enabling starts
//   closed. A disabled outcome recorded without flags touches
//   nothing (it may mean adapter_not_built, not a kill switch).
// - Unknown provider id throws TypeError (closed enum, house
//   style): a programming error must be loud in tests, and the
//   lib/audio-breaker-live.js owns the fail-open wrapping.
import { AUDIO_PROVIDERS, disabledOutcome, transientOutcome } from "./audio-outcome.js";
import { normalizeFlags } from "./provider-flags.js";

const MIN = 60_000;

// §3.2 thresholds. hard/soft base cooldowns differ per trigger
// class; maxCooldown caps doubling and Retry-After alike.
export const BREAKER_PARAMS = Object.freeze({
  itunes: Object.freeze({
    softThreshold: 4, softWindowMs: 5 * MIN,
    hardCooldownMs: 5 * MIN, softCooldownMs: 2 * MIN, maxCooldownMs: 15 * MIN,
  }),
  deezer: Object.freeze({
    softThreshold: 3, softWindowMs: 5 * MIN,
    hardCooldownMs: 5 * MIN, softCooldownMs: 2 * MIN, maxCooldownMs: 15 * MIN,
  }),
  soundcloud: Object.freeze({
    softThreshold: 2, softWindowMs: 5 * MIN,
    hardCooldownMs: 30 * MIN, softCooldownMs: 5 * MIN, maxCooldownMs: 30 * MIN,
  }),
  bandcamp: Object.freeze({
    softThreshold: 3, softWindowMs: 10 * MIN,
    hardCooldownMs: 10 * MIN, softCooldownMs: 3 * MIN, maxCooldownMs: 30 * MIN,
  }),
});

export const BREAKER_STATES = Object.freeze(
  ["closed", "open", "half_open", "permanent_open"]);
export const PERMANENT_COOLDOWN_MS = 60 * MIN; // §3.1, flat, no doubling
export const PARSE_ESCALATION_THRESHOLD = 5; // §5.3 schema_drift
export const PROBE_LEASE_MS = 60_000; // documented choice, see header
export const PROBE_RELEASE_LIMIT = 3; // documented choice, see header

// Closed enums for observability counting (§7). Counter labels are
// built only from these sets (unknown outcome fields collapse to
// "other"), so no artist/URL/status/free text can ever become a
// label — same discipline as lib/observability.js, whose registry
// carries both breaker counters; labels emitted here match it
// exactly, and lib/audio-breaker-live.js (the producer) adds only
// surface:"hosting" when forwarding (wiring packet §6.1).
const OUTCOME_KINDS = new Set(
  ["ok", "empty", "rejected", "disabled", "transient", "permanent"]);
const FAILURES = new Set([
  "none", "rate_limited", "blocked", "upstream_5xx", "timeout",
  "network", "parse", "breaker_open",
  "endpoint_gone", "auth_config", "schema_drift",
]);
const VOTES = new Set(["hard", "soft", "permanent", "none"]);

const freshState = () => ({
  state: "closed",
  consecutiveTransient: 0, // weighted soft streak (§3.1)
  streakStartedAt: null,
  parseStreak: 0,
  reopenCount: 0,
  openUntil: null,
  cooldownMs: null,
  probeInFlight: false,
  probeStartedAt: null,
  probeId: null, // live probe's token; only its holder resolves half-open
  probeReleases: 0, // consecutive non-resolving probe releases (cap above)
});

export function createAudioBreaker({ now = Date.now, random = Math.random, onEvent } = {}) {
  if (typeof now !== "function") throw new TypeError("createAudioBreaker: now must be a function");
  if (typeof random !== "function") throw new TypeError("createAudioBreaker: random must be a function");
  const states = new Map(AUDIO_PROVIDERS.map((p) => [p, freshState()]));
  const counters = new Map(); // `${name}\n${k=v,...}` -> {name, labels, value}
  let nextProbeId = 0; // monotonic probe tokens, never reused in an isolate

  const paramsFor = (provider) => {
    const params = BREAKER_PARAMS[provider];
    if (!params) throw new TypeError("audio breaker: unknown provider");
    return params;
  };

  // Enum-only counting + optional sink. Fail-open: a throwing sink
  // never breaks the leg path (observability discipline, §7).
  function count(name, labels, alert = false) {
    const key = `${name}\n${Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(",")}`;
    const cell = counters.get(key);
    if (cell) cell.value += 1;
    else counters.set(key, { name, labels: { ...labels }, value: 1 });
    if (typeof onEvent === "function") {
      try { onEvent(Object.freeze({ name, labels: Object.freeze({ ...labels }), alert })); }
      catch { /* fail-open */ }
    }
  }
  // reopen bucket (wiring packet §6.2): post-transition reopenCount,
  // bucketed 0|1|2|3|4plus to match the observability registry.
  // Callers pass the count explicitly: probe_ok passes it after
  // zeroing ("0"), cooldown_expired the standing count, and
  // disabled_reset the pre-reset count captured in resetProvider
  // (review F7 — freshState() would otherwise erase it to "0").
  const countTransition = (provider, from, to, trigger, reopenCount, alert = false) =>
    count("encore_audio_breaker_transitions_total",
      { provider, from, to, trigger,
        reopen: reopenCount >= 4 ? "4plus" : String(reopenCount) }, alert);
  function countOutcome(provider, outcome, stateAfter) {
    // §7: healthy majority (ok/empty/rejected) is not counted;
    // disabled/breaker_open are counted so fast-fail volume and
    // kill-switch volume stay visible without minting votes.
    if (outcome.kind === "ok" || outcome.kind === "empty" || outcome.kind === "rejected")
      return;
    count("encore_audio_breaker_outcomes_total", {
      provider,
      kind: OUTCOME_KINDS.has(outcome.kind) ? outcome.kind : "other",
      // Disabled outcomes carry no failure field (§6.1): emit the
      // registry's "none", not "other". A present-but-unknown
      // failure still collapses to "other" (fail-visible drift).
      failure: outcome.failure === undefined ? "none"
        : FAILURES.has(outcome.failure) ? outcome.failure : "other",
      vote: VOTES.has(outcome.breakerVote) ? outcome.breakerVote : "other",
      state: stateAfter,
    });
  }

  const jitteredExpiry = (atMs, cooldownMs) => {
    const r = Number(random());
    const frac = Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0.5;
    return Math.round(atMs + cooldownMs * (1 + (frac * 2 - 1) * 0.1));
  };

  function openBreaker(provider, s, { to, trigger, baseMs, retryAfterMs, atMs, alert = false }) {
    const params = paramsFor(provider);
    const cap = to === "permanent_open" ? PERMANENT_COOLDOWN_MS : params.maxCooldownMs;
    const retry = Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? Math.min(retryAfterMs, cap) : 0;
    const cooldownMs = Math.min(cap, Math.max(baseMs, retry));
    const from = s.state;
    s.state = to;
    s.cooldownMs = cooldownMs;
    // Floor at the capped Retry-After instant (header): negative
    // jitter truncates there, positive jitter still decorrelates.
    s.openUntil = Math.max(Math.ceil(atMs + retry),
      jitteredExpiry(atMs, cooldownMs));
    s.consecutiveTransient = 0;
    s.streakStartedAt = null;
    s.probeInFlight = false;
    s.probeStartedAt = null;
    s.probeId = null;
    s.probeReleases = 0;
    countTransition(provider, from, to, trigger, s.reopenCount, alert);
    return cooldownMs;
  }

  function flagOff(provider, flags) {
    return flags !== undefined && !normalizeFlags(flags)[provider];
  }
  function resetProvider(provider, { countReset = false } = {}) {
    const s = states.get(provider);
    const was = s.state;
    // Capture before freshState() zeroes it (F7): disabled_reset
    // carries the pre-reset reopen bucket, pinned in tests.
    const reopenCount = s.reopenCount;
    states.set(provider, freshState());
    if (countReset && was !== "closed")
      countTransition(provider, was, "closed", "disabled_reset", reopenCount);
  }

  // Per-leg gate (§3.4.1: checked at leg start, so a breaker that
  // opens mid-batch stops the remaining legs). Returns a frozen
  // decision; when not allowed, `outcome` is the typed fast-fail
  // the leg returns instead of fetching (zero network, vote
  // "none", so recording it can never extend the cooldown).
  function acquire(provider, { flags } = {}) {
    paramsFor(provider);
    if (flagOff(provider, flags)) {
      resetProvider(provider, { countReset: true });
      return Object.freeze({
        allowed: false, probe: false, probeId: null, state: "closed", reason: "disabled",
        outcome: disabledOutcome("provider_disabled"),
      });
    }
    const s = states.get(provider);
    const atMs = now();
    if (s.state === "closed")
      return Object.freeze({ allowed: true, probe: false, probeId: null, state: "closed", reason: "closed" });
    if (s.state === "open" || s.state === "permanent_open") {
      if (atMs < s.openUntil)
        return Object.freeze({
          allowed: false, probe: false, probeId: null, state: s.state, reason: "breaker_open",
          retryAfterMs: s.openUntil - atMs,
          outcome: transientOutcome("breaker_open",
            { breakerVote: "none", retryAfterMs: s.openUntil - atMs }),
        });
      // Cooldown expired: exactly one probe (§3.1 half-open).
      const from = s.state;
      s.state = "half_open";
      s.openUntil = null;
      s.cooldownMs = null;
      s.probeInFlight = true;
      s.probeStartedAt = atMs;
      s.probeId = ++nextProbeId;
      countTransition(provider, from, "half_open", "cooldown_expired", s.reopenCount);
      return Object.freeze({ allowed: true, probe: true, probeId: s.probeId, state: "half_open", reason: "probe" });
    }
    // half_open: concurrent legs fast-fail until the probe resolves
    // (or its lease lapses — documented choice in the header).
    if (s.probeInFlight && atMs - s.probeStartedAt < PROBE_LEASE_MS)
      return Object.freeze({
        allowed: false, probe: false, probeId: null, state: "half_open", reason: "breaker_open",
        outcome: transientOutcome("breaker_open", { breakerVote: "none" }),
      });
    // Lease lapsed (or slot released): re-grant with a fresh token;
    // any previous holder's id is now stale and cannot resolve.
    s.probeInFlight = true;
    s.probeStartedAt = atMs;
    s.probeId = ++nextProbeId;
    return Object.freeze({ allowed: true, probe: true, probeId: s.probeId, state: "half_open", reason: "probe" });
  }

  // Record one leg outcome (one vote max, §2.1). Returns a frozen
  // { state, counted, transition } summary; `transition` is the
  // enum trigger when this record moved the state, else null.
  // `probeId` is the token from the acquire decision that let this
  // leg run: in half-open, only the live token's holder, recording
  // within its 60 s lease, may close, reopen, or release the probe
  // slot (wiring packet §2; lease-expiry pin 0131).
  function record(provider, outcome, { flags, probeId } = {}) {
    const params = paramsFor(provider);
    if (!outcome || typeof outcome !== "object" || !OUTCOME_KINDS.has(outcome.kind))
      throw new TypeError("audio breaker: outcome must be a typed leg outcome");
    if (flagOff(provider, flags)) {
      resetProvider(provider, { countReset: true });
      return Object.freeze({ state: "closed", counted: false, transition: null });
    }
    const s = states.get(provider);
    const atMs = now();
    const wasHalfOpen = s.state === "half_open";
    let transition = null;
    let counted = false;

    const releaseProbe = () => {
      s.probeInFlight = false; s.probeStartedAt = null; s.probeId = null;
    };
    // Non-resolving holder release (disabled / breaker_open /
    // vote-"none"): release the slot, but cap consecutive
    // releases — at the limit, reopen by the soft rule instead
    // (header), so half-open cannot probe at request rate.
    const releaseOrReopen = () => {
      s.probeReleases += 1;
      if (s.probeReleases < PROBE_RELEASE_LIMIT) { releaseProbe(); return; }
      counted = true;
      s.reopenCount += 1;
      transition = "probe_soft";
      openBreaker(provider, s, {
        to: "open", trigger: transition, atMs,
        baseMs: params.softCooldownMs * 2 ** s.reopenCount,
        retryAfterMs: outcome.retryAfterMs,
      });
    };
    // §5.3 parse streak: real parse outcomes count in any state
    // (in-flight legs included), exactly once per leg; coherent
    // outcomes clear it below.
    const isParseVote = outcome.kind === "transient" &&
      outcome.failure === "parse" &&
      (outcome.breakerVote === "soft" || outcome.breakerVote === "hard");
    if (isParseVote) s.parseStreak += 1;

    const isLiveProbe = probeId != null && probeId === s.probeId &&
      atMs - s.probeStartedAt < PROBE_LEASE_MS;
    if (wasHalfOpen && !isLiveProbe) {
      // Not the live probe: a concurrent fast-fail recording its
      // breaker_open outcome, a stale probe superseded after its
      // lease lapsed, or the holder's own lease lapsed before it
      // recorded (un-superseded but stale — same path). Counted
      // for §7 volume (and parse streak above), but no state
      // move, no probe release, and no schema-drift escalation
      // until the live probe resolves —
      // otherwise single-probe breaks the moment wiring records
      // fast-fails. Records in closed/open/permanent_open ignore
      // probeId: existing in-flight rules stand there.
      countOutcome(provider, outcome, s.state);
      return Object.freeze({ state: s.state, counted: false, transition: null });
    }

    if (outcome.kind === "disabled" || outcome.failure === "breaker_open") {
      // Kill-switch / fast-fail: no counters, no timers (§3.1/§3.3).
      // A probe slot is released so half-open cannot wedge.
      if (wasHalfOpen) releaseOrReopen();
    } else if (outcome.resetStreak || outcome.kind === "ok" ||
               outcome.kind === "empty" || outcome.kind === "rejected") {
      // Coherent answer = health evidence (§3.1/§3.3).
      s.consecutiveTransient = 0;
      s.streakStartedAt = null;
      s.parseStreak = 0;
      counted = true;
      if (wasHalfOpen) {
        s.state = "closed";
        s.reopenCount = 0;
        s.probeReleases = 0;
        s.openUntil = null;
        s.cooldownMs = null;
        releaseProbe();
        transition = "probe_ok";
        countTransition(provider, "half_open", "closed", transition, s.reopenCount); // zeroed above -> "0"
      }
    } else if (outcome.breakerVote === "permanent" || outcome.kind === "permanent") {
      counted = true;
      if (s.state !== "permanent_open") {
        transition = wasHalfOpen ? "probe_permanent" : "permanent";
        openBreaker(provider, s, {
          to: "permanent_open", trigger: transition,
          baseMs: PERMANENT_COOLDOWN_MS, atMs, alert: true,
        });
      }
      // Already permanent_open: no extension of the flat 60 min.
    } else if (isParseVote &&
               s.parseStreak >= PARSE_ESCALATION_THRESHOLD &&
               s.state !== "permanent_open") {
      // §5.3: repeated parse = schema drift, a human should look.
      // Checked before hard/soft handling so the 5th parse
      // escalates instead of merely reopening.
      counted = true;
      transition = "schema_drift";
      openBreaker(provider, s, {
        to: "permanent_open", trigger: transition,
        baseMs: PERMANENT_COOLDOWN_MS, atMs, alert: true,
      });
    } else if (outcome.breakerVote === "hard") {
      counted = true;
      if (wasHalfOpen) {
        s.reopenCount += 1;
        transition = "probe_hard";
        openBreaker(provider, s, {
          to: "open", trigger: transition, atMs,
          baseMs: params.hardCooldownMs * 2 ** s.reopenCount,
          retryAfterMs: outcome.retryAfterMs,
        });
      } else if (s.state === "closed") {
        transition = "hard";
        openBreaker(provider, s, {
          to: "open", trigger: transition, atMs,
          baseMs: params.hardCooldownMs * 2 ** s.reopenCount,
          retryAfterMs: outcome.retryAfterMs,
        });
      }
      // Already open/permanent_open: in-flight leg, no extension.
    } else if (outcome.breakerVote === "soft") {
      counted = true;
      if (wasHalfOpen) {
        s.reopenCount += 1;
        transition = "probe_soft";
        openBreaker(provider, s, {
          to: "open", trigger: transition, atMs,
          baseMs: params.softCooldownMs * 2 ** s.reopenCount,
          retryAfterMs: outcome.retryAfterMs,
        });
      } else if (s.state === "closed") {
        const weight = Number.isFinite(outcome.voteWeight) && outcome.voteWeight > 0
          ? outcome.voteWeight : 1;
        if (s.streakStartedAt === null || atMs - s.streakStartedAt > params.softWindowMs) {
          s.consecutiveTransient = weight; // window decay (§3.2)
          s.streakStartedAt = atMs;
        } else {
          s.consecutiveTransient += weight;
        }
        if (s.consecutiveTransient >= params.softThreshold) {
          transition = "soft";
          openBreaker(provider, s, {
            to: "open", trigger: transition, atMs,
            baseMs: params.softCooldownMs * 2 ** s.reopenCount,
            retryAfterMs: outcome.retryAfterMs,
          });
        }
      }
      // Already open/permanent_open: parse streak above still
      // counted; soft streak and cooldown untouched.
    } else {
      // Vote "none" transient (400 our-bug row, §5.1): no vote, no
      // streak reset. A probe recording it releases the slot.
      if (wasHalfOpen) releaseOrReopen();
    }

    countOutcome(provider, outcome, s.state);
    return Object.freeze({ state: s.state, counted, transition });
  }

  function snapshot(provider) {
    if (provider !== undefined) {
      paramsFor(provider);
      const s = states.get(provider);
      return Object.freeze({ provider, ...s });
    }
    return Object.freeze(Object.fromEntries(
      AUDIO_PROVIDERS.map((p) => [p, Object.freeze({ provider: p, ...states.get(p) })])));
  }

  // Enum-only counter snapshot, observability.js shape:
  // [{ name, labels, value }] sorted; labels are closed enums by
  // construction (see countOutcome/countTransition).
  function snapshotCounters() {
    return [...counters.values()]
      .map((c) => ({ name: c.name, labels: { ...c.labels }, value: c.value }))
      .sort((a, b) =>
        a.name.localeCompare(b.name) ||
        JSON.stringify(a.labels).localeCompare(JSON.stringify(b.labels)));
  }

  function reset(provider) {
    if (provider === undefined) {
      for (const p of AUDIO_PROVIDERS) resetProvider(p);
      counters.clear();
    } else {
      paramsFor(provider);
      resetProvider(provider);
    }
  }

  return Object.freeze({ acquire, record, snapshot, snapshotCounters, reset });
}
