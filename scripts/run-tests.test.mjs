// node --test scripts/run-tests.test.mjs (no network)
//
// Pins the default gate: QUARANTINED is empty (the audio-breaker
// wiring scaffold rejoined the gate when S2+S3 wiring landed and it
// passed 12/12), so every *.test.mjs in the gate dirs runs. The
// fixture tests still prove the exclusion machinery is exact-path
// only, never a pattern, should a future quarantine use it, and pin
// the fail-closed hardening: empty gate refuses to run, nested
// *.test.mjs errors, test-like non-enumerated names warn, symlink
// invocation runs the gate, forwarded quarantined paths and junk
// alongside --list are rejected. Missing-quarantine stays warn-only
// by deliberate choice (see runner banner).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync,
  readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectTestFiles, findDangerousNodeOptions, findQuarantinedForwarded,
  isMainEntry, QUARANTINED, TEST_DIRS, validateForwardedArgs,
} from "./run-tests.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const runnerPath = join(root, "scripts/run-tests.mjs");

const GREEN = 'import { test } from "node:test";\ntest("green", () => {});\n';
const RED = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("red", () => assert.fail("RED-RAN"));\n';

// Fixture tree with the three gate dirs and a copy of the runner in
// scripts/, so main() can be exercised end to end. `quarantined`
// rewrites the copy's QUARANTINED entry (fixture only).
function fixture(t, quarantined = []) {
  const dir = mkdtempSync(join(tmpdir(), "run-tests-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const d of TEST_DIRS) mkdirSync(join(dir, d));
  const src = readFileSync(runnerPath, "utf8").replace(
    /export const QUARANTINED = \[.*?\];/s,
    `export const QUARANTINED = ${JSON.stringify(quarantined)};`,
  );
  writeFileSync(join(dir, "scripts/run-tests.mjs"), src);
  const put = (rel, body = "// fixture\n") => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  };
  const run = (args, entry = join(dir, "scripts/run-tests.mjs"), envExtra = {}) => {
    // A nested `node --test` inheriting NODE_TEST_CONTEXT reports
    // to the parent runner instead of printing its own summary.
    // envExtra re-adds vars deliberately (env-scrub fixtures).
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_OPTIONS;
    Object.assign(env, envExtra);
    return spawnSync(process.execPath, [entry, ...args], { cwd: dir, encoding: "utf8", env });
  };
  return { dir, put, run };
}

test("real tree: gate includes the wiring file, nothing quarantined", () => {
  const {
    files, excluded, missingQuarantined, nestedTestFiles,
    testLikeNonEnumerated, symlinkedDirs, quarantinedAliases,
  } = collectTestFiles(root);
  assert.deepEqual(symlinkedDirs, [], "no symlinked dirs in real gate dirs");
  assert.deepEqual(quarantinedAliases, []);
  assert.deepEqual(QUARANTINED, []);
  assert.deepEqual(excluded, []);
  assert.deepEqual(missingQuarantined, []);
  assert.deepEqual(nestedTestFiles, [], "no nested *.test.mjs in real tree");
  assert.deepEqual(testLikeNonEnumerated, [], "no test-like non-enumerated names in real tree");
  // Exact count: gate = every top-level *.test.mjs on disk, counted
  // independently of the runner (no pinned total to go stale).
  const onDisk = TEST_DIRS.flatMap((d) =>
    readdirSync(join(root, d)).filter((n) => n.endsWith(".test.mjs")).map((n) => `${d}/${n}`),
  ).sort();
  assert.equal(files.length, onDisk.length);
  assert.deepEqual(files, onDisk);
  assert.ok(files.includes("lib/audio-breaker-wiring.test.mjs"),
    "wiring scaffold is in the default gate (S2+S3 landed, 12/12)");
  // Neighbors in every gate directory still run — exclusion hides
  // no other file, red or green.
  for (const f of [
    "lib/audio-breaker.test.mjs",
    "lib/audio-outcome.test.mjs",
    "lib/itunes.test.mjs",
    "scripts/run-tests.test.mjs",
    "scripts/check-flags.test.mjs",
  ]) {
    assert.ok(files.includes(f), `${f} must stay in the default gate`);
  }
  assert.ok(files.some((f) => f.startsWith("src/")), "src tests in gate");
  assert.ok(files.every((f) => f.endsWith(".test.mjs")));
  assert.deepEqual(files, [...files].sort(), "gate file list is sorted");
});

test("fixture tree: no pattern filtering; similar names all run", (t) => {
  const { dir, put } = fixture(t);
  put("lib/audio-breaker-wiring.test.mjs"); // no longer quarantined: must run
  put("lib/audio-breaker-wiring-2.test.mjs"); // similar name: must run
  put("lib/audio-breaker.test.mjs");
  put("lib/not-a-test.mjs");
  put("src/x.test.mjs");
  put("scripts/y.test.mjs");
  const { files, excluded, missingQuarantined, nestedTestFiles, testLikeNonEnumerated } =
    collectTestFiles(dir);
  assert.deepEqual(excluded, []);
  assert.deepEqual(missingQuarantined, []);
  assert.deepEqual(nestedTestFiles, []);
  assert.deepEqual(testLikeNonEnumerated, []);
  assert.deepEqual(files, [
    "lib/audio-breaker-wiring-2.test.mjs",
    "lib/audio-breaker-wiring.test.mjs",
    "lib/audio-breaker.test.mjs",
    "scripts/y.test.mjs",
    "src/x.test.mjs",
  ]);
});

test("fixture tree: missing test directory fails closed", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "run-tests-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "lib"));
  assert.throws(() => collectTestFiles(dir), /ENOENT/);
});

