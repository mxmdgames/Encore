// Audio breaker state machine tests (zz-audio-breaker-1735 §3/§5.3/
// §7/§8). Wired flag-off (S2+S3): the only prod importer of the
// machine is lib/audio-breaker-live.js, and the only prod importers
// of that singleton are lib/itunes.js + lib/photos.js — both exact
// sets asserted below (guard transition packet §1). Votes come from the real
// classification in lib/audio-outcome.js wherever a status exists,
// so vote/voteWeight/resetStreak consumption is tested end to end.
// node --test lib/audio-breaker.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, realpathSync } from "node:fs";
import {
  createAudioBreaker, BREAKER_PARAMS, PERMANENT_COOLDOWN_MS, PROBE_LEASE_MS,
  PROBE_RELEASE_LIMIT,
} from "./audio-breaker.js";
import {
  classifyAudioHttp, okOutcome, emptyOutcome, rejectedOutcome,
  disabledOutcome, transientOutcome, permanentOutcome,
} from "./audio-outcome.js";

const MIN = 60_000;
// Injectable clock + zero jitter (random()=0.5) unless a test says
// otherwise, so cooldown expiries are exact.
function harness({ random = () => 0.5, onEvent } = {}) {
  let t = 1_700_000_000_000;
  const breaker = createAudioBreaker({ now: () => t, random, onEvent });
  return { breaker, advance: (ms) => { t += ms; }, now: () => t };
}
const soft503 = (p) => classifyAudioHttp(p, 503);
const hard429 = (p, retryAfterMs) => classifyAudioHttp(p, 429, { retryAfterMs });

test("params: §3.2 table per provider", () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(BREAKER_PARAMS).map(([p, v]) =>
      [p, [v.softThreshold, v.hardCooldownMs / MIN, v.softCooldownMs / MIN, v.maxCooldownMs / MIN]])),
    {
      itunes: [4, 5, 2, 15],
      deezer: [3, 5, 2, 15],
      soundcloud: [2, 30, 5, 30],
      bandcamp: [3, 10, 3, 30],
    });
  assert.equal(BREAKER_PARAMS.bandcamp.softWindowMs, 10 * MIN);
  for (const p of ["itunes", "deezer", "soundcloud"])
    assert.equal(BREAKER_PARAMS[p].softWindowMs, 5 * MIN);
});

test("hard trigger: 1x iTunes 429 opens 5 min, fast-fails breaker_open, others unaffected (§8.1)", () => {
  const { breaker, advance, now } = harness();
  assert.equal(breaker.acquire("itunes").allowed, true);
  const r = breaker.record("itunes", hard429("itunes"));
  assert.deepEqual([r.state, r.transition], ["open", "hard"]);
  const snap = breaker.snapshot("itunes");
  assert.equal(snap.cooldownMs, 5 * MIN);
  assert.equal(snap.openUntil, now() + 5 * MIN);
  // Next leg fast-fails locally with the typed outcome, vote none.
  const denied = breaker.acquire("itunes");
  assert.equal(denied.allowed, false);
  assert.equal(denied.outcome.kind, "transient");
  assert.equal(denied.outcome.failure, "breaker_open");
  assert.equal(denied.outcome.breakerVote, "none");
  // Recording the fast-fail must not extend the cooldown (§3.1).
  advance(1 * MIN);
  breaker.record("itunes", denied.outcome);
  assert.equal(breaker.snapshot("itunes").openUntil, snap.openUntil);
  // Per-provider isolation: other legs still run.
  for (const p of ["deezer", "soundcloud", "bandcamp"])
    assert.equal(breaker.acquire(p).allowed, true, p);
});

test("Retry-After honored and capped at provider max (§8.2)", () => {
  const { breaker, now } = harness();
  breaker.record("deezer", hard429("deezer", 600_000));
  assert.equal(breaker.snapshot("deezer").cooldownMs, 10 * MIN);
  assert.equal(breaker.snapshot("deezer").openUntil, now() + 10 * MIN);
  const b2 = harness().breaker;
  b2.record("deezer", hard429("deezer", 86_400_000));
  assert.equal(b2.snapshot("deezer").cooldownMs, 15 * MIN); // capped
  // Retry-After shorter than base never shortens the pause.
  const b3 = harness().breaker;
  b3.record("itunes", hard429("itunes", 60_000));
  assert.equal(b3.snapshot("itunes").cooldownMs, 5 * MIN);
});

test("jitter: expiry within ±10% of cooldown (§3.1)", () => {
  for (const [random, expected] of [[() => 0, 0.9], [() => 1, 1.1]]) {
    const { breaker, now } = harness({ random });
    breaker.record("itunes", hard429("itunes"));
    assert.equal(breaker.snapshot("itunes").openUntil,
      now() + Math.round(5 * MIN * expected));
    assert.equal(breaker.snapshot("itunes").cooldownMs, 5 * MIN); // pre-jitter
  }
});

test("jitter floor: expiry never before capped Retry-After (audit 0117)", () => {
  // Retry-After dominates cooldown: -10% jitter truncates at RA.
  const h = harness({ random: () => 0 });
  h.breaker.record("deezer", hard429("deezer", 600_000));
  assert.equal(h.breaker.snapshot("deezer").cooldownMs, 10 * MIN);
  assert.equal(h.breaker.snapshot("deezer").openUntil, h.now() + 10 * MIN); // not 9
  h.advance(10 * MIN - 1);
  const denied = h.breaker.acquire("deezer");
  assert.deepEqual([denied.allowed, denied.retryAfterMs], [false, 1]);
  h.advance(1);
  assert.equal(h.breaker.acquire("deezer").probe, true); // at RA, not before
  // Positive jitter preserved: isolates still decorrelate upward.
  const hPos = harness({ random: () => 1 });
  hPos.breaker.record("deezer", hard429("deezer", 600_000));
  assert.equal(hPos.breaker.snapshot("deezer").openUntil, hPos.now() + 11 * MIN);
  // Base barely beats RA: -10% of base would still cross RA.
  const hCross = harness({ random: () => 0 });
  hCross.breaker.record("itunes", hard429("itunes", 290_000));
  assert.equal(hCross.breaker.snapshot("itunes").cooldownMs, 5 * MIN);
  assert.equal(hCross.breaker.snapshot("itunes").openUntil, hCross.now() + 290_000);
  // Floor inert when RA << base: today's -10% expiry stands.
  const hInert = harness({ random: () => 0 });
  hInert.breaker.record("itunes", hard429("itunes", 60_000));
  assert.equal(hInert.breaker.snapshot("itunes").openUntil, hInert.now() + 270_000);
  // Cap still wins over raw RA (audit §7.4 owner call, unchanged):
  // floored at the 15-min cap, not at 13.5 min, not at 24 h.
  const hCap = harness({ random: () => 0 });
  hCap.breaker.record("deezer", hard429("deezer", 86_400_000));
  assert.equal(hCap.breaker.snapshot("deezer").openUntil, hCap.now() + 15 * MIN);
  // Soft threshold-crossing leg: same floor via openBreaker.
  const hSoft = harness({ random: () => 0 });
  for (let i = 0; i < 3; i++) hSoft.breaker.record("itunes", soft503("itunes"));
  hSoft.breaker.record("itunes",
    classifyAudioHttp("itunes", 503, { retryAfterMs: 600_000 }));
  assert.equal(hSoft.breaker.snapshot("itunes").openUntil, hSoft.now() + 10 * MIN);
  // Permanent-open carries no RA: flat 60m ±10% unchanged (scope pin).
  const hPerm = harness({ random: () => 0 });
  hPerm.breaker.record("bandcamp", classifyAudioHttp("bandcamp", 404));
  assert.equal(hPerm.breaker.snapshot("bandcamp").cooldownMs, PERMANENT_COOLDOWN_MS);
  assert.equal(hPerm.breaker.snapshot("bandcamp").openUntil, hPerm.now() + 54 * MIN);
});

