// State-vocabulary parity (zz-state-vocab-audit.md M2/M3): ONE
// scope-reason set + precedence in lib/source-state-vocab.js, shared
// by the shim's UI classification (sourceStates[].state) and
// observability's counter mapping (classifyLaneOutcome). Every scope
// reason is pinned to its UI state AND counter outcome, precedence
// cases included, and no_coordinates is pinned as a down reason —
// never a scope reason with a dead not_covered branch.
// Run: node --test src/state-vocab-parity.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NOT_COVERED_REASONS, classifyEnvelopeState, counterOutcomeForState,
} from "../lib/source-state-vocab.js";
import {
  COUNTER_LABELS, classifyLaneOutcome, mapLaneReason,
  resetCountersForTest, snapshotCounters,
} from "../lib/observability.js";
import { getSourceEvents, _resetStateForTest } from "../lib/zz-source-adapters.js";
import {
  createApi, NOT_COVERED_REASONS as SHIM_NOT_COVERED_REASONS,
} from "./encore-api-shim.js";

beforeEach(() => { resetCountersForTest(); _resetStateForTest(); });

const SCOPE = ["no_metro", "no_dice_city", "state_required", "slug_state_mismatch", "no_venue_calendar"];
// Pure-scope evidence notes per reason: wrong_state_rows is
// informational only on empty + slug_state_mismatch.
const pureNotes = (reason) =>
  reason === "slug_state_mismatch" ? ["wrong_state_rows:OR:4"] : [];

test("single source of truth: both classifiers import the shared vocab, no local set", () => {
  assert.equal(SHIM_NOT_COVERED_REASONS, NOT_COVERED_REASONS); // same object
  assert.deepEqual([...NOT_COVERED_REASONS].sort(), [...SCOPE].sort());
  const shim = readFileSync(new URL("./encore-api-shim.js", import.meta.url), "utf8");
  const obs = readFileSync(new URL("../lib/observability.js", import.meta.url), "utf8");
  assert.match(shim, /from "\.\.\/lib\/source-state-vocab\.js"/);
  assert.match(obs, /from "\.\/source-state-vocab\.js"/);
  for (const [name, src] of [["shim", shim], ["observability", obs]])
    assert.doesNotMatch(src, /const (?:SCOPE_REASONS|NOT_COVERED_REASONS) = new Set/,
      `${name} must not copy-paste the scope set`);
});

test("every scope reason: pure empty -> UI not-covered + counter not_covered/<reason>", () => {
  const reasons = COUNTER_LABELS.encore_source_lane_outcomes_total.reason;
  const outcomes = COUNTER_LABELS.encore_source_lane_outcomes_total.outcome;
  assert.ok(outcomes.includes("not_covered"));
  for (const reason of SCOPE) {
    const env = { status: "empty", degraded: false, reason, notes: pureNotes(reason) };
    assert.equal(classifyEnvelopeState(env), "not-covered", reason);
    assert.deepEqual(classifyLaneOutcome(env),
      { outcome: "not_covered", reason }, reason);
    assert.equal(mapLaneReason(reason), reason, reason);
    // Registry must carry the reason or the counter collapses to other.
    assert.ok(reasons.includes(reason), `LANE_REASONS missing ${reason}`);
    // Informational note alone never makes it impure.
    const info = { ...env, notes: [...pureNotes(reason), "state_resolved_by_geocode"] };
    assert.equal(classifyEnvelopeState(info), "not-covered", reason);
    assert.deepEqual(classifyLaneOutcome(info),
      { outcome: "not_covered", reason }, reason);
  }
});

test("precedence: degraded/material beats scope in BOTH UI and counters", () => {
  for (const reason of SCOPE) {
    // Degraded + scope (impure): partial, scope fact kept as reason.
    const degraded = { status: "empty", degraded: true, reason,
      notes: ["http_5xx", ...pureNotes(reason)] };
    assert.equal(classifyEnvelopeState(degraded), "partial", reason);
    assert.deepEqual(classifyLaneOutcome(degraded),
      { outcome: "partial", reason }, reason);
    // Material note + scope, degraded flag forgotten: still partial.
    const material = { status: "empty", degraded: false, reason,
      notes: ["unknown_state_dropped:2"] };
    assert.equal(classifyEnvelopeState(material), "partial", reason);
    assert.deepEqual(classifyLaneOutcome(material),
      { outcome: "partial", reason }, reason);
    // Partial + scope on ok (contract violation): partial either way.
    for (const okEnv of [
      { status: "ok", degraded: false, reason, notes: [] },
      { status: "ok", degraded: true, reason, notes: ["http_5xx"] },
    ]) {
      assert.equal(classifyEnvelopeState(okEnv), "partial", reason);
      assert.deepEqual(classifyLaneOutcome(okEnv),
        { outcome: "partial", reason }, reason);
    }
    // Down/timeout beats scope: failed is failed, reason preserved.
    for (const status of ["down", "timeout"]) {
      const env = { status, degraded: true, reason, notes: [] };
      assert.equal(classifyEnvelopeState(env), status, reason);
      assert.deepEqual(classifyLaneOutcome(env),
        { outcome: status, reason }, reason);
    }
  }
});

