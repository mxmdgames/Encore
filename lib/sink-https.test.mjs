// HTTPS counter sink (zz-sink-wiring-spec.md §8, 10-case minimum):
// dark by default, synchronous ownership transfer, bounded queue,
// throttle, at-most-once + single byte-identical 429/5xx retry, 4xx
// circuit, payload re-validation, exact field set, fail-open.
// Fake fetchImpl + injected now; no network, no real token/dataset
// (fixture strings only — the repo carries env names, never values).
// node --test lib/sink-https.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  COUNTER_LABELS, incrementCounter, snapshotCounters,
  resetCountersForTest,
} from "./observability.js";
import {
  FLUSH_INTERVAL_MS, DRAIN_BUDGET_MS, remainingDrainBudgetMs,
  sinkEnabled, toEvents, drainQueue,
  maybeFlushCounters, resetSinkForTest, queuedBatchesForTest,
  enqueueSnapshotForTest,
} from "./sink-https.js";
import { adapt } from "./vercel-adapter.js";

beforeEach(() => { resetCountersForTest(); resetSinkForTest(); });

const ENV = {
  AXIOM_INGEST_TOKEN: "fixture-token",
  AXIOM_DATASET: "fixture-dataset",
  VERCEL_ENV: "production",
};
const T = FLUSH_INTERVAL_MS * 10; // past isolate-start floor (reset -> 0)
const MIN = 60 * 1000;
const tick = () => new Promise((r) => setImmediate(r));

const incLane = () => incrementCounter("encore_source_lane_outcomes_total",
  { lane: "dice", outcome: "ok", reason: "none", surface: "hosting" });
const droppedValue = (reason) => snapshotCounters().find((c) =>
  c.name === "encore_counter_sink_dropped_total" &&
  c.labels.reason === reason)?.value ?? 0;

// Recording fetch stub: statuses consumed in order (last repeats);
// an entry may be an Error (reject) or a function (custom behaviour).
function stubFetch(plan) {
  const calls = [];
  let i = 0;
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    const step = plan[Math.min(i++, plan.length - 1)];
    if (typeof step === "function") return step(url, opts);
    if (step instanceof Error) throw step;
    return { status: step };
  };
  return { calls, fetchImpl };
}
const bodyEvents = (call) => JSON.parse(call.opts.body);

test("registry: sink-dropped counter has exact reason enum + surface", () => {
  assert.deepEqual(
    COUNTER_LABELS.encore_counter_sink_dropped_total.reason,
    ["http_4xx", "http_5xx", "timeout", "buffer_full", "disabled"]);
  assert.deepEqual(
    COUNTER_LABELS.encore_counter_sink_dropped_total.surface,
    ["live", "hosting"]);
  assert.ok(COUNTER_LABELS.encore_counter_unknown_label_total.counter
    .includes("encore_counter_sink_dropped_total"));
});

// §8.1 ----------------------------------------------------------------
test("1 disabled matrix: null, zero fetch, counters retained", async () => {
  const variants = [
    {}, // default repo state: sends nothing
    { AXIOM_DATASET: "fixture-dataset", VERCEL_ENV: "production" },
    { AXIOM_INGEST_TOKEN: "fixture-token", VERCEL_ENV: "production" },
    { ...ENV, ENCORE_SINK: "off" },
    { ...ENV, VERCEL_ENV: "preview" },
    { ...ENV, VERCEL_ENV: "development" },
    { ...ENV, AXIOM_INGEST_TOKEN: "" },
    { AXIOM_INGEST_TOKEN: "fixture-token", AXIOM_DATASET: "fixture-dataset" },
  ];
  for (const env of variants) {
    resetCountersForTest(); resetSinkForTest();
    incLane();
    const { calls, fetchImpl } = stubFetch([200]);
    assert.equal(sinkEnabled(env), false, JSON.stringify(Object.keys(env)));
    assert.equal(maybeFlushCounters(env, { now: T, fetchImpl }), null);
    assert.equal(calls.length, 0);
    assert.equal(snapshotCounters().length, 1); // retained in-isolate
    assert.equal(queuedBatchesForTest(), 0);
  }
  assert.equal(sinkEnabled(ENV), true);
  assert.equal(sinkEnabled({
    AXIOM_INGEST_TOKEN: "fixture-token", AXIOM_DATASET: "fixture-dataset",
    ENCORE_SINK_ENV: "production",
  }), true);
  assert.equal(sinkEnabled(null), false);
});

