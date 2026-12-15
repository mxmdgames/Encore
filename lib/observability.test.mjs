// Observability counters (zz-observability-1755.md §3–§6):
// enum-only API, lane/audio outcomes, privacy payload scan, fail-open.
// node --test lib/observability.test.mjs (no network)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COUNTER_LABELS, incrementCounter, snapshotCounters, flushCounters,
  setCounterSink, resetCountersForTest, recordLaneOutcome,
  recordAudioDecision,
  classifyLaneOutcome, mapLaneReason, classifyError,
  laneEventsBucket, laneLatencyBucket, audioLatencyBucket,
  exactCandidatesBucket, sourcesUsedBucket,
} from "./observability.js";
import { getSourceEvents, _resetStateForTest } from "./zz-source-adapters.js";
import { getSampler } from "./itunes.js";
import { AUDIO_PROVIDERS } from "./audio-outcome.js";
import { adapt } from "./vercel-adapter.js";

// Breaker test isolation (wiring packet §10 + review F4): once the
// audio-breaker singleton is wired into the legs, one hard outcome
// would open it and fast-fail later tests in this file. Reset it in
// beforeEach, paired with resetCountersForTest() —
// _resetAudioBreakerForTest does not clear the observability
// registry series. Static import: a renamed/missing export fails
// loudly at load instead of silently losing isolation.
import { _resetAudioBreakerForTest } from "./audio-breaker-live.js";
import { _resetItunesCoalescerForTest } from "./itunes-coalesce.js";
beforeEach(() => { resetCountersForTest(); _resetStateForTest(); _resetAudioBreakerForTest(); _resetItunesCoalescerForTest(); });

const find = (name, labels = {}) =>
  snapshotCounters().find((c) => c.name === name &&
    Object.entries(labels).every(([k, v]) => c.labels[k] === v));
const value = (name, labels) => find(name, labels)?.value ?? 0;

test("enum-only: exact increment recorded; surface defaults to hosting", () => {
  assert.equal(incrementCounter("encore_source_lane_outcomes_total",
    { lane: "dice", outcome: "ok", reason: "none" }), true);
  incrementCounter("encore_source_lane_outcomes_total",
    { lane: "dice", outcome: "ok", reason: "none", surface: "hosting" });
  assert.equal(value("encore_source_lane_outcomes_total",
    { lane: "dice", outcome: "ok", reason: "none", surface: "hosting" }), 2);
  assert.equal(snapshotCounters().length, 1);
});

test("unknown values collapse to other + counted; banned value never stored", () => {
  const evil = "Some Artist https://x.example/?q=33.45,-112.07 203.0.113.9";
  assert.equal(incrementCounter("encore_source_lane_outcomes_total",
    { lane: evil, outcome: "ok", reason: evil, artist: evil }), false);
  const collapsed = find("encore_source_lane_outcomes_total",
    { lane: "other", outcome: "ok", reason: "other" });
  assert.equal(collapsed.value, 1);
  assert.ok(!("artist" in collapsed.labels));
  // lane + reason + unknown key = 3 drops counted
  assert.equal(value("encore_counter_unknown_label_total",
    { counter: "encore_source_lane_outcomes_total" }), 3);
  const payload = JSON.stringify(snapshotCounters());
  for (const banned of ["Some Artist", "https://", "33.45", "203.0.113.9"])
    assert.ok(!payload.includes(banned), `payload leaked ${banned}`);
});

test("unknown counter name mints nothing; missing labels collapse", () => {
  assert.equal(incrementCounter("encore_made_up_total", { lane: "dice" }), false);
  assert.equal(incrementCounter(null, null), false);
  assert.equal(value("encore_counter_unknown_label_total", { counter: "other" }), 2);
  incrementCounter("encore_api_error_total", {});
  assert.equal(value("encore_api_error_total", { error_class: "other" }), 1);
});