test("fixture tree: nested and test-like files are reported, not enumerated", (t) => {
  const { dir, put } = fixture(t);
  put("lib/green.test.mjs", GREEN);
  put("lib/sub/deep.test.mjs", RED);
  put("src/a/b.test.mjs", RED);
  put("lib/parked.test.pending.mjs", RED);
  put("lib/thing.spec.mjs", RED);
  put("lib/old.test.js", RED);
  put("scripts/caps.TEST.mjs", RED);
  put("scripts/backup.test.mjs.bak", RED);
  const { files, nestedTestFiles, testLikeNonEnumerated } = collectTestFiles(dir);
  assert.deepEqual(files, ["lib/green.test.mjs"]);
  assert.deepEqual(nestedTestFiles, ["lib/sub/deep.test.mjs", "src/a/b.test.mjs"]);
  assert.deepEqual(testLikeNonEnumerated, [
    "lib/old.test.js",
    "lib/parked.test.pending.mjs",
    "lib/thing.spec.mjs",
    "scripts/backup.test.mjs.bak",
    "scripts/caps.TEST.mjs",
  ]);
});

test("empty gate: refuses to run, --list prints nothing, both exit 1", (t) => {
  const { run } = fixture(t);
  const list = run(["--list"]);
  assert.equal(list.status, 1);
  assert.equal(list.stdout, "");
  assert.match(list.stderr, /ERROR no test files in gate/);
  const full = run([]);
  assert.equal(full.status, 1);
  assert.match(full.stderr, /ERROR no test files in gate/);
  assert.doesNotMatch(full.stdout, /tests \d/); // no node --test discovery run
});

test("only quarantined file: empty gate, scaffold not resurrected by discovery", (t) => {
  const { put, run } = fixture(t, ["lib/q.test.mjs"]);
  put("lib/q.test.mjs", RED);
  const full = run([]);
  assert.equal(full.status, 1);
  assert.match(full.stderr, /QUARANTINED/);
  assert.match(full.stderr, /ERROR no test files in gate/);
  assert.doesNotMatch(full.stdout + full.stderr, /RED-RAN/);
});