// §8.2 ----------------------------------------------------------------
test("2 throttle + first-flush floor; second window carries only its deltas", async () => {
  incLane();
  const { calls, fetchImpl } = stubFetch([200]);
  // First-flush floor: isolateStartedAt is 0 after reset.
  assert.equal(maybeFlushCounters(ENV, { now: FLUSH_INTERVAL_MS - 1, fetchImpl }), null);
  assert.equal(calls.length, 0);
  await maybeFlushCounters(ENV, { now: T, fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(bodyEvents(calls[0])[0].delta, 1);
  incLane();
  assert.equal(maybeFlushCounters(ENV, { now: T + 4 * MIN, fetchImpl }), null);
  assert.equal(calls.length, 1); // no POST inside the interval
  await maybeFlushCounters(ENV, { now: T + 5 * MIN, fetchImpl });
  assert.equal(calls.length, 2);
  assert.equal(bodyEvents(calls[1])[0].delta, 1); // per-window, not cumulative
});

// §8.3 ----------------------------------------------------------------
test("3 payload shape: exact field set, one flush_id, privacy scan", async () => {
  incLane();
  incrementCounter("encore_api_error_total",
    { error_class: "type", surface: "hosting" });
  const { calls, fetchImpl } = stubFetch([200]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url,
    /^https:\/\/api\.axiom\.co\/v1\/datasets\/fixture-dataset\/ingest$/);
  assert.equal(calls[0].opts.method, "POST");
  assert.equal(calls[0].opts.headers.Authorization, "Bearer fixture-token");
  assert.ok(!calls[0].opts.body.includes("fixture-token")); // token never in body
  const events = bodyEvents(calls[0]);
  assert.equal(events.length, 2);
  assert.ok(events[0].flush_id);
  assert.equal(events[0].flush_id, events[1].flush_id); // one per batch
  const lane = events.find((e) => e.counter === "encore_source_lane_outcomes_total");
  assert.deepEqual(Object.keys(lane).sort(),
    ["counter", "delta", "flush_id", "host", "lane", "outcome",
     "reason", "schema", "surface"].sort());
  assert.equal(lane.schema, 1);
  assert.equal(lane.host, "vercel");
  assert.equal(lane.delta, 1);
  const err = events.find((e) => e.counter === "encore_api_error_total");
  assert.deepEqual(Object.keys(err).sort(),
    ["counter", "delta", "error_class", "flush_id", "host",
     "schema", "surface"].sort());
  // Captured-batch privacy scan (spec §8): no banned keys/shapes.
  assert.ok(!/"(ip|url|lat|lng|artist|city|query|user|session|ua|referrer)"/.test(calls[0].opts.body));
  assert.ok(!/https?:\/\/|@[a-z]+\.|-?[0-9]{2}\.[0-9]{4,}/.test(calls[0].opts.body));
});

test("3b ownership is synchronous; in-flight increments ride next batch only", async () => {
  incLane();
  let release;
  const calls = [];
  const fetchImpl = (url, opts) => {
    calls.push({ url, opts });
    incLane(); // lands during the in-flight POST
    return new Promise((r) => { release = () => r({ status: 200 }); });
  };
  const pending = maybeFlushCounters(ENV, { now: T, fetchImpl });
  assert.ok(pending instanceof Promise);
  // Store already cleared synchronously; queue owns the batch.
  assert.equal(queuedBatchesForTest(), 1);
  assert.equal(snapshotCounters().length, 1); // only the in-flight increment
  assert.equal(snapshotCounters()[0].value, 1);
  release();
  await pending;
  assert.equal(bodyEvents(calls[0])[0].delta, 1);
  const next = stubFetch([200]);
  await maybeFlushCounters(ENV, { now: T + 5 * MIN, fetchImpl: next.fetchImpl });
  assert.equal(bodyEvents(next.calls[0])[0].delta, 1); // not 2: no double-count
  assert.notEqual(bodyEvents(next.calls[0])[0].flush_id,
    bodyEvents(calls[0])[0].flush_id);
});

// §8.4 ----------------------------------------------------------------
test("4 re-validation: unknown/extra/missing/non-positive dropped + counted", async () => {
  const valid = { name: "encore_api_error_total",
    labels: { error_class: "type", surface: "hosting" }, value: 3 };
  const snapshot = [
    valid,
    { name: "encore_made_up_total", labels: {}, value: 1 }, // unknown counter
    { name: "encore_api_error_total",
      labels: { error_class: "evil", surface: "hosting" }, value: 1 }, // bad value
    { name: "encore_api_error_total",
      labels: { error_class: "type", surface: "hosting", artist: "x" },
      value: 1 }, // extra label key
    { name: "encore_api_error_total",
      labels: { error_class: "type" }, value: 1 }, // missing label
    { name: "encore_api_error_total",
      labels: { error_class: "type", surface: "hosting" }, value: 0 },
    { name: "encore_api_error_total",
      labels: { error_class: "type", surface: "hosting" }, value: -2 },
    { name: "encore_api_error_total",
      labels: { error_class: "type", surface: "hosting" }, value: 1.5 },
  ];
  const { events, dropped } = toEvents(snapshot,
    { flushId: "fixture-flush", host: "cloudflare" });
  assert.equal(events.length, 1);
  assert.equal(dropped, 7);
  assert.deepEqual(events[0], {
    schema: 1, flush_id: "fixture-flush", host: "cloudflare",
    counter: "encore_api_error_total", error_class: "type",
    surface: "hosting", delta: 3,
  });
  // Enqueue path counts validation drops (after the flush clear).
  enqueueSnapshotForTest(snapshot, "vercel");
  assert.equal(queuedBatchesForTest(), 1);
  await tick();
  assert.equal(droppedValue("disabled"), 7);
});

// §8.5 ----------------------------------------------------------------
test("5 retry: 429/5xx once, byte-identical body; exhaustion counted + carried", async () => {
  incLane();
  const ok = stubFetch([500, 200]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl: ok.fetchImpl });
  assert.equal(ok.calls.length, 2);
  assert.equal(ok.calls[0].opts.body, ok.calls[1].opts.body); // byte-identical
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(droppedValue("http_5xx"), 0);

  resetCountersForTest(); resetSinkForTest();
  incLane();
  const limited = stubFetch([429, 200]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl: limited.fetchImpl });
  assert.equal(limited.calls.length, 2);
  assert.equal(limited.calls[0].opts.body, limited.calls[1].opts.body);

  resetCountersForTest(); resetSinkForTest();
  incLane();
  const dead = stubFetch([500, 500]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl: dead.fetchImpl });
  assert.equal(dead.calls.length, 2); // exactly one retry
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(droppedValue("http_5xx"), 1); // 1 event dropped
  // Next flush carries the dropped series.
  const next = stubFetch([200]);
  await maybeFlushCounters(ENV, { now: T + 5 * MIN, fetchImpl: next.fetchImpl });
  const carried = bodyEvents(next.calls[0]);
  assert.equal(carried.length, 1);
  assert.equal(carried[0].counter, "encore_counter_sink_dropped_total");
  assert.equal(carried[0].reason, "http_5xx");
  assert.equal(carried[0].delta, 1);
});

