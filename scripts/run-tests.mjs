// Default test gate runner — `npm test` runs this.
//
// Enumerates every top-level *.test.mjs in lib/, src/ and scripts/
// (the exact set the old `node --test lib/*.test.mjs src/*.test.mjs
// scripts/*.test.mjs` shell glob produced) and runs them with
// `node --test`, forwarding any extra CLI args (e.g.
// `npm test -- --test-name-pattern=foo`). Fails closed: a missing
// test directory throws, an empty gate refuses to run (spawning
// `node --test` with zero files would trigger Node's own discovery,
// resurrecting quarantined files), nested *.test.mjs under a gate
// dir is an error rather than silently never running, test-like
// non-enumerated names (*.test.pending.mjs, *.spec.mjs, *.test.js,
// test-*.mjs, test.mjs, files under a test/ dir, trailing-dot /
// zero-width / fullwidth-dot variants, ...) and symlinked dirs
// inside a gate dir warn loudly, a top-level symlink/hardlink alias
// of a quarantined file is an error, and forwarded args are
// validated before spawning: glob positionals (Node would expand
// them past the exact-path quarantine guard), a trailing value-flag
// with no value (Node would eat the first gate file as the value,
// shrinking or emptying the gate into discovery), module-loading
// flag values naming a quarantined file (--import/--require/
// --test-global-setup/--test-reporter/...), nonexistent or
// directory positionals, and quarantined positionals are all
// rejected. The child spawn scrubs NODE_TEST_CONTEXT (leaked, it
// makes Node silently skip the whole gate) and refuses a
// NODE_OPTIONS carrying --import/--require/--test-* (the env
// equivalents of the forwarded-arg holes). A QUARANTINED entry
// whose file is missing is warn-only by deliberate choice (stale
// entry vs renamed-away file cannot be distinguished; the warning
// is the tripwire).
//
//   node scripts/run-tests.mjs           run the default gate
//   node scripts/run-tests.mjs --list    dry listing, one file/line
//

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const TEST_DIRS = ["lib", "src", "scripts"];

// Exact repo-relative paths excluded from the default gate. Empty
// in steady state: the audio-breaker wiring scaffold rejoined the
// gate when S2+S3 landed and it passed 12/12. The exclusion/warning
// machinery stays so any future quarantine is exact-path, loud, and
// pinned by scripts/run-tests.test.mjs.
export const QUARANTINED = [];

// Names that look like tests but are not enumerated (*.test.mjs at
// the top level of a gate dir is the only enumerated shape). A
// scaffold renamed to one of these would otherwise vanish silently.
const TEST_LIKE =
  /\.test\.pending\.mjs$|\.spec\.(?:mjs|js|cjs)$|\.test\.(?:js|cjs|ts|mts|cts)$|\.test\.mjs\..+$|\.test\.mjs$/i;
// The last alternative only fires for case variants (*.TEST.mjs):
// exact *.test.mjs is enumerated and filtered out before this test.

function isTestLikeNonEnumerated(name, relDir = "") {
  if (name.endsWith(".test.mjs")) return false; // enumerated shape
  // Normalize away the silent-shrink spellings before matching:
  // fullwidth dots (NFKC), zero-width/format chars, and trailing
  // dots/spaces ("rogue.test.mjs." is not enumerated and Node
  // discovery would not pick it up either — it just vanishes).
  const norm = name
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s.]+$/u, "");
  if (norm.endsWith(".test.mjs")) return true; // normalized-only match
  if (TEST_LIKE.test(norm)) return true;
  // Node test-discovery shapes the gate does not enumerate:
  // test-*.{mjs,js,cjs}, test.{mjs,js,cjs}, and anything under a
  // test/ directory.
  if (/^test(?:-.*)?\.(?:mjs|js|cjs)$/i.test(norm)) return true;
  if (relDir.split("/").includes("test") && /\.(?:mjs|js|cjs)$/i.test(norm)) {
    return true;
  }
  return false;
}

// Identity of a file on disk for alias comparison: realpath catches
// symlink aliases, (dev, ino) catches hardlink aliases. Null when
// the path is not on disk.
function fileIdentity(abs) {
  try {
    const st = statSync(abs);
    return { real: realpathSync(abs), dev: st.dev, ino: st.ino };
  } catch {
    return null;
  }
}

function sameFile(a, b) {
  return a !== null && b !== null &&
    (a.real === b.real || (a.dev === b.dev && a.ino === b.ino));
}