test("soft counting: thresholds, streak reset, window decay (§8.3)", () => {
  const { breaker } = harness();
  // SoundCloud threshold 2.
  breaker.record("soundcloud", soft503("soundcloud"));
  assert.equal(breaker.snapshot("soundcloud").state, "closed");
  assert.equal(breaker.snapshot("soundcloud").consecutiveTransient, 1);
  breaker.record("soundcloud", soft503("soundcloud"));
  assert.equal(breaker.snapshot("soundcloud").state, "open");
  assert.equal(breaker.snapshot("soundcloud").cooldownMs, 5 * MIN); // soft base
  // iTunes threshold 4; coherent empty resets the streak.
  for (let i = 0; i < 3; i++) breaker.record("itunes", soft503("itunes"));
  breaker.record("itunes", emptyOutcome("no_exact"));
  assert.equal(breaker.snapshot("itunes").consecutiveTransient, 0);
  for (let i = 0; i < 3; i++) breaker.record("itunes", soft503("itunes"));
  assert.equal(breaker.snapshot("itunes").state, "closed");
  breaker.record("itunes", soft503("itunes"));
  assert.equal(breaker.snapshot("itunes").state, "open");
  assert.equal(breaker.snapshot("itunes").cooldownMs, 2 * MIN);
  // Window decay: soft failures >5 min apart never accumulate.
  const h2 = harness();
  for (let i = 0; i < 6; i++) {
    h2.breaker.record("deezer", soft503("deezer"));
    h2.advance(6 * MIN);
  }
  assert.equal(h2.breaker.snapshot("deezer").state, "closed");
  assert.equal(h2.breaker.snapshot("deezer").consecutiveTransient, 1);
});

test("identity never votes: rejected/empty/ok reset, disabled touches nothing (§8.4/§8.12)", () => {
  const { breaker } = harness();
  breaker.record("deezer", soft503("deezer"));
  breaker.record("deezer", soft503("deezer"));
  for (const reason of ["no_exact", "generic_uncorroborated", "ambiguous_exact", "identity_gate"])
    for (let i = 0; i < 3; i++) breaker.record("deezer", rejectedOutcome(reason));
  assert.equal(breaker.snapshot("deezer").state, "closed");
  assert.equal(breaker.snapshot("deezer").consecutiveTransient, 0);
  // Disabled outcome (no flags): counters untouched, streak kept.
  breaker.record("deezer", soft503("deezer"));
  breaker.record("deezer", disabledOutcome("adapter_not_built"));
  assert.equal(breaker.snapshot("deezer").consecutiveTransient, 1);
  // Partial ok (sub-call failed, §4.3) is health evidence: resets.
  breaker.record("deezer", okOutcome(2, { partialFailure: soft503("deezer") }));
  assert.equal(breaker.snapshot("deezer").consecutiveTransient, 0);
  // 400 our-bug vote "none": no vote, no reset (§5.1).
  breaker.record("deezer", soft503("deezer"));
  breaker.record("deezer", classifyAudioHttp("deezer", 400));
  assert.equal(breaker.snapshot("deezer").consecutiveTransient, 1);
  assert.equal(breaker.snapshot("deezer").state, "closed");
});

test("Bandcamp double-soft 403: one stays closed, second within 10 min opens; 429 hard-opens (§8.8)", () => {
  const { breaker, advance } = harness();
  breaker.record("bandcamp", classifyAudioHttp("bandcamp", 403));
  assert.equal(breaker.snapshot("bandcamp").state, "closed");
  assert.equal(breaker.snapshot("bandcamp").consecutiveTransient, 2); // voteWeight
  advance(9 * MIN); // inside the 10-min double-soft window
  breaker.record("bandcamp", classifyAudioHttp("bandcamp", 403));
  assert.equal(breaker.snapshot("bandcamp").state, "open");
  assert.equal(breaker.snapshot("bandcamp").cooldownMs, 3 * MIN); // soft base
  // Spaced >10 min: window decay restarts the streak.
  const h2 = harness();
  h2.breaker.record("bandcamp", classifyAudioHttp("bandcamp", 403));
  h2.advance(11 * MIN);
  h2.breaker.record("bandcamp", classifyAudioHttp("bandcamp", 403));
  assert.equal(h2.breaker.snapshot("bandcamp").state, "closed");
  assert.equal(h2.breaker.snapshot("bandcamp").consecutiveTransient, 2);
  // 429 is unambiguous: hard-open 10 min.
  const h3 = harness();
  h3.breaker.record("bandcamp", hard429("bandcamp"));
  assert.equal(h3.breaker.snapshot("bandcamp").cooldownMs, 10 * MIN);
  // Deezer 403 is soft (not hard): threshold 3 applies.
  const h4 = harness();
  h4.breaker.record("deezer", classifyAudioHttp("deezer", 403));
  assert.equal(h4.breaker.snapshot("deezer").state, "closed");
  // SoundCloud 403 is the bot wall: hard, 30 min.
  h4.breaker.record("soundcloud", classifyAudioHttp("soundcloud", 403));
  assert.equal(h4.breaker.snapshot("soundcloud").cooldownMs, 30 * MIN);
});

test("half-open: exactly one probe, success closes and zeroes (§8.5)", () => {
  const { breaker, advance } = harness();
  breaker.record("itunes", hard429("itunes"));
  advance(5 * MIN - 1);
  assert.equal(breaker.acquire("itunes").allowed, false);
  advance(1);
  const probe = breaker.acquire("itunes");
  assert.deepEqual([probe.allowed, probe.probe, probe.state], [true, true, "half_open"]);
  assert.notEqual(probe.probeId, null); // probe token (wiring packet §2)
  // Concurrent legs fast-fail while the probe is in flight.
  const other = breaker.acquire("itunes");
  assert.deepEqual([other.allowed, other.outcome.failure], [false, "breaker_open"]);
  assert.equal(other.probeId, null); // non-probe decisions carry no token
  const r = breaker.record("itunes", emptyOutcome("no_exact"), { probeId: probe.probeId }); // coherent = healthy
  assert.deepEqual([r.state, r.transition], ["closed", "probe_ok"]);
  const snap = breaker.snapshot("itunes");
  assert.deepEqual([snap.consecutiveTransient, snap.parseStreak, snap.reopenCount], [0, 0, 0]);
  assert.equal(breaker.acquire("itunes").probe, false);
});