test("no_coordinates: not scope, no dead not_covered branch; down path is real", async () => {
  assert.ok(!NOT_COVERED_REASONS.has("no_coordinates"));
  assert.equal(mapLaneReason("no_coordinates"), "no_coordinates");
  assert.ok(COUNTER_LABELS.encore_source_lane_outcomes_total.reason
    .includes("no_coordinates"));
  // Synthetic empty + no_coordinates (no adapter produces it) must
  // NOT read not-covered in either vocabulary.
  const empty = { status: "empty", degraded: false, reason: "no_coordinates", notes: [] };
  assert.equal(classifyEnvelopeState(empty), "empty");
  assert.deepEqual(classifyLaneOutcome(empty), { outcome: "empty", reason: "none" });
  // Degraded empty keeps it as the partial reason.
  const partial = { ...empty, degraded: true };
  assert.equal(classifyEnvelopeState(partial), "partial");
  assert.deepEqual(classifyLaneOutcome(partial),
    { outcome: "partial", reason: "no_coordinates" });
  // Real producer: Dice with an unresolvable center throws
  // down/no_coordinates (geocode outage and not-found are the same
  // null in resolveCenter, so down — never a guessed scope limit).
  const fetchImpl = async () => ({ status: 404, ok: false, text: async () => "nope" });
  const r = await getSourceEvents("dice",
    { city: "Nowhereville", state: "AZ" }, { fetchImpl });
  assert.equal(r.status, "down");
  assert.equal(r.reason, "no_coordinates");
  const counted = snapshotCounters().find((c) =>
    c.name === "encore_source_lane_outcomes_total" &&
    c.labels.lane === "dice" && c.labels.outcome === "down" &&
    c.labels.reason === "no_coordinates");
  assert.equal(counted?.value, 1);
  // And the shim reads that same envelope as UI down (SF-01 set).
  assert.equal(classifyEnvelopeState(r), "down");
});

test("counterOutcomeForState: the one not-covered/not_covered spelling bridge", () => {
  assert.equal(counterOutcomeForState("not-covered"), "not_covered");
  for (const s of ["ok", "empty", "partial", "down", "timeout"])
    assert.equal(counterOutcomeForState(s), s);
  // unknown is shim-only (transport/malformed); no counter outcome.
  assert.equal(counterOutcomeForState("unknown"), null);
  assert.equal(counterOutcomeForState(null), null);
  assert.equal(classifyEnvelopeState({ status: "weird", degraded: false }), null);
});

// Shim integration: the UI state getEvents actually emits per scope
// reason, pure and impure, through the real fan-out.
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});
const cleanEmpty = () => jsonRes(
  { status: "empty", events: [], count: 0, degraded: false, notes: [] });
const laneApi = (slug, body) => createApi({
  fetchImpl: async (url) =>
    url.includes(`/source/${slug}`) ? jsonRes(body) : cleanEmpty(),
});
const LANE_FOR = {
  no_metro: ["songkick", "Songkick"],
  slug_state_mismatch: ["jambase", "JamBase"], // envelope-reason fixture; TM lane retired
  no_venue_calendar: ["venue", "Venue calendars"],
  state_required: ["eventbrite", "Eventbrite"],
  no_dice_city: ["dice", "Dice"],
};

test("shim getEvents: pure scope = not-covered, impure = partial, per reason", async () => {
  for (const reason of SCOPE) {
    const [slug, label] = LANE_FOR[reason];
    const pure = { status: "empty", events: [], count: 0, degraded: false,
      reason, notes: pureNotes(reason) };
    let r = await laneApi(slug, pure).getEvents({ city: "Portland", state: "ME" });
    let entry = r.sourceStates.find((e) => e.label === label);
    assert.equal(entry.state, "not-covered", reason);
    assert.equal(entry.reason, reason);
    assert.equal(r.degraded, false, reason); // pure scope never degrades
    assert.deepEqual(r.sourcesFailed, [], reason);
    assert.deepEqual(r.sourcesDegraded, [], reason);

    const impure = { ...pure, degraded: true, notes: ["http_5xx", ...pureNotes(reason)] };
    r = await laneApi(slug, impure).getEvents({ city: "Portland", state: "ME" });
    entry = r.sourceStates.find((e) => e.label === label);
    assert.equal(entry.state, "partial", reason);
    assert.equal(r.degraded, true, reason);
    assert.deepEqual(r.sourcesDegraded, [label], reason);
    // Counter agrees with the UI on the identical envelope.
    assert.deepEqual(classifyLaneOutcome(impure),
      { outcome: "partial", reason }, reason);
    assert.deepEqual(classifyLaneOutcome(pure),
      { outcome: "not_covered", reason }, reason);
  }
});