test("fail-open: throwing label getter and dead sink never throw", () => {
  const hostile = {};
  Object.defineProperty(hostile, "lane", { get() { throw new Error("boom"); } });
  assert.equal(incrementCounter("encore_source_lane_outcomes_total", hostile), false);
  incrementCounter("encore_api_error_total", { error_class: "type" });
  setCounterSink(() => { throw new Error("sink down"); });
  const snap = flushCounters(); // buffered, not thrown, not cleared
  assert.equal(snap.length, 1);
  assert.equal(snapshotCounters().length, 1);
  let delivered = null;
  setCounterSink((s) => { delivered = s; });
  flushCounters();
  assert.equal(delivered.length, 1);
  assert.equal(snapshotCounters().length, 0);
});

test("buckets: boundaries", () => {
  assert.deepEqual([0, 1, 5, 6, 20, 21, 50, 51].map(laneEventsBucket),
    ["0", "1_5", "1_5", "6_20", "6_20", "21_50", "21_50", "51plus"]);
  assert.equal(laneLatencyBucket(499, "ok"), "lt_500ms");
  assert.equal(laneLatencyBucket(500, "ok"), "500ms_2s");
  assert.equal(laneLatencyBucket(99999, "timeout"), "deadline");
  assert.equal(audioLatencyBucket(249), "lt_250ms");
  assert.equal(audioLatencyBucket(6000), "gt_6s");
  assert.deepEqual([0, 1, 2, 3, 9].map(exactCandidatesBucket),
    ["0", "1", "2", "3plus", "3plus"]);
  assert.equal(sourcesUsedBucket(9), "4");
  assert.equal(sourcesUsedBucket(-1), "0");
});

test("mapLaneReason: raw vocabulary -> closed enum", () => {
  const cases = {
    no_metro: "no_metro", state_required: "state_required",
    no_dice_city: "no_dice_city", http_403: "http_4xx", http_429: "http_4xx",
    http_503: "http_5xx", http_5xx: "http_5xx", parse: "parse_empty",
    oversized: "truncated", capped: "truncated", capped_200: "truncated",
    upstream_timeout: "deadline", challenge: "challenge",
    circuit_open: "circuit_open", connect: "upstream_error",
    browse_http_403: "sublane_partial", festival_lane_parse: "sublane_partial",
    suburb_failed: "sublane_partial", something_new: "other",
    // zz-lane-reasons-audit gaps: counted-drop note families (G2–G4),
    // slug scope reason (G1), http_0 defense (G5), lineup latent set,
    // and previously clean-but-untested raws.
    "wrong_state_rows:AA:4": "sublane_partial",
    "unknown_state_dropped:2": "sublane_partial",
    "coordless_dropped:3": "sublane_partial",
    slug_state_mismatch: "slug_state_mismatch",
    http_0: "upstream_error", http_301: "upstream_error",
    http_404: "http_4xx", redirect: "upstream_error",
    unavailable: "upstream_error", no_coordinates: "no_coordinates",
    oversized_partial: "truncated", wrong_city_redirect: "sublane_partial",
    internal: "internal", http_4xx: "http_4xx", http_other: "upstream_error",
    truncated: "truncated", redirect_blocked: "upstream_error",
    unsupported_source: "unsupported_source",
  };
  for (const [raw, want] of Object.entries(cases))
    assert.equal(mapLaneReason(raw), want, raw);
  assert.equal(mapLaneReason(undefined), "none");
});