test("half-open: probe failure reopens doubled, capped at max (§8.5)", () => {
  const { breaker, advance, now } = harness();
  breaker.record("deezer", soft503("deezer"));
  breaker.record("deezer", soft503("deezer"));
  breaker.record("deezer", soft503("deezer")); // soft open, 2 min
  assert.equal(breaker.snapshot("deezer").cooldownMs, 2 * MIN);
  const expected = [4, 8, 15, 15]; // doubling, capped at 15
  let cooldown = 2 * MIN;
  for (const mins of expected) {
    advance(cooldown);
    const gate = breaker.acquire("deezer");
    assert.equal(gate.probe, true);
    const r = breaker.record("deezer", soft503("deezer"), { probeId: gate.probeId });
    assert.deepEqual([r.state, r.transition], ["open", "probe_soft"]);
    cooldown = mins * MIN;
    assert.equal(breaker.snapshot("deezer").cooldownMs, cooldown);
    assert.equal(breaker.snapshot("deezer").openUntil, now() + cooldown);
  }
  assert.equal(breaker.snapshot("deezer").reopenCount, 4);
  // Probe hard failure doubles from the hard base.
  const h2 = harness();
  h2.breaker.record("itunes", hard429("itunes")); // 5 min
  h2.advance(5 * MIN);
  const h2Gate = h2.breaker.acquire("itunes");
  h2.breaker.record("itunes", hard429("itunes"), { probeId: h2Gate.probeId });
  assert.equal(h2.breaker.snapshot("itunes").cooldownMs, 10 * MIN);
});

test("half-open probe lease + vote-none probe releases slot (documented choices)", () => {
  const { breaker, advance } = harness();
  breaker.record("itunes", hard429("itunes"));
  advance(5 * MIN);
  assert.equal(breaker.acquire("itunes").probe, true);
  assert.equal(breaker.acquire("itunes").allowed, false);
  advance(PROBE_LEASE_MS); // probe never recorded: lease lapses
  const gate = breaker.acquire("itunes");
  assert.equal(gate.probe, true);
  // Our-bug 400 from the probe: no vote/reset, slot released,
  // still half-open, next leg probes again.
  breaker.record("itunes", classifyAudioHttp("itunes", 400), { probeId: gate.probeId });
  assert.equal(breaker.snapshot("itunes").state, "half_open");
  assert.equal(breaker.snapshot("itunes").probeId, null); // slot released
  const gate2 = breaker.acquire("itunes");
  assert.equal(gate2.probe, true);
  assert.notEqual(gate2.probeId, gate.probeId); // fresh token per grant
  breaker.record("itunes", okOutcome(1), { probeId: gate2.probeId });
  assert.equal(breaker.snapshot("itunes").state, "closed");
});

test("release cap: 3rd consecutive vote-none probe reopens soft, doubling (audit 0117)", () => {
  assert.equal(PROBE_RELEASE_LIMIT, 3);
  const { breaker, advance, now } = harness(); // zero jitter
  const probe400 = () => {
    const gate = breaker.acquire("itunes");
    assert.equal(gate.probe, true);
    return breaker.record("itunes", classifyAudioHttp("itunes", 400),
      { probeId: gate.probeId });
  };
  breaker.record("itunes", hard429("itunes")); // open 5m, reopen 0
  advance(5 * MIN);
  // Releases 1-2: today's behavior, still half-open.
  for (const n of [1, 2]) {
    const r = probe400();
    assert.deepEqual([r.state, r.counted, r.transition], ["half_open", false, null]);
    assert.equal(breaker.snapshot("itunes").probeReleases, n);
    assert.equal(breaker.snapshot("itunes").probeId, null);
  }
  // Release 3: soft reopen instead — reopen 1, soft 2m x2 = 4m.
  const r3 = probe400();
  assert.deepEqual([r3.state, r3.counted, r3.transition], ["open", true, "probe_soft"]);
  let snap = breaker.snapshot("itunes");
  assert.deepEqual([snap.reopenCount, snap.cooldownMs, snap.probeReleases],
    [1, 4 * MIN, 0]); // count reset for the new cycle
  assert.equal(snap.openUntil, now() + 4 * MIN);
  const denied = breaker.acquire("itunes"); // no request-rate probing
  assert.deepEqual([denied.allowed, denied.retryAfterMs], [false, 4 * MIN]);
  // Next cycles double to cap: 8m (reopen 2), then 16m capped 15m.
  advance(4 * MIN);
  probe400(); probe400();
  assert.equal(probe400().transition, "probe_soft");
  snap = breaker.snapshot("itunes");
  assert.deepEqual([snap.reopenCount, snap.cooldownMs], [2, 8 * MIN]);
  advance(8 * MIN);
  probe400(); probe400(); probe400();
  snap = breaker.snapshot("itunes");
  assert.deepEqual([snap.reopenCount, snap.cooldownMs], [3, 15 * MIN]);
  // Recovery still closes and zeroes everything.
  advance(15 * MIN);
  const gate = breaker.acquire("itunes");
  breaker.record("itunes", okOutcome(1), { probeId: gate.probeId });
  snap = breaker.snapshot("itunes");
  assert.deepEqual([snap.state, snap.reopenCount, snap.probeReleases],
    ["closed", 0, 0]);
});

test("release cap: disabled/breaker_open holder releases count too (audit 0117)", () => {
  const { breaker, advance } = harness();
  breaker.record("itunes", hard429("itunes"));
  advance(5 * MIN);
  const outcomes = [
    disabledOutcome("adapter_not_built"),
    transientOutcome("breaker_open", { breakerVote: "none" }),
    classifyAudioHttp("itunes", 400),
  ];
  let r;
  for (const outcome of outcomes) {
    const gate = breaker.acquire("itunes");
    assert.equal(gate.probe, true);
    r = breaker.record("itunes", outcome, { probeId: gate.probeId });
  }
  assert.deepEqual([r.state, r.transition], ["open", "probe_soft"]);
  assert.equal(breaker.snapshot("itunes").cooldownMs, 4 * MIN);
});

test("release cap: closed/mismatched/duplicate records never count (audit 0117)", () => {
  const { breaker, advance } = harness();
  // Closed-state 400s are leg traffic, not probe releases (§5.1).
  for (let i = 0; i < 3; i++)
    breaker.record("itunes", classifyAudioHttp("itunes", 400));
  assert.deepEqual(
    [breaker.snapshot("itunes").state, breaker.snapshot("itunes").probeReleases],
    ["closed", 0]);
  breaker.record("itunes", hard429("itunes"));
  advance(5 * MIN);
  const live = breaker.acquire("itunes");
  // Mismatched tokens move nothing and count nothing (wiring §2).
  for (let i = 0; i < 3; i++)
    breaker.record("itunes", classifyAudioHttp("itunes", 400), { probeId: 999_999 });
  assert.deepEqual(
    [breaker.snapshot("itunes").probeReleases, breaker.snapshot("itunes").probeId],
    [0, live.probeId]);
  // Holder release counts once; duplicate of the released token does not.
  breaker.record("itunes", classifyAudioHttp("itunes", 400), { probeId: live.probeId });
  assert.equal(breaker.snapshot("itunes").probeReleases, 1);
  breaker.record("itunes", classifyAudioHttp("itunes", 400), { probeId: live.probeId });
  assert.deepEqual(
    [breaker.snapshot("itunes").state, breaker.snapshot("itunes").probeReleases],
    ["half_open", 1]);
  // probe_ok resets the count: a later episode needs 3 fresh releases.
  const gate = breaker.acquire("itunes");
  breaker.record("itunes", okOutcome(1), { probeId: gate.probeId });
  assert.equal(breaker.snapshot("itunes").probeReleases, 0);
});

