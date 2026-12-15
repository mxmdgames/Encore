// SF-01 all-sources-down predicate guard (zz-sourcestates-contract.md).
// App.tsx has no unit-test harness, so pin the predicate shape statically
// (same pattern as ios-audio-guards.test.mjs) and simulate its logic.
// Regression: predicate once keyed state === "failed", a value no producer
// emits (closed set in encore-api-shim.d.ts), making SF-01 unreachable.
// Run: node --test src/sf01-predicate.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
const dts = readFileSync(new URL("./encore-api-shim.d.ts", import.meta.url), "utf8");

// Producer vocabulary: SourceStateKind union in the shim types.
const kindDecl = dts.match(/export type SourceStateKind =([^;]+);/)?.[1] ?? "";
const PRODUCER_STATES = [...kindDecl.matchAll(/"([^"]+)"/g)].map((m) => m[1]);

// Predicate vocabulary: states compared in the allSourcesDown definition.
const predBlock = app.match(/const allSourcesDown =([\s\S]*?);\n/)?.[1] ?? "";
const PREDICATE_STATES = [...predBlock.matchAll(/s\.state === "([^"]+)"/g)].map((m) => m[1]);

test("producer vocabulary is the closed 7-state set (no 'failed')", () => {
  assert.deepEqual(
    [...PRODUCER_STATES].sort(),
    ["down", "empty", "not-covered", "ok", "partial", "timeout", "unknown"],
  );
});

test("option A: predicate keys exactly down|timeout|unknown, all producible", () => {
  assert.deepEqual([...PREDICATE_STATES].sort(), ["down", "timeout", "unknown"]);
  for (const s of PREDICATE_STATES) assert.ok(PRODUCER_STATES.includes(s), s);
  assert.doesNotMatch(app, /\.state === "failed"/);
});

test("predicate keeps rawEvents/length guards (no vacuous every, absent => SF-02c)", () => {
  assert.match(predBlock, /rawEvents\.length === 0/);
  assert.match(predBlock, /sourceStates\.length > 0/);
  assert.match(predBlock, /sourceStates\.every\(/);
});

test("row copy keys s.state three-way timeout/down/unknown, never s.status", () => {
  const row = app.match(/Checked 0 of \{sourceStates\.length\}[\s\S]*?<\/ul>/)?.[0] ?? "";
  assert.notEqual(row, "", "SF-01 detail rows not found");
  // Three-way per disclosure audit: unknown != didn't respond, so unknown
  // rows read "couldn't be checked", not "couldn't be reached".
  assert.match(
    row,
    /s\.state === "timeout"\s*\?\s*"timed out"\s*:\s*s\.state === "down"\s*\?\s*"couldn't be reached"\s*:\s*"couldn't be checked"/,
  );
  assert.doesNotMatch(row, /s\.status/);
});

test("simulated option-A semantics over producer states", () => {
  const failed = new Set(PREDICATE_STATES);
  const fires = (states, raw = 0) =>
    raw === 0 && states.length > 0 && states.every((s) => failed.has(s));
  assert.equal(fires(["down", "down", "down", "down", "down", "down"]), true);
  assert.equal(fires(["down", "timeout", "unknown", "down", "timeout", "unknown"]), true);
  assert.equal(fires(["unknown", "unknown", "unknown", "unknown", "unknown", "unknown"]), true);
  // Any answering lane breaks it -> SF-02c, incl. option-B mixes (not shipped).
  for (const s of ["ok", "empty", "partial", "not-covered"]) {
    assert.equal(fires(["down", "down", "down", "down", "down", s]), false, s);
  }
  assert.equal(fires([]), false);
  assert.equal(fires(["down"], 1), false);
});
