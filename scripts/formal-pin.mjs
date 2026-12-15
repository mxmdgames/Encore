// Encore formal pin tool (P1/P2 two-tier tree pin).
//
// Implements zz-formal-pin-definition-0119.md (encore/swarm100/):
// pin exactly the inputs that can change the result being claimed,
// in two tiers, excluding generated scratch (qa/runs/ above all).
// Isolated tool: NOT wired into `npm test`, `npm run build`, or any
// gate yet, and no npm script points at it (package.json is itself
// a P1 input; wiring is a separate parent decision).
//
//   node scripts/formal-pin.mjs                 P1 + P2 + release pins
//   node scripts/formal-pin.mjs --tier p1       core pin only
//   node scripts/formal-pin.mjs --manifest      also print manifest(s)
//   node scripts/formal-pin.mjs --json          machine-readable pins
//   node scripts/formal-pin.mjs --root <dir>    pin another tree
//   node scripts/formal-pin.mjs --quiet-watch   180s quiet window,
//                                               sampled every 20s
//     [--seconds N] [--interval N] [--max-wait N] [--tier p1|p2|all]
//
// Tiers:
//   P1 (core)    the 12 named root files below (README.md,
//                .env.example, .dev.vars.example and .gitignore are
//                real test inputs — scripts/check-flags.test.mjs
//                reads all four) plus every regular file under
//                api/ functions/ lib/ public/ scripts/ src/.
//                Gate for a formal pinned `npm test` / build claim.
//   P2 (QA)      every regular file under qa/ EXCEPT qa/runs/**
//                (run output: screenshots, browser profiles, DB
//                journals, scratch tree copies). Gate only for
//                qa l2/l3/unit claims; a P2 move does not void a
//                P1 claim and vice versa.
//   RELEASE      SHA-256 of (P1 manifest bytes + P2 manifest
//                bytes), quoted when claiming the whole tree.
//
// Build-ID blind spots are P1 on purpose (zz-buildid-blindspots-0137):
// package-lock.json, scripts/check-*.mjs and README.md do NOT move
// the build ID (scripts/build-id.mjs hashes shipped source only;
// only scripts/build-id.mjs itself and the package.json wiring of
// the gates are inputs). Each can still change the claimed result —
// lockfile: the resolved dependency tree a fresh install builds
// from; check-*: the gate logic deciding whether build/test pass
// (a weakened check ships under the same ID); README: a check-flags
// input and the operator/deploy instructions. So a freeze claim
// must quote the P1 (or release) pin ALONGSIDE the build ID: a
// green `build-id --check` alone attests none of the three. Do not
// close the gap by hashing them into the build ID — docs/gate
// churn would re-mint the shipped ID. Explicit per-file tests:
// "build-ID blind spots" in scripts/build-id.test.mjs (ID unmoved)
// and scripts/formal-pin.test.mjs (P1+release move, P2 does not).
//
// Manifest: one line per included file, sorted bytewise by POSIX
// relative path: `<sha256-hex> <size-bytes> <relative-path>\n`.
// Pin = SHA-256 of the manifest bytes, quoted in full hex with the
// file count. Content only: mtime/owner/mode are excluded, so a
// touch or identical-bytes rewrite is not a move; path and size
// are in the line, so renames/additions/deletions all move it.
//
// Excluded scratch (never hashed): qa/runs/**, dist/, dist-ssr/,
// node_modules/, .wrangler/ and other tool state, real secrets
// (.env, .dev.vars — hashing them would create a guessing oracle),
// *.log/*.db litter, reports (they live in encore/swarm100/,
// outside this tree), and empty directories. Root inclusion is an
// allowlist of the 12 named files, so root litter and root secrets
// are excluded by construction — and a NEW root file is not pinned
// until it is added to P1_ROOT_FILES deliberately.
//
// Dot-entry rule (clarification of the 0119 definition, which
// counts P2 as the 22 harness files): inside the included
// directories, dot-prefixed entries are excluded as scratch/tool
// state — e.g. an L3 run's qa/.tmp-<pid>/ Chromium profile, which
// sits outside qa/runs/ and contains symlinks. This mirrors
// scripts/build-id.mjs (dotfiles are not shipped source and may
// hold secrets), with the same public/.well-known/ exception.
// The explicitly named root dotfiles (.gitignore, .nvmrc,
// .env.example, .dev.vars.example) ARE pinned. Consequence: a
// legitimate dotfile fixture added under lib/ etc. would not be
// pinned; name it without the dot or amend this rule deliberately.
//
// Void conditions (refuse, never follow): a symlink, unreadable
// file, or non-regular file (FIFO/socket/device) inside the
// included set, a missing named root file, or a missing included
// directory. Any of these exits non-zero with a VOID message —
// the attempt is not a formal pin, exactly as build-id.mjs
// refuses symlink inputs.
//
// Quiet-watch implements the 0119 run protocol's window: sample
// the pin(s) every --interval seconds (default 20) until they have
// held identical for --seconds (default 180, samples include t=0
// and the final sample). A move restarts the clock and prints the
// mover list (added/removed/changed paths); if no quiet window
// completes within --max-wait seconds (default 900 = 15 min),
// exit 1 — report NOT RUN, do not shorten the window ad hoc.
// Watch --tier p1 for an `npm test` claim so qa harness edits do
// not restart a window they cannot affect. Note the tool cannot
// see concurrent build/dev/test processes; the protocol's
// no-concurrent-writer condition is still the operator's check.
//
// Caveat: a file being written at the instant it is read can be
// hashed torn. That is what the quiet window + pre/post bracket
// are for; a single pin computation on a churning tree is a
// snapshot claim about the bytes read, nothing more.

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// The 12 root files that are test/build inputs (0119 inventory).
// Allowlist, not "every root file": root secrets (.env, .dev.vars)
// and root litter (zz-*.md, *.log, served.html) must never hash.
export const P1_ROOT_FILES = [
  ".dev.vars.example",
  ".env.example",
  ".gitignore",
  ".nvmrc",
  "README.md",
  "index.html",
  "package-lock.json",
  "package.json",
  "tsconfig.json",
  "vercel.json",
  "vite.config.js",
  "wrangler.toml",
];