test("probe token: concurrent fast-fail/disabled/vote-none records never release the probe (wiring §2)", () => {
  const { breaker, advance } = harness();
  assert.equal(breaker.acquire("itunes").probeId, null); // closed: no token
  breaker.record("itunes", hard429("itunes"));
  assert.equal(breaker.acquire("itunes").probeId, null); // open fast-fail: no token
  advance(5 * MIN);
  const probe = breaker.acquire("itunes");
  assert.equal(probe.probe, true);
  // The wiring hazard: a concurrent leg fast-fails and records its
  // breaker_open outcome for §7 volume while the probe runs.
  const other = breaker.acquire("itunes");
  assert.equal(other.allowed, false);
  const r = breaker.record("itunes", other.outcome, { probeId: other.probeId });
  assert.deepEqual([r.state, r.counted, r.transition], ["half_open", false, null]);
  // Absent token (disabled) and mismatched token (vote-none 400,
  // coherent empty) likewise move nothing and release nothing.
  breaker.record("itunes", disabledOutcome("provider_disabled"));
  breaker.record("itunes", classifyAudioHttp("itunes", 400), { probeId: 999_999 });
  breaker.record("itunes", emptyOutcome("no_exact"), { probeId: null });
  const snap = breaker.snapshot("itunes");
  assert.deepEqual([snap.state, snap.probeInFlight, snap.probeId],
    ["half_open", true, probe.probeId]);
  assert.equal(breaker.acquire("itunes").allowed, false); // still single-probe
  // Fast-fail volume is still counted, labelled with the live state.
  const fastFail = breaker.snapshotCounters().find((c) =>
    c.name === "encore_audio_breaker_outcomes_total" &&
    c.labels.failure === "breaker_open");
  assert.deepEqual([fastFail.labels.state, fastFail.value], ["half_open", 1]);
  // Only the token holder resolves half-open.
  const done = breaker.record("itunes", okOutcome(1), { probeId: probe.probeId });
  assert.deepEqual([done.state, done.transition], ["closed", "probe_ok"]);
  assert.deepEqual(
    [breaker.snapshot("itunes").probeInFlight, breaker.snapshot("itunes").probeId],
    [false, null]);
  assert.equal(breaker.acquire("itunes", { flags: {} }).probeId, null); // flag-off
});

test("probe token: stale probe after lease lapse moves nothing; parse counts, no escalation (wiring §2)", () => {
  const { breaker, advance } = harness();
  breaker.record("itunes", hard429("itunes"));
  advance(5 * MIN);
  const stale = breaker.acquire("itunes");
  advance(PROBE_LEASE_MS); // stale probe's lease lapses, superseded
  const live = breaker.acquire("itunes");
  assert.notEqual(live.probeId, stale.probeId);
  // Stale hard vote: no reopen, live slot intact.
  const r = breaker.record("itunes", hard429("itunes"), { probeId: stale.probeId });
  assert.deepEqual([r.state, r.transition], ["half_open", null]);
  assert.equal(breaker.snapshot("itunes").reopenCount, 0);
  // Stale parse votes still feed the parse streak, but schema-drift
  // escalation waits for the live probe to resolve.
  for (let i = 0; i < 5; i++)
    breaker.record("itunes", transientOutcome("parse"), { probeId: stale.probeId });
  assert.equal(breaker.snapshot("itunes").parseStreak, 5);
  assert.equal(breaker.snapshot("itunes").state, "half_open");
  // Stale coherent answer neither closes nor clears the streak.
  breaker.record("itunes", emptyOutcome(), { probeId: stale.probeId });
  assert.deepEqual(
    [breaker.snapshot("itunes").state, breaker.snapshot("itunes").parseStreak,
     breaker.snapshot("itunes").probeId],
    ["half_open", 5, live.probeId]);
  assert.equal(breaker.acquire("itunes").allowed, false);
  // Live probe resolves: closes and zeroes.
  breaker.record("itunes", okOutcome(1), { probeId: live.probeId });
  assert.deepEqual(
    [breaker.snapshot("itunes").state, breaker.snapshot("itunes").parseStreak],
    ["closed", 0]);
  // A stale record after close is an ordinary in-flight leg vote:
  // probeId is ignored in closed, a real hard signal re-opens.
  breaker.record("itunes", hard429("itunes"), { probeId: stale.probeId });
  assert.equal(breaker.snapshot("itunes").state, "open");
});

test("probe token: lease-expired holder is stale even un-superseded (late-holder pin)", () => {
  // Boundary mirrors acquire: authoritative on [grant, grant+lease).
  const b = harness();
  b.breaker.record("itunes", hard429("itunes"));
  b.advance(5 * MIN);
  const bp = b.breaker.acquire("itunes");
  b.advance(PROBE_LEASE_MS - 1);
  const ok = b.breaker.record("itunes", okOutcome(1), { probeId: bp.probeId });
  assert.deepEqual([ok.state, ok.transition], ["closed", "probe_ok"]);
  // Clock jumping backwards mid-lease: holder stays authoritative.
  const c = harness();
  c.breaker.record("itunes", hard429("itunes"));
  c.advance(5 * MIN);
  const cp = c.breaker.acquire("itunes");
  c.advance(-30_000);
  assert.equal(
    c.breaker.record("itunes", okOutcome(1), { probeId: cp.probeId }).transition,
    "probe_ok");
  // At exactly lease, and long past it (+61 min), every outcome class
  // from the un-superseded holder is inert: no close, no reopen, no
  // permanent pause from stale evidence, no release.
  const lateOutcomes = [
    () => okOutcome(1),
    () => emptyOutcome("no_exact"),
    () => hard429("itunes"),
    () => soft503("itunes"),
    () => permanentOutcome("endpoint_gone", { status: 404 }),
    () => classifyAudioHttp("itunes", 400), // vote-none release attempt
    () => disabledOutcome("provider_disabled"),
  ];
  for (const lateMs of [PROBE_LEASE_MS, 61 * MIN]) {
    for (const make of lateOutcomes) {
      const { breaker, advance } = harness();
      breaker.record("itunes", hard429("itunes"));
      advance(5 * MIN);
      const probe = breaker.acquire("itunes");
      advance(lateMs); // no intervening acquire: never superseded
      const r = breaker.record("itunes", make(), { probeId: probe.probeId });
      assert.deepEqual([r.state, r.counted, r.transition],
        ["half_open", false, null]);
      const snap = breaker.snapshot("itunes");
      assert.deepEqual([snap.probeInFlight, snap.probeId, snap.reopenCount],
        [true, probe.probeId, 0]); // slot not released by stale holder
      // Next acquire re-grants (lease lapsed) and that holder resolves.
      const next = breaker.acquire("itunes");
      assert.deepEqual([next.probe, next.probeId === probe.probeId], [true, false]);
      assert.equal(
        breaker.record("itunes", okOutcome(1), { probeId: next.probeId }).transition,
        "probe_ok");
    }
  }
  // Expired holder's parse vote still feeds the streak (non-holder rule).
  const p = harness();
  p.breaker.record("itunes", hard429("itunes"));
  p.advance(5 * MIN);
  const pp = p.breaker.acquire("itunes");
  p.advance(PROBE_LEASE_MS);
  const pr = p.breaker.record("itunes", transientOutcome("parse"),
    { probeId: pp.probeId });
  assert.deepEqual([pr.counted, p.breaker.snapshot("itunes").parseStreak],
    [false, 1]);
});