// Sorted repo-relative *.test.mjs paths under TEST_DIRS, split into
// the files the gate runs and the quarantined files it excludes.
// Also reports nested *.test.mjs (in subdirs of a gate dir — never
// enumerated, so main() fails on them), test-like non-enumerated
// names anywhere under a gate dir (main() warns), symlinked dirs
// inside a gate dir (not recursed into, so anything under them
// would silently never run — main() warns), and top-level aliases
// of quarantined files (symlink/hardlink under another gate name —
// main() fails on them, they would run quarantined code). Throws
// if a test directory is missing (fail closed, never shrink the
// gate silently).
export function collectTestFiles(root, quarantined = QUARANTINED) {
  const all = [];
  const nestedTestFiles = [];
  const testLikeNonEnumerated = [];
  const symlinkedDirs = [];
  const walk = (relDir, depth) => {
    for (const entry of readdirSync(join(root, relDir), { withFileTypes: true })) {
      const rel = `${relDir}/${entry.name}`;
      if (entry.name.endsWith(".test.mjs")) {
        // Even a directory with this name is enumerated/nested, so
        // it fails closed instead of being silently walked past.
        if (depth === 0) all.push(rel);
        else nestedTestFiles.push(rel);
      } else if (isTestLikeNonEnumerated(entry.name, relDir)) {
        testLikeNonEnumerated.push(rel);
      }
      if (entry.isDirectory()) {
        walk(rel, depth + 1);
      } else if (entry.isSymbolicLink()) {
        // Dirent.isDirectory() is false for a symlink, so symlinked
        // dirs are never recursed; surface them instead of letting
        // tests under them vanish silently.
        try {
          if (statSync(join(root, rel)).isDirectory()) symlinkedDirs.push(rel);
        } catch { /* broken symlink: enumerated name still fails in Node */ }
      }
    }
  };
  for (const dir of TEST_DIRS) walk(dir, 0); // throws if missing
  all.sort();
  nestedTestFiles.sort();
  testLikeNonEnumerated.sort();
  symlinkedDirs.sort();
  const quarantinedSet = new Set(quarantined);
  const quarantinedIds = quarantined
    .map((f) => ({ file: f, id: fileIdentity(join(root, f)) }))
    .filter((q) => q.id !== null);
  const quarantinedAliases = [];
  for (const f of all) {
    if (quarantinedSet.has(f)) continue;
    const id = fileIdentity(join(root, f));
    const hit = quarantinedIds.find((q) => sameFile(id, q.id));
    if (hit) quarantinedAliases.push({ file: f, of: hit.file });
  }
  return {
    files: all.filter((f) => !quarantinedSet.has(f)),
    excluded: all.filter((f) => quarantinedSet.has(f)),
    // Listed in QUARANTINED but not on disk: stale entry, warn only
    // (deliberate; see banner).
    missingQuarantined: quarantined.filter((f) => !existsSync(join(root, f))),
    nestedTestFiles,
    testLikeNonEnumerated,
    symlinkedDirs,
    quarantinedAliases,
  };
}

// Forwarded flags whose following argument is a value, not a
// positional test path. Complete for Node 24's --test surface plus
// the module-loading flags: a value-flag missing from this set has
// its value misread as a positional (false quarantine hits), and a
// trailing value-flag with no value at all makes Node eat the
// first gate file as the value (silent shrink / empty-gate
// discovery), so validateForwardedArgs rejects that shape.
const VALUE_FLAGS = new Set([
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-timeout",
  "--test-concurrency",
  "--test-shard",
  "--test-global-setup",
  "--test-rerun-failures",
  "--test-random-seed",
  "--test-isolation",
  "--test-coverage-lines",
  "--test-coverage-functions",
  "--test-coverage-branches",
  "--test-coverage-exclude",
  "--test-coverage-include",
  "--experimental-test-tag-filter",
  "--import",
  "--require",
  "-r",
  "--loader",
  "--experimental-loader",
  "--conditions",
  "-C",
]);

// Value flags whose value Node loads as a module (or, for
// reporter-destination / rerun-failures, writes to): the value
// must be inspected against QUARANTINED, not skipped as inert.
const INSPECTED_VALUE_FLAGS = new Set([
  "--import",
  "--require",
  "-r",
  "--loader",
  "--experimental-loader",
  "--test-global-setup",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-rerun-failures",
]);

