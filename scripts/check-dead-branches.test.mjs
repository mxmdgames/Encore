// Dead-branch regression gate tests (zz-dead-branches.md).
// node --test scripts/check-dead-branches.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkDeadBranches, checkLanes, collectFiles,
  DEAD_FIELDS, REMOVED_TOKENS, SIX_LANES,
} from "./check-dead-branches.mjs";
import { createApi } from "../src/encore-api-shim.js";

test("gate: every removed token in app source fails", () => {
  for (const token of REMOVED_TOKENS) {
    // lib/calendar.js is outside every scoped allowlist entry, so
    // even scoped-live sourcesEmpty / http-helper notImplemented fail.
    const errors = checkDeadBranches({
      "lib/calendar.js": `const x = r.${token};`,
    });
    assert.equal(errors.length, 1, token);
    assert.match(errors[0], new RegExp(`"${token}"`));
  }
});

test("gate: comments explaining a removal do not trip it", () => {
  assert.deepEqual(checkDeadBranches({
    "src/encore-api-shim.js":
      "// no sourceCoverage, no notImplemented — dead fields removed\n" +
      "/* jambase_festivals / allNotCovered were removed */\n" +
      "export const x = 1;",
  }), []);
});

test("gate: trailing comment still scanned (stricter on purpose)", () => {
  const errors = checkDeadBranches({
    "lib/x.js": "export const x = 1; // sourcesDown lives here",
  });
  assert.equal(errors.length, 1);
});

test("gate: notImplemented allowed only as the lib/http.js helper", () => {
  assert.deepEqual(checkDeadBranches({
    "lib/http.js": "export const notImplemented = (route) => json({}, 501);",
  }), []);
  assert.equal(checkDeadBranches({
    "src/encore-api-shim.js": "return { notImplemented: true };",
  }).length, 1);
  assert.equal(checkDeadBranches({
    "api/source/[name].js": "import { notImplemented } from '../../lib/http.js';",
  }).length, 1);
});

test("gate: sourcesEmpty allowed only inside its 1730 seam", () => {
  assert.deepEqual(checkDeadBranches({
    "src/encore-api-shim.js": "sourcesEmpty: emptyLabels,",
    "src/header-count.js": "const empty = names(sourcesEmpty);",
    "src/App.tsx": "sourcesEmpty: result.sourcesEmpty,",
  }), []);
  assert.equal(checkDeadBranches({
    "lib/calendar.js": "const x = r.sourcesEmpty;",
  }).length, 1);
  assert.equal(checkDeadBranches({
    "src/encore-merge.js": "const x = r.sourcesEmpty;",
  }).length, 1);
});

test("gate: absence guards may name dead fields quoted, never read them", () => {
  assert.deepEqual(checkDeadBranches({
    "src/encore-api-shim.test.mjs":
      'for (const dead of ["sourcesDown", "sourceCoverage"])\n' +
      "  assert.ok(!(dead in r));",
    "lib/observability.test.mjs":
      'for (const dead of ["jambase_festivals", "jambase_suburbs"]) {}',
  }), []);
  assert.equal(checkDeadBranches({
    "src/encore-api-shim.test.mjs": "assert.deepEqual(r.sourcesDown, []);",
  }).length, 1);
  // A non-guard test naming a dead field is not an absence guard.
  assert.equal(checkDeadBranches({
    "src/header-count.test.mjs": 'assert.ok("sourcesDown" in r);',
  }).length, 1);
});

test("gate: generated files out of scope, tests in scope", () => {
  assert.deepEqual(checkDeadBranches({
    "lib/build-id.generated.js": "const x = 'sourcesDown';",
  }), []);
  assert.equal(checkDeadBranches({
    "lib/x.test.mjs": "const x = r.sourcesPartial;",
  }).length, 1);
});