test("classifyLaneOutcome: ok/empty/partial/down/timeout/not_covered", () => {
  const c = (e) => classifyLaneOutcome(e);
  assert.deepEqual(c({ status: "ok", degraded: false, notes: [] }),
    { outcome: "ok", reason: "none" });
  assert.deepEqual(c({ status: "empty", degraded: false, notes: [] }),
    { outcome: "empty", reason: "none" });
  // informational note alone does not degrade (envelope already says so)
  assert.deepEqual(c({ status: "ok", degraded: false, notes: ["state_resolved_by_geocode"] }),
    { outcome: "ok", reason: "none" });
  assert.deepEqual(c({ status: "ok", degraded: true, notes: ["browse_http_403"] }),
    { outcome: "partial", reason: "sublane_partial" });
  assert.deepEqual(c({ status: "ok", degraded: true, reason: "capped", notes: ["capped_200"] }),
    { outcome: "partial", reason: "truncated" });
  assert.deepEqual(c({ status: "empty", degraded: true, notes: ["oversized_partial"] }),
    { outcome: "partial", reason: "truncated" });
  for (const reason of ["no_metro", "state_required", "no_dice_city"])
    assert.deepEqual(c({ status: "empty", degraded: false, reason, notes: [] }),
      { outcome: "not_covered", reason });
  assert.deepEqual(c({ status: "down", degraded: true, reason: "http_403", notes: [] }),
    { outcome: "down", reason: "http_4xx" });
  assert.deepEqual(c({ status: "timeout", degraded: true, reason: "upstream_timeout", notes: [] }),
    { outcome: "timeout", reason: "deadline" });
});

test("mapLaneReason: idempotent for every closed-enum member", () => {
  const reasons = COUNTER_LABELS.encore_source_lane_outcomes_total.reason;
  assert.ok(reasons.length >= 15);
  for (const member of reasons)
    assert.equal(mapLaneReason(member), member, member);
});

test("classifyLaneOutcome: lane-reason gaps G1-G4 never land in other/none", () => {
  const c = (e) => classifyLaneOutcome(e);
  // G1 pure slug mismatch: scope limit, not searched-and-found-nothing.
  assert.deepEqual(c({ status: "empty", degraded: false,
    reason: "slug_state_mismatch", notes: ["wrong_state_rows:AA:4"] }),
    { outcome: "not_covered", reason: "slug_state_mismatch" });
  // G1 impure (page failure / unknown drops): degraded beats
  // not-covered (shim precedence), scope reason preserved.
  assert.deepEqual(c({ status: "empty", degraded: true,
    reason: "slug_state_mismatch",
    notes: ["http_403", "wrong_state_rows:AA:4", "unknown_state_dropped:2"] }),
    { outcome: "partial", reason: "slug_state_mismatch" });
  // G2: usable wrong-state rows dropped, survivors in hand.
  assert.deepEqual(c({ status: "ok", degraded: true,
    notes: ["wrong_state_rows:AA:4"] }),
    { outcome: "partial", reason: "sublane_partial" });
  // G3 / G4: counted-drop notes alone (and after the informational
  // geocode note) are material partials.
  assert.deepEqual(c({ status: "ok", degraded: true,
    notes: ["unknown_state_dropped:2"] }),
    { outcome: "partial", reason: "sublane_partial" });
  assert.deepEqual(c({ status: "empty", degraded: true,
    notes: ["state_resolved_by_geocode", "coordless_dropped:3"] }),
    { outcome: "partial", reason: "sublane_partial" });
  // Material-note pick skip rule: wrong_state_rows evidence is
  // skipped only in the pure empty+slug context, so a later material
  // note is picked when no reason maps first; on ok it is material
  // (asserted above) and a lookalike grammar stays material too.
  assert.deepEqual(c({ status: "empty", degraded: true,
    reason: "slug_state_mismatch",
    notes: ["wrong_state_rows:AA:4"] }),
    { outcome: "partial", reason: "slug_state_mismatch" });
  assert.deepEqual(c({ status: "ok", degraded: true,
    notes: ["state_resolved_by_geocode", "unknown_state_dropped:1"] }),
    { outcome: "partial", reason: "sublane_partial" });
});

