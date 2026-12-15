// Encore build-ID generator (own-origin hosting tree).
//
// Implements the build-id spec (zz-build-id.md / build-id.md) adapted to
// this tree's layout. Zero dependencies; Node 24 (see .nvmrc) or Bun.
//
//   node scripts/build-id.mjs           generate (write outputs if changed)
//   node scripts/build-id.mjs --check   read-only release gate: recompute,
//                                       exit non-zero if any output is
//                                       stale or missing
//   node scripts/build-id.mjs --root D  operate on tree D (tests/fixtures);
//                                       default is this script's parent dir
//
// The ID is `encore-{YYYYMMDD}-{hash12}`: UTC date + first 12 hex of
// SHA-256 over the shipped source (sorted POSIX relative paths, each file
// framed as path + NUL + byteLength + NUL + bytes + NUL). Equality
// comparison only, never ordering. Generated, never hand-bumped: there is
// no dev/unknown/empty fallback — any unreadable input or unwritable
// output fails the build.
//
// Reproducibility: if the recomputed hash12 equals the hash in the
// existing generated outputs, the existing full ID (including its date)
// is kept and nothing is rewritten. Same source => same ID even across
// midnight; any shipped-byte change => new hash => new ID dated that day.

import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const BUILD_ID_RE = /^encore-(\d{8})-([0-9a-f]{12})$/;

// Shipped source in this tree (spec §2 include list, hosting layout):
// client (src/ + index.html), server (api/ + functions/ + lib/), static
// root (public/), and the build/deploy config that shapes the output.
// scripts/build-id.mjs itself is included, like client/build.mjs was in
// the artifact tree. README/docs, .gitignore, package-lock.json, and
// *.test.* files are not shipped and are not hash inputs.
const INPUT_DIRS = ["src", "api", "functions", "lib", "public"];
const INPUT_FILES = [
  "index.html",
  "vite.config.js",
  "package.json",
  "vercel.json",
  "wrangler.toml",
  "tsconfig.json",
  "scripts/build-id.mjs",
];

// Generated outputs — never hash inputs (self-reference), never hand-edited.
// Two module copies because client (TS) and server (plain JS in lib/,
// imported by both api/ and functions/) cannot share one file; both are
// emitted by the same run from the same computed ID, so they cannot drift
// by hand. public/version.json is copied by Vite to dist/version.json,
// i.e. GET /version.json on the own origin.
export const OUTPUTS = [
  "src/build-id.generated.ts",
  "lib/build-id.generated.js",
  "public/version.json",
];
const OUTPUT_SET = new Set(OUTPUTS);

const EXCLUDED_SEGMENTS = new Set(["dist", "dist-cvm", "node_modules", ".wrangler"]);

function isExcluded(relPosix) {
  if (OUTPUT_SET.has(relPosix)) return true;
  const segments = relPosix.split("/");
  for (const segment of segments) {
    if (EXCLUDED_SEGMENTS.has(segment)) return true;
    // Dotfiles/dot-dirs are not shipped source (and may hold secrets);
    // .well-known/ is the one legitimate shipped exception.
    if (segment.startsWith(".") && segment !== ".well-known") return true;
  }
  const base = segments[segments.length - 1];
  if (/\.test\.(mjs|js|ts|tsx)$/.test(base)) return true;
  if (base.endsWith(".tsbuildinfo")) return true;
  if (base.startsWith("app.db")) return true;
  return false;
}

function toPosix(p) {
  return sep === "/" ? p : p.split(sep).join("/");
}

// Sorted POSIX relative paths of every hash input under root.
// Throws (no fallback ID) if a required input is missing, unreadable,
// or a symlink — hashing through a symlink could pull in files outside
// the tree that the deploy never ships.
export function collectInputFiles(root) {
  const files = [];
  const addFile = (abs, relPosix) => {
    const st = lstatSync(abs); // throws if missing/unreadable: intended
    if (st.isSymbolicLink()) {
      throw new Error(`build-id: refusing to hash symlink input ${relPosix}`);
    }
    if (!st.isFile()) {
      throw new Error(`build-id: hash input is not a regular file: ${relPosix}`);
    }
    files.push(relPosix);
  };

  for (const rel of INPUT_FILES) addFile(join(root, rel), rel);

  for (const dir of INPUT_DIRS) {
    const absDir = join(root, dir);
    const st = lstatSync(absDir); // throws if missing: intended
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`build-id: hash input is not a directory: ${dir}`);
    }
    const walk = (abs) => {
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        const childAbs = join(abs, entry.name);
        const relPosix = toPosix(relative(root, childAbs));
        if (entry.isSymbolicLink()) {
          if (!isExcluded(relPosix)) {
            throw new Error(`build-id: refusing to hash symlink input ${relPosix}`);
          }
          continue;
        }
        if (entry.isDirectory()) {
          if (!isExcluded(relPosix)) walk(childAbs);
        } else if (entry.isFile()) {
          if (!isExcluded(relPosix)) addFile(childAbs, relPosix);
        }
        // Sockets/FIFOs/devices under shipped dirs are ignored: they are
        // never deployable source.
      }
    };
    walk(absDir);
  }

  files.sort();
  if (files.length === 0) throw new Error("build-id: no hash inputs found");
  return files;
}

