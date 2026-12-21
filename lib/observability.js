// Observability counters — hosting surface
// (encore/swarm100/zz-observability-1755.md §3–§4).
//
// Aggregate counters, not per-request events. The API accepts only
// (counter name, enum labels) from the closed allowlists below: there
// is no parameter that could carry an artist, city, coordinate, IP,
// URL, id, exact latency/count, or raw error text, so banned values
// cannot be recorded even by a careless call site. Unknown counter
// names, unknown label keys, and unknown label values never mint a
// new series — values collapse to "other" and the drop is counted in
// encore_counter_unknown_label_total.
//
// Fail-open (§3.1.4): increment/flush never throw into the request
// path and never change a gate/lane outcome. Storage is in-process
// (isolate lifetime on serverless); flushCounters() hands a snapshot
// to an optional sink. lib/sink-https.js implements an HTTPS sink
// but it is DARK: no host adapter wires it yet, and it sends only
// when a production env carries its token+dataset (absent by
// default), so counters accumulate in-isolate and
// snapshotCounters() is the read seam for tests / that exporter.
// Web-standard only (no Node APIs), like the rest of lib/.

import {
  NOT_COVERED_REASONS, classifyEnvelopeState, counterOutcomeForState,
  isMaterialNote,
} from "./source-state-vocab.js";

const SURFACES = ["live", "hosting"];
// Spec §3.3 lane enum: exactly the six wired lanes (SOURCES in
// zz-source-adapters.js). JamBase festivals/suburbs are sub-lanes
// inside the jambase lane (partial + notes), with no producer that
// records them separately — so no jambase_festivals/jambase_suburbs
// labels: a label with no producer is a dead series, and passing one
// collapses to "other" + the unknown-label counter (fail-visible).
// Re-add a sub-lane label only in the change that adds its
// recordLaneOutcome producer in fetchJamBase.
const LANES = [
  "songkick", "ticketmaster", "eventbrite", "stubhub",
  "jambase", "dice", "ticketweb", "venue",
];
const LANE_OUTCOMES = ["ok", "empty", "partial", "down", "timeout", "not_covered"];
// Every scope reason (NOT_COVERED_REASONS) plus no_coordinates (down
// reason, not scope) must appear here, or classifyLaneOutcome's
// reason would collapse to "other" in incrementCounter.
const LANE_REASONS = [
  "none", "no_metro", "state_required", "no_dice_city", "no_coordinates",
  "slug_state_mismatch", "no_venue_calendar", "unsupported_source",
  "http_4xx", "http_5xx", "parse_empty", "deadline", "upstream_error",
  "sublane_partial", "truncated", "challenge", "circuit_open", "internal",
];
const AUDIO_LEGS = ["deezer", "itunes", "soundcloud", "bandcamp", "generic_all_source"];
const AUDIO_OUTCOMES = ["accept", "reject", "empty", "error", "disabled"];
// Closed reason enum across legs (§3.2); each leg emits only its subset.
const AUDIO_REASONS = [
  // deezer gates
  "corroborated_2plus", "corroborated_1_unique", "unique_distinctive",
  "dominance_20x", "no_exact", "generic_uncorroborated", "ambiguous_exact",
  "no_tracks_after_filter",
  // generic_all_source
  "corroborated", "uncorroborated", "not_generic",
  // itunes / soundcloud / bandcamp
  "exact_match", "junk_filtered", "slug_mismatch", "verify_failed",
  "upstream_error", "upstream_empty", "breaker_open",
  // kill-switch short-circuit (§3.4: disabled must not read as empty)
  "provider_disabled",
];
// Spec §3.2 sampler outcomes + "disabled": a flag-off sampler is not
// empty_no_source, and counting it there would hide the kill-switch.
const SAMPLER_OUTCOMES = [
  "tracks", "empty_gate", "empty_no_source", "empty_outage",
  "stale_served", "cache_hit", "disabled",
];
const ERROR_CLASSES = [
  "timeout", "parse", "type", "range", "reference", "uri", "upstream", "unknown",
];
// Audio breaker series (zz-audio-breaker-wiring-0106 §6.1), wired
// flag-off: lib/audio-breaker-live.js forwards machine events (adding
// surface) through incrementCounter, but provider flags stay OFF in
// prod, so no leg records an outcome there; at most a disabled_reset
// transition mints if a provider was open when its flag went off.
// AUDIO_PROVIDERS is parity-pinned to the audio-outcome module's
// export by test; deliberately NOT AUDIO_LEGS — generic_all_source
// has no breaker and must collapse to "other" if it ever reaches
// these series. "reopen" buckets the post-transition reopen count
// (0|1|2|3|4plus) so the open->1h alert is expressible over counters;
// failure "none" is the disabled-outcome value. Both landed emit-side
// before wiring; a forwarded event missing/unknown there collapses to
// "other" + the unknown-label counter (fail-visible, never silent).
const AUDIO_PROVIDERS = ["itunes", "deezer", "soundcloud", "bandcamp"];
const BREAKER_STATES = ["closed", "open", "half_open", "permanent_open"];
const BREAKER_TRIGGERS = [
  "hard", "soft", "probe_hard", "probe_soft", "probe_ok",
  "permanent", "probe_permanent", "schema_drift",
  "cooldown_expired", "disabled_reset",
];

