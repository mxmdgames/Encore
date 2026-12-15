// node --test scripts/formal-pin.test.mjs (no network)
//
// Pins the P1/P2 formal-pin definition
// (zz-formal-pin-definition-0119.md): P1 = 12 named root files +
// api/functions/lib/public/scripts/src recursively; P2 = qa/**
// except qa/runs/**; release = SHA-256(P1 manifest + P2 manifest);
// manifest lines `<sha256> <size> <path>` sorted bytewise by path;
// content-only; symlink/non-regular/missing in the included set
// voids. Fixture trees only, except one structural real-tree check
// that asserts no exact counts (the tree churns under the swarm).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectTierFiles,
  comparePathsBytewise,
  computePins,
  diffEntries,
  P1_DIRS,
  P1_ROOT_FILES,
  PinVoidError,
  watchQuiet,
} from "./formal-pin.mjs";

const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "formal-pin.mjs");
const realRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Minimal tree satisfying the definition: all 12 root files, one
// file per P1 dir, a small qa harness, and qa/runs scratch.
function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "formal-pin-"));
  const put = (rel, content = `// ${rel}\n`) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  };
  for (const rel of P1_ROOT_FILES) put(rel, `${rel} contents\n`);
  for (const d of P1_DIRS) put(`${d}/main.txt`);
  put("lib/nested/deep.txt");
  put("qa/run.mjs");
  put("qa/l3/run.mjs");
  put("qa/runs/run-1/log.txt", "scratch\n");
  return { dir, put };
}

test("fixture: tiers collect exactly the defined sets", () => {
  const { dir } = makeFixture();
  const p1 = collectTierFiles(dir, "p1");
  for (const rel of P1_ROOT_FILES) assert.ok(p1.includes(rel), `P1 includes root ${rel}`);
  for (const d of P1_DIRS) assert.ok(p1.includes(`${d}/main.txt`), `P1 includes ${d}/`);
  assert.ok(p1.includes("lib/nested/deep.txt"), "P1 recurses");
  assert.ok(!p1.some((f) => f.startsWith("qa/")), "P1 excludes qa/");
  assert.deepEqual(p1, [...p1].sort(comparePathsBytewise), "P1 list sorted bytewise");

  const p2 = collectTierFiles(dir, "p2");
  assert.deepEqual(p2, ["qa/l3/run.mjs", "qa/run.mjs"], "P2 is qa/** minus qa/runs/**");
});

test("fixture: manifest format, pin derivation, release concatenation", () => {
  const { dir } = makeFixture();
  const pins = computePins(dir);
  for (const tier of ["p1", "p2", "release"]) {
    assert.match(pins[tier].pin, /^[0-9a-f]{64}$/);
    assert.equal(pins[tier].count, pins[tier].entries.length);
    // Pin is SHA-256 of the manifest bytes, recomputed independently.
    assert.equal(pins[tier].pin, sha256Hex(pins[tier].manifest));
    for (const line of pins[tier].manifest.trimEnd().split("\n")) {
      assert.match(line, /^[0-9a-f]{64} \d+ \S.*$/, `manifest line shape: ${line}`);
    }
  }
  // Release manifest is literally P1 manifest + P2 manifest.
  assert.equal(pins.release.manifest, pins.p1.manifest + pins.p2.manifest);
  assert.equal(pins.release.count, pins.p1.count + pins.p2.count);
  // A known line: hash and size of the actual file bytes.
  const readme = pins.p1.entries.find((e) => e.path === "README.md");
  assert.equal(readme.sha256, sha256Hex("README.md contents\n"));
  assert.equal(readme.size, Buffer.byteLength("README.md contents\n"));
  // Deterministic on an unchanged tree.
  assert.equal(computePins(dir).release.pin, pins.release.pin);
});

test("fixture: qa/runs growth and other scratch move no pin", () => {
  const { dir, put } = makeFixture();
  const before = computePins(dir);
  put("qa/runs/run-2/screenshot.png", "png bytes");
  put("qa/runs/run-2/profile/SingletonLock", "lock");
  symlinkSync(join(dir, "qa/run.mjs"), join(dir, "qa/runs/run-2/link"));
  put("dist/index.html", "built");
  put("node_modules/pkg/index.js", "dep");
  put(".env", "SECRET=1\n"); // root secret: never hashed
  put(".dev.vars", "SECRET=2\n");
  put("zz-report.md", "report at root");
  put("debug.log", "log");
  mkdirSync(join(dir, "lib/empty-dir"), { recursive: true }); // empty dirs unhashed
  const after = computePins(dir);
  assert.equal(after.p1.pin, before.p1.pin, "P1 unmoved by scratch");
  assert.equal(after.p2.pin, before.p2.pin, "P2 unmoved by qa/runs growth");
  assert.equal(after.release.pin, before.release.pin, "release unmoved by scratch");
});