// §8.6 ----------------------------------------------------------------
test("6 at-most-once: ambiguous failure drops, timeout counted, no retry", async () => {
  incLane();
  const { calls, fetchImpl } = stubFetch([new Error("network down")]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(droppedValue("timeout"), 1);
});

// §8.7 ----------------------------------------------------------------
test("7 4xx circuit: dropped + counted, silent until recycle", async () => {
  incLane();
  const bad = stubFetch([401]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl: bad.fetchImpl });
  assert.equal(bad.calls.length, 1);
  assert.equal(droppedValue("http_4xx"), 1);
  incLane();
  const later = stubFetch([200]);
  assert.equal(
    maybeFlushCounters(ENV, { now: T + 10 * MIN, fetchImpl: later.fetchImpl }),
    null);
  assert.equal(later.calls.length, 0);
  resetSinkForTest(); // isolate recycle
  await maybeFlushCounters(ENV, { now: T + 15 * MIN, fetchImpl: later.fetchImpl });
  assert.equal(later.calls.length, 1);
});

// §8.8 ----------------------------------------------------------------
test("8 buffer cap: 13 enqueues drop oldest, buffer_full counted, queue 12", async () => {
  for (let i = 1; i <= 13; i++) {
    enqueueSnapshotForTest([{
      name: "encore_api_error_total",
      labels: { error_class: "type", surface: "hosting" }, value: i,
    }], "vercel");
  }
  assert.equal(queuedBatchesForTest(), 12);
  await tick();
  assert.equal(droppedValue("buffer_full"), 1); // oldest batch's 1 event
  const { calls, fetchImpl } = stubFetch([200]);
  await drainQueue(ENV, fetchImpl);
  assert.equal(calls.length, 12);
  assert.equal(bodyEvents(calls[0])[0].delta, 2); // delta=1 batch dropped
  assert.equal(bodyEvents(calls[11])[0].delta, 13);
  assert.equal(queuedBatchesForTest(), 0);
});