test("nested test file: gate errors before running anything", (t) => {
  const { put, run } = fixture(t);
  put("lib/green.test.mjs", GREEN);
  put("lib/sub/deep.test.mjs", RED);
  for (const args of [[], ["--list"]]) {
    const r = run(args);
    assert.equal(r.status, 1, `args=${args}`);
    assert.match(r.stderr, /ERROR nested test file would never run \(gate is top-level only\): lib\/sub\/deep\.test\.mjs/);
    assert.doesNotMatch(r.stdout, /green|RED-RAN/);
  }
});

test("test-like non-enumerated file: warns, gate still runs green", (t) => {
  const { put, run } = fixture(t);
  put("lib/green.test.mjs", GREEN);
  put("lib/parked.test.pending.mjs", RED);
  const r = run([]);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /WARNING test-like file not in default gate.*lib\/parked\.test\.pending\.mjs/);
  assert.doesNotMatch(r.stdout, /RED-RAN/);
});

test("symlink invocation runs the gate instead of silently exiting 0", (t) => {
  const { dir, put, run } = fixture(t);
  put("lib/green.test.mjs", GREEN);
  const link = join(dir, "link.mjs");
  symlinkSync(join(dir, "scripts/run-tests.mjs"), link);
  const list = run(["--list"], link);
  assert.equal(list.status, 0);
  assert.equal(list.stdout, "lib/green.test.mjs\n");
  const full = run([], link);
  assert.equal(full.status, 0);
  assert.match(full.stdout, /pass 1/);
});

test("isMainEntry: realpath compare, import is not entry", (t) => {
  const { dir } = fixture(t);
  const link = join(dir, "link.mjs");
  symlinkSync(runnerPath, link);
  assert.equal(isMainEntry(link), true);
  assert.equal(isMainEntry(runnerPath), true);
  assert.equal(isMainEntry(join(dir, "scripts/run-tests.mjs")), false);
  assert.equal(isMainEntry(undefined), false);
  assert.equal(isMainEntry(join(dir, "does-not-exist.mjs")), false);
});

test("forwarded quarantined positional is rejected, flag values are not", (t) => {
  const { dir, put, run } = fixture(t, ["lib/q.test.mjs"]);
  put("lib/green.test.mjs", GREEN);
  put("lib/q.test.mjs", RED);
  for (const args of [["lib/q.test.mjs"], ["./lib/q.test.mjs"], ["--", "lib/q.test.mjs"]]) {
    const r = run(args);
    assert.equal(r.status, 1, `args=${args}`);
    assert.match(r.stderr, /ERROR forwarded argument names a quarantined file/);
    assert.doesNotMatch(r.stdout, /RED-RAN/);
  }
  // Unit-level: absolute path and symlink alias hit; a flag value
  // that merely equals the path string does not.
  const alias = join(dir, "lib/alias.test.mjs");
  symlinkSync(join(dir, "lib/q.test.mjs"), alias);
  assert.deepEqual(
    findQuarantinedForwarded([join(dir, "lib/q.test.mjs")], dir, ["lib/q.test.mjs"]),
    [join(dir, "lib/q.test.mjs")],
  );
  assert.deepEqual(
    findQuarantinedForwarded(["lib/alias.test.mjs"], dir, ["lib/q.test.mjs"]),
    ["lib/alias.test.mjs"],
  );
  assert.deepEqual(
    findQuarantinedForwarded(["--test-name-pattern", "lib/q.test.mjs"], dir, ["lib/q.test.mjs"]),
    [],
  );
  assert.deepEqual(
    findQuarantinedForwarded(["--test-name-pattern=lib/q.test.mjs", "lib/green.test.mjs"], dir, ["lib/q.test.mjs"]),
    [],
  );
  assert.deepEqual(findQuarantinedForwarded(["lib/q.test.mjs"], dir, []), []);
});

test("--list with junk args is rejected instead of silently discarding", (t) => {
  const { put, run } = fixture(t);
  put("lib/green.test.mjs", GREEN);
  const r = run(["--list", "--bogus"]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /ERROR --list takes no other arguments/);
});