test("fixture: dot-entry scratch inside included dirs is excluded, .well-known is not", () => {
  const { dir, put } = makeFixture();
  const before = computePins(dir);
  // L3-style Chromium profile directly under qa/, symlinks and all.
  put("qa/.tmp-123/profile/prefs.json", "{}");
  symlinkSync(join(dir, "qa/run.mjs"), join(dir, "qa/.tmp-123/SingletonLock"));
  put("lib/.cache/blob", "cache");
  put("src/.env", "SECRET=3\n"); // dotfile secret inside a P1 dir
  const after = computePins(dir);
  assert.equal(after.p1.pin, before.p1.pin);
  assert.equal(after.p2.pin, before.p2.pin);
  // The one legitimate shipped dot-dir still pins.
  put("public/.well-known/security.txt", "contact\n");
  const withWellKnown = computePins(dir);
  assert.notEqual(withWellKnown.p1.pin, before.p1.pin);
  assert.ok(collectTierFiles(dir, "p1").includes("public/.well-known/security.txt"));
});

test("fixture: content-only — touch does not move, content change does, tiers independent", () => {
  const { dir, put } = makeFixture();
  const before = computePins(dir);
  const past = new Date(Date.now() - 60_000);
  utimesSync(join(dir, "lib/main.txt"), past, past);
  put("lib/main.txt", "// lib/main.txt\n"); // identical bytes, new mtime
  assert.equal(computePins(dir).p1.pin, before.p1.pin, "identical rewrite is not a move");

  put("lib/main.txt", "// changed\n");
  const p1Moved = computePins(dir);
  assert.notEqual(p1Moved.p1.pin, before.p1.pin, "P1 content change moves P1");
  assert.equal(p1Moved.p2.pin, before.p2.pin, "P1 change does not move P2");
  assert.notEqual(p1Moved.release.pin, before.release.pin);

  put("qa/run.mjs", "// harness changed\n");
  const p2Moved = computePins(dir);
  assert.equal(p2Moved.p1.pin, p1Moved.p1.pin, "qa harness change does not move P1");
  assert.notEqual(p2Moved.p2.pin, p1Moved.p2.pin, "qa harness change moves P2");
  assert.notEqual(p2Moved.release.pin, p1Moved.release.pin);

  // Addition, deletion, rename each move the pin.
  put("src/new-module.txt");
  assert.notEqual(computePins(dir).p1.pin, p2Moved.p1.pin, "addition moves P1");
  rmSync(join(dir, "src/new-module.txt"));
  assert.equal(computePins(dir).p1.pin, p2Moved.p1.pin, "deletion restores prior pin");
});

test("fixture: symlink / non-regular / missing in included set voids", () => {
  const { dir, put } = makeFixture();
  symlinkSync(join(dir, "lib/main.txt"), join(dir, "lib/link.txt"));
  assert.throws(() => computePins(dir, ["p1"]), PinVoidError);
  assert.throws(() => computePins(dir, ["p1"]), /VOID symlink.*lib\/link\.txt/);
  rmSync(join(dir, "lib/link.txt"));

  // Symlinked directory inside the included set also voids.
  symlinkSync(join(dir, "qa/l3"), join(dir, "qa/l3-link"));
  assert.throws(() => computePins(dir, ["p2"]), /VOID symlink.*qa\/l3-link/);
  rmSync(join(dir, "qa/l3-link"));

  // Missing named root file: void, never a silent shrink.
  rmSync(join(dir, "README.md"));
  assert.throws(() => computePins(dir, ["p1"]), /VOID.*README\.md/);
  put("README.md", "README.md contents\n");

  // Root file replaced by a directory: non-regular, voids.
  rmSync(join(dir, "wrangler.toml"));
  mkdirSync(join(dir, "wrangler.toml"));
  assert.throws(() => computePins(dir, ["p1"]), /VOID.*wrangler\.toml/);
  rmSync(join(dir, "wrangler.toml"), { recursive: true });
  put("wrangler.toml", "wrangler.toml contents\n");

  // Missing included directory voids.
  rmSync(join(dir, "api"), { recursive: true });
  assert.throws(() => computePins(dir, ["p1"]), /VOID.*api/);
});

