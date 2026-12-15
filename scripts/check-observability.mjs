// Privacy grep gate for observability (zz-observability-1755.md §4),
// wired into `npm run build` next to check-flags.
//
// The counter API (lib/observability.js) already makes banned values
// unrepresentable: only closed enum labels can be recorded. This gate
// is the second enforcement layer (§4.2) — it rejects the shapes that
// would reintroduce per-request logging around the counters:
//   (a) console.* anywhere scanned (tests excluded; generated files
//       scanned except the two build-id files allowlisted by exact
//       path), outside the allowlist below;
//   (b) raw error text (err.message / .stack) in server source
//       (lib/ api/ functions/ + root middleware/instrumentation) —
//       error-class enums only. Client src/ is excluded: ApiError
//       messages there are UI copy, not logs;
//   (c) counter call sites passing template-string label values or
//       banned label keys (artist/city/url/lat/…) — labels must be
//       enum literals/variables the registry can validate;
//   (d) the counter registry itself: label names must not be banned
//       identifiers and every allowed value must be a plain enum
//       token (no URL/IP/coordinate shapes can enter the allowlist);
//   (e) analytics / visitor-identification shapes (H1,
//       zz-check-observability-adversarial-0113.md §6): Vercel
//       Analytics/Speed Insights, Cloudflare beacon, gtag, PostHog
//       and peers, sendBeacon — in app source AND the surfaces where
//       they are usually added (index.html, package.json,
//       vite.config.js, root middleware/instrumentation, public/).
//       Platform analytics were rejected as counters and visitor
//       identification is banned; CSP cannot stop same-origin
//       Vercel analytics, so the build must;
//   (f) sink-dark (H2, same report §6): nothing may reference the
//       HTTPS sink (sink-https / maybeFlushCounters / api.axiom.co)
//       outside lib/sink-https.js itself (its test is out of scope),
//       and setCounterSink may appear only in lib/observability.js
//       and lib/sink-https.js. The sink stays dark until wiring is
//       approved; that wiring change adds exactly
//       lib/vercel-adapter.js to SINK_ALLOWLIST in the same commit.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COUNTER_LABELS } from "../lib/observability.js";

export const SCAN_DIRS = ["lib", "api", "functions", "src"];
const SERVER_DIRS = ["lib", "api", "functions"];