test("lanes: exactly six in observability, adapters, and registry", () => {
  const files = {
    "lib/observability.js":
      `const LANES = [${SIX_LANES.map((l) => `"${l}"`).join(", ")}];`,
    "lib/zz-source-adapters.js":
      `const LANES = { ${SIX_LANES.map((l) => `${l}: fetchX`).join(", ")} };`,
  };
  assert.deepEqual(checkLanes(files, {
    encore_source_lane_outcomes_total: { lane: [...SIX_LANES] },
  }), []);
  // A seventh dead sub-lane label anywhere fails.
  assert.equal(checkLanes({
    ...files,
    "lib/observability.js":
      `const LANES = [${[...SIX_LANES, "jambase_festivals"]
        .map((l) => `"${l}"`).join(", ")}];`,
  }, { encore_x_total: { lane: [...SIX_LANES] } }).length, 1);
  assert.equal(checkLanes(files, {
    encore_x_total: { lane: [...SIX_LANES, "jambase_suburbs"] },
  }).length, 1);
  assert.equal(checkLanes({
    ...files,
    "lib/zz-source-adapters.js": "const LANES = { songkick: fetchSongkick };",
  }, { encore_x_total: { lane: [...SIX_LANES] } }).length, 1);
  // Missing declarations fail closed, never silently pass.
  assert.ok(checkLanes({}, {}).length >= 3);
});

test("gate: real tree passes (tokens + LANES)", () => {
  const files = collectFiles(new URL("../", import.meta.url));
  assert.ok(Object.keys(files).length > 50);
  assert.deepEqual(checkDeadBranches(files), []);
  assert.deepEqual(checkLanes(files), []);
});

// ---- shim runtime pins -------------------------------------------------

const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});
const cleanEmptyEnv = () =>
  ({ status: "empty", events: [], count: 0, degraded: false, notes: [] });

test("shim: emits none of the dead fields; sourcesEmpty is the empty projection", async () => {
  const api = createApi({
    fetchImpl: async (url) =>
      url.includes("/source/jambase")
        ? jsonRes({ error: { code: "not_implemented" } }, 501)
        : jsonRes(cleanEmptyEnv()),
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  // Six of the seven zz-dead-branches fields stay unemitted. The
  // seventh, sourcesEmpty, was deliberately resurrected for
  // header-count honesty (1730) with header-count.js as consumer —
  // pinned here as exactly the empty-state projection, nothing more.
  assert.equal(DEAD_FIELDS.length, 6);
  for (const dead of DEAD_FIELDS)
    assert.ok(!(dead in r), `${dead} must not be emitted`);
  assert.deepEqual(r.sourcesEmpty,
    r.sourceStates.filter((e) => e.state === "empty").map((e) => e.label));
  assert.ok(r.sourcesEmpty.length > 0, "empty lanes are named");
  assert.ok(!r.sourcesEmpty.includes("JamBase"),
    "a 501 lane was never searched-empty");
});

test("shim: 501 lane classifies unknown and lands in sourcesFailed", async () => {
  const api = createApi({
    fetchImpl: async (url) =>
      url.includes("/source/jambase")
        ? jsonRes({ error: { code: "not_implemented" } }, 501)
        : jsonRes(cleanEmptyEnv()),
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  const jambase = r.sourceStates.find((e) => e.label === "JamBase");
  assert.equal(jambase.state, "unknown");
  assert.equal(jambase.httpStatus, 501);
  assert.ok(r.sourcesFailed.includes("JamBase"));
  assert.equal(r.degraded, true);
  // No notImplemented flag rides along: unknown -> sourcesFailed is
  // the whole contract (zz-dead-branches).
  assert.ok(!("notImplemented" in r));
});

test("shim: every lane 501 -> all unknown, all in sourcesFailed, none empty", async () => {
  const api = createApi({
    fetchImpl: async () =>
      jsonRes({ error: { code: "not_implemented" } }, 501),
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(r.sourceStates.length, 6);
  assert.ok(r.sourceStates.every(
    (e) => e.state === "unknown" && e.httpStatus === 501));
  assert.equal(r.sourcesFailed.length, 6);
  assert.deepEqual(r.sourcesEmpty, []);
  assert.deepEqual(r.sourcesSearched, []);
  for (const dead of DEAD_FIELDS)
    assert.ok(!(dead in r), `${dead} must not be emitted`);
});
