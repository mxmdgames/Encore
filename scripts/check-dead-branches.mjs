// Dead-branch regression gate (zz-dead-branches.md, zz-dead-branch-guard.md),
// wired into `npm run build` next to check-observability.
//
// zz-dead-branches removed producer-side fields/labels no consumer read:
// the seven shim fields (sourcesNotCovered/Partial/Down/TimedOut/Empty,
// sourceCoverage, notImplemented), the observability sub-lane labels
// jambase_festivals/jambase_suburbs, and the App allNotCovered heading.
// This gate keeps them removed: a token may survive only in comments,
// in the absence-guard tests (quoted, asserting non-emission), in the
// distinct lib/http.js 501 helper, or — sourcesEmpty only — in its
// deliberate resurrection seam (below). Anything else fails the build,
// so re-adding a dead branch is a deliberate, reviewed change to this
// file's allowlist, never a silent drift.
//
// sourcesEmpty resurrection (2026-12-14, header-count honesty 1730):
// the 1730 spec requires hosting to emit sourcesEmpty (searched,
// completed, contributed 0) for the header sources line, and
// src/header-count.js is its consumer. That is exactly the re-add
// condition zz-dead-branches named (a real consumer), so sourcesEmpty
// is live again — but only inside the seam listed in SCOPED_ALLOWLIST.
// If the header-count consumer is ever removed, delete that allowlist
// entry and sourcesEmpty returns to hard-dead with the other six.
//
// sourcesNotCovered input seam (disclosure H4/F4): the shim field
// stays dead — getEvents must never emit it (DEAD_FIELDS + absence
// guards pin that). The name is live again only as a headerCount()
// input: App projects it from sourceStates (state === "not-covered"),
// header-count.js consumes it solely to revoke throughEligible, and
// its tests pin that. Scoped to the five files in SCOPED_ALLOWLIST;
// src/encore-api-shim.js is deliberately NOT listed, so re-emitting
// the shim field still fails. If the header-count consumer is ever
// removed, delete that allowlist entry too.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COUNTER_LABELS } from "../lib/observability.js";

export const SCAN_DIRS = ["lib", "api", "functions", "src", "scripts"];

// The seven dead shim fields from zz-dead-branches. getEvents emits
// none of these six (the guard test pins that, and sourcesEmpty
// exactly as the empty-state projection of sourceStates);
// sourcesEmpty and the sourcesNotCovered headerCount input are
// scoped-live in SCOPED_ALLOWLIST only (see header).
export const DEAD_FIELDS = [
  "sourcesNotCovered", "sourcesPartial", "sourcesDown",
  "sourcesTimedOut", "sourceCoverage", "notImplemented",
];
export const REMOVED_TOKENS = [
  ...DEAD_FIELDS, "sourcesEmpty",
  "jambase_festivals", "jambase_suburbs", "allNotCovered",
];

// Exactly the wired lanes, in fan-out order (eight since venue calendars
// joined 2026-12-21; seven since TicketWeb
// replaced the IP-blocked Ticketmaster lane in the client fanout,
// 2026-12-15; ticketmaster dispatch remains for direct calls). Both
// LANES tables (observability allowlist, adapters dispatch) and every
// counter registry lane enum must equal this — a label with no
// producer is a dead series (zz-dead-branches).
export const SIX_LANES = [
  "songkick", "ticketmaster", "eventbrite", "stubhub", "jambase", "dice",
  "ticketweb", "venue",
];

// Exact, justified exceptions. Anything not listed here fails.
const SCOPED_ALLOWLIST = [
  {
    token: "notImplemented",
    files: ["lib/http.js"],
    why: "distinct generic 501 helper for a genuinely unwired route; " +
      "not the removed shim field (zz-dead-branches left it deliberately)",
  },
  {
    token: "sourcesEmpty",
    files: [
      "src/encore-api-shim.js",      // producer: empty-state projection
      "src/encore-api-shim.d.ts",    // typed return field
      "src/header-count.js",         // consumer: header sources line (1730)
      "src/header-count.d.ts",
      "src/header-count.test.mjs",
      "src/encore-api-shim.test.mjs", // pins sourcesEmpty == empty projection
      "lib/disclosure-license-audit.test.mjs", // headerCount input fixture
      "src/App.tsx",                 // intended render consumer (1730 wiring)
    ],
    why: "deliberate resurrection for header-count honesty (1730): " +
      "producer + consumer + type landed together; scoped to this seam",
  },
  {
    token: "sourcesNotCovered",
    files: [
      "src/App.tsx",                 // producer: sourceStates projection
      "src/header-count.js",         // consumer: revokes throughEligible
      "src/header-count.d.ts",       // typed input field
      "src/header-count.test.mjs",   // pins revocation/empty/malformed
      "src/disclosure-corendering.test.mjs", // pins App H4 wiring string
    ],
    why: "live headerCount() input only (disclosure H4/F4): App " +
      "projects not-covered labels from sourceStates, header-count " +
      "revokes the through horizon; the shim field stays dead — " +
      "src/encore-api-shim.js is not listed, so emitting it fails",
  },
];

