// HTTPS counter sink (zz-observability-sink.md §6.2, wiring spec
// zz-sink-wiring-spec.md §3): Axiom ingest of enum-counter deltas.
//
// DARK: nothing imports this module into a host adapter yet, and it
// sends nothing unless ALL of these hold: AXIOM_INGEST_TOKEN and
// AXIOM_DATASET are present (names only in this repo — values live
// solely in the production host env), the deployment is production
// (VERCEL_ENV=production, or ENCORE_SINK_ENV=production on a host
// without VERCEL_ENV), and ENCORE_SINK is not "off". Preview/local
// never get the token, so absence is the normal off state there.
//
// Ownership: flushCounters() is synchronous and clears the counter
// store as soon as sink() returns, so enqueue() copies the snapshot
// into this module's bounded queue synchronously; the POST happens
// later (the future adapter wiring hands the drain promise to
// waitUntil). Do not make flushCounters async. Increments landing
// during an in-flight POST accumulate in the fresh store and ride
// the next flush — no double-count, no gap, by construction.
//
// Fail-open everywhere: nothing here throws into the request path,
// and a dead sink degrades observability, never the product. No
// logging calls (check-observability gate) and no value derived from a
// visitor/request ever enters an event: payloads are re-validated
// against COUNTER_LABELS before enqueue.
import {
  COUNTER_LABELS, flushCounters, incrementCounter, setCounterSink,
  snapshotCounters,
} from "./observability.js";

export const FLUSH_INTERVAL_MS = 5 * 60 * 1000; // per isolate, §6.2
const MAX_QUEUED_BATCHES = 12; // ~1 h of batches; drop-oldest beyond
const POST_TIMEOUT_MS = 5000;
// Drain time budget per flush: without it a full 12-batch queue
// against a slow ingest could run 12 x 2 attempts x 5 s = 120 s and
// be truncated uncounted by the host function timeout (30 s
// maxDuration on Vercel, shared with the handler). No new batch or
// retry starts once the budget is spent, so a drain is bounded by
// budget + one in-flight attempt (~15 s); the remainder is dropped
// and counted (timeout, or http_5xx for a head batch whose retry
// the budget blocked) instead of dying with the isolate. A fast
// ingest still drains the whole queue inside the budget. The budget
// is handler-aware at wiring: the adapter passes the remaining slice
// so attempt-starts end by handler-start + 20 s on Vercel.
export const DRAIN_BUDGET_MS = 10 * 1000;

// A handed-in budget can only shrink the landed guard, never widen
// it; non-finite input fails safe to 0 (skip/drop, never send).
const clampDrainBudgetMs = (v) =>
  Number.isFinite(v) ? Math.min(DRAIN_BUDGET_MS, Math.max(0, v)) : 0;

// Remaining drain budget given monotonic handler start/now readings
// and the host's attempt-start deadline (ms after handler start).
// Pure; the adapter owns the host numbers, this module owns the cap.
export function remainingDrainBudgetMs(
  handlerStartedAtMs, attemptStartDeadlineMs, nowMs = performance.now(),
) {
  if (!Number.isFinite(handlerStartedAtMs) ||
      !Number.isFinite(attemptStartDeadlineMs) ||
      !Number.isFinite(nowMs)) return 0;
  return clampDrainBudgetMs(
    attemptStartDeadlineMs - (nowMs - handlerStartedAtMs));
}
const HOSTS = ["vercel", "cloudflare"];
const DROP_REASONS = ["http_4xx", "http_5xx", "timeout", "buffer_full", "disabled"];

let queue = []; // [{ flushId, events, body }] — body serialized once at enqueue
let lastAttemptAt = 0;
let isolateStartedAt = Date.now();
let inFlight = false;
let draining = false;
let currentHost = undefined;
let disabledUntilRecycle = false; // set on http_4xx (bad token won't heal)

// Enabled iff: kill switch not off, token+dataset present, and this
// is production. The VERCEL_ENV check is belt-and-braces if a token
// is ever pasted into the wrong scope. Never throws (hostile env).
export function sinkEnabled(env = {}) {
  try {
    if (!env || typeof env !== "object") return false;
    if (env.ENCORE_SINK === "off") return false;
    if (typeof env.AXIOM_INGEST_TOKEN !== "string" || !env.AXIOM_INGEST_TOKEN)
      return false;
    if (typeof env.AXIOM_DATASET !== "string" || !env.AXIOM_DATASET)
      return false;
    return env.VERCEL_ENV === "production" ||
      env.ENCORE_SINK_ENV === "production";
  } catch {
    return false;
  }
}