// Counter name -> { label: allowed values }. "other" is implicitly
// allowed for every label: it is the collapse target, never a value
// call sites should pass deliberately.
export const COUNTER_LABELS = Object.freeze({
  encore_source_lane_outcomes_total: Object.freeze({
    lane: LANES, outcome: LANE_OUTCOMES, reason: LANE_REASONS, surface: SURFACES,
  }),
  encore_source_lane_events_bucket: Object.freeze({
    lane: LANES, bucket: ["0", "1_5", "6_20", "21_50", "51plus"], surface: SURFACES,
  }),
  encore_source_lane_latency_bucket: Object.freeze({
    lane: LANES,
    bucket: ["lt_500ms", "500ms_2s", "2s_5s", "5s_10s", "gt_10s", "deadline"],
    surface: SURFACES,
  }),
  encore_audio_gate_decisions_total: Object.freeze({
    leg: AUDIO_LEGS, outcome: AUDIO_OUTCOMES, reason: AUDIO_REASONS, surface: SURFACES,
  }),
  encore_audio_gate_exact_candidates_bucket: Object.freeze({
    leg: AUDIO_LEGS, bucket: ["0", "1", "2", "3plus"], surface: SURFACES,
  }),
  encore_audio_leg_latency_bucket: Object.freeze({
    leg: AUDIO_LEGS,
    bucket: ["lt_250ms", "250ms_1s", "1s_3s", "3s_6s", "gt_6s", "timeout"],
    surface: SURFACES,
  }),
  encore_audio_sampler_outcome_total: Object.freeze({
    outcome: SAMPLER_OUTCOMES,
    sources_used_bucket: ["0", "1", "2", "3", "4"],
    surface: SURFACES,
  }),
  encore_itunes_coalesce_total: Object.freeze({
    kind: ["resolve", "album"],
    role: ["owner", "joined_inflight", "joined_memo"],
    surface: SURFACES,
  }),
  encore_audio_breaker_transitions_total: Object.freeze({
    provider: AUDIO_PROVIDERS, from: BREAKER_STATES, to: BREAKER_STATES,
    trigger: BREAKER_TRIGGERS, reopen: ["0", "1", "2", "3", "4plus"],
    surface: SURFACES,
  }),
  // kind lists only emitted kinds: healthy ok/empty/rejected legs are
  // uncounted by design, so one reaching here collapses to "other" +
  // unknown-label count rather than minting a healthy-volume series.
  encore_audio_breaker_outcomes_total: Object.freeze({
    provider: AUDIO_PROVIDERS,
    kind: ["disabled", "transient", "permanent"],
    failure: ["none", "rate_limited", "blocked", "upstream_5xx",
      "timeout", "network", "parse", "breaker_open",
      "endpoint_gone", "auth_config", "schema_drift"],
    vote: ["hard", "soft", "permanent", "none"],
    state: BREAKER_STATES, surface: SURFACES,
  }),
  // §5.3: raw err.message logging replaced by error-class counting.
  encore_api_error_total: Object.freeze({
    error_class: ERROR_CLASSES, surface: SURFACES,
  }),
  // Kill-switch requests turned away (ENCORE_API_DEGRADED), counted
  // per request — deliberately NOT a lane outcome: the branch is
  // pre-gate/pre-singleflight, so this volume must never enter the
  // per-attempt lane denominator or yield/latency buckets, and an
  // operator action must not masquerade as upstream down/other.
  encore_api_degraded_total: Object.freeze({
    lane: LANES, surface: SURFACES,
  }),
  // Sink drops (zz-observability-sink.md §6.2): silent data loss is
  // the one unforgivable mode, so every dropped batch is counted by
  // reason (unit = events dropped) and reported in the next
  // successful flush. reason=disabled covers validation drops and
  // the operator kill switch; it never alerts (zz-alert-thresholds
  // §5). Counted by lib/sink-https.js, which is dark until wired.
  encore_counter_sink_dropped_total: Object.freeze({
    reason: ["http_4xx", "http_5xx", "timeout", "buffer_full", "disabled"],
    surface: SURFACES,
  }),
  encore_counter_unknown_label_total: Object.freeze({
    counter: [], // filled below: every counter name; unknown names -> "other"
    surface: SURFACES,
  }),
});
COUNTER_LABELS.encore_counter_unknown_label_total.counter.push(
  ...Object.keys(COUNTER_LABELS),
);
for (const spec of Object.values(COUNTER_LABELS))
  for (const values of Object.values(spec)) Object.freeze(values);