// Same-change rule (zz-lane-reasons-audit §5): a new raw reason/note
// minted in the adapters must join mapLaneReason (or the allowlist
// below, with justification) in the same change. This enumerates the
// mint sites statically — down()/SourceError()/reason:/notes.push()/
// conditional note literals/http literals/template note families —
// and fails if any family maps to "other". Extraction is deliberately
// fail-honest: a shape it cannot classify surfaces here, not in prod
// counters. Known-family assertions keep regex rot from passing
// vacuously.
test("same-change: every adapter-minted raw reason/note family maps non-other", () => {
  const src = readFileSync(new URL("./zz-source-adapters.js", import.meta.url), "utf8")
    .split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
  const found = new Set();
  const collect = (re, sample = (m) => m[1]) => {
    for (const m of src.matchAll(re)) found.add(sample(m));
  };
  collect(/\bdown\([^)\n]*?"([a-z][a-z0-9_]*)"/g);
  collect(/SourceError\("[a-z]+",\s*"([a-z][a-z0-9_]*)"\)/g);
  collect(/\breason:\s*[^,\n}]*?"([a-z][a-z0-9_]*)"/g);
  collect(/\b(?:notes|pageNotes)\.push\("([a-z][a-z0-9_]*)"\)/g);
  collect(/\?\s*\["([a-z][a-z0-9_]*)"\]/g);
  collect(/"(http_[a-z0-9]+)"/g);
  // Template note families: counted drops carry a state/count payload
  // (sampled, never labelled); sub-lane notes carry a reason suffix.
  // Underscore requirement excludes event-id templates (`tm:${...}`).
  collect(/`([a-z]+(?:_[a-z]+)+):\$\{/g,
    (m) => m[1] === "wrong_state_rows" ? `${m[1]}:AA:1` : `${m[1]}:1`);
  collect(/`([a-z][a-z0-9_]*)_\$\{/g, (m) => `${m[1]}_failed`);
  // httpReason's `http_${status}` family, sampled across classes
  // (incl. the synthetic status-0 defense).
  assert.ok(src.includes("`http_${status}`"), "httpReason template moved");
  for (const s of ["http_0", "http_301", "http_404", "http_503"]) found.add(s);
  found.delete("http_failed"); // template artifact, sampled above
  for (const known of ["slug_state_mismatch", "wrong_state_rows:AA:1",
    "unknown_state_dropped:1", "coordless_dropped:1",
    "redirect_blocked", "unsupported_source", "truncated", "capped_200"])
    assert.ok(found.has(known), `extraction lost ${known}`);
  assert.ok(found.size >= 30, `extraction shrank to ${found.size}`);
  // Allowlist: raw strings that map to "other" by design. Each entry
  // needs its justification; classify must never pick it as material.
  const ALLOWLIST = new Map([
    ["state_resolved_by_geocode",
      "informational note; classify material-note pick skips it"],
  ]);
  for (const raw of [...found].sort()) {
    if (ALLOWLIST.has(raw)) continue;
    assert.notEqual(mapLaneReason(raw), "other",
      `${raw} minted in adapters but maps to other — add a ` +
      `mapLaneReason case or an allowlist entry in the same change`);
  }
  assert.deepEqual(classifyLaneOutcome({ status: "ok", degraded: true,
    notes: ["state_resolved_by_geocode"] }),
    { outcome: "partial", reason: "sublane_partial" });
});

test("recordLaneOutcome: exactly 3 series, pre-dedupe yield, no query echo", () => {
  recordLaneOutcome("jambase",
    { status: "ok", degraded: true, count: 3, latencyMs: 1234,
      notes: ["festival_lane_http_503"],
      query: { city: "Phoenix", state: "AZ", q: "secret query" },
      fetchedAt: "2026-12-14T00:00:00.000Z" },
    { preDedupeCount: 42 });
  const snap = snapshotCounters();
  assert.equal(snap.length, 3);
  assert.equal(value("encore_source_lane_outcomes_total",
    { lane: "jambase", outcome: "partial", reason: "sublane_partial" }), 1);
  assert.equal(value("encore_source_lane_events_bucket",
    { lane: "jambase", bucket: "21_50" }), 1); // 42 pre-dedupe, not 3
  assert.equal(value("encore_source_lane_latency_bucket",
    { lane: "jambase", bucket: "500ms_2s" }), 1);
  const payload = JSON.stringify(snap);
  for (const banned of ["Phoenix", "secret query", "1234", "2026-12-14"])
    assert.ok(!payload.includes(banned), `payload leaked ${banned}`);
});