function countDropped(reason, n) {
  // Registry counter, reported in the next successful flush. Unit =
  // events dropped. Loop is bounded (<= ~100 series/flush).
  if (!Number.isInteger(n) || n <= 0) return;
  const r = DROP_REASONS.includes(reason) ? reason : "disabled";
  for (let i = 0; i < n; i++)
    incrementCounter("encore_counter_sink_dropped_total",
      { reason: r, surface: "hosting" });
}

// Enqueue-time drops (validation, buffer_full) must be counted AFTER
// flushCounters() clears the store: enqueue runs inside sink(), and
// the clear happens on sink() return, so a synchronous increment
// here would be wiped by that clear. A microtask runs once the
// synchronous flush stack unwinds — after the clear, before any
// drain POST can complete — so the dropped series rides the next
// flush. Drain-time drops happen after the clear already and count
// synchronously via countDropped.
function countDroppedAfterFlush(reason, n) {
  if (!Number.isInteger(n) || n <= 0) return;
  queueMicrotask(() => countDropped(reason, n));
}

// Snapshot -> events, re-validated against the registry (defense in
// depth: a future registry/call-site bug cannot widen the payload).
// Unknown counter, unknown/extra/missing label, or non-positive or
// non-integer delta: drop + count, never repair into a guess, never
// send. Event field set is exactly
// { schema, flush_id, host, counter, ...enumLabels, delta } — one
// flat event per non-zero series, deltas since last flush, no
// timestamp of ours (ingest time = flush window), flush_id random
// per batch and never derived from visitor/request.
export function toEvents(snapshot, { flushId, host } = {}) {
  const events = [];
  let dropped = 0;
  if (!Array.isArray(snapshot)) return { events, dropped };
  const fid = typeof flushId === "string" && flushId
    ? flushId : crypto.randomUUID();
  const h = HOSTS.includes(host) ? host : "vercel";
  for (const cell of snapshot) {
    const spec = COUNTER_LABELS[cell?.name];
    const delta = cell?.value;
    const labels = cell?.labels;
    if (!spec || !Number.isInteger(delta) || delta <= 0 ||
        !labels || typeof labels !== "object" ||
        Object.keys(labels).some((k) => !(k in spec))) {
      dropped++;
      continue;
    }
    const event = { schema: 1, flush_id: fid, host: h, counter: cell.name };
    let ok = true;
    for (const [key, allowed] of Object.entries(spec)) {
      const v = labels[key];
      if (v !== "other" && !allowed.includes(v)) { ok = false; break; }
      event[key] = v;
    }
    if (!ok) { dropped++; continue; }
    event.delta = delta;
    events.push(event);
  }
  return { events, dropped };
}

// Synchronous ownership transfer (see header). Serializes the body
// once here so a retry is byte-identical, same flush_id included.
function enqueue(snapshot, host) {
  if (!Array.isArray(snapshot) || !snapshot.length) return;
  const { events, dropped } = toEvents(snapshot, {
    flushId: crypto.randomUUID(), host,
  });
  if (dropped) countDroppedAfterFlush("disabled", dropped); // validation drop
  if (!events.length) return;
  queue.push({
    flushId: events[0].flush_id,
    events,
    body: JSON.stringify(events),
  });
  while (queue.length > MAX_QUEUED_BATCHES) {
    countDroppedAfterFlush("buffer_full", queue.shift().events.length);
  }
}

async function postBatch(batch, env, fetchImpl) {
  // Endpoint/auth shape per Axiom ingest docs — recheck at wiring
  // (wiring spec §7.4). Token rides only in this header; never
  // logged, never in the body.
  const url = "https://api.axiom.co/v1/datasets/" +
    encodeURIComponent(env.AXIOM_DATASET) + "/ingest";
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + env.AXIOM_INGEST_TOKEN,
      "Content-Type": "application/json",
    },
    body: batch.body,
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  });
  return Number.isInteger(res?.status) ? res.status : null;
}

// One POST attempt; null = ambiguous failure (timeout/network/sync
// throw/malformed response). Never throws.
async function attempt(batch, env, fetchImpl) {
  try {
    return await postBatch(batch, env, fetchImpl);
  } catch {
    return null;
  }
}

