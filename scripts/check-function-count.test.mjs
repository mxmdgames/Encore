// Vercel Hobby function-count gate tests (zz-function-count-gate.md).
// node --test scripts/check-function-count.test.mjs
// Filesystem cases run against temp dirs; the real api/ tree is
// only read, never mutated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FUNCTION_LIMIT,
  assessFunctionCount,
  checkFunctionCount,
  collectFunctionFiles,
} from "./check-function-count.mjs";

const SCRIPT = fileURLToPath(new URL("./check-function-count.mjs", import.meta.url));

// Build a temp api/ tree holding `names` (relative paths) and hand
// its path to fn; always cleaned up afterwards.
function withTempApi(names, fn) {
  const root = mkdtempSync(join(tmpdir(), "encore-fn-count-"));
  try {
    const api = join(root, "api");
    mkdirSync(api, { recursive: true });
    for (const name of names) {
      const full = join(api, name);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, "export default () => {};\n");
    }
    return fn(api);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const names = (n) =>
  Array.from({ length: n }, (_, i) => `route-${String(i).padStart(2, "0")}.js`);

test("limit is the Hobby cap", () => {
  assert.equal(FUNCTION_LIMIT, 12);
});

test("under the limit passes with slots-free count", () => {
  withTempApi(names(11), (api) => {
    const verdict = checkFunctionCount(api);
    assert.equal(verdict.status, "ok");
    assert.equal(verdict.count, 11);
    assert.match(verdict.message, /11\/12/);
    assert.match(verdict.message, /1 slot free/);
  });
});

test("exactly 12 warns but does not fail", () => {
  withTempApi(names(12), (api) => {
    const verdict = checkFunctionCount(api);
    assert.equal(verdict.status, "warn");
    assert.equal(verdict.count, 12);
    assert.match(verdict.message, /WARNING — 12\/12/);
    assert.match(verdict.message, /zero headroom/);
  });
});

test("13 fails and lists every counted file", () => {
  withTempApi(names(13), (api) => {
    const verdict = checkFunctionCount(api);
    assert.equal(verdict.status, "fail");
    assert.equal(verdict.count, 13);
    assert.match(verdict.message, /FAIL — 13 files under api\//);
    for (const name of names(13))
      assert.ok(verdict.message.includes(`api/${name}`), name);
  });
});

test("nested files count (geocode/reverse, source/[name] shapes)", () => {
  withTempApi(
    [...names(10), "geocode/reverse.js", "source/[name].js", "deep/deeper/x.js"],
    (api) => {
      assert.deepEqual(collectFunctionFiles(api), [
        "deep/deeper/x.js",
        "geocode/reverse.js",
        ...names(10),
        "source/[name].js",
      ]);
      assert.equal(checkFunctionCount(api).status, "fail"); // 13 total
    },
  );
});

test("no name-based exemptions: helpers, tests, dotfiles count", () => {
  withTempApi(
    ["_helper.js", "_lib/util.js", "route.test.js", ".hidden.js", "x.mjs", "y.ts"],
    (api) => assert.equal(collectFunctionFiles(api).length, 6),
  );
});

test("non-function files do not count", () => {
  withTempApi(["a.js", "README.md", "data.json", "style.css", "noext"], (api) =>
    assert.deepEqual(collectFunctionFiles(api), ["a.js"]));
});

test("empty api/ is ok; missing api/ throws (fail closed)", () => {
  withTempApi([], (api) => {
    const verdict = checkFunctionCount(api);
    assert.equal(verdict.status, "ok");
    assert.equal(verdict.count, 0);
  });
  assert.throws(
    () => collectFunctionFiles(join(tmpdir(), "encore-no-such-api-dir")),
    /api directory not found/,
  );
});

test("pure assessor honours the boundary without a filesystem", () => {
  assert.equal(assessFunctionCount(names(0)).status, "ok");
  assert.equal(assessFunctionCount(names(12)).status, "warn");
  assert.equal(assessFunctionCount(names(13)).status, "fail");
});

test("CLI: exit 0 under/at limit (warn on stderr), exit 1 over", () => {
  withTempApi(names(11), (api) => {
    const out = execFileSync(process.execPath, [SCRIPT, api], { encoding: "utf8" });
    assert.match(out, /check-function-count: ok \(11\/12/);
  });
  withTempApi(names(12), (api) => {
    const run = spawnSync(process.execPath, [SCRIPT, api], { encoding: "utf8" });
    assert.equal(run.status, 0);
    assert.match(run.stderr, /WARNING — 12\/12/);
  });
  withTempApi(names(13), (api) => {
    const run = spawnSync(process.execPath, [SCRIPT, api], { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /FAIL — 13 files/);
  });
});

test("CLI: unknown flags and missing dir fail closed", () => {
  const flag = spawnSync(process.execPath, [SCRIPT, "--limit=99"], { encoding: "utf8" });
  assert.equal(flag.status, 1);
  assert.match(flag.stderr, /usage/);
  const missing = spawnSync(
    process.execPath, [SCRIPT, join(tmpdir(), "encore-no-such-api-dir")],
    { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /api directory not found/);
});

test("real tree: exactly at the limit, warn not fail", () => {
  const api = fileURLToPath(new URL("../api", import.meta.url));
  const verdict = checkFunctionCount(api);
  assert.equal(verdict.count, 12);
  assert.equal(verdict.status, "warn");
});