// §8.9 ----------------------------------------------------------------
test("9 fail-open: sync-throw fetch, hostile env; adapter response unchanged dark", async () => {
  incLane();
  const syncThrow = () => { throw new Error("sync boom"); };
  const pending = maybeFlushCounters(ENV, { now: T, fetchImpl: syncThrow });
  assert.ok(pending instanceof Promise);
  await pending; // resolves, never throws
  assert.equal(droppedValue("timeout"), 1);

  const hostile = {};
  Object.defineProperty(hostile, "AXIOM_INGEST_TOKEN",
    { get() { throw new Error("boom"); } });
  assert.equal(maybeFlushCounters(hostile, { now: T + 5 * MIN }), null);
  assert.equal(maybeFlushCounters(null, { now: T + 5 * MIN }), null);
  assert.equal(sinkEnabled(hostile), false);

  // Dark: the adapter does not wire the sink, so sink env state
  // cannot change a handler response.
  for (const env of [{ ENCORE_SINK: "off" }, { ...ENV }]) {
    const handler = adapt(
      { onRequestGet: async () => Response.json({ ok: true }) }, { env });
    let resBody = null;
    const resObj = {
      statusCode: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(b) { resBody = b ? b.toString() : ""; },
    };
    await handler(
      { method: "GET", url: "/api/x", headers: { host: "h.example" } }, resObj);
    assert.equal(resObj.statusCode, 200);
    assert.deepEqual(JSON.parse(resBody), { ok: true });
  }
});

// §8.10 ---------------------------------------------------------------
test("10 no double-wire: repeated flushes enqueue each snapshot once", async () => {
  const { calls, fetchImpl } = stubFetch([200]);
  for (let w = 0; w < 3; w++) {
    incLane();
    await maybeFlushCounters(ENV,
      { now: T + w * 5 * MIN, fetchImpl });
  }
  assert.equal(calls.length, 3);
  for (const call of calls) {
    const events = bodyEvents(call);
    assert.equal(events.length, 1);
    assert.equal(events[0].delta, 1);
  }
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(snapshotCounters().length, 0);
});

test("kill switch after wiring unwires; queued batch drains on empty store", async () => {
  incLane();
  const { calls, fetchImpl } = stubFetch([200]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl });
  assert.equal(calls.length, 1);
  incLane();
  assert.equal(maybeFlushCounters({ ...ENV, ENCORE_SINK: "off" },
    { now: T + 5 * MIN, fetchImpl }), null);
  assert.equal(snapshotCounters().length, 1); // retained, not enqueued
  // A batch queued with an empty store still drains next window.
  resetCountersForTest(); resetSinkForTest();
  enqueueSnapshotForTest([{
    name: "encore_api_error_total",
    labels: { error_class: "type", surface: "hosting" }, value: 2,
  }], "vercel");
  const drain = stubFetch([200]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl: drain.fetchImpl });
  assert.equal(drain.calls.length, 1);
  assert.equal(bodyEvents(drain.calls[0])[0].delta, 2);
});

// Drain-budget guard (zz-sink-drain-guard.md): a full queue against a
// slow ingest must not outrun the host function timeout and die
// uncounted. Fake clock advanced by the fetch stub; no real waiting.
const enqueueBatch = (value) => enqueueSnapshotForTest([{
  name: "encore_api_error_total",
  labels: { error_class: "type", surface: "hosting" }, value,
}], "vercel");

test("11 drain budget: slow ingest drops remainder, counted timeout, carried", async () => {
  assert.equal(DRAIN_BUDGET_MS, 10 * 1000);
  enqueueBatch(1); enqueueBatch(2); enqueueBatch(3);
  let fakeNow = 0;
  const calls = [];
  const slowFetch = async (url, opts) => {
    calls.push({ url, opts });
    fakeNow += 5000; // each POST burns its full 5 s timeout window
    return { status: 200 };
  };
  await drainQueue(ENV, slowFetch, { now: () => fakeNow });
  // Batches start at t=0 and t=5 s; at t=10 s the budget is spent, so
  // the third batch never starts: dropped + counted, queue empty.
  assert.equal(calls.length, 2);
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(droppedValue("timeout"), 1); // third batch's 1 event
  // The counted drop rides the next successful flush (enum-only).
  const next = stubFetch([200]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl: next.fetchImpl });
  const carried = bodyEvents(next.calls[0]);
  assert.equal(carried.length, 1);
  assert.equal(carried[0].counter, "encore_counter_sink_dropped_total");
  assert.equal(carried[0].reason, "timeout");
  assert.equal(carried[0].delta, 1);
});