// Absence guards: the tests that assert the dead fields stay unemitted
// must name them. Quoted occurrences only — a property access such as
// r.sourcesDown in these files still fails.
const ABSENCE_GUARD_FILES = [
  "src/encore-api-shim.test.mjs",
  "lib/observability.test.mjs",
];

// This gate and its test are the token registry itself.
const SELF_FILES = [
  "scripts/check-dead-branches.mjs",
  "scripts/check-dead-branches.test.mjs",
];

// Strip block comments and full-line // comments so prose explaining a
// removal does not trip the gate (same approach as check-observability;
// trailing comments and strings are still scanned, stricter on purpose).
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => (line.trimStart().startsWith("//") ? "" : line))
    .join("\n");
}

const isScanned = (rel) =>
  /\.(?:js|mjs|ts|tsx)$/.test(rel) &&
  !/\.generated\.(?:js|ts)$/.test(rel);

const tokenRe = (token) => new RegExp(`\\b${token}\\b`, "g");

function isAllowed(rel, token, line) {
  if (SELF_FILES.includes(rel)) return true;
  if (SCOPED_ALLOWLIST.some(
    (a) => a.token === token && a.files.includes(rel))) return true;
  if (ABSENCE_GUARD_FILES.includes(rel)) {
    // Quoted-only: strip "token" / 'token' / `token` and re-check.
    const unquoted = line.replace(
      new RegExp(`(["'\`])${token}\\1`, "g"), "");
    return !tokenRe(token).test(unquoted);
  }
  return false;
}

export function checkDeadBranches(files) {
  const errors = [];
  for (const [rel, rawText] of Object.entries(files)) {
    if (!isScanned(rel)) continue;
    const lines = stripComments(rawText).split("\n");
    lines.forEach((line, i) => {
      for (const token of REMOVED_TOKENS) {
        if (!tokenRe(token).test(line)) continue;
        if (isAllowed(rel, token, line)) continue;
        errors.push(
          `${rel}:${i + 1}: removed dead-branch token "${token}" ` +
          `(zz-dead-branches) — groupings derive from sourceStates, ` +
          `lane labels are exactly the wired lanes; re-adding ` +
          `requires a real consumer and a scoped allowlist entry in ` +
          `scripts/check-dead-branches.mjs`);
      }
    });
  }
  return errors;
}

// LANES exactly six, in all three places it is declared: the
// observability allowlist array, the adapters dispatch table, and
// every counter-registry lane enum. Missing declarations fail closed.
export function checkLanes(files, labels = COUNTER_LABELS) {
  const errors = [];
  const eqSix = (what, got) => {
    if (JSON.stringify(got) !== JSON.stringify(SIX_LANES))
      errors.push(
        `${what}: LANES must be exactly the wired lanes ` +
        `[${SIX_LANES.join(", ")}], got [${(got ?? []).join(", ")}] ` +
        `— a label with no producer is a dead series (zz-dead-branches)`);
  };

  const obs = files["lib/observability.js"];
  const obsMatch = obs?.match(/const LANES = \[([\s\S]*?)\];/);
  if (!obsMatch)
    errors.push("lib/observability.js: const LANES = [...] not found — " +
      "cannot verify the lane enum is exactly six (fail-closed)");
  else
    eqSix("lib/observability.js LANES",
      [...obsMatch[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]));

  const adapters = files["lib/zz-source-adapters.js"];
  const adMatch = adapters?.match(/const LANES = \{([\s\S]*?)\};/);
  if (!adMatch)
    errors.push("lib/zz-source-adapters.js: const LANES = {...} not " +
      "found — cannot verify dispatch is exactly six lanes (fail-closed)");
  else
    eqSix("lib/zz-source-adapters.js LANES",
      [...adMatch[1].matchAll(/([a-z_]+)\s*:/g)].map((m) => m[1]));

  let laneEnums = 0;
  for (const [counter, spec] of Object.entries(labels)) {
    if (!("lane" in spec)) continue;
    laneEnums++;
    eqSix(`registry ${counter}{lane}`, spec.lane);
  }
  if (laneEnums === 0)
    errors.push("registry: no counter carries a lane enum — cannot " +
      "verify LANES is exactly six (fail-closed)");
  return errors;
}

export function collectFiles(rootUrl) {
  const files = {};
  const walk = (rel) => {
    for (const entry of readdirSync(new URL(rel, rootUrl))) {
      const child = `${rel}${entry}`;
      if (statSync(new URL(child, rootUrl)).isDirectory()) walk(`${child}/`);
      else if (isScanned(child))
        files[child] = readFileSync(new URL(child, rootUrl), "utf8");
    }
  };
  for (const dir of SCAN_DIRS) walk(`${dir}/`);
  return files;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const root = new URL("../", import.meta.url);
  const files = collectFiles(root);
  const errors = [...checkDeadBranches(files), ...checkLanes(files)];
  if (errors.length) {
    console.error("check-dead-branches: FAIL");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(
    `check-dead-branches: ok (${Object.keys(files).length} files, ` +
    `removed tokens absent outside absence guards/comments/http helper/` +
    `sourcesEmpty seam, LANES exactly six)`);
}