// Every regular file under these is P1, recursively — an allowlist
// of directories, not filenames, so a module/test added mid-window
// moves the pin. Includes *.test.mjs, *.vectors.json, the pending
// quarantine file, and the generated build-id outputs (runtime/
// test inputs; a concurrent build regenerating them SHOULD move
// the pin — that is the tree-not-settled signal).
export const P1_DIRS = ["api", "functions", "lib", "public", "scripts", "src"];

// P2 is qa/** minus this one subtree.
export const P2_DIR = "qa";
export const P2_EXCLUDED = "qa/runs";

export class PinVoidError extends Error {
  constructor(message) {
    super(message);
    this.name = "PinVoidError";
  }
}

function toPosix(p) {
  return sep === "/" ? p : p.split(sep).join("/");
}

// Bytewise (UTF-8) path ordering, as the definition specifies.
// Plain string sort is UTF-16 code-unit order; identical for ASCII
// paths, different for some non-ASCII ones.
export function comparePathsBytewise(a, b) {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function lstatOrVoid(abs, relPosix) {
  try {
    return lstatSync(abs);
  } catch (err) {
    throw new PinVoidError(
      `formal-pin: VOID cannot stat included path ${relPosix}: ${err?.code ?? err}`,
    );
  }
}

// Validate one included file: regular file, never a symlink.
function assertRegularFile(abs, relPosix) {
  const st = lstatOrVoid(abs, relPosix);
  if (st.isSymbolicLink()) {
    throw new PinVoidError(
      `formal-pin: VOID symlink in included set: ${relPosix} (refusing to follow)`,
    );
  }
  if (!st.isFile()) {
    throw new PinVoidError(
      `formal-pin: VOID included path is not a regular file: ${relPosix}`,
    );
  }
}

// Recursively collect included files under one directory.
// `excludeRel` (P2's qa/runs) is skipped whatever it is — file,
// dir, or symlink; scratch is never followed and never voids.
function walkDir(root, dirRel, excludeRel, out) {
  const absDir = join(root, dirRel);
  const st = lstatOrVoid(absDir, dirRel);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new PinVoidError(
      `formal-pin: VOID included path is not a directory: ${dirRel}`,
    );
  }
  const walk = (abs) => {
    let names;
    try {
      names = readdirSync(abs);
    } catch (err) {
      throw new PinVoidError(
        `formal-pin: VOID cannot read included directory ${toPosix(relative(root, abs))}: ${err?.code ?? err}`,
      );
    }
    for (const name of names) {
      const childAbs = join(abs, name);
      const relPosix = toPosix(relative(root, childAbs));
      if (excludeRel !== null && relPosix === excludeRel) continue;
      // Dot-prefixed entries are scratch/tool state (see header),
      // except the one legitimate shipped dot-dir.
      if (name.startsWith(".") && relPosix !== "public/.well-known") continue;
      const childSt = lstatOrVoid(childAbs, relPosix);
      if (childSt.isSymbolicLink()) {
        throw new PinVoidError(
          `formal-pin: VOID symlink in included set: ${relPosix} (refusing to follow)`,
        );
      }
      if (childSt.isDirectory()) {
        walk(childAbs);
      } else if (childSt.isFile()) {
        out.push(relPosix);
      } else {
        throw new PinVoidError(
          `formal-pin: VOID non-regular file in included set: ${relPosix}`,
        );
      }
    }
  };
  walk(absDir);
}