test("12 drain budget: blocked retry counted http_5xx, rest timeout", async () => {
  enqueueBatch(1); enqueueBatch(2); enqueueBatch(3);
  let fakeNow = 0;
  const plan = [
    { advance: 6000, status: 200 }, // batch 1 delivered, t=6 s
    { advance: 5000, status: 500 }, // batch 2 attempt ends t=11 s
  ];
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    const step = plan[calls.length - 1];
    fakeNow += step.advance;
    return { status: step.status };
  };
  await drainQueue(ENV, fetchImpl, { now: () => fakeNow });
  // Retry would start past the 10 s budget: never attempted. Head
  // batch counted http_5xx (its retry was blocked), remainder timeout.
  assert.equal(calls.length, 2);
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(droppedValue("http_5xx"), 1);
  assert.equal(droppedValue("timeout"), 1);
});

test("13 drain budget: fast ingest still drains a full queue", async () => {
  for (let i = 1; i <= 12; i++) enqueueBatch(i);
  let fakeNow = 0;
  const calls = [];
  const fastFetch = async (url, opts) => {
    calls.push({ url, opts });
    fakeNow += 100; // 12 x 100 ms = 1.2 s, well inside budget
    return { status: 200 };
  };
  await drainQueue(ENV, fastFetch, { now: () => fakeNow });
  assert.equal(calls.length, 12);
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(droppedValue("timeout"), 0);
});

// Handler-start remaining budget (zz-sink-handler-budget-0103.md):
// hunks A-C landed dark; adapter capture/wiring (hunk D, test 21)
// still awaits human approval, so these exercise only the pure
// helper + sink clamp through fake clock/fetch. No real waiting.
test("14 partial budget: 5 s budget sends 1, remainder timeout x2", async () => {
  enqueueBatch(1); enqueueBatch(2); enqueueBatch(3);
  let fakeNow = 0;
  const calls = [];
  const slowFetch = async (url, opts) => {
    calls.push({ url, opts });
    fakeNow += 5000;
    return { status: 200 };
  };
  await drainQueue(ENV, slowFetch,
    { now: () => fakeNow, budgetMs: 5000 });
  assert.equal(calls.length, 1);
  assert.equal(bodyEvents(calls[0])[0].delta, 1);
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(droppedValue("timeout"), 2);
});

test("15 clamp: oversized budget cannot widen the landed guard", async () => {
  enqueueBatch(1); enqueueBatch(2); enqueueBatch(3);
  let fakeNow = 0;
  const calls = [];
  const slowFetch = async (url, opts) => {
    calls.push({ url, opts });
    fakeNow += 5000;
    return { status: 200 };
  };
  await drainQueue(ENV, slowFetch,
    { now: () => fakeNow, budgetMs: 999_999 });
  // Exactly test 11: starts at t=0 and t=5 s, third blocked at 10 s.
  assert.equal(calls.length, 2);
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(droppedValue("timeout"), 1);
});

test("16 zero/invalid direct drain: no fetch, batch dropped timeout", async () => {
  for (const budgetMs of [0, -1, NaN, Infinity]) {
    resetCountersForTest(); resetSinkForTest();
    enqueueBatch(1);
    const { calls, fetchImpl } = stubFetch([200]);
    await drainQueue(ENV, fetchImpl, { budgetMs });
    assert.equal(calls.length, 0, String(budgetMs));
    assert.equal(queuedBatchesForTest(), 0, String(budgetMs));
    assert.equal(droppedValue("timeout"), 1, String(budgetMs));
  }
});