export function computeHash12(root, files = collectInputFiles(root)) {
  const hash = createHash("sha256");
  for (const relPosix of files) {
    const bytes = readFileSync(join(root, relPosix)); // throws: intended
    hash.update(relPosix, "utf8");
    hash.update("\0");
    hash.update(String(bytes.length), "utf8");
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

function utcDateStamp(now) {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function plausibleDate(stamp) {
  const month = Number(stamp.slice(4, 6));
  const day = Number(stamp.slice(6, 8));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

// Build ID currently recorded in one output file, or null if the file is
// missing/unparseable. Read errors other than ENOENT propagate.
function readRecordedId(root, relPosix) {
  let text;
  try {
    text = readFileSync(join(root, relPosix), "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
  if (relPosix.endsWith(".json")) {
    try {
      const parsed = JSON.parse(text);
      return typeof parsed?.build === "string" && BUILD_ID_RE.test(parsed.build)
        ? parsed.build
        : null;
    } catch {
      return null;
    }
  }
  const match = text.match(/ENCORE_BUILD\s*=\s*"(encore-\d{8}-[0-9a-f]{12})"/);
  return match ? match[1] : null;
}

// The ID for the current tree: reuse the recorded one when the source is
// unchanged (hash matches and every present copy agrees), else mint a
// new one dated today (UTC).
export function resolveBuildId(root, { now = new Date() } = {}) {
  const hash12 = computeHash12(root);
  const recorded = OUTPUTS.map((rel) => readRecordedId(root, rel)).filter(
    (id) => id !== null,
  );
  const agree = recorded.length > 0 && recorded.every((id) => id === recorded[0]);
  if (agree) {
    const [, stamp, recordedHash] = recorded[0].match(BUILD_ID_RE);
    if (recordedHash === hash12 && plausibleDate(stamp)) return recorded[0];
  }
  return `encore-${utcDateStamp(now)}-${hash12}`;
}

export function expectedOutputs(root, opts = {}) {
  const id = resolveBuildId(root, opts);
  const ts = `// GENERATED by scripts/build-id.mjs — do not edit.\nexport const ENCORE_BUILD = "${id}" as const;\n`;
  // Server copy is plain JS: same banner/value, no `as const`.
  const js = `// GENERATED by scripts/build-id.mjs — do not edit.\nexport const ENCORE_BUILD = "${id}";\n`;
  const json = `{ "build": "${id}" }\n`;
  return {
    id,
    files: [
      { rel: OUTPUTS[0], content: ts },
      { rel: OUTPUTS[1], content: js },
      { rel: OUTPUTS[2], content: json },
    ],
  };
}

// Write outputs atomically (temp file + rename in the same directory),
// only when content changes, so mtimes and rebuilds stay stable.
export function generate(root, opts = {}) {
  const { id, files } = expectedOutputs(root, opts);
  const wrote = [];
  const unchanged = [];
  for (const { rel, content } of files) {
    const abs = join(root, rel);
    let current = null;
    try {
      current = readFileSync(abs, "utf8");
    } catch (err) {
      if (!err || err.code !== "ENOENT") throw err;
    }
    if (current === content) {
      unchanged.push(rel);
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    const tmp = `${abs}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
    try {
      writeFileSync(tmp, content, { encoding: "utf8", mode: 0o644 });
      renameSync(tmp, abs);
    } catch (err) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // Best-effort cleanup; the original error is the one that matters.
      }
      throw err;
    }
    wrote.push(rel);
  }
  return { id, wrote, unchanged };
}

// Read-only: compare every output byte-for-byte against what generate
// would write now. Returns stale entries with a one-line reason each.
export function check(root, opts = {}) {
  const { id, files } = expectedOutputs(root, opts);
  const stale = [];
  for (const { rel, content } of files) {
    const abs = join(root, rel);
    if (!existsSync(abs)) {
      stale.push({ rel, reason: `missing (expected ${id})` });
      continue;
    }
    if (readFileSync(abs, "utf8") !== content) {
      const found = readRecordedId(root, rel);
      stale.push({
        rel,
        reason: `stale (expected ${id}, found ${found ?? "unparseable"})`,
      });
    }
  }
  return { id, stale };
}

const USAGE =
  "usage: node scripts/build-id.mjs [--check] [--root <dir>]\n";

export function main(argv = process.argv.slice(2)) {
  let checkOnly = false;
  let root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") checkOnly = true;
    else if (arg === "--root" && i + 1 < argv.length) root = resolve(argv[++i]);
    else if (arg === "--help" || arg === "-h") {
      process.stdout.write(USAGE);
      return 0;
    } else {
      process.stderr.write(`build-id: unknown argument: ${arg}\n${USAGE}`);
      return 2;
    }
  }

  try {
    if (checkOnly) {
      const { id, stale } = check(root);
      if (stale.length > 0) {
        for (const { rel, reason } of stale) {
          process.stderr.write(`build-id: ${rel}: ${reason}\n`);
        }
        process.stderr.write(
          "build-id: FAIL — run `node scripts/build-id.mjs` and rebuild; " +
            "do not ship a stale build ID.\n",
        );
        return 1;
      }
      process.stdout.write(`build-id: ${id} (check ok)\n`);
      return 0;
    }
    const { id, wrote, unchanged } = generate(root);
    process.stdout.write(
      `build-id: ${id} (wrote ${wrote.length}, unchanged ${unchanged.length})\n`,
    );
    return 0;
  } catch (err) {
    process.stderr.write(`build-id: FAIL — ${err?.message ?? String(err)}\n`);
    return 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