test("evidence asymmetry: non-holder evidence hurts, never heals, in half-open", () => {
  const { breaker, advance } = harness();
  breaker.record("itunes", hard429("itunes"));
  advance(5 * MIN);
  const probe = breaker.acquire("itunes");
  // Non-holder parse accumulates past threshold: no escalation, inert.
  for (let i = 0; i < 10; i++) {
    const r = breaker.record("itunes", transientOutcome("parse"),
      { probeId: null });
    assert.deepEqual([r.state, r.counted, r.transition],
      ["half_open", false, null]);
  }
  assert.equal(breaker.snapshot("itunes").parseStreak, 10);
  // Non-holder coherent (ok/empty/rejected, null/wrong/absent token)
  // neither closes nor bleeds the streak down.
  breaker.record("itunes", okOutcome(1), { probeId: null });
  breaker.record("itunes", emptyOutcome("no_exact"), { probeId: 999_999 });
  breaker.record("itunes", rejectedOutcome("no_exact"));
  assert.deepEqual(
    [breaker.snapshot("itunes").state, breaker.snapshot("itunes").parseStreak,
     breaker.snapshot("itunes").probeId],
    ["half_open", 10, probe.probeId]);
  // Non-holder hard/soft/permanent do not inflate streaks or reopenCount.
  for (let i = 0; i < 3; i++) breaker.record("itunes", hard429("itunes"));
  for (let i = 0; i < 3; i++) breaker.record("itunes", soft503("itunes"));
  breaker.record("itunes", permanentOutcome("endpoint_gone", { status: 404 }));
  const snap = breaker.snapshot("itunes");
  assert.deepEqual([snap.state, snap.consecutiveTransient, snap.reopenCount],
    ["half_open", 0, 0]);
  // Holder coherent is the only eraser: closes, zeroes any volume.
  const r = breaker.record("itunes", okOutcome(1), { probeId: probe.probeId });
  assert.deepEqual([r.state, r.transition], ["closed", "probe_ok"]);
  assert.equal(breaker.snapshot("itunes").parseStreak, 0);
});

test("evidence asymmetry: holder soft reopens uninflated; streak defers, then escalates", () => {
  const { breaker, advance } = harness();
  breaker.record("itunes", hard429("itunes"));
  advance(5 * MIN);
  const probe = breaker.acquire("itunes");
  for (let i = 0; i < 6; i++)
    breaker.record("itunes", transientOutcome("parse"));
  for (let i = 0; i < 3; i++) breaker.record("itunes", soft503("itunes"));
  // Holder soft: exactly one reopen at the uninflated doubled cooldown
  // (2 min base x 2^1), accumulated parse streak preserved across it.
  const r = breaker.record("itunes", soft503("itunes"), { probeId: probe.probeId });
  assert.deepEqual([r.state, r.transition], ["open", "probe_soft"]);
  assert.deepEqual(
    [breaker.snapshot("itunes").cooldownMs, breaker.snapshot("itunes").parseStreak],
    [4 * MIN, 6]);
  // Deferred escalation: next probe's single holder parse escalates.
  advance(4 * MIN);
  const next = breaker.acquire("itunes");
  const esc = breaker.record("itunes", transientOutcome("parse"),
    { probeId: next.probeId });
  assert.deepEqual([esc.state, esc.transition], ["permanent_open", "schema_drift"]);
});

test("evidence asymmetry: vote-none release + re-grant inherits the parse streak", () => {
  const { breaker, advance } = harness();
  breaker.record("itunes", hard429("itunes"));
  advance(5 * MIN);
  const probe = breaker.acquire("itunes");
  for (let i = 0; i < 5; i++)
    breaker.record("itunes", transientOutcome("parse"));
  breaker.record("itunes", classifyAudioHttp("itunes", 400),
    { probeId: probe.probeId }); // holder vote-none: release, stay half-open
  assert.deepEqual(
    [breaker.snapshot("itunes").state, breaker.snapshot("itunes").parseStreak],
    ["half_open", 5]);
  const next = breaker.acquire("itunes");
  const esc = breaker.record("itunes", transientOutcome("parse"),
    { probeId: next.probeId });
  assert.deepEqual([esc.state, esc.transition], ["permanent_open", "schema_drift"]);
});

test("evidence asymmetry: coherent in open/permanent_open clears streak, moves nothing else", () => {
  // Open: in-flight coherent clears parseStreak 4 -> 0, openUntil holds.
  const o = harness();
  o.breaker.record("itunes", hard429("itunes"));
  for (let i = 0; i < 4; i++)
    o.breaker.record("itunes", transientOutcome("parse"), { probeId: null });
  assert.equal(o.breaker.snapshot("itunes").parseStreak, 4);
  const openUntil = o.breaker.snapshot("itunes").openUntil;
  const or_ = o.breaker.record("itunes", emptyOutcome("no_exact"),
    { probeId: null });
  assert.deepEqual([or_.state, or_.transition], ["open", null]);
  assert.deepEqual(
    [o.breaker.snapshot("itunes").parseStreak,
     o.breaker.snapshot("itunes").openUntil],
    [0, openUntil]);
  // Permanent_open: same clear, no close, no extension.
  const p = harness();
  p.breaker.record("itunes", permanentOutcome("endpoint_gone", { status: 404 }));
  for (let i = 0; i < 4; i++)
    p.breaker.record("itunes", transientOutcome("parse"));
  assert.equal(p.breaker.snapshot("itunes").parseStreak, 4);
  const pUntil = p.breaker.snapshot("itunes").openUntil;
  const pr = p.breaker.record("itunes", okOutcome(1));
  assert.deepEqual([pr.state, pr.transition], ["permanent_open", null]);
  assert.deepEqual(
    [p.breaker.snapshot("itunes").parseStreak,
     p.breaker.snapshot("itunes").openUntil],
    [0, pUntil]);
});

test("soft 503 Retry-After: carried by classify, honored on the threshold-crossing leg (wiring §3.1)", () => {
  const { breaker } = harness();
  for (let i = 0; i < 3; i++) breaker.record("itunes", soft503("itunes"));
  // 4th soft leg opens; its 10-min Retry-After beats the 2-min soft
  // base and is under the 15-min cap.
  breaker.record("itunes", classifyAudioHttp("itunes", 503, { retryAfterMs: 600_000 }));
  assert.equal(breaker.snapshot("itunes").state, "open");
  assert.equal(breaker.snapshot("itunes").cooldownMs, 10 * MIN);
  // Oversized Retry-After on the opening leg caps at provider max.
  const h2 = harness();
  h2.breaker.record("deezer", soft503("deezer"));
  h2.breaker.record("deezer", soft503("deezer"));
  h2.breaker.record("deezer",
    classifyAudioHttp("deezer", 503, { retryAfterMs: 86_400_000 }));
  assert.equal(h2.breaker.snapshot("deezer").cooldownMs, 15 * MIN);
});