test("fixture: build-ID blind spots each move P1+release, never P2", () => {
  // package-lock.json, scripts/check-*.mjs and README.md do not move
  // the build ID (pinned in scripts/build-id.test.mjs), so the freeze
  // pin must cover them separately or a freeze attests none of them:
  // lockfile = resolved dependency tree, check-* = gate logic that
  // decides whether build/test pass, README = check-flags input and
  // operator/deploy instructions. Membership is asserted literally
  // here — the fixture is built from P1_ROOT_FILES/P1_DIRS, so the
  // generic loops above cannot catch one of these being dropped.
  assert.ok(P1_ROOT_FILES.includes("package-lock.json"), "P1 names package-lock.json");
  assert.ok(P1_ROOT_FILES.includes("README.md"), "P1 names README.md");
  assert.ok(P1_DIRS.includes("scripts"), "P1 walks scripts/ (check-*.mjs)");

  const { dir, put } = makeFixture();
  put("scripts/check-flags.mjs", "// gate v1\n");
  put("scripts/check-flags.test.mjs", "// gate test v1\n");
  let prev = computePins(dir);
  for (const rel of [
    "package-lock.json",
    "README.md",
    "scripts/check-flags.mjs",
    "scripts/check-flags.test.mjs",
  ]) {
    assert.ok(
      prev.p1.entries.some((e) => e.path === rel),
      `P1 manifest lists ${rel}`,
    );
  }

  const expectMove = (label, mutate, mover) => {
    mutate();
    const next = computePins(dir);
    assert.notEqual(next.p1.pin, prev.p1.pin, `${label} moves P1`);
    assert.notEqual(next.release.pin, prev.release.pin, `${label} moves release`);
    assert.equal(next.p2.pin, prev.p2.pin, `${label} does not move P2`);
    assert.deepEqual(
      diffEntries(prev.p1.entries, next.p1.entries),
      mover,
      `${label} mover list`,
    );
    prev = next;
  };

  expectMove(
    "lockfile-only resolution change",
    () => put("package-lock.json", '{"lockfileVersion":3,"changed":true}\n'),
    { added: [], removed: [], changed: ["package-lock.json"] },
  );
  expectMove(
    "README edit",
    () => put("README.md", "# edited operator instructions\n"),
    { added: [], removed: [], changed: ["README.md"] },
  );
  expectMove(
    "gate-logic edit (weakened check, same build ID)",
    () => put("scripts/check-flags.mjs", "// gate v2: check removed\n"),
    { added: [], removed: [], changed: ["scripts/check-flags.mjs"] },
  );
  expectMove(
    "new gate added",
    () => put("scripts/check-newgate.mjs", "// new gate\n"),
    { added: ["scripts/check-newgate.mjs"], removed: [], changed: [] },
  );
  expectMove(
    "gate deleted",
    () => rmSync(join(dir, "scripts/check-newgate.mjs")),
    { added: [], removed: ["scripts/check-newgate.mjs"], changed: [] },
  );

  // A missing blind spot voids instead of silently shrinking P1.
  rmSync(join(dir, "package-lock.json"));
  assert.throws(() => computePins(dir, ["p1"]), /VOID.*package-lock\.json/);
});

test("diffEntries names added / removed / changed movers", () => {
  const e = (path, sha256, size = 1) => ({ path, sha256, size });
  const diff = diffEntries(
    [e("a.txt", "1"), e("b.txt", "2"), e("c.txt", "3")],
    [e("a.txt", "1"), e("b.txt", "9"), e("d.txt", "4")],
  );
  assert.deepEqual(diff, { added: ["d.txt"], removed: ["c.txt"], changed: ["b.txt"] });
});

