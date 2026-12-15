// sourcesDegraded gate census, re-tightened to the CURRENT semantic
// contract (zz-sources-degraded-verify.md; report
// zz-sources-degraded-gates.md). Supersedes the literal 1730 §8 grep
// gates 1/9/11: the sourceStates wall replaced (never stacked on) the
// header two-clause, disclosure copy is shim-owned
// (sourceDisclosureLines/sourceStateCopy), and membership is a
// fail-honest `partial` projection, not the literal degraded fold.
// Do NOT "fix" a failure here by reverting the wall or re-stacking
// deleted copy ("returned partial results" / "also …"): update this
// census in the same change that legitimately moves a reader, with
// the semantic contract below intact.
// Run: node --test src/sources-degraded-gates.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SELF = "src/sources-degraded-gates.test.mjs";
const SCAN = ["src", "lib", "api", "functions", "scripts"];
const EXT = /\.(?:js|ts|tsx|mjs)$/;

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : EXT.test(e.name) ? [p] : [];
  });
}
const files = new Map(); // rel path -> text, guard itself excluded
for (const d of SCAN)
  for (const p of walk(join(ROOT, d))) {
    const rel = relative(ROOT, p);
    if (rel !== SELF) files.set(rel, readFileSync(p, "utf8"));
  }
const occ = (text, needle) => text.split(needle).length - 1;
const get = (rel) => {
  assert.ok(files.has(rel), `missing ${rel}`);
  return files.get(rel);
};
const shim = get("src/encore-api-shim.js");
const dts = get("src/encore-api-shim.d.ts");
const app = get("src/App.tsx");
const header = get("src/header-count.js");

test("gate 1 census: exact sourcesDegraded occurrence map, api/ zero", () => {
  const census = {};
  for (const [rel, text] of files) {
    const n = occ(text, "sourcesDegraded");
    if (n > 0) census[rel] = n;
  }
  assert.deepEqual(census, {
    // Runtime readers/writers.
    "src/encore-api-shim.js": 4, // declare, partial push, return, fold
    "src/encore-api-shim.d.ts": 1, // required field
    "src/App.tsx": 3, // normalized read + headerCount + emptyStateCopy
    "src/header-count.js": 5, // 1 comment + 2 params + 2 disjoint filters
    "src/header-count.d.ts": 2, // optional inputs to the two builders
    // Comment only; no server behavior reads the field.
    "functions/api/source/[name].js": 1,
    // Tests.
    "src/encore-api-shim.test.mjs": 17,
    "src/state-vocab-parity.test.mjs": 2,
    "src/header-count.test.mjs": 3,
    "src/disclosure-corendering.test.mjs": 1,
    "lib/search-bounds-synthetic.test.mjs": 1,
    "lib/disclosure-license-audit.test.mjs": 3,
  });
  for (const rel of files.keys())
    if (rel.startsWith("api/"))
      assert.equal(occ(files.get(rel), "sourcesDegraded"), 0, rel);
  // The one functions/ hit is the applied-1830 comment, verbatim.
  assert.equal(
    occ(get("functions/api/source/[name].js"),
      "// the shim names it in sourcesDegraded."), 1);
});

test("gates 2-4 shim: 4 hits, partial projection, new fold only", () => {
  assert.equal(occ(shim, "sourcesDegraded"), 4);
  assert.equal(occ(shim, "const sourcesDegraded = [];"), 1);
  assert.equal(
    occ(shim, 'if (state === "partial") sourcesDegraded.push(label);'), 1,
    "sole push is the partial-state projection");
  assert.equal(occ(shim, "sourcesDegraded.push"), 1);
  assert.match(shim, /^\s+sourcesDegraded,$/m, "bare unfiltered return");
  assert.equal(
    occ(shim,
      "degraded: sourcesFailed.length > 0 || sourcesDegraded.length > 0,"), 1);
  assert.equal(occ(shim, "degraded: sourcesFailed.length > 0,"), 0,
    "old fold must stay gone");
});

test("gate 5 strict flag, fulfilled-only disjoint record()", () => {
  assert.equal(occ(shim, "body?.degraded === true"), 1);
  assert.equal(occ(shim, "degraded === true"), 1);
  // Down/timeout/unknown project to sourcesFailed in the same record(),
  // so failed ∩ degraded = ∅ structurally; early-return lanes
  // (transport/down/timeout/non-2xx) never reach partial.
  assert.match(shim,
    /else if \(state === "down" \|\| state === "timeout" \|\| state === "unknown"\)\s*\n\s*sourcesFailed\.push\(label\);/);
});