test("permanent-open: 60 min flat, alert event, probe at expiry, no extension (§8.11)", () => {
  const events = [];
  const { breaker, advance, now } = harness({ onEvent: (e) => events.push(e) });
  const r = breaker.record("bandcamp", classifyAudioHttp("bandcamp", 404));
  assert.deepEqual([r.state, r.transition], ["permanent_open", "permanent"]);
  assert.equal(breaker.snapshot("bandcamp").cooldownMs, PERMANENT_COOLDOWN_MS);
  assert.equal(breaker.snapshot("bandcamp").openUntil, now() + 60 * MIN);
  const alert = events.find((e) => e.labels.to === "permanent_open");
  assert.equal(alert.alert, true);
  assert.deepEqual(alert.labels,
    { provider: "bandcamp", from: "closed", to: "permanent_open", trigger: "permanent",
      reopen: "0" });
  // In-flight permanent/hard votes do not extend permanent-open.
  advance(30 * MIN);
  breaker.record("bandcamp", permanentOutcome("auth_config", { status: 401 }));
  breaker.record("bandcamp", hard429("bandcamp"));
  assert.equal(breaker.snapshot("bandcamp").openUntil, now() + 30 * MIN);
  // Fast-fail until expiry, then one probe; probe ok closes.
  assert.equal(breaker.acquire("bandcamp").allowed, false);
  advance(30 * MIN);
  const gate = breaker.acquire("bandcamp");
  assert.equal(gate.probe, true);
  breaker.record("bandcamp", okOutcome(3), { probeId: gate.probeId });
  assert.equal(breaker.snapshot("bandcamp").state, "closed");
  // 401 anywhere is permanent/auth_config.
  const h2 = harness();
  h2.breaker.record("itunes", classifyAudioHttp("itunes", 401));
  assert.equal(h2.breaker.snapshot("itunes").state, "permanent_open");
});

test("parse escalation: 5 parse with no coherent answer => schema_drift permanent (§5.3/§8.11)", () => {
  const { breaker, advance } = harness();
  const parse = () => transientOutcome("parse");
  // iTunes soft threshold 4 opens first; the probe parse is the 5th.
  for (let i = 0; i < 4; i++) breaker.record("itunes", parse());
  assert.equal(breaker.snapshot("itunes").state, "open");
  assert.equal(breaker.snapshot("itunes").parseStreak, 4);
  advance(2 * MIN);
  const gate = breaker.acquire("itunes");
  assert.equal(gate.probe, true);
  const r = breaker.record("itunes", parse(), { probeId: gate.probeId });
  assert.deepEqual([r.state, r.transition], ["permanent_open", "schema_drift"]);
  assert.equal(breaker.snapshot("itunes").cooldownMs, PERMANENT_COOLDOWN_MS);
  // Coherent answer in between resets the parse streak.
  const h2 = harness();
  for (let i = 0; i < 3; i++) h2.breaker.record("deezer", parse());
  assert.equal(h2.breaker.snapshot("deezer").state, "open"); // threshold 3
  h2.advance(2 * MIN);
  const h2Gate = h2.breaker.acquire("deezer");
  h2.breaker.record("deezer", emptyOutcome(), { probeId: h2Gate.probeId }); // probe coherent: closes, clears
  assert.equal(h2.breaker.snapshot("deezer").parseStreak, 0);
  for (let i = 0; i < 2; i++) h2.breaker.record("deezer", parse());
  assert.equal(h2.breaker.snapshot("deezer").state, "closed");
  assert.equal(h2.breaker.snapshot("deezer").parseStreak, 2);
  // Non-parse soft failures do not feed the parse streak.
  const h3 = harness();
  for (let i = 0; i < 2; i++) h3.breaker.record("soundcloud", soft503("soundcloud"));
  assert.equal(h3.breaker.snapshot("soundcloud").parseStreak, 0);
});

test("in-flight outcomes while open: no cooldown extension, coherent does not close early", () => {
  const { breaker, advance, now } = harness();
  breaker.record("itunes", hard429("itunes"));
  const until = breaker.snapshot("itunes").openUntil;
  advance(1 * MIN);
  breaker.record("itunes", hard429("itunes")); // leg started before open
  breaker.record("itunes", soft503("itunes"));
  breaker.record("itunes", okOutcome(1)); // health evidence, not a probe
  assert.equal(breaker.snapshot("itunes").state, "open");
  assert.equal(breaker.snapshot("itunes").openUntil, until);
  assert.equal(breaker.snapshot("itunes").consecutiveTransient, 0);
  // Permanent vote upgrades open -> permanent-open.
  breaker.record("itunes", permanentOutcome("endpoint_gone", { status: 404 }));
  assert.equal(breaker.snapshot("itunes").state, "permanent_open");
  assert.equal(breaker.snapshot("itunes").openUntil, now() + 60 * MIN);
});

test("flag-off zero effect: votes ignored, acquire disabled, re-enable starts closed (§3.3)", () => {
  const { breaker } = harness();
  const OFF = { flags: {} }; // prod default: all off, fail closed
  const ON = { flags: { itunes: true } };
  // Hard/permanent votes while flag off open nothing.
  breaker.record("itunes", hard429("itunes"), OFF);
  breaker.record("itunes", permanentOutcome("auth_config", { status: 401 }), OFF);
  assert.equal(breaker.snapshot("itunes").state, "closed");
  const denied = breaker.acquire("itunes", OFF);
  assert.deepEqual([denied.allowed, denied.outcome.kind, denied.outcome.reason],
    [false, "disabled", "provider_disabled"]);
  // Garbage flags fail closed too (normalizeFlags discipline).
  assert.equal(breaker.acquire("itunes", { flags: { itunes: "true" } }).allowed, false);
  // Open while on, flag flips off, back on: closed/zeroed.
  breaker.record("itunes", hard429("itunes"), ON);
  assert.equal(breaker.snapshot("itunes").state, "open");
  breaker.acquire("itunes", OFF);
  assert.equal(breaker.snapshot("itunes").state, "closed");
  const after = breaker.acquire("itunes", ON);
  assert.deepEqual([after.allowed, after.probe], [true, false]);
  assert.equal(breaker.snapshot("itunes").reopenCount, 0);
});