test("17 zero-budget skip defers: throttle untouched, sent once next", async () => {
  incLane();
  const skipped = stubFetch([200]);
  assert.equal(maybeFlushCounters(ENV,
    { now: T, fetchImpl: skipped.fetchImpl, drainBudgetMs: 0 }), null);
  assert.equal(skipped.calls.length, 0);
  assert.equal(queuedBatchesForTest(), 0); // nothing enqueued/dropped
  assert.equal(snapshotCounters().length, 1); // snapshot retained
  assert.equal(snapshotCounters()[0].value, 1);
  assert.equal(droppedValue("timeout"), 0);
  // Same `now`, full budget: flushes immediately, proving
  // lastAttemptAt was not consumed; retained delta sent exactly once.
  const next = stubFetch([200]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl: next.fetchImpl });
  assert.equal(next.calls.length, 1);
  assert.equal(bodyEvents(next.calls[0])[0].delta, 1);
  assert.equal(snapshotCounters().length, 0);
  assert.equal(queuedBatchesForTest(), 0);
});

test("18 tiny positive budget attempts; 5xx retry blocked http_5xx", async () => {
  // Drain clock is Date.now via maybeFlushCounters; pin it for BOTH
  // halves. Unpinned, the 1 ms budget can be spent before the first
  // attempt starts (millisecond-boundary tick / preemption under
  // parallel load), and the guard then correctly drops the batch
  // counted timeout with zero fetch calls — a test-only flake, not
  // a product bug (zz-sink18-flake-0115.md).
  incLane();
  const fast = stubFetch([200]);
  const realDateNow = Date.now;
  Date.now = () => 0;
  try {
    await maybeFlushCounters(ENV,
      { now: T, fetchImpl: fast.fetchImpl, drainBudgetMs: 1 });
  } finally {
    Date.now = realDateNow;
  }
  assert.equal(fast.calls.length, 1);
  assert.equal(bodyEvents(fast.calls[0])[0].delta, 1);
  assert.equal(queuedBatchesForTest(), 0);

  resetCountersForTest(); resetSinkForTest();
  incLane();
  // Same pin, now advancing: the 1 ms budget is deterministically
  // spent by the first attempt, so the retry never starts.
  let fakeNow = 0;
  const calls = [];
  const failingFetch = async (url, opts) => {
    calls.push({ url, opts });
    fakeNow += 5;
    return { status: 500 };
  };
  Date.now = () => fakeNow;
  try {
    await maybeFlushCounters(ENV,
      { now: T, fetchImpl: failingFetch, drainBudgetMs: 1 });
  } finally {
    Date.now = realDateNow;
  }
  assert.equal(calls.length, 1); // retry never starts past budget
  assert.equal(queuedBatchesForTest(), 0);
  assert.equal(droppedValue("http_5xx"), 1);
  assert.equal(droppedValue("timeout"), 0);
});

test("19 kill switch beats budget: off + 0 budget, retained, sent once", async () => {
  incLane();
  const off = stubFetch([200]);
  assert.equal(maybeFlushCounters({ ...ENV, ENCORE_SINK: "off" },
    { now: T, fetchImpl: off.fetchImpl, drainBudgetMs: 0 }), null);
  assert.equal(off.calls.length, 0);
  assert.equal(snapshotCounters().length, 1); // retained, not dropped
  assert.equal(queuedBatchesForTest(), 0);
  const next = stubFetch([200]);
  await maybeFlushCounters(ENV, { now: T, fetchImpl: next.fetchImpl });
  assert.equal(next.calls.length, 1);
  assert.equal(bodyEvents(next.calls[0])[0].delta, 1);
  assert.equal(snapshotCounters().length, 0);
});

test("20 remainingDrainBudgetMs table: cap, slice, zero, skew, NaN", () => {
  const start = 1000;
  const deadline = 20_000; // Vercel attempt-start deadline (hunk D)
  const at = (elapsed) => remainingDrainBudgetMs(start, deadline, start + elapsed);
  assert.equal(at(0), 10_000);
  assert.equal(at(9_999), 10_000);
  assert.equal(at(10_000), 10_000);
  assert.equal(at(15_000), 5_000);
  assert.equal(at(19_999), 1);
  assert.equal(at(20_000), 0);
  assert.equal(at(25_000), 0);
  // Future start (clock skew): capped at the landed guard, no more.
  assert.equal(remainingDrainBudgetMs(start + 5000, deadline, start), 10_000);
  // Non-finite anywhere fails safe to 0 (skip/drop, never send).
  assert.equal(remainingDrainBudgetMs(NaN, deadline, start), 0);
  assert.equal(remainingDrainBudgetMs(start, NaN, start), 0);
  assert.equal(remainingDrainBudgetMs(start, deadline, NaN), 0);
  assert.equal(remainingDrainBudgetMs(start, Infinity, start), 0);
  assert.equal(remainingDrainBudgetMs(-Infinity, deadline, start), 0);
});