test("classifyError: class enum only, message never read into label", () => {
  assert.equal(classifyError(new TypeError("https://x.example/?token=1")), "type");
  assert.equal(classifyError(new SyntaxError("x")), "parse");
  assert.equal(classifyError({ name: "TimeoutError" }), "timeout");
  assert.equal(classifyError({ kind: "down", reason: "http_403" }), "upstream");
  assert.equal(classifyError(new Error("x")), "unknown");
  assert.equal(classifyError(null), "unknown");
});

test("registry: lane enum is exactly the six wired lanes (no dead sub-lane labels)", () => {
  // JamBase festivals/suburbs fold into jambase; no producer records
  // them separately, so the labels were removed. Passing one collapses
  // to "other" + unknown-label count, never a dead series.
  assert.deepEqual(
    COUNTER_LABELS.encore_source_lane_outcomes_total.lane,
    ["songkick", "ticketmaster", "eventbrite", "stubhub", "jambase", "dice"]);
  for (const dead of ["jambase_festivals", "jambase_suburbs"]) {
    assert.equal(incrementCounter("encore_source_lane_outcomes_total",
      { lane: dead, outcome: "ok", reason: "none" }), false);
  }
  assert.equal(value("encore_source_lane_outcomes_total",
    { lane: "other", outcome: "ok", reason: "none" }), 2);
  assert.equal(value("encore_counter_unknown_label_total",
    { counter: "encore_source_lane_outcomes_total" }), 2);
});

test("registry: every label value is a plain enum token", () => {
  for (const [name, spec] of Object.entries(COUNTER_LABELS))
    for (const [label, values] of Object.entries(spec))
      for (const v of values)
        assert.match(v, /^[a-z0-9][a-z0-9_]*$/, `${name}{${label}=${v}}`);
});

// Breaker series (zz-audio-breaker-wiring-0106 §6.1), wired flag-off:
// lib/audio-breaker-live.js forwards into these allowlist rows, and
// the sink re-validates against them.
test("registry: breaker transitions/outcomes express the §6.1 enums exactly", () => {
  const transitions = COUNTER_LABELS.encore_audio_breaker_transitions_total;
  const outcomes = COUNTER_LABELS.encore_audio_breaker_outcomes_total;
  // Provider parity with the outcome module; generic_all_source has
  // no breaker and is deliberately absent (collapses, asserted below).
  assert.deepEqual(transitions.provider, AUDIO_PROVIDERS);
  assert.deepEqual(outcomes.provider, AUDIO_PROVIDERS);
  assert.deepEqual(transitions.from,
    ["closed", "open", "half_open", "permanent_open"]);
  assert.deepEqual(transitions.to, transitions.from);
  assert.deepEqual(outcomes.state, transitions.from);
  assert.deepEqual(transitions.trigger, [
    "hard", "soft", "probe_hard", "probe_soft", "probe_ok",
    "permanent", "probe_permanent", "schema_drift",
    "cooldown_expired", "disabled_reset",
  ]);
  assert.deepEqual(transitions.reopen, ["0", "1", "2", "3", "4plus"]);
  assert.deepEqual(outcomes.kind, ["disabled", "transient", "permanent"]);
  assert.deepEqual(outcomes.failure, [
    "none", "rate_limited", "blocked", "upstream_5xx", "timeout",
    "network", "parse", "breaker_open",
    "endpoint_gone", "auth_config", "schema_drift",
  ]);
  assert.deepEqual(outcomes.vote, ["hard", "soft", "permanent", "none"]);
  assert.deepEqual(transitions.surface, ["live", "hosting"]);
  assert.deepEqual(outcomes.surface, ["live", "hosting"]);
  // Cardinality bound: allowlist product (excl. implicit "other").
  // Widening any enum must update this pin in the same change.
  const product = (spec) => Object.values(spec)
    .reduce((n, values) => n * values.length, 1);
  assert.equal(product(transitions), 6400);
  assert.equal(product(outcomes), 4224);
  // Drift guard: both names are themselves allowlisted on the
  // unknown-label counter, so producer/registry skew is attributable
  // per counter, never lumped into counter="other".
  for (const name of ["encore_audio_breaker_transitions_total",
                      "encore_audio_breaker_outcomes_total"])
    assert.ok(COUNTER_LABELS.encore_counter_unknown_label_total.counter
      .includes(name), name);
});