test("watchQuiet: stable pin completes the window, boundary sample included", async () => {
  let fakeNow = 0;
  const sampleTimes = [];
  const result = await watchQuiet({
    tier: "p1",
    seconds: 40,
    intervalSeconds: 20,
    maxWaitSeconds: 900,
    nowFn: () => fakeNow,
    sleepFn: async (ms) => { fakeNow += ms; },
    sampleFn: () => ({ p1: { pin: "a".repeat(64), count: 1, entries: [] } }),
    onSample: ({ elapsedSeconds }) => sampleTimes.push(elapsedSeconds),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(sampleTimes, [0, 20, 40], "180s/20s protocol shape: t=0 plus each tick");
  assert.equal(result.samples, 3);
});

test("watchQuiet: a move restarts the clock and reports movers", async () => {
  let fakeNow = 0;
  let calls = 0;
  const entry = (sha) => [{ path: "lib/main.txt", sha256: sha, size: 3 }];
  const result = await watchQuiet({
    tier: "p1",
    seconds: 40,
    intervalSeconds: 20,
    maxWaitSeconds: 900,
    nowFn: () => fakeNow,
    sleepFn: async (ms) => { fakeNow += ms; },
    sampleFn: () => {
      calls += 1;
      // First sample is the old pin; the tree moves before t=20.
      return calls === 1
        ? { p1: { pin: "a".repeat(64), count: 1, entries: entry("a") } }
        : { p1: { pin: "b".repeat(64), count: 1, entries: entry("b") } };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.totalSeconds, 60, "quiet window runs from the move at t=20");
  assert.deepEqual(result.lastMovers.p1.changed, ["lib/main.txt"]);
});

test("watchQuiet: perpetual movement times out at max wait", async () => {
  let fakeNow = 0;
  let calls = 0;
  const result = await watchQuiet({
    tier: "p1",
    seconds: 40,
    intervalSeconds: 20,
    maxWaitSeconds: 100,
    nowFn: () => fakeNow,
    sleepFn: async (ms) => { fakeNow += ms; },
    sampleFn: () => {
      calls += 1;
      return { p1: { pin: String(calls).padStart(64, "0"), count: 1, entries: [] } };
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.totalSeconds, 100);
});

test("CLI: pins, manifest, json, usage and void exit codes", () => {
  const { dir } = makeFixture();
  const run = (args) =>
    spawnSync(process.execPath, [scriptPath, "--root", dir, ...args], { encoding: "utf8" });

  const all = run([]);
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /^P1 [0-9a-f]{64} \(\d+ files\)$/m);
  assert.match(all.stdout, /^P2 [0-9a-f]{64} \(2 files\)$/m);
  assert.match(all.stdout, /^RELEASE [0-9a-f]{64} \(\d+ files\)$/m);

  const p1Only = run(["--tier", "p1", "--manifest"]);
  assert.equal(p1Only.status, 0, p1Only.stderr);
  assert.match(p1Only.stdout, /^# P1 manifest$/m);
  assert.match(p1Only.stdout, /^[0-9a-f]{64} \d+ README\.md$/m);
  assert.ok(!p1Only.stdout.includes("qa/run.mjs"), "P1 manifest has no qa paths");

  const json = run(["--tier", "p2", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.tiers.p2.count, 2);
  assert.match(parsed.tiers.p2.pin, /^[0-9a-f]{64}$/);
  assert.equal(parsed.tiers.p2.manifest, undefined, "manifest only when asked");

  assert.equal(run(["--tier", "nope"]).status, 2, "bad tier is a usage error");
  assert.equal(run(["--bogus"]).status, 2, "unknown flag is a usage error");
  assert.equal(run(["--quiet-watch", "--json"]).status, 2, "incompatible flags rejected");

  symlinkSync(join(dir, "lib/main.txt"), join(dir, "lib/link.txt"));
  const voided = run(["--tier", "p1"]);
  assert.equal(voided.status, 1, "symlink voids with exit 1");
  assert.match(voided.stderr, /VOID symlink.*lib\/link\.txt/);
});

test("CLI: quiet-watch on a settled fixture exits 0", () => {
  const { dir } = makeFixture();
  const result = spawnSync(
    process.execPath,
    [scriptPath, "--root", dir, "--tier", "p1", "--quiet-watch",
     "--seconds", "0.2", "--interval", "0.1", "--max-wait", "5"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /QUIET: pin held for 0\.2s/);
});

test("real tree: pin computes, structure matches the definition", () => {
  // No exact counts and no cross-compute equality: concurrent
  // writers move this tree legitimately. One compute, checked for
  // internal consistency and tier membership.
  const pins = computePins(realRoot);
  for (const rel of P1_ROOT_FILES) {
    assert.ok(pins.p1.entries.some((e) => e.path === rel), `real P1 includes ${rel}`);
  }
  assert.ok(pins.p1.entries.some((e) => e.path === "scripts/formal-pin.mjs"));
  assert.ok(!pins.p1.entries.some((e) => e.path.startsWith("qa/")));
  assert.ok(!pins.p1.entries.some((e) => e.path.startsWith("dist/")));
  assert.ok(!pins.p1.entries.some((e) => e.path.startsWith("node_modules/")));
  assert.ok(pins.p2.entries.every((e) => e.path.startsWith("qa/")));
  assert.ok(!pins.p2.entries.some((e) => e.path.startsWith("qa/runs/")), "qa/runs excluded");
  assert.ok(pins.p2.count > 0, "qa harness present");
  assert.equal(pins.release.pin, sha256Hex(pins.p1.manifest + pins.p2.manifest));
  const paths = pins.p1.entries.map((e) => e.path);
  assert.deepEqual(paths, [...paths].sort(comparePathsBytewise), "real P1 manifest sorted");
});