// key: `${name}\n${k=v,...}` with labels in registry order.
const store = new Map();
let sink = null;

function bump(name, labels) {
  const key = `${name}\n${Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(",")}`;
  const cell = store.get(key);
  if (cell) cell.value += 1;
  else store.set(key, { name, labels, value: 1 });
}

function countUnknown(counterName) {
  // Direct bump, never via incrementCounter: no recursion, and the
  // counter label is itself allowlisted (unknown names -> "other").
  bump("encore_counter_unknown_label_total", {
    counter: COUNTER_LABELS[counterName] ? counterName : "other",
    surface: "hosting",
  });
}

// Increment one series. Labels are validated against the registry:
// missing surface defaults to "hosting" (this tree); any other
// missing/unknown value collapses to "other"; unknown keys are
// dropped. Each collapse/drop increments the unknown-label counter.
// Returns true iff the intended series was recorded exactly as asked.
// Never throws.
export function incrementCounter(name, labels = {}) {
  try {
    const spec = COUNTER_LABELS[name];
    if (!spec) { countUnknown(name); return false; }
    const input = labels && typeof labels === "object" ? labels : {};
    const clean = {};
    let exact = true;
    for (const key of Object.keys(input)) {
      if (!(key in spec)) { exact = false; countUnknown(name); }
    }
    for (const [key, allowed] of Object.entries(spec)) {
      let value = input[key];
      if (value === undefined && key === "surface") value = "hosting";
      if (typeof value !== "string" || (value !== "other" && !allowed.includes(value))) {
        value = "other";
        exact = false;
        countUnknown(name);
      }
      clean[key] = value;
    }
    bump(name, clean);
    return exact;
  } catch {
    return false; // fail-open: observability never breaks the product
  }
}

// Sorted deep copy: [{ name, labels, value }]. Safe to serialize —
// every label value is from the closed enums above by construction.
export function snapshotCounters() {
  return [...store.values()]
    .map((c) => ({ name: c.name, labels: { ...c.labels }, value: c.value }))
    .sort((a, b) =>
      a.name.localeCompare(b.name) ||
      JSON.stringify(a.labels).localeCompare(JSON.stringify(b.labels)));
}

// Optional metrics sink: fn(snapshotArray). Flush clears the buffer
// only after the sink accepts it; a throwing sink keeps the buffer
// for the next flush (buffered, §6) and the error is swallowed.
// With no sink, flush is a plain snapshot and clears nothing.
export function setCounterSink(fn) {
  sink = typeof fn === "function" ? fn : null;
}
export function flushCounters() {
  const snapshot = snapshotCounters();
  if (!sink) return snapshot;
  try {
    sink(snapshot);
    store.clear();
  } catch { /* buffered for next flush; never thrown */ }
  return snapshot;
}

export function resetCountersForTest() {
  store.clear();
  sink = null;
}