test("registry: breaker series record exact; drift collapses fail-visible", () => {
  // Alert-relevant exact series (§6.3): permanent-open, reopen 4plus,
  // fast-fail volume, disabled/none.
  assert.equal(incrementCounter("encore_audio_breaker_transitions_total", {
    provider: "itunes", from: "closed", to: "permanent_open",
    trigger: "permanent", reopen: "0", surface: "hosting",
  }), true);
  assert.equal(incrementCounter("encore_audio_breaker_transitions_total", {
    provider: "itunes", from: "half_open", to: "open",
    trigger: "probe_hard", reopen: "4plus", surface: "hosting",
  }), true);
  assert.equal(incrementCounter("encore_audio_breaker_outcomes_total", {
    provider: "itunes", kind: "transient", failure: "breaker_open",
    vote: "none", state: "open", surface: "hosting",
  }), true);
  assert.equal(incrementCounter("encore_audio_breaker_outcomes_total", {
    provider: "deezer", kind: "disabled", failure: "none",
    vote: "none", state: "closed", surface: "hosting",
  }), true);
  assert.equal(snapshotCounters().length, 4);
  assert.equal(value("encore_counter_unknown_label_total",
    { counter: "encore_audio_breaker_transitions_total" }), 0);
  // Drift shapes collapse to "other" + per-counter unknown count:
  // generic leg, unknown trigger, healthy kind (uncounted by design),
  // and a pre-completion event missing the reopen label.
  assert.equal(incrementCounter("encore_audio_breaker_outcomes_total", {
    provider: "generic_all_source", kind: "transient",
    failure: "breaker_open", vote: "none", state: "open",
  }), false);
  assert.equal(incrementCounter("encore_audio_breaker_transitions_total", {
    provider: "itunes", from: "closed", to: "open",
    trigger: "mystery", reopen: "0",
  }), false);
  assert.equal(incrementCounter("encore_audio_breaker_outcomes_total", {
    provider: "itunes", kind: "ok", failure: "none",
    vote: "none", state: "closed",
  }), false);
  assert.equal(incrementCounter("encore_audio_breaker_transitions_total", {
    provider: "itunes", from: "closed", to: "open", trigger: "hard",
  }), false);
  assert.equal(value("encore_counter_unknown_label_total",
    { counter: "encore_audio_breaker_outcomes_total" }), 2);
  assert.equal(value("encore_counter_unknown_label_total",
    { counter: "encore_audio_breaker_transitions_total" }), 2);
  // AUDIO_REASONS carries breaker_open: the fast-fail gate decision
  // records exactly, not as reason="other" (§6.1).
  recordAudioDecision("itunes", "error", "breaker_open");
  assert.equal(value("encore_audio_gate_decisions_total",
    { leg: "itunes", outcome: "error", reason: "breaker_open" }), 1);
  assert.equal(value("encore_counter_unknown_label_total",
    { counter: "encore_audio_gate_decisions_total" }), 0);
});

// ------------------------------------------------------------- integration
const res = (status, text) =>
  ({ status, ok: status === 200, text: async () => text, body: null });