test("missing quarantined file stays warn-only (deliberate)", (t) => {
  const { put, run } = fixture(t, ["lib/gone.test.mjs"]);
  put("lib/green.test.mjs", GREEN);
  const r = run([]);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /WARNING quarantined file not on disk: lib\/gone\.test\.mjs/);
  assert.match(r.stdout, /pass 1/);
});

// --- Fail-open fixes (adversarial audit 0212, F1-F6) -------------
// Marker bodies distinguish "loaded" (top level) from "ran"
// (inside test()): a quarantined file must produce neither via the
// gate spawn. Most shapes are unit-asserted; representative shapes
// spawn end to end for exit code + markers.
const marker = (name) =>
  'import { test } from "node:test";\n' +
  'import { writeFileSync } from "node:fs";\n' +
  `writeFileSync("marker-${name}-loaded", "");\n` +
  `test("${name}", () => writeFileSync("marker-${name}-ran", ""));\n`;

function quarantinedFixture(t) {
  const fx = fixture(t, ["lib/q.test.mjs"]);
  fx.put("lib/good.test.mjs", marker("good"));
  fx.put("lib/q.test.mjs", marker("q"));
  fx.markers = () => readdirSync(fx.dir).filter((n) => n.startsWith("marker-")).sort();
  return fx;
}

test("F1: forwarded glob positional cannot resurrect quarantined file", (t) => {
  const { dir, run, markers } = quarantinedFixture(t);
  for (const args of [
    ["lib/q*"], ["**/*.test.mjs"], ["lib/{q,good}.test.mjs"],
    ["lib/[q]*.test.mjs"],
  ]) {
    assert.match(validateForwardedArgs(args, dir, ["lib/q.test.mjs"])[0],
      /contains glob characters/, `args=${args}`);
  }
  for (const args of [["lib/*.test.mjs"], ["--", "lib/*.test.mjs"]]) {
    const r = run(args);
    assert.equal(r.status, 1, `args=${args}`);
    assert.match(r.stderr, /ERROR forwarded argument contains glob characters/);
  }
  assert.deepEqual(markers(), [], "nothing loaded, gate not spawned");
});

test("F2: trailing value-flag cannot eat first gate file into discovery/shrink", (t) => {
  const { dir, run, markers } = quarantinedFixture(t);
  for (const flag of [
    "--test-skip-pattern", "--test-concurrency",
    "--test-global-setup", "--import",
  ]) {
    assert.match(validateForwardedArgs([flag], dir, ["lib/q.test.mjs"])[0],
      /requires a value/, `flag=${flag}`);
  }
  for (const args of [["--test-name-pattern"], ["--test-timeout"],
                      ["--test-name-pattern", "--"]]) {
    const r = run(args);
    assert.equal(r.status, 1, `args=${args}`);
    assert.match(r.stderr, /ERROR forwarded flag .* requires a value/);
  }
  assert.deepEqual(markers(), []);
});

test("F3: module-loading flag values naming quarantined file are rejected", (t) => {
  const { dir, run, markers } = quarantinedFixture(t);
  for (const args of [
    ["--test-global-setup", "./lib/q.test.mjs"],
    ["--import", "./lib/q.test.mjs"],
    ["--require=./lib/q.test.mjs"],
    ["-r", "./lib/q.test.mjs"],
    ["--test-reporter=./lib/q.test.mjs"],
    ["--test-reporter-destination=lib/q.test.mjs"],
  ]) {
    assert.match(validateForwardedArgs(args, dir, ["lib/q.test.mjs"])[0],
      /names a quarantined file/, `args=${args}`);
  }
  for (const args of [
    ["--test-global-setup=lib/q.test.mjs"],
    ["--import=./lib/q.test.mjs"],
    ["--test-reporter", "./lib/q.test.mjs"],
  ]) {
    const r = run(args);
    assert.equal(r.status, 1, `args=${args}`);
    assert.match(r.stderr, /ERROR forwarded flag .* names a quarantined file/);
  }
  assert.deepEqual(markers(), [], "quarantined file never loaded");
});