// True when a forwarded value (positional or flag value) names a
// quarantined file: exact resolved path, symlink alias (realpath),
// or hardlink alias (dev+ino). The gate spawns with cwd=root, so
// relative values resolve against root.
function namesQuarantined(value, root, quarantinedAbs, quarantinedIds) {
  if (quarantinedAbs.size === 0) return false;
  let v = value;
  if (v.startsWith("file://")) {
    try { v = fileURLToPath(v); } catch { /* keep raw; existence check decides */ }
  }
  const abs = isAbsolute(v) ? resolve(v) : resolve(root, v);
  if (quarantinedAbs.has(abs)) return true;
  const id = fileIdentity(abs);
  return quarantinedIds.some((q) => sameFile(id, q));
}

// Scan forwarded args once, collecting both the args that name a
// quarantined file (positionals and inspected flag values) and
// every fail-open shape main() must reject before spawning.
function scanForwarded(forwarded, root, quarantined) {
  const quarantinedAbs = new Set(quarantined.map((f) => resolve(root, f)));
  const quarantinedIds = [...quarantinedAbs]
    .map((abs) => fileIdentity(abs))
    .filter((id) => id !== null);
  const hits = [];
  const errors = [];
  let positionalOnly = false;
  for (let i = 0; i < forwarded.length; i++) {
    const arg = forwarded[i];
    if (!positionalOnly && arg === "--") { positionalOnly = true; continue; }
    if (!positionalOnly && arg.startsWith("-") && arg !== "-") {
      const eq = arg.indexOf("=");
      let flag = eq === -1 ? arg : arg.slice(0, eq);
      let value = eq === -1 ? undefined : arg.slice(eq + 1);
      if (value === undefined && arg.startsWith("-r") && arg.length > 2) {
        flag = "-r"; // attached form: -r./lib/q.test.mjs
        value = arg.slice(2);
      }
      if (VALUE_FLAGS.has(flag)) {
        if (value === undefined) {
          if (i + 1 >= forwarded.length || forwarded[i + 1] === "--") {
            errors.push(
              `forwarded flag ${flag} requires a value — refusing to let ` +
              `Node take the first gate file as its value`,
            );
            continue;
          }
          value = forwarded[++i];
        }
        if (INSPECTED_VALUE_FLAGS.has(flag) &&
            namesQuarantined(value, root, quarantinedAbs, quarantinedIds)) {
          hits.push(value);
          errors.push(
            `forwarded flag ${flag} names a quarantined file, ` +
            `refusing to load it into the gate: ${value}`,
          );
        }
      }
      // Other flags are boolean or Node rejects them itself.
      continue;
    }
    // Positional: Node expands globs past the exact-path guard,
    // silently ignores nonexistent paths, and errors obscurely on
    // directories — reject all three shapes explicitly.
    if (/[*?[{]/.test(arg)) {
      errors.push(
        `forwarded argument contains glob characters, refusing to let ` +
        `Node expand it past the quarantine guard: ${arg} — ` +
        `name test files explicitly`,
      );
    } else if (namesQuarantined(arg, root, quarantinedAbs, quarantinedIds)) {
      hits.push(arg);
      errors.push(
        `forwarded argument names a quarantined file, ` +
        `refusing to re-add it to the gate: ${arg}`,
      );
    } else {
      const abs = isAbsolute(arg) ? resolve(arg) : resolve(root, arg);
      if (!existsSync(abs)) {
        errors.push(
          `forwarded argument does not exist, refusing to silently ` +
          `skip it: ${arg}`,
        );
      } else if (statSync(abs).isDirectory()) {
        errors.push(
          `forwarded argument is a directory, refusing to let Node ` +
          `discover tests under it: ${arg}`,
        );
      }
    }
  }
  return { hits, errors };
}

// Forwarded args that resolve to a QUARANTINED path, including
// symlink/hardlink aliases and inspected flag values. Returns the
// offending values as given.
export function findQuarantinedForwarded(forwarded, root, quarantined = QUARANTINED) {
  if (quarantined.length === 0) return [];
  return scanForwarded(forwarded, root, quarantined).hits;
}

// Every reason the forwarded args must not reach `node --test`.
// Empty array = safe to spawn.
export function validateForwardedArgs(forwarded, root, quarantined = QUARANTINED) {
  return scanForwarded(forwarded, root, quarantined).errors;
}

// NODE_OPTIONS tokens that would load modules into, or filter, the
// gate spawn — the env equivalents of the forwarded-arg holes.
// Inert options (e.g. --max-old-space-size) pass through.
export function findDangerousNodeOptions(nodeOptions) {
  if (!nodeOptions) return [];
  return nodeOptions.split(/\s+/).filter((token) =>
    /^--(?:import|require|loader|experimental-loader|eval|print|test-.*|experimental-test-tag-filter)(?:=|$)/.test(token) ||
    token === "-r" || /^-r./.test(token) || token === "-e" || token === "-p",
  );
}

// True when this module is the process entry point, including when
// invoked through a symlink (argv[1] is the link, import.meta.url
// resolves to the real file — a plain string compare silently ran
// nothing and exited 0).
export function isMainEntry(argv1, selfPath = fileURLToPath(import.meta.url)) {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(selfPath);
  } catch {
    return resolve(argv1) === resolve(selfPath);
  }
}

function main(argv) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const {
    files, excluded, missingQuarantined, nestedTestFiles,
    testLikeNonEnumerated, symlinkedDirs, quarantinedAliases,
  } = collectTestFiles(root);
  for (const f of excluded) {
    process.stderr.write(
      `run-tests: QUARANTINED from default gate (red-first, S2+S3 wiring pending): ${f}\n` +
      `run-tests: run it explicitly with: npm run test:breaker-wiring\n`,
    );
  }
  for (const f of missingQuarantined) {
    process.stderr.write(
      `run-tests: WARNING quarantined file not on disk: ${f} — ` +
      `remove its QUARANTINED entry in scripts/run-tests.mjs\n`,
    );
  }
  for (const f of testLikeNonEnumerated) {
    process.stderr.write(
      `run-tests: WARNING test-like file not in default gate (only top-level ` +
      `*.test.mjs in ${TEST_DIRS.join("/ ")} runs): ${f}\n`,
    );
  }
  for (const f of symlinkedDirs) {
    process.stderr.write(
      `run-tests: WARNING symlinked directory inside a gate dir is not ` +
      `recursed into, tests under it would never run: ${f}\n`,
    );
  }
  if (nestedTestFiles.length > 0) {
    for (const f of nestedTestFiles) {
      process.stderr.write(
        `run-tests: ERROR nested test file would never run (gate is top-level ` +
        `only): ${f} — move it to the top of its gate dir\n`,
      );
    }
    return 1;
  }
  if (quarantinedAliases.length > 0) {
    for (const { file, of } of quarantinedAliases) {
      process.stderr.write(
        `run-tests: ERROR quarantined file reachable under another gate ` +
        `name (symlink/hardlink alias), refusing to run it: ${file} -> ${of}\n`,
      );
    }
    return 1;
  }
  if (files.length === 0) {
    process.stderr.write(
      "run-tests: ERROR no test files in gate — refusing to run " +
      "(node --test with no files would discover tests itself, " +
      "including quarantined ones)\n",
    );
    return 1;
  }
  const listOnly = argv.includes("--list");
  const forwarded = argv.filter((a) => a !== "--list");
  if (listOnly) {
    if (forwarded.length > 0) {
      process.stderr.write(
        `run-tests: ERROR --list takes no other arguments, got: ${forwarded.join(" ")}\n`,
      );
      return 1;
    }
    process.stdout.write(files.join("\n") + "\n");
    return 0;
  }
  const forwardedErrors = validateForwardedArgs(forwarded, root);
  if (forwardedErrors.length > 0) {
    for (const e of forwardedErrors) {
      process.stderr.write(`run-tests: ERROR ${e}\n`);
    }
    return 1;
  }
  const dangerousNodeOptions = findDangerousNodeOptions(process.env.NODE_OPTIONS);
  if (dangerousNodeOptions.length > 0) {
    process.stderr.write(
      `run-tests: ERROR NODE_OPTIONS would load modules into or filter ` +
      `the gate, refusing to spawn: ${dangerousNodeOptions.join(" ")}\n`,
    );
    return 1;
  }
  // A leaked NODE_TEST_CONTEXT makes Node silently skip the whole
  // gate ("run() is being called recursively"); scrub it so the
  // gate always actually runs.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    ["--test", ...forwarded, ...files],
    { cwd: root, stdio: "inherit", env },
  );
  if (result.error) throw result.error;
  if (result.signal) {
    process.kill(process.pid, result.signal);
    return 1;
  }
  return result.status ?? 1;
}

if (isMainEntry(process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