test("lane integration: ticketmaster 403 -> down/http_4xx counted once", async () => {
  const fetchImpl = async () => res(403, "blocked");
  const r = await getSourceEvents("ticketmaster",
    { city: "Phoenix", state: "AZ" }, { fetchImpl });
  assert.equal(r.status, "down");
  assert.equal(value("encore_source_lane_outcomes_total",
    { lane: "ticketmaster", outcome: "down", reason: "http_4xx" }), 1);
  assert.equal(value("encore_source_lane_events_bucket",
    { lane: "ticketmaster", bucket: "0" }), 1);
});

// G5: mid-body failures wrap into the closed reason vocabulary, so
// pageOrNull lanes can never mint the synthetic http_0 from status 0.
test("lane integration: mid-body reader failure -> down/connect, never http_0", async () => {
  const fetchImpl = async () => ({
    status: 200, ok: true, text: async () => "",
    body: { getReader: () => ({
      read: async () => { throw new Error("connection reset"); },
      cancel: async () => {},
    }) },
  });
  const r = await getSourceEvents("ticketmaster",
    { city: "Phoenix", state: "AZ" }, { fetchImpl });
  assert.equal(r.status, "down");
  assert.equal(r.reason, "connect");
  assert.ok(!JSON.stringify(r.notes).includes("http_0"));
  assert.equal(value("encore_source_lane_outcomes_total",
    { lane: "ticketmaster", outcome: "down", reason: "upstream_error" }), 1);
  assert.equal(value("encore_counter_unknown_label_total",
    { counter: "encore_source_lane_outcomes_total" }), 0);
});

test("lane integration: mid-body text failure -> connect; mid-body timeout -> timeout/deadline", async () => {
  const textFail = async () => ({
    status: 200, ok: true, body: null,
    text: async () => { throw new Error("connection reset"); },
  });
  const r1 = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl: textFail });
  assert.equal(r1.status, "down");
  assert.equal(r1.reason, "connect");
  const timeoutFail = async () => ({
    status: 200, ok: true, text: async () => "",
    body: { getReader: () => ({
      read: async () => {
        throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      },
      cancel: async () => {},
    }) },
  });
  const r2 = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl: timeoutFail });
  assert.equal(r2.status, "timeout");
  assert.equal(r2.reason, "upstream_timeout");
  assert.equal(value("encore_source_lane_outcomes_total",
    { lane: "eventbrite", outcome: "timeout", reason: "deadline" }), 1);
});

test("lane integration: eventbrite valid-empty -> empty/none; state_required -> not_covered", async () => {
  const empty = async () => res(200,
    `<script>window.__SERVER_DATA__ = ${JSON.stringify(
      { search_data: { events: { results: [] } } })};</script>`);
  const r1 = await getSourceEvents("eventbrite",
    { city: "Phoenix", state: "AZ" }, { fetchImpl: empty });
  assert.equal(r1.status, "empty");
  assert.equal(value("encore_source_lane_outcomes_total",
    { lane: "eventbrite", outcome: "empty", reason: "none" }), 1);
  // No state + geocode cannot resolve -> lane scope limit, not empty.
  const noGeo = async () => res(404, "nope");
  const r2 = await getSourceEvents("eventbrite",
    { city: "Nowhereville" }, { fetchImpl: noGeo });
  assert.equal(r2.status, "empty");
  assert.equal(r2.reason, "state_required");
  assert.equal(value("encore_source_lane_outcomes_total",
    { lane: "eventbrite", outcome: "not_covered", reason: "state_required" }), 1);
});

const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
const ON = { flags: { itunes: true } };

test("sampler: flag off -> disabled leg + disabled outcome, no fetch", async () => {
  const r = await getSampler("Test Artist",
    { fetchImpl: async () => { throw new Error("must not fetch"); } });
  assert.deepEqual(r.tracks, []);
  assert.equal(value("encore_audio_gate_decisions_total",
    { leg: "itunes", outcome: "disabled", reason: "provider_disabled" }), 1);
  assert.equal(value("encore_audio_sampler_outcome_total",
    { outcome: "disabled", sources_used_bucket: "0" }), 1);
});