test("gate 6 no surviving-filter in shim; header disjoint-filter x2", () => {
  assert.equal(occ(shim, "sourcesDegraded.filter"), 0);
  assert.equal(occ(shim, "sourcesDegraded)"), 0);
  // header-count normalizes then drops failed/unknown overlap —
  // display-side disjointness, never a filter on the shim's list.
  assert.equal(
    occ(header,
      "const partial = names(sourcesDegraded)\n" +
      "    .filter((x) => !failed.includes(x) && !unknown.includes(x));"),
    2);
});

test("gate 7 d.ts: required, exactly once, no optional", () => {
  assert.equal(occ(dts, "sourcesDegraded: string[];"), 1);
  assert.equal(occ(dts, "sourcesDegraded?"), 0);
  assert.equal(occ(dts, "sourceStates: SourceState[];"), 1);
});

test("gate 8 App: wall primary, normalized read, boolean never gates", () => {
  assert.equal(occ(app, "sourcesDegraded"), 3);
  assert.equal(
    occ(app,
      "const degradedNames = sourceNames(eventsQuery.data?.sourcesDegraded);"), 1);
  assert.equal(occ(app, "sourcesDegraded: degradedNames"), 2,
    "headerCount + emptyStateCopy args only");
  assert.equal(occ(app, ".degraded"), 0,
    "aggregate boolean never gates named copy");
  // Primary path is the sourceStates wall, copy shim-owned.
  assert.equal(occ(app, "sourceDisclosureLines(sourceStates, place.city)"), 1);
  assert.match(app, /disclosure\.hasBanner/);
  assert.match(app, /disclosure\.banner\.join\(" "\)/,
    "filtered-empty appends banner sentences");
  assert.doesNotMatch(app, /No shows found in the sources we could check/,
    "banned residual gone: unknown/partial-zero never claims no shows");
  assert.equal(occ(app, "No shows to show yet near ${place.city}"), 2,
    "SF-02c down/timeout + unknown/partial-zero share the headline");
  assert.match(app, /There may be shows we can't see right now\./);
});

test("gate 9 copy shim-side; superseded 1730 copy stays deleted", () => {
  for (const [rel, text] of files) {
    assert.equal(occ(text, "returned partial results"), 0, rel);
    assert.equal(occ(text, "also didn't respond"), 0, rel);
    assert.equal(occ(text, "also returned partial"), 0, rel);
  }
  // Partial verb lives in the shim; down verb is a different sentence.
  assert.equal(
    occ(shim,
      "returned incomplete listings — some of its shows may be missing."), 1);
  assert.equal(occ(shim, "export function sourceStateCopy("), 1);
  assert.equal(occ(shim, "export function sourceDisclosureLines("), 1);
  assert.match(shim, /didn't respond, so shows listed only there won't appear\./);
  // App's single incomplete-listings line is the stale-cache fallback
  // (no sourceStates), length-gated on degradedNames.
  assert.equal(occ(app, "returned incomplete listings"), 1);
  assert.match(app,
    /degradedNames\.length > 0\s*\n\s*\? \[`.*returned incomplete listings/);
  // header-count: partial = "only partly responded", never didn't-respond.
  assert.equal(occ(header, "only partly responded"), 3);
});

test("gates 10-11 retired names stay retired; wall is landed", () => {
  for (const [rel, text] of files) {
    assert.equal(occ(text, "shim follow-up"), 0, rel);
    assert.equal(occ(text, "pendingSources"), 0, rel);
    assert.equal(occ(text, "isComplete"), 0, rel);
  }
  assert.ok(occ(shim, "sourceStates") > 0);
  assert.ok(occ(app, "sourceStates") > 0);
  // Raw note/reason codes never render in App.
  assert.equal(occ(app, ".notes"), 0);
});

test("gate 12 saved-shows test carries no sourcesDegraded", () => {
  const t = get("src/encore-api-shim.test.mjs");
  const start = t.indexOf('test("saved shows:');
  assert.ok(start >= 0, "saved shows test present");
  const end = t.indexOf('\ntest("', start + 1);
  assert.ok(end > start, "saved shows test bounded");
  assert.equal(occ(t.slice(start, end), "sourcesDegraded"), 0);
});