test("enum-only observability counting (§7): closed labels, healthy legs uncounted, sink fail-open", () => {
  const { breaker } = harness({
    onEvent: () => { throw new Error("sink down"); }, // must not break record
  });
  breaker.record("itunes", okOutcome(1));
  breaker.record("itunes", emptyOutcome());
  breaker.record("itunes", rejectedOutcome("no_exact"));
  assert.deepEqual(breaker.snapshotCounters(), []); // healthy majority uncounted
  breaker.record("itunes", hard429("itunes"));
  breaker.acquire("itunes"); // fast-fail decision itself is not a record
  breaker.record("itunes", transientOutcome("breaker_open", { breakerVote: "none" }));
  const counters = breaker.snapshotCounters();
  assert.deepEqual(counters, [
    { name: "encore_audio_breaker_outcomes_total",
      labels: { provider: "itunes", kind: "transient", failure: "breaker_open",
        vote: "none", state: "open" }, value: 1 },
    { name: "encore_audio_breaker_outcomes_total",
      labels: { provider: "itunes", kind: "transient", failure: "rate_limited",
        vote: "hard", state: "open" }, value: 1 },
    { name: "encore_audio_breaker_transitions_total",
      labels: { provider: "itunes", from: "closed", to: "open", trigger: "hard",
        reopen: "0" },
      value: 1 },
  ]);
  // Every label value is a plain enum token; no status/artist/URL
  // can ride along even from a hostile outcome object.
  breaker.record("deezer", { kind: "transient", failure: "https://x/?artist=Secret",
    breakerVote: "soft", status: 503, resetStreak: false });
  for (const c of breaker.snapshotCounters())
    for (const v of Object.values(c.labels))
      assert.match(v, /^[a-z0-9][a-z0-9_]*$/, `${c.name} label ${v}`);
  const hostile = breaker.snapshotCounters()
    .find((c) => c.labels.provider === "deezer");
  assert.equal(hostile.labels.failure, "other");
});

test("emit §6.1: disabled outcomes carry failure none, not other", () => {
  const { breaker } = harness();
  breaker.record("itunes", disabledOutcome("provider_disabled"));
  assert.deepEqual(breaker.snapshotCounters(), [
    { name: "encore_audio_breaker_outcomes_total",
      labels: { provider: "itunes", kind: "disabled", failure: "none",
        vote: "none", state: "closed" }, value: 1 },
  ]);
  // Same while permanent_open (wiring §10.9 shape): state is the
  // standing state, failure still "none"; the permanent transition
  // itself carries reopen "0".
  const h2 = harness();
  h2.breaker.record("itunes", permanentOutcome("endpoint_gone", { status: 404 }));
  h2.breaker.record("itunes", disabledOutcome("provider_disabled"));
  const disabled = h2.breaker.snapshotCounters().find((c) =>
    c.labels.kind === "disabled");
  assert.deepEqual(disabled.labels,
    { provider: "itunes", kind: "disabled", failure: "none",
      vote: "none", state: "permanent_open" });
  const permanent = h2.breaker.snapshotCounters().find((c) =>
    c.name === "encore_audio_breaker_transitions_total");
  assert.deepEqual(permanent.labels,
    { provider: "itunes", from: "closed", to: "permanent_open",
      trigger: "permanent", reopen: "0" });
});

test("emit §6.2/F7: reopen buckets 0..4plus; cooldown standing, probe_ok 0, disabled_reset pre-reset", () => {
  const { breaker, advance } = harness();
  const transition = (trigger, reopen) => breaker.snapshotCounters().find((c) =>
    c.name === "encore_audio_breaker_transitions_total" &&
    c.labels.trigger === trigger && c.labels.reopen === reopen);
  breaker.record("itunes", hard429("itunes")); // closed -> open
  assert.equal(transition("hard", "0")?.value, 1);
  for (let i = 0; i < 4; i += 1) {
    advance(16 * MIN); // past any capped cooldown
    const gate = breaker.acquire("itunes");
    assert.equal(gate.probe, true);
    // cooldown_expired carries the standing count (F7).
    assert.equal(transition("cooldown_expired", String(i))?.value, 1,
      `cooldown_expired reopen ${i}`);
    breaker.record("itunes", hard429("itunes"), { probeId: gate.probeId });
    const bucket = i === 3 ? "4plus" : String(i + 1);
    assert.equal(transition("probe_hard", bucket)?.value, 1,
      `probe_hard reopen ${bucket}`);
  }
  assert.equal(breaker.snapshot("itunes").reopenCount, 4);
  // Next cooldown expiry stands at 4plus; probe success zeroes
  // before counting, so probe_ok emits "0" (§6.2).
  advance(16 * MIN);
  const gate = breaker.acquire("itunes");
  assert.equal(transition("cooldown_expired", "4plus")?.value, 1);
  breaker.record("itunes", okOutcome(1), { probeId: gate.probeId });
  assert.equal(transition("probe_ok", "0")?.value, 1);
  assert.equal(breaker.snapshot("itunes").reopenCount, 0);
  // disabled_reset carries the PRE-reset bucket (F7 pin): rebuild
  // reopenCount=2, then flag-off acquire resets to closed/zeroed
  // but the transition series keeps reopen "2".
  breaker.record("itunes", hard429("itunes"));
  for (let i = 0; i < 2; i += 1) {
    advance(16 * MIN);
    const g = breaker.acquire("itunes");
    breaker.record("itunes", hard429("itunes"), { probeId: g.probeId });
  }
  assert.equal(breaker.snapshot("itunes").reopenCount, 2);
  breaker.acquire("itunes", { flags: {} }); // kill switch
  assert.deepEqual(
    [breaker.snapshot("itunes").state, breaker.snapshot("itunes").reopenCount],
    ["closed", 0]);
  assert.deepEqual(transition("disabled_reset", "2")?.labels,
    { provider: "itunes", from: "open", to: "closed",
      trigger: "disabled_reset", reopen: "2" });
  // No transition series is missing the reopen label.
  for (const c of breaker.snapshotCounters())
    if (c.name === "encore_audio_breaker_transitions_total")
      assert.match(c.labels.reopen, /^(0|1|2|3|4plus)$/);
});