test("F3 positive: inert flag values still forward (skip-pattern is a value)", (t) => {
  const { run, markers } = quarantinedFixture(t);
  // --test-skip-pattern's value merely equals the quarantined path
  // string: it filters by test name, loads nothing (was a false
  // positive ERROR before VALUE_FLAGS was completed).
  const skip = run(["--test-skip-pattern", "lib/q.test.mjs"]);
  assert.equal(skip.status, 0, skip.stderr);
  assert.match(skip.stdout, /pass 1/);
  const named = run(["--test-name-pattern=good"]);
  assert.equal(named.status, 0, named.stderr);
  assert.deepEqual(markers(), ["marker-good-loaded", "marker-good-ran"]);
});

test("F4: top-level symlink/hardlink alias of quarantined file errors", (t) => {
  for (const kind of ["symlink", "hardlink"]) {
    const { dir, run, markers } = quarantinedFixture(t);
    const alias = join(dir, "lib/alias.test.mjs");
    if (kind === "symlink") symlinkSync(join(dir, "lib/q.test.mjs"), alias);
    else linkSync(join(dir, "lib/q.test.mjs"), alias);
    assert.deepEqual(
      collectTestFiles(dir, ["lib/q.test.mjs"]).quarantinedAliases,
      [{ file: "lib/alias.test.mjs", of: "lib/q.test.mjs" }],
      kind,
    );
    for (const args of [[], ["--list"]]) {
      const r = run(args);
      assert.equal(r.status, 1, `${kind} args=${args}`);
      assert.match(r.stderr,
        /ERROR quarantined file reachable under another gate name \(symlink\/hardlink alias\), refusing to run it: lib\/alias\.test\.mjs -> lib\/q\.test\.mjs/);
    }
    assert.deepEqual(markers(), [], kind);
  }
});

test("F5: NODE_TEST_CONTEXT is scrubbed, dangerous NODE_OPTIONS refused", (t) => {
  const { run, markers } = quarantinedFixture(t);
  const ctx = run([], undefined, { NODE_TEST_CONTEXT: "child" });
  assert.equal(ctx.status, 0, ctx.stderr);
  assert.match(ctx.stdout, /pass 1/);
  assert.deepEqual(markers(), ["marker-good-loaded", "marker-good-ran"],
    "gate actually ran despite leaked NODE_TEST_CONTEXT");
  // Dangerous NODE_OPTIONS: refused before the gate spawn, so the
  // good file never runs. Residual, inherent to NODE_OPTIONS:
  // Node applies --import/--require to the runner process itself
  // before any runner code can refuse, so an imported quarantined
  // file's top level (and standalone test body) executes there;
  // only an env-scrubbing wrapper outside Node could prevent that.
  // What the runner guarantees: exit 1, gate child never spawns.
  const fx2 = quarantinedFixture(t);
  for (const opts of [
    "--import=./lib/q.test.mjs",
    "--require ./lib/q.test.mjs",
    "--test-name-pattern=zzz",
    "--test-global-setup=./lib/q.test.mjs",
  ]) {
    const r = fx2.run([], undefined, { NODE_OPTIONS: opts });
    assert.equal(r.status, 1, `NODE_OPTIONS=${opts}`);
    assert.match(r.stderr, /ERROR NODE_OPTIONS would load modules into or filter the gate/);
  }
  assert.ok(!fx2.markers().some((m) => m.startsWith("marker-good")),
    "gate child never spawned under dangerous NODE_OPTIONS");
  const inert = run([], undefined, { NODE_OPTIONS: "--max-old-space-size=512" });
  assert.equal(inert.status, 0, inert.stderr);
  assert.deepEqual(findDangerousNodeOptions("--max-old-space-size=512"), []);
  assert.deepEqual(findDangerousNodeOptions("--import=./x.mjs --test-timeout=5"),
    ["--import=./x.mjs", "--test-timeout=5"]);
  assert.deepEqual(findDangerousNodeOptions(undefined), []);
});