test("sampler: generic name -> generic reject + empty_gate, artist not in payload", async () => {
  const r = await getSampler("Ghost",
    { ...ON, fetchImpl: async () => { throw new Error("must not fetch"); } });
  assert.deepEqual(r.warnings, ["artist_generic_uncorroborated"]);
  assert.equal(value("encore_audio_gate_decisions_total",
    { leg: "generic_all_source", outcome: "reject", reason: "uncorroborated" }), 1);
  assert.equal(value("encore_audio_sampler_outcome_total",
    { outcome: "empty_gate" }), 1);
  assert.ok(!JSON.stringify(snapshotCounters()).includes("Ghost"));
});

test("sampler: accept counts not_generic base + exact_match + tracks + exact bucket", async () => {
  const fetchImpl = async (url) => String(url).includes("/search?")
    ? jsonRes({ results: [{ artistId: 7, artistName: "Test Artist" }] })
    : jsonRes({ results: [{ wrapperType: "track", kind: "song", trackId: 1,
        trackName: "Song One", artistName: "Test Artist", artistId: 7,
        collectionName: "Album", collectionId: 9, trackTimeMillis: 200000,
        previewUrl: "https://audio.example/p.m4a",
        trackViewUrl: "https://music.apple.com/x" }] });
  const r = await getSampler("Test Artist", { ...ON, fetchImpl });
  assert.equal(r.tracks.length, 1);
  assert.equal(value("encore_audio_gate_decisions_total",
    { leg: "generic_all_source", outcome: "accept", reason: "not_generic" }), 1);
  assert.equal(value("encore_audio_gate_decisions_total",
    { leg: "itunes", outcome: "accept", reason: "exact_match" }), 1);
  assert.equal(value("encore_audio_gate_exact_candidates_bucket",
    { leg: "itunes", bucket: "1" }), 1);
  assert.equal(value("encore_audio_sampler_outcome_total",
    { outcome: "tracks", sources_used_bucket: "1" }), 1);
  assert.equal(snapshotCounters()
    .filter((c) => c.name === "encore_audio_leg_latency_bucket").length, 1);
});

test("sampler: ambiguous + outage arms counted distinctly", async () => {
  const ambiguous = async () => jsonRes({ results: [
    { artistId: 1, artistName: "Test Artist" },
    { artistId: 2, artistName: "Test Artist" },
  ] });
  await getSampler("Test Artist", { ...ON, fetchImpl: ambiguous });
  assert.equal(value("encore_audio_gate_decisions_total",
    { leg: "itunes", outcome: "reject", reason: "ambiguous_exact" }), 1);
  assert.equal(value("encore_audio_gate_exact_candidates_bucket",
    { leg: "itunes", bucket: "2" }), 1);
  resetCountersForTest();
  await getSampler("Test Artist",
    { ...ON, fetchImpl: async () => { throw new Error("down"); } });
  assert.equal(value("encore_audio_gate_decisions_total",
    { leg: "itunes", outcome: "error", reason: "upstream_error" }), 1);
  assert.equal(value("encore_audio_sampler_outcome_total",
    { outcome: "empty_outage" }), 1);
});

test("vercel adapter: handler throw -> 500, error-class counted, nothing logged", async () => {
  const handler = adapt({
    onRequestGet: async () => {
      throw new TypeError("upstream https://x.example/?q=secret failed");
    },
  });
  const logged = [];
  const origError = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  let resBody = null;
  const resObj = {
    statusCode: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    end(b) { resBody = b ? b.toString() : ""; },
  };
  try {
    await handler({ method: "GET", url: "/api/x", headers: { host: "h.example" } }, resObj);
  } finally { console.error = origError; }
  assert.equal(resObj.statusCode, 500);
  assert.deepEqual(logged, []); // raw err.message log is gone
  assert.ok(!resBody.includes("secret"));
  assert.equal(value("encore_api_error_total", { error_class: "type" }), 1);
  assert.ok(!JSON.stringify(snapshotCounters()).includes("secret"));
});