// Importer scan shared by the wired guards below. Hardened needle:
// case-insensitive, query/hash suffix, any module extension, and
// \u002d/\x2d-escaped hyphen all fail closed; dynamic import("...")
// and re-export are covered because the needle is specifier-shaped,
// not syntax-shaped. Prose mentions do not match; a quoted specifier
// in a comment/string does (accepted false positive — reword it).
// Fully computed specifiers (decodeURIComponent/atob/fromCharCode)
// remain a known grep-guard limit; the fragment tripwire below
// catches the concatenation/template forms. Test exemption is
// exactly *.test.mjs, anchored: a prod file whose name merely
// contains "test" stays in the prod bucket, and a future
// src/*.test.ts importer lands in prod and fails loudly until the
// exemption is widened deliberately. The walk follows symlinked
// directories (visited-realpath set against cycles), scans public/
// plus root index.html + vite.config.js (the other shipping
// surfaces), and also collects two offender lists for the third
// guard: prod files importing a *.test(.pending).mjs shim
// (transitive evasion through the exempt bucket; anchored to
// import/from/require so scripts that merely list test filenames
// do not trip it) and prod files carrying a computed-specifier
// fragment.
const BREAKER_NEEDLE =
  /audio(?:-|\\u002[dD]|\\x2[dD])breaker(?:(?:\.|\\u002[eE])(?:js|mjs|cjs|ts|mts|cts))?(?:[?#][^"'`]*)?["'`]/i;
const BREAKER_LIVE_NEEDLE =
  /audio(?:-|\\u002[dD]|\\x2[dD])breaker(?:-|\\u002[dD]|\\x2[dD])live(?:(?:\.|\\u002[eE])(?:js|mjs|cjs|ts|mts|cts))?(?:[?#][^"'`]*)?["'`]/i;
const PROD_TEST_IMPORT =
  /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["'`][^"'`]*\.test(?:\.pending)?\.mjs["'`]/;
const SPECIFIER_FRAGMENT =
  /audio-["'`]|audio-breaker-["'`]|["'`]breaker\.(?:js|mjs)["'`]|audio-\$\{/;

function scanImporters(specifier, selfPath) {
  const root = new URL("../", import.meta.url);
  const testFile = /\.test\.mjs$/;
  const scannedExt = /\.(?:[cm]?[jt]sx?|html|json)$/i;
  const prodImporters = [], testImporters = [];
  const prodTestImporters = [], fragmentOffenders = [];
  const visited = new Set();
  let scanned = 0;
  const visitFile = (child, name) => {
    scanned++;
    const text = readFileSync(new URL(child, root), "utf8");
    const isTest = testFile.test(name);
    if (!isTest) {
      if (PROD_TEST_IMPORT.test(text)) prodTestImporters.push(child);
      if (SPECIFIER_FRAGMENT.test(text)) fragmentOffenders.push(child);
    }
    if (child !== selfPath && specifier.test(text))
      (isTest ? testImporters : prodImporters).push(child);
  };
  const walk = (rel) => {
    const real = realpathSync(new URL(rel, root));
    if (visited.has(real)) return;
    visited.add(real);
    for (const entry of readdirSync(new URL(rel, root), { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const child = `${rel}${entry.name}`;
      // Dirents describe the link, not the target: resolve symlinks
      // with statSync (follows) so a symlinked directory cannot hide
      // an importer. A dangling link throws — fail loud.
      const isDir = entry.isDirectory() ||
        (entry.isSymbolicLink() && statSync(new URL(child, root)).isDirectory());
      if (isDir) walk(`${child}/`);
      else if (scannedExt.test(entry.name)) visitFile(child, entry.name);
    }
  };
  for (const dir of ["lib", "api", "functions", "src", "scripts", "public"])
    walk(`${dir}/`);
  for (const f of ["index.html", "vite.config.js"]) visitFile(f, f);
  return { prodImporters, testImporters, prodTestImporters,
           fragmentOffenders, scanned };
}

test("wired: only audio-breaker-live imports audio-breaker in prod", () => {
  // Exact-set assertion (not filter-allowed-then-empty): fails both
  // on an unexpected prod importer AND if the live module is deleted
  // or stops importing the machine — wiring gone must not stay green.
  // Legs (itunes/photos) import the live wrappers, never the machine;
  // future adapters import the singleton, and a slice needing the
  // machine directly amends this allowlist deliberately.
  const { prodImporters, testImporters } =
    scanImporters(BREAKER_NEEDLE, "lib/audio-breaker.js");
  // Anti-vacuity: both known test importers must be found, proving
  // the scan reaches this file and the wiring scaffold.
  for (const f of ["lib/audio-breaker.test.mjs", "lib/audio-breaker-wiring.test.mjs"])
    assert.ok(testImporters.includes(f),
      `guard scan broken: ${f} not among test importers (saw ${testImporters})`);
  assert.deepEqual([...prodImporters].sort(), ["lib/audio-breaker-live.js"],
    `prod importers of audio-breaker must be exactly ` +
    `["lib/audio-breaker-live.js"], saw [${prodImporters.join(", ")}] — ` +
    `unexpected importer(s) bypass the leg-only acquire/record rule, ` +
    `or the live module is missing/no longer imports the machine ` +
    `(a quoted specifier in a comment/string also trips this — reword it)`);
});

test("wired: only itunes/photos import audio-breaker-live in prod", () => {
  // The machine needle above deliberately does not match the -live
  // specifier, so without this sibling scan a route or src/ file
  // importing the singleton directly (bypassing leg-only
  // acquire/record) would leave the suite green for the wrong
  // reason. Routes read outcomes for status/cache, never
  // acquire/record; observability must not back-import (cycle);
  // youtube reaches the singleton only transitively via itunes.
  const { prodImporters, testImporters } =
    scanImporters(BREAKER_LIVE_NEEDLE, "lib/audio-breaker-live.js");
  // Anti-vacuity via the wiring scaffold (this file self-matches the
  // needle in its assertion strings, so it proves nothing).
  assert.ok(testImporters.includes("lib/audio-breaker-wiring.test.mjs"),
    `guard scan broken: wiring scaffold not among test importers (saw ${testImporters})`);
  assert.deepEqual([...prodImporters].sort(),
    ["lib/itunes.js", "lib/photos.js"],
    `prod importers of audio-breaker-live must be exactly ` +
    `["lib/itunes.js", "lib/photos.js"], saw [${prodImporters.join(", ")}] — ` +
    `unexpected importer(s) bypass the leg-only acquire/record rule, ` +
    `or a leg stopped importing the singleton (photos default ` +
    `breaker / flag-off reset would silently break) ` +
    `(a quoted specifier in a comment/string also trips this — reword it)`);
});

test("wired: no prod test-shim imports or computed breaker specifiers", () => {
  const { prodTestImporters, fragmentOffenders, scanned } =
    scanImporters(BREAKER_NEEDLE, "lib/audio-breaker.js");
  // Anti-vacuity floor: this file self-matches the needle, so the
  // testImporters checks alone cannot prove the walk ran; a
  // scanned-file count can (160 files at hardening time).
  assert.ok(scanned > 100,
    `guard scan broken: only ${scanned} files scanned (floor 100)`);
  assert.deepEqual(prodTestImporters, [],
    `prod file(s) import a *.test.mjs file [${prodTestImporters.join(", ")}] — ` +
    `a test shim is exempt from the importer scans, so importing one ` +
    `from prod is a transitive bypass of the exact-set guards`);
  assert.deepEqual(fragmentOffenders, [],
    `prod file(s) carry a computed audio-breaker specifier fragment ` +
    `[${fragmentOffenders.join(", ")}] — concatenation/template ` +
    `specifiers evade the needle; import the module by its full name ` +
    `through the allowed importer, or reword the fragment`);
});

test("validation + reset: unknown provider/outcome throws, reset zeroes", () => {
  const { breaker } = harness();
  assert.throws(() => breaker.acquire("spotify"), TypeError);
  assert.throws(() => breaker.record("itunes", null), TypeError);
  assert.throws(() => breaker.record("itunes", { kind: "weird" }), TypeError);
  assert.throws(() => createAudioBreaker({ now: 5 }), TypeError);
  breaker.record("itunes", hard429("itunes"));
  breaker.reset("itunes");
  assert.equal(breaker.snapshot("itunes").state, "closed");
  breaker.record("deezer", hard429("deezer"));
  breaker.reset();
  assert.equal(breaker.snapshot("deezer").state, "closed");
  assert.deepEqual(breaker.snapshotCounters(), []);
  // Whole-tree snapshot covers exactly the four providers.
  assert.deepEqual(Object.keys(breaker.snapshot()),
    ["itunes", "deezer", "soundcloud", "bandcamp"]);
});