test("F6: silent-shrink name shapes warn; symlinked dir warns", (t) => {
  const { dir, put, run } = fixture(t);
  put("lib/good.test.mjs", marker("good"));
  const silent = [
    "lib/rogue.test.mjs.", // single trailing dot
    "lib/rogue2.test.mjs\u200b", // zero-width space
    "lib/rogue\uff0etest\uff0emjs", // fullwidth dots
    "lib/test-rogue.mjs", // Node discovery shape
    "lib/test.mjs",
    "lib/sub/test-nested.mjs",
    "lib/test/rogue.mjs", // under a test/ dir
  ];
  for (const f of silent) put(f, marker("rogue"));
  const outside = join(dir, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "nested.test.mjs"), marker("nested"));
  symlinkSync(outside, join(dir, "lib/linkdir"), "dir");
  const collected = collectTestFiles(dir);
  assert.deepEqual(collected.files, ["lib/good.test.mjs"]);
  assert.deepEqual(collected.testLikeNonEnumerated, [...silent].sort());
  assert.deepEqual(collected.symlinkedDirs, ["lib/linkdir"]);
  const r = run([]);
  assert.equal(r.status, 0, r.stderr);
  for (const f of silent) {
    assert.ok(r.stderr.includes(
      `WARNING test-like file not in default gate (only top-level *.test.mjs in lib/ src/ scripts runs): ${f}`),
      `warning for ${JSON.stringify(f)}`);
  }
  assert.match(r.stderr,
    /WARNING symlinked directory inside a gate dir is not recursed into, tests under it would never run: lib\/linkdir/);
  assert.ok(existsSync(join(dir, "marker-good-ran")));
  assert.ok(!existsSync(join(dir, "marker-rogue-loaded")));
  assert.ok(!existsSync(join(dir, "marker-nested-loaded")));
});

test("minor: nonexistent/directory forwarded positional is rejected", (t) => {
  const { dir, run, markers } = quarantinedFixture(t);
  for (const args of [["lib/q.test.mjs "], ["."]]) {
    assert.match(validateForwardedArgs(args, dir, ["lib/q.test.mjs"])[0],
      /(does not exist|is a directory)/, `args=${args}`);
  }
  for (const args of [["lib/nope.test.mjs"], ["lib"]]) {
    const r = run(args);
    assert.equal(r.status, 1, `args=${args}`);
    assert.match(r.stderr,
      /ERROR forwarded argument (does not exist|is a directory)/);
  }
  assert.deepEqual(markers(), []);
});

test("F7 preserved: case-renamed quarantined file stays warn-only", (t) => {
  const { put, run } = fixture(t, ["lib/q.test.mjs"]);
  put("lib/good.test.mjs", GREEN);
  put("lib/Q.test.mjs", GREEN); // renamed away: owner decision, warn only
  const r = run([]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /WARNING quarantined file not on disk: lib\/q\.test\.mjs/);
  assert.match(r.stdout, /pass 2/);
});

test("validateForwardedArgs: unit shapes", (t) => {
  const { dir } = quarantinedFixture(t);
  const q = ["lib/q.test.mjs"];
  assert.deepEqual(validateForwardedArgs([], dir, q), []);
  assert.deepEqual(validateForwardedArgs(["--test-name-pattern=good"], dir, q), []);
  assert.deepEqual(validateForwardedArgs(["lib/good.test.mjs"], dir, q), []);
  assert.equal(validateForwardedArgs(["lib/*.test.mjs"], dir, []).length, 1,
    "glob rejected even with empty quarantine");
  assert.equal(validateForwardedArgs(["--test-timeout"], dir, []).length, 1,
    "trailing value-flag rejected even with empty quarantine");
  assert.deepEqual(
    findQuarantinedForwarded(["--import=./lib/q.test.mjs"], dir, q),
    ["./lib/q.test.mjs"],
  );
});
