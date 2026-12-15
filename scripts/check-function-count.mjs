// Vercel Hobby function-count gate, wired first into `npm run build`
// (zz-config-parity.md §1, zz-function-count-gate.md).
//
// Hobby allows at most 12 serverless functions per deployment and
// every file under api/ becomes one — nested files included
// (api/geocode/reverse.js, api/source/[name].js), helpers included.
// Encore sits at exactly 12/12, so the next api/*.js would build
// green locally and only fail at deploy time. This gate moves that
// failure into the build: >12 fails, =12 warns (zero headroom),
// <12 passes. A new route must merge into an existing function
// (e.g. query-param dispatch) or the host/plan decision changes;
// shared helpers belong in lib/, never under api/.
//
// Counting is deliberately fail-closed: every regular file, symlink,
// or other non-directory entry under api/ whose name ends in a
// function-capable extension counts, underscore-prefixed and
// *.test.* names included — no name-based exemption is trusted to
// keep a file out of the deployment. The limit is a constant, not
// env/flag-configurable, so the gate cannot be silently raised.
import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const FUNCTION_LIMIT = 12;

// Extensions Vercel turns into functions under api/. The tree is
// .js-only today; the rest keep a future .ts/.mjs route from
// slipping past a .js-only count.
const FUNCTION_EXTENSIONS = /\.(?:js|mjs|cjs|ts|mts|cts|tsx|jsx)$/;

// Sorted repo-relative (posix-style) paths of every counted file
// under apiDir, recursing into subdirectories. Throws if apiDir
// does not exist — a missing api/ is a broken tree, not "0/12 ok".
export function collectFunctionFiles(apiDir) {
  if (!existsSync(apiDir))
    throw new Error(`api directory not found: ${apiDir}`);
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (FUNCTION_EXTENSIONS.test(entry.name))
        files.push(relative(apiDir, full).split(sep).join("/"));
    }
  };
  walk(apiDir);
  return files.sort();
}

// Pure verdict for a counted file list, so tests need no filesystem
// for the boundary cases. status: "ok" | "warn" | "fail".
export function assessFunctionCount(files, limit = FUNCTION_LIMIT) {
  const count = files.length;
  if (count > limit)
    return {
      status: "fail",
      count,
      limit,
      message:
        `check-function-count: FAIL — ${count} files under api/ exceeds ` +
        `the Vercel Hobby limit of ${limit} serverless functions; the ` +
        `deployment would be rejected. Merge the new route into an ` +
        `existing function (e.g. query-param dispatch), move helpers ` +
        `to lib/, or change the host/plan decision. Counted files:\n` +
        files.map((f) => `  - api/${f}`).join("\n"),
    };
  if (count === limit)
    return {
      status: "warn",
      count,
      limit,
      message:
        `check-function-count: WARNING — ${count}/${limit} Vercel Hobby ` +
        `functions, zero headroom. The next file under api/ (helper ` +
        `included) breaks the Hobby deploy; merge new routes into an ` +
        `existing function or move helpers to lib/.`,
    };
  return {
    status: "ok",
    count,
    limit,
    message:
      `check-function-count: ok (${count}/${limit} Vercel Hobby ` +
      `functions, ${limit - count} slot${limit - count === 1 ? "" : "s"} free)`,
  };
}

export function checkFunctionCount(apiDir, limit = FUNCTION_LIMIT) {
  return assessFunctionCount(collectFunctionFiles(apiDir), limit);
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  // Optional positional arg overrides the api/ dir (tests, manual
  // checks against a scratch tree). `npm run build` passes nothing,
  // so the real tree is what gets gated. Unknown flags fail closed
  // rather than being ignored.
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some((a) => a.startsWith("-"))) {
    console.error(
      "check-function-count: FAIL — usage: node scripts/check-function-count.mjs [api-dir]");
    process.exit(1);
  }
  const apiDir = args[0] ?? fileURLToPath(new URL("../api", import.meta.url));
  let verdict;
  try {
    verdict = checkFunctionCount(apiDir);
  } catch (err) {
    console.error(`check-function-count: FAIL — ${err.message}`);
    process.exit(1);
  }
  if (verdict.status === "fail") {
    console.error(verdict.message);
    process.exit(1);
  }
  if (verdict.status === "warn") console.warn(verdict.message);
  else console.log(verdict.message);
}