// ---------------------------------------------------------------- buckets
// Exact per-request values are banned (§4); only these buckets record.
export const laneEventsBucket = (n) =>
  !(n > 0) ? "0" : n <= 5 ? "1_5" : n <= 20 ? "6_20" : n <= 50 ? "21_50" : "51plus";

export function laneLatencyBucket(ms, outcome) {
  if (outcome === "timeout") return "deadline";
  if (!(ms >= 0)) return "gt_10s";
  return ms < 500 ? "lt_500ms" : ms < 2000 ? "500ms_2s"
    : ms < 5000 ? "2s_5s" : ms < 10000 ? "5s_10s" : "gt_10s";
}

export const audioLatencyBucket = (ms) =>
  !(ms >= 0) ? "gt_6s" : ms < 250 ? "lt_250ms" : ms < 1000 ? "250ms_1s"
    : ms < 3000 ? "1s_3s" : ms < 6000 ? "3s_6s" : "gt_6s";

export const exactCandidatesBucket = (n) =>
  !(n > 0) ? "0" : n === 1 ? "1" : n === 2 ? "2" : "3plus";

export const sourcesUsedBucket = (n) =>
  String(Math.min(4, Math.max(0, Math.trunc(Number(n) || 0))));

// ------------------------------------------------------------ lane outcomes
// Raw envelope reason/note vocabulary (lib/zz-source-adapters.js) ->
// closed counter reason. Raw strings never become label values; this
// map is the only bridge, and anything unmapped lands in "other"
// (counted as an unknown label by incrementCounter).
// Scope-limit reasons are the shared NOT_COVERED_REASONS
// (lib/source-state-vocab.js, imported above — the same set object
// the shim classifies with; zz-state-vocab-audit.md M2). They map
// verbatim, as does no_coordinates: NOT a scope reason (its only
// envelope producer throws it down — Dice geocode failure), but a
// real down/partial counter reason that must stay countable.
const LANE_REASON_SET = new Set(LANE_REASONS);
export function mapLaneReason(raw) {
  if (!raw) return "none";
  if (NOT_COVERED_REASONS.has(raw) || raw === "no_coordinates") return raw;
  switch (raw) {
    case "parse": return "parse_empty";
    case "oversized": case "capped": case "capped_200":
    case "oversized_partial": return "truncated";
    case "upstream_timeout": return "deadline";
    case "challenge": return "challenge";
    case "circuit_open": return "circuit_open";
    case "internal": return "internal";
    case "http_4xx": return "http_4xx"; // httpReason() emits these literals
    case "http_5xx": return "http_5xx";
    case "unavailable": case "connect": case "redirect":
    case "redirect_blocked": case "http_other": return "upstream_error";
    // Defense only: fetchText wraps body-read failures into
    // connect/upstream_timeout so http_0 is never minted (G5); if a
    // synthetic status-0 ever reaches here it is a connect failure,
    // not an unknown label.
    case "http_0": return "upstream_error";
    case "wrong_city_redirect": return "sublane_partial";
    // Lineup vocabulary, mapped explicitly although the lineup path
    // is not lane-counted today (latent-gap closure): truncated is
    // already the counter word; unsupported_source is its own enum
    // member — neither upstream failure nor internal error.
    case "truncated": return "truncated";
    case "unsupported_source": return "unsupported_source";
    default: break;
  }
  // Identity: every closed-enum member maps to itself, so feeding a
  // counter reason back through the bridge can never mint "other"
  // (the http_5xx incident class). Registry-driven, so a future enum
  // member is idempotent in the same change that adds it.
  if (LANE_REASON_SET.has(raw)) return raw;
  const http = /^http_(\d{3})$/.exec(raw);
  if (http) return http[1][0] === "4" ? "http_4xx"
    : http[1][0] === "5" ? "http_5xx" : "upstream_error";
  if (/^(browse|festival_lane|suburb)_/.test(raw)) return "sublane_partial";
  if (/^venue_/.test(raw)) return "upstream_error";
  // Counted-drop note families (G2–G4): usable rows dropped under a
  // state/coords scope rule, survivors (if any) in hand — a partial
  // lane, like the sub-lane prefixes above. The state/count payload
  // inside the note never becomes a label.
  if (/^(wrong_state_rows|unknown_state_dropped|coordless_dropped):/.test(raw))
    return "sublane_partial";
  return "other";
}