// Drain oldest-first. At-most-once (§6.2): ambiguous failure drops
// the batch — double-counting corrupts rates worse than a lost
// 5-min window. Explicit 429/5xx retries ONCE with the byte-identical
// body (same flush_id; queries dedupe on flush_id). 4xx drops and
// disables until isolate recycle (bad token/dataset won't self-heal;
// retrying every 5 min only spams). Every drop is counted, including
// batches the DRAIN_BUDGET_MS guard drops rather than starting.
export async function drainQueue(env, fetchImpl = fetch,
  { now = Date.now, budgetMs = DRAIN_BUDGET_MS } = {}) {
  if (draining) return;
  draining = true;
  // Clock is injectable for tests; a hostile/broken clock falls back
  // to Date.now so the budget check itself can never throw or wedge.
  const clock = () => {
    try {
      const t = now();
      return Number.isFinite(t) ? t : Date.now();
    } catch {
      return Date.now();
    }
  };
  const startedAt = clock();
  const budget = clampDrainBudgetMs(budgetMs);
  const overBudget = () => clock() - startedAt >= budget;
  // Budget spent: drop everything still queued, counted per batch.
  // headReason overrides the first batch's reason (its 429/5xx retry
  // was blocked, so http_5xx is the truer cause for that batch).
  const dropQueued = (headReason) => {
    let first = true;
    while (queue.length) {
      const b = queue.shift();
      countDropped(first && headReason ? headReason : "timeout",
        b.events.length);
      first = false;
    }
  };
  try {
    while (queue.length) {
      if (overBudget()) { dropQueued(); return; }
      const batch = queue[0];
      let status = await attempt(batch, env, fetchImpl);
      if (status === null) {
        queue.shift();
        countDropped("timeout", batch.events.length);
        continue;
      }
      if (status >= 200 && status < 300) { queue.shift(); continue; }
      if (status === 429 || status >= 500) {
        if (overBudget()) { dropQueued("http_5xx"); return; }
        status = await attempt(batch, env, fetchImpl); // same body/flush_id
        if (status === null) {
          queue.shift();
          countDropped("timeout", batch.events.length);
          continue;
        }
        if (status >= 200 && status < 300) { queue.shift(); continue; }
        queue.shift();
        if (status === 429 || status >= 500) {
          countDropped("http_5xx", batch.events.length);
          continue;
        }
        countDropped("http_4xx", batch.events.length);
        disabledUntilRecycle = true;
        return;
      }
      queue.shift();
      countDropped("http_4xx", batch.events.length);
      disabledUntilRecycle = true;
      return;
    }
  } finally {
    draining = false;
  }
}

// Request-path hook (future adapter wiring): cheap, sync, never
// throws. Returns a promise for waitUntil when a flush is due, else
// null. First flush waits one interval from isolate start (batching
// floor); counters in a shorter-lived isolate are lost on recycle —
// accepted, bounded by the interval, and the reason dashboards use
// >= 1 h windows. When disabled, any previously wired sink is
// unwired so ENCORE_SINK=off truly stops enqueueing too.
export function maybeFlushCounters(env = {},
  { now = Date.now(), fetchImpl = fetch,
    drainBudgetMs = DRAIN_BUDGET_MS } = {}) {
  try {
    if (!sinkEnabled(env)) {
      setCounterSink(null);
      return null;
    }
    if (inFlight || disabledUntilRecycle) return null;
    // Handler already spent the attempt-start deadline: skip, don't
    // drop. Counters stay aggregated and the throttle is untouched,
    // so the next in-budget handler flushes them exactly once.
    const budgetMs = clampDrainBudgetMs(drainBudgetMs);
    if (budgetMs <= 0) return null;
    const at = Number.isFinite(now) ? now : Date.now();
    if (at - Math.max(lastAttemptAt, isolateStartedAt) < FLUSH_INTERVAL_MS)
      return null;
    if (!snapshotCounters().length && !queue.length) return null;
    currentHost = env.ENCORE_HOST; // unset -> "vercel" in toEvents
    // Re-set on every flush: idempotent (one sink, never double-wire)
    // and self-healing if the store was reset under us.
    setCounterSink((snapshot) => enqueue(snapshot, currentHost));
    lastAttemptAt = at;
    inFlight = true;
    flushCounters(); // sync: enqueue() takes ownership, store clears
    return drainQueue(env, fetchImpl, { budgetMs })
      .catch(() => {}) // drainQueue already accounts drops; belt-and-braces
      .finally(() => { inFlight = false; });
  } catch {
    inFlight = false;
    return null; // fail-open
  }
}

export function resetSinkForTest() {
  queue = [];
  lastAttemptAt = 0;
  isolateStartedAt = 0;
  inFlight = false;
  draining = false;
  currentHost = undefined;
  disabledUntilRecycle = false;
  setCounterSink(null);
}
export const queuedBatchesForTest = () => queue.length;
// Test seam for the buffer cap (enqueue is otherwise only reachable
// through a throttled flush, which drains immediately).
export const enqueueSnapshotForTest = (snapshot, host) => enqueue(snapshot, host);