// Exact, justified exceptions. Anything not listed here fails.
const CONSOLE_ALLOWLIST = [
  {
    file: "src/main.tsx",
    pattern: /console\.info\(`Encore build /,
    why: "client build-id banner; build string only, no visitor data",
  },
];
const ERROR_TEXT_ALLOWLIST = [
  {
    file: "lib/calendar.js",
    pattern: /e instanceof CalendarExportError \? e\.message/,
    why: "own typed error's fixed message returned to the caller, never logged",
  },
];

const BANNED_LABEL_KEYS = new Set([
  "artist", "city", "venue", "query", "q", "url", "lat", "lng", "ip",
  "useragent", "session", "cookie", "device", "account", "zip",
]);
const CONSOLE_RE = /\bconsole\s*\.\s*(?:log|info|warn|error|debug|trace)\s*\(/;
// Bare caught-error variables only: structured envelopes such as
// canon.error.message (own validation copy returned to the caller)
// are API shape, not raw error text.
const ERROR_TEXT_RE = /(?<![\w$.])(?:err|error|e)\s*(?:\?\.|\.)(?:message|stack)\b/;
const COUNTER_CALL_RE =
  /\b(?:incrementCounter|recordLaneOutcome|recordAudioDecision|recordSamplerOutcome|recordApiError)\s*\(/g;
// (e) Analytics denylist (H1). Distinctive vendor names match bare;
// generic English words (plausible/clarity/sentry/amplitude — audio
// code and UI copy can legitimately say these) match only in their
// analytics shapes: package name, vendor domain, or API call.
const ANALYTICS_RE = new RegExp([
  "@vercel/analytics", "@vercel/speed-insights", "cloudflareinsights",
  "cf-beacon", "_vercel/insights", "speed-insights",
  "googletagmanager", String.raw`\bgtag\s*\(`, "posthog", "mixpanel",
  "hotjar", "fullstory", String.raw`\bsendBeacon\b`,
  String.raw`plausible\.io|plausible-tracker|@plausible`,
  String.raw`@amplitude|amplitude-js|\bamplitude\s*\.\s*(?:init|track|getInstance)\b`,
  String.raw`clarity\.ms|@microsoft/clarity|\bclarity\s*\(`,
  String.raw`@sentry|sentry\.io|\bsentry\s*\.`,
].join("|"), "i");
// (f) Sink-dark allowlists (H2). Tests are out of scope entirely, so
// lib/sink-https.test.mjs needs no entry. Approved wiring adds
// exactly "lib/vercel-adapter.js" to SINK_ALLOWLIST — not before.
const SINK_RE = /sink-https|maybeFlushCounters|api\.axiom\.co/;
const SINK_ALLOWLIST = new Set(["lib/sink-https.js"]);
const SET_SINK_RE = /\bsetCounterSink\b/;
const SET_SINK_ALLOWLIST = new Set([
  "lib/observability.js", "lib/sink-https.js",
]);

// Strip block comments and full-line // comments so prose explaining
// the ban does not trip it (same approach as check-flags checkAppCopy;
// trailing comments and strings are still scanned, stricter on purpose).
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => (line.trimStart().startsWith("//") ? "" : line))
    .join("\n");
}

// Scope (H1): app dirs with every code extension, generated files
// included (they ship) except the two build-id files by exact path;
// plus the root/public surfaces analytics is usually added through.
const CODE_EXT_RE = /\.(?:js|mjs|cjs|ts|tsx|jsx|mts|cts)$/;
const ROOT_FILES = new Set(["index.html", "package.json", "vite.config.js"]);
const GENERATED_ALLOWLIST = new Set([
  "lib/build-id.generated.js", "src/build-id.generated.ts",
]);
const ROOT_ENTRY_RE =
  /^(?:middleware|instrumentation)\.(?:js|mjs|cjs|ts|tsx|jsx|mts|cts)$/;
const isScanned = (rel) => {
  if (GENERATED_ALLOWLIST.has(rel)) return false;
  if (/\.test\.(?:js|mjs|cjs|ts|tsx|jsx|mts|cts)$/.test(rel)) return false;
  if (ROOT_FILES.has(rel) || ROOT_ENTRY_RE.test(rel)) return true;
  if (rel.startsWith("public/")) return /\.(?:js|mjs|html)$/.test(rel);
  return SCAN_DIRS.some((d) => rel.startsWith(`${d}/`)) && CODE_EXT_RE.test(rel);
};
const isServerSource = (rel) =>
  SERVER_DIRS.some((d) => rel.startsWith(`${d}/`)) || ROOT_ENTRY_RE.test(rel);

export function checkObservability(files) {
  const errors = [];
  for (const [rel, rawText] of Object.entries(files)) {
    if (!isScanned(rel)) continue;
    const text = stripComments(rawText);
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (CONSOLE_RE.test(line) &&
          !CONSOLE_ALLOWLIST.some((a) => a.file === rel && a.pattern.test(line)))
        errors.push(
          `${rel}:${i + 1}: console.* in app source — use enum-only counters ` +
          `(lib/observability.js); per-request logs can carry banned values (§4)`);
      if (isServerSource(rel) &&
          ERROR_TEXT_RE.test(line) &&
          !ERROR_TEXT_ALLOWLIST.some((a) => a.file === rel && a.pattern.test(line)))
        errors.push(
          `${rel}:${i + 1}: raw error text (message/stack) in server source — ` +
          `count the error class only (recordApiError); messages can embed URLs (§4)`);
      const analytics = line.match(ANALYTICS_RE);
      if (analytics)
        errors.push(
          `${rel}:${i + 1}: analytics/visitor-identification shape ` +
          `"${analytics[0]}" — platform analytics are OFF and visitor ` +
          `identification is banned; enum-only counters only (§4, H1)`);
      const sink = line.match(SINK_RE);
      if (sink && !SINK_ALLOWLIST.has(rel))
        errors.push(
          `${rel}:${i + 1}: sink reference "${sink[0]}" outside ` +
          `lib/sink-https.js — the counter sink is DARK until wiring is ` +
          `approved (that change allowlists lib/vercel-adapter.js) (H2)`);
      if (SET_SINK_RE.test(line) && !SET_SINK_ALLOWLIST.has(rel))
        errors.push(
          `${rel}:${i + 1}: setCounterSink outside lib/observability.js / ` +
          `lib/sink-https.js — arbitrary sink callbacks can exfiltrate ` +
          `counter snapshots; the sink is DARK until wiring is approved (H2)`);
    });
    // Counter call sites: inspect each call's argument span.
    for (const m of text.matchAll(COUNTER_CALL_RE)) {
      if (rel === "lib/observability.js") continue; // the API itself
      const span = text.slice(m.index, text.indexOf(");", m.index) + 2);
      if (span.includes("`"))
        errors.push(
          `${rel}: template-string in counter call — label values must be ` +
          `enum literals, never interpolated strings (§4.2)`);
      for (const key of span.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*:/g)) {
        if (BANNED_LABEL_KEYS.has(key[1].toLowerCase()))
          errors.push(
            `${rel}: banned counter label key "${key[1]}" — free-text/identity/` +
            `location values are never labels (§4)`);
      }
    }
  }
  return errors;
}

export function checkRegistry(labels = COUNTER_LABELS) {
  const errors = [];
  for (const [counter, spec] of Object.entries(labels)) {
    if (!/^encore_[a-z0-9_]+$/.test(counter))
      errors.push(`registry: counter name "${counter}" is not an encore_* enum name`);
    for (const [label, values] of Object.entries(spec)) {
      if (BANNED_LABEL_KEYS.has(label.toLowerCase()))
        errors.push(`registry: ${counter} has banned label "${label}" (§4)`);
      for (const value of values) {
        if (!/^[a-z0-9][a-z0-9_]*$/.test(value))
          errors.push(
            `registry: ${counter}{${label}="${value}"} is not a plain enum token`);
      }
    }
  }
  return errors;
}

export function collectFiles(rootUrl) {
  const files = {};
  const read = (rel) => {
    if (existsSync(new URL(rel, rootUrl)))
      files[rel] = readFileSync(new URL(rel, rootUrl), "utf8");
  };
  const walk = (rel) => {
    if (!existsSync(new URL(rel, rootUrl))) return;
    for (const entry of readdirSync(new URL(rel, rootUrl))) {
      const child = `${rel}${entry}`;
      if (statSync(new URL(child, rootUrl)).isDirectory()) walk(`${child}/`);
      else if (isScanned(child)) read(child);
    }
  };
  for (const dir of [...SCAN_DIRS, "public"]) walk(`${dir}/`);
  for (const rel of ROOT_FILES) read(rel);
  // Root middleware/instrumentation don't exist today — that's the
  // point: if one appears, it is scanned from its first commit.
  if (existsSync(rootUrl))
    for (const entry of readdirSync(rootUrl))
      if (ROOT_ENTRY_RE.test(entry) &&
          !statSync(new URL(entry, rootUrl)).isDirectory())
        read(entry);
  return files;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const root = new URL("../", import.meta.url);
  const files = collectFiles(root);
  const errors = [...checkObservability(files), ...checkRegistry()];
  if (errors.length) {
    console.error("check-observability: FAIL");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(
    `check-observability: ok (${Object.keys(files).length} files, ` +
    `no console/raw-error-text outside allowlist, counter labels enum-only, ` +
    `no analytics shapes, sink dark)`);
}