// Envelope { status, degraded, reason?, notes } -> counter
// { outcome, reason } (§3.3). Classification itself is NOT
// re-derived here: classifyEnvelopeState (lib/source-state-vocab.js)
// is the one precedence the shim's UI state also uses
// (zz-state-vocab-audit.md M3) — down/timeout first, then
// degraded/material beats scope (impure scope = partial with the
// scope reason), pure scope = not-covered, ok + scope/material =
// partial, else ok/empty. This function only spells the outcome as
// a counter label (counterOutcomeForState: not-covered ->
// not_covered) and picks the closed counter reason.
export function classifyLaneOutcome(envelope = {}) {
  const { status, degraded, reason, notes } = envelope;
  if (status === "timeout")
    return { outcome: "timeout", reason: reason ? mapLaneReason(reason) : "deadline" };
  if (status === "down")
    return { outcome: "down", reason: reason ? mapLaneReason(reason) : "internal" };
  const state = classifyEnvelopeState(envelope);
  if (state === "not-covered") return { outcome: "not_covered", reason };
  // state === null is outside the envelope vocabulary (no adapter
  // emits it); preserve the legacy counter fallback for it:
  // degraded still counts partial, anything else empty.
  if (state === "partial" || (state === null && degraded)) {
    let mapped = reason ? mapLaneReason(reason) : "none";
    if (mapped === "none") {
      const material = (notes ?? []).find(
        (n) => typeof n === "string" && isMaterialNote(n, status, reason));
      mapped = material ? mapLaneReason(material) : "sublane_partial";
      if (mapped === "none") mapped = "sublane_partial";
    }
    return { outcome: "partial", reason: mapped };
  }
  return { outcome: counterOutcomeForState(state) ?? "empty", reason: "none" };
}

// Exactly-once per lane attempt (§3.4): outcome + pre-dedupe yield
// bucket + latency bucket. preDedupeCount is the lane's raw event
// count before dedupe/filter/cap; envelope.count (post-merge) is the
// fallback. envelope.query / fetchedAt / exact latencyMs are never
// copied into labels (§2.3). Fail-open via incrementCounter.
export function recordLaneOutcome(lane, envelope = {}, { preDedupeCount } = {}) {
  const { outcome, reason } = classifyLaneOutcome(envelope);
  incrementCounter("encore_source_lane_outcomes_total",
    { lane, outcome, reason, surface: "hosting" });
  incrementCounter("encore_source_lane_events_bucket", {
    lane,
    bucket: laneEventsBucket(preDedupeCount ?? envelope.count ?? 0),
    surface: "hosting",
  });
  incrementCounter("encore_source_lane_latency_bucket", {
    lane,
    bucket: laneLatencyBucket(envelope.latencyMs, outcome),
    surface: "hosting",
  });
  return { outcome, reason };
}

// ----------------------------------------------------------- audio outcomes
export function recordAudioDecision(leg, outcome, reason) {
  incrementCounter("encore_audio_gate_decisions_total",
    { leg, outcome, reason, surface: "hosting" });
}
export function recordSamplerOutcome(outcome, sourcesUsed) {
  incrementCounter("encore_audio_sampler_outcome_total", {
    outcome,
    sources_used_bucket: sourcesUsedBucket(sourcesUsed),
    surface: "hosting",
  });
}

// -------------------------------------------------------------- error class
// Error-class enum only (§4): err.name is matched against a closed
// set; err.message / stack are never read into a label or log.
export function classifyError(err) {
  try {
    if (err?.kind === "timeout") return "timeout"; // SourceError
    if (err?.kind === "down") return "upstream";
    switch (err?.name) {
      case "TimeoutError": case "AbortError": return "timeout";
      case "SyntaxError": return "parse";
      case "TypeError": return "type";
      case "RangeError": return "range";
      case "ReferenceError": return "reference";
      case "URIError": return "uri";
      default: return "unknown";
    }
  } catch {
    return "unknown";
  }
}
export function recordApiError(err) {
  incrementCounter("encore_api_error_total",
    { error_class: classifyError(err), surface: "hosting" });
}