// Sorted POSIX relative paths included in one tier ("p1" | "p2").
// Throws PinVoidError on any void condition; a missing named root
// file or included directory is a void, never a silent shrink.
export function collectTierFiles(root, tier) {
  const files = [];
  if (tier === "p1") {
    for (const rel of P1_ROOT_FILES) {
      assertRegularFile(join(root, rel), rel);
      files.push(rel);
    }
    for (const dir of P1_DIRS) walkDir(root, dir, null, files);
  } else if (tier === "p2") {
    walkDir(root, P2_DIR, P2_EXCLUDED, files);
  } else {
    throw new Error(`formal-pin: unknown tier: ${tier}`);
  }
  files.sort(comparePathsBytewise);
  return files;
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

// Manifest + pin for an explicit sorted file list. Size comes from
// the bytes actually read (not stat), so a line never pairs a hash
// of one version with the size of another.
export function manifestForFiles(root, files) {
  const entries = [];
  let manifest = "";
  for (const relPosix of files) {
    let bytes;
    try {
      bytes = readFileSync(join(root, relPosix));
    } catch (err) {
      throw new PinVoidError(
        `formal-pin: VOID cannot read included file ${relPosix}: ${err?.code ?? err}`,
      );
    }
    const entry = { path: relPosix, size: bytes.length, sha256: sha256Hex(bytes) };
    entries.push(entry);
    manifest += `${entry.sha256} ${entry.size} ${entry.path}\n`;
  }
  return { entries, manifest, pin: sha256Hex(Buffer.from(manifest, "utf8")), count: entries.length };
}

// Compute the requested tiers. `tiers` is a subset of
// ["p1", "p2", "release"]; release internally needs both manifests
// even if only the release pin is quoted. Returns an object keyed
// by tier: { pin, count, manifest, entries }.
export function computePins(root, tiers = ["p1", "p2", "release"]) {
  const want = new Set(tiers);
  const out = {};
  let p1 = null;
  let p2 = null;
  if (want.has("p1") || want.has("release")) {
    p1 = manifestForFiles(root, collectTierFiles(root, "p1"));
    if (want.has("p1")) out.p1 = p1;
  }
  if (want.has("p2") || want.has("release")) {
    p2 = manifestForFiles(root, collectTierFiles(root, "p2"));
    if (want.has("p2")) out.p2 = p2;
  }
  if (want.has("release")) {
    const manifest = p1.manifest + p2.manifest;
    out.release = {
      entries: [...p1.entries, ...p2.entries],
      manifest,
      pin: sha256Hex(Buffer.from(manifest, "utf8")),
      count: p1.count + p2.count,
    };
  }
  return out;
}

// Path-level diff between two entry lists (mover list for a pin
// that moved): added / removed / changed (hash or size differs).
export function diffEntries(before, after) {
  const beforeMap = new Map(before.map((e) => [e.path, e]));
  const afterMap = new Map(after.map((e) => [e.path, e]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const [path, entry] of afterMap) {
    const prev = beforeMap.get(path);
    if (!prev) added.push(path);
    else if (prev.sha256 !== entry.sha256 || prev.size !== entry.size) changed.push(path);
  }
  for (const path of beforeMap.keys()) {
    if (!afterMap.has(path)) removed.push(path);
  }
  added.sort(comparePathsBytewise);
  removed.sort(comparePathsBytewise);
  changed.sort(comparePathsBytewise);
  return { added, removed, changed };
}

function tiersForWatch(tier) {
  if (tier === "p1") return ["p1"];
  if (tier === "p2") return ["p2"];
  return ["p1", "p2", "release"]; // "all"
}

// Quiet-window watch (0119 protocol): sample until the watched
// pin(s) hold identical for `seconds`, restarting the clock (and
// reporting movers) on any move; give up after `maxWaitSeconds`.
// sampleFn/sleepFn/nowFn are injectable for deterministic tests.
// Resolves { ok, samples, totalSeconds, pins, lastMovers } —
// ok=false means no quiet window completed within the max wait.
export async function watchQuiet({
  root,
  tier = "all",
  seconds = 180,
  intervalSeconds = 20,
  maxWaitSeconds = 900,
  sampleFn = null,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  nowFn = () => Date.now(),
  onSample = () => {},
} = {}) {
  const tiers = tiersForWatch(tier);
  const sample = sampleFn ?? (() => computePins(root, tiers));
  const startMs = nowFn();
  let quietStartMs = startMs;
  // Sample ticks are scheduled from the quiet-window start, not
  // "sleep interval after each compute", so compute time does not
  // drift the 20s cadence.
  let nextTickMs = startMs + intervalSeconds * 1000;
  let baseline = sample();
  let samples = 1;
  let lastMovers = null;
  onSample({ elapsedSeconds: 0, pins: baseline, moved: false, movers: null });

  for (;;) {
    const nowMs = nowFn();
    const elapsed = (nowMs - startMs) / 1000;
    const quietFor = (nowMs - quietStartMs) / 1000;
    if (quietFor >= seconds) {
      return { ok: true, samples, totalSeconds: elapsed, pins: baseline, lastMovers };
    }
    if (elapsed >= maxWaitSeconds) {
      return { ok: false, samples, totalSeconds: elapsed, pins: baseline, lastMovers };
    }
    // Sleep to the next sample tick, but never past the moment the
    // quiet window completes or the max wait expires, so the final
    // sample lands exactly on the boundary (180s/20s = 10 samples
    // including t=0, per protocol).
    const wakeMs = Math.min(
      nextTickMs,
      quietStartMs + seconds * 1000,
      startMs + maxWaitSeconds * 1000,
    );
    await sleepFn(Math.max(0, wakeMs - nowMs));
    const current = sample();
    samples += 1;
    const moved = tiers.some((t) => current[t].pin !== baseline[t].pin);
    const afterMs = nowFn();
    const elapsedAfter = (afterMs - startMs) / 1000;
    if (moved) {
      const movers = {};
      for (const t of tiers) {
        if (current[t].pin !== baseline[t].pin) {
          movers[t] = diffEntries(baseline[t].entries, current[t].entries);
        }
      }
      lastMovers = movers;
      baseline = current;
      quietStartMs = afterMs;
      nextTickMs = afterMs + intervalSeconds * 1000;
      onSample({ elapsedSeconds: elapsedAfter, pins: current, moved: true, movers });
    } else {
      // Advance the tick schedule past now, preserving phase; a
      // compute overrun skips missed ticks instead of bursting.
      while (nextTickMs <= afterMs) nextTickMs += intervalSeconds * 1000;
      onSample({ elapsedSeconds: elapsedAfter, pins: current, moved: false, movers: null });
    }
  }
}

const USAGE =
  "usage: node scripts/formal-pin.mjs [--root <dir>] [--tier p1|p2|release|all]\n" +
  "                                   [--manifest] [--json]\n" +
  "                                   [--quiet-watch [--seconds N] [--interval N]\n" +
  "                                                  [--max-wait N]]\n";

function pinLine(label, result) {
  return `${label} ${result.pin} (${result.count} files)`;
}

export async function main(argv = process.argv.slice(2)) {
  let root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  let tier = "all";
  let showManifest = false;
  let asJson = false;
  let quietWatch = false;
  let seconds = 180;
  let intervalSeconds = 20;
  let maxWaitSeconds = 900;

  const numberArg = (flag, value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error(`formal-pin: ${flag} needs a positive number, got: ${value}`);
    }
    return n;
  };

  try {
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === "--root" && i + 1 < argv.length) root = resolve(argv[++i]);
      else if (arg === "--tier" && i + 1 < argv.length) tier = argv[++i];
      else if (arg === "--manifest") showManifest = true;
      else if (arg === "--json") asJson = true;
      else if (arg === "--quiet-watch") quietWatch = true;
      else if (arg === "--seconds" && i + 1 < argv.length) seconds = numberArg(arg, argv[++i]);
      else if (arg === "--interval" && i + 1 < argv.length) intervalSeconds = numberArg(arg, argv[++i]);
      else if (arg === "--max-wait" && i + 1 < argv.length) maxWaitSeconds = numberArg(arg, argv[++i]);
      else if (arg === "--help" || arg === "-h") {
        process.stdout.write(USAGE);
        return 0;
      } else {
        process.stderr.write(`formal-pin: unknown argument: ${arg}\n${USAGE}`);
        return 2;
      }
    }
    if (!["p1", "p2", "release", "all"].includes(tier)) {
      process.stderr.write(`formal-pin: --tier must be p1|p2|release|all, got: ${tier}\n${USAGE}`);
      return 2;
    }
    if (quietWatch && tier === "release") {
      // Watching release alone hides which tier moved; watch all
      // (release is derived from P1+P2) or one tier explicitly.
      process.stderr.write("formal-pin: --quiet-watch --tier release is not supported; use all, p1, or p2\n");
      return 2;
    }
    if (quietWatch && asJson) {
      process.stderr.write("formal-pin: --quiet-watch and --json cannot be combined\n");
      return 2;
    }
    if (quietWatch && maxWaitSeconds < seconds) {
      process.stderr.write("formal-pin: --max-wait must be at least --seconds\n");
      return 2;
    }

    if (quietWatch) {
      const labels = { p1: "P1", p2: "P2", release: "RELEASE" };
      const result = await watchQuiet({
        root,
        tier,
        seconds,
        intervalSeconds,
        maxWaitSeconds,
        onSample: ({ elapsedSeconds, pins, moved, movers }) => {
          const parts = Object.keys(pins).map((t) => pinLine(labels[t], pins[t]));
          process.stdout.write(`[+${elapsedSeconds.toFixed(1)}s] ${parts.join("  ")}${moved ? "  MOVED — quiet clock restarted" : ""}\n`);
          if (moved && movers) {
            for (const [t, diff] of Object.entries(movers)) {
              for (const p of diff.added) process.stdout.write(`  ${labels[t]} added: ${p}\n`);
              for (const p of diff.removed) process.stdout.write(`  ${labels[t]} removed: ${p}\n`);
              for (const p of diff.changed) process.stdout.write(`  ${labels[t]} changed: ${p}\n`);
            }
          }
        },
      });
      if (result.ok) {
        process.stdout.write(
          `QUIET: pin held for ${seconds}s (${result.samples} samples, ${result.totalSeconds.toFixed(1)}s total)\n`,
        );
        return 0;
      }
      process.stdout.write(
        `NOT QUIET: no ${seconds}s window within ${maxWaitSeconds}s max wait ` +
          `(${result.samples} samples) — report NOT RUN with the mover list above\n`,
      );
      return 1;
    }

    const tiers = tier === "all" ? ["p1", "p2", "release"] : [tier];
    const pins = computePins(root, tiers);
    if (asJson) {
      const out = { root, tiers: {} };
      for (const t of tiers) {
        out.tiers[t] = { pin: pins[t].pin, count: pins[t].count };
        if (showManifest) out.tiers[t].manifest = pins[t].manifest;
      }
      process.stdout.write(JSON.stringify(out, null, 2) + "\n");
      return 0;
    }
    const labels = { p1: "P1", p2: "P2", release: "RELEASE" };
    for (const t of tiers) process.stdout.write(pinLine(labels[t], pins[t]) + "\n");
    if (showManifest) {
      for (const t of tiers) {
        process.stdout.write(`# ${labels[t]} manifest\n`);
        process.stdout.write(pins[t].manifest);
      }
    }
    return 0;
  } catch (err) {
    if (err instanceof PinVoidError) {
      process.stderr.write(`${err.message}\n`);
      return 1;
    }
    process.stderr.write(`formal-pin: FAIL — ${err?.message ?? String(err)}\n`);
    return 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await main();
}
