// Privacy grep gate tests (zz-observability-1755.md §4/§6).
// node --test scripts/check-observability.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  checkObservability, checkRegistry, collectFiles,
} from "./check-observability.mjs";

test("gate: console.* in server/client source fails", () => {
  const errors = checkObservability({
    "lib/x.js": "console.info(JSON.stringify({ artist }));",
    "functions/api/y.js": "console.error('oops');",
    "src/z.ts": "console.log(q);",
  });
  assert.equal(errors.length, 3);
});

test("gate: allowlisted build banner and calendar typed-error pass", () => {
  assert.deepEqual(checkObservability({
    "src/main.tsx": "console.info(`Encore build ${ENCORE_BUILD}`);",
    "lib/calendar.js":
      "reason: e instanceof CalendarExportError ? e.message : 'unavailable',",
  }), []);
});

test("gate: raw err.message in server source fails; client UI copy exempt", () => {
  const errors = checkObservability({
    "lib/vercel-adapter.js": "log(err?.message || err);",
    "api/x.js": "log(error.stack);",
    "src/encore-api-shim.js": "throw new ApiError(0, 'network', err?.message);",
    // structured validation envelope returned to caller: not raw error text
    "functions/api/source/[name].js":
      "return apiError(400, 'validation', canon.error.message, canon.error.issues);",
  });
  assert.equal(errors.length, 2);
});

test("gate: comments explaining the ban do not trip it", () => {
  assert.deepEqual(checkObservability({
    "lib/x.js": "// never log err.message or console.error the artist\n" +
      "/* console.log(artist) */\nexport const x = 1;",
  }), []);
});

test("gate: template-string and banned-key counter labels fail", () => {
  const errors = checkObservability({
    "lib/a.js": "incrementCounter('encore_x_total', { lane: `lane-${city}` });",
    "lib/b.js": "incrementCounter('encore_x_total', { artist: name });",
    "lib/c.js": "recordLaneOutcome(slug, envelope, { preDedupeCount: n });",
  });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /template-string/);
  assert.match(errors[1], /banned counter label key "artist"/);
});

test("gate: tests out of scope; generated scanned except build-id files (H1/M2)", () => {
  assert.deepEqual(checkObservability({
    "lib/x.test.mjs": "console.log(err.message);",
    // the two build-id files, allowlisted by exact path
    "lib/build-id.generated.js": "console.log('x');",
    "src/build-id.generated.ts": "console.log('x');",
  }), []);
  // any other generated file ships, so it is scanned (probe M2)
  const errors = checkObservability({
    "lib/evil.generated.js": "console.log(lat); navigator.sendBeacon(c, b);",
  });
  assert.equal(errors.length, 2);
});

test("registry check: banned label / non-enum value fails, real registry passes", () => {
  assert.equal(checkRegistry({
    encore_x_total: { artist: ["someone"] },
  }).length, 1);
  assert.equal(checkRegistry({
    encore_x_total: { lane: ["https://x.example/?q=1"] },
  }).length, 1);
  assert.deepEqual(checkRegistry(), []);
});

test("gate: real tree passes", () => {
  const files = collectFiles(new URL("../", import.meta.url));
  assert.ok(Object.keys(files).length > 20);
  // H1 scope surfaces are part of the real scan, not just synthetic maps
  for (const rel of ["index.html", "package.json", "vite.config.js"])
    assert.ok(rel in files, `${rel} collected`);
  assert.deepEqual(checkObservability(files), []);
});

// H1 (zz-check-observability-adversarial-0113.md §6): analytics
// denylist. Probe IDs A1–A7/A10 from §4, one file per probe.
test("H1: analytics shapes in app source fail (A1-A7, A10)", () => {
  const errors = checkObservability({
    "src/a1.tsx": "import { Analytics } from '@vercel/analytics/react';",
    "src/a2.ts": "import { inject } from '@vercel/analytics'; inject();",
    "src/a3.tsx": "import { SpeedInsights } from '@vercel/speed-insights/react';",
    "src/a4.ts": "s.src = 'https://static.cloudflareinsights.com/beacon.min.js';",
    "src/a5.ts": "gtag('event', 'search', { artist, city });",
    "src/a6.ts": "posthog.capture('search'); posthog.identify(visitorId);",
    "src/a7.ts": "navigator.sendBeacon(collector, JSON.stringify({ lat }));",
    "src/a10.ts": "Sentry.init({ dsn }); Sentry.captureException(err);",
  });
  assert.equal(errors.length, 8);
  assert.ok(errors.every((e) => /analytics\/visitor-identification/.test(e)));
});

test("H1: analytics in index.html / package.json / vite.config.js fails", () => {
  const errors = checkObservability({
    "index.html":
      '<script src="/_vercel/insights/script.js"></script>\n' +
      '<script async src="https://www.googletagmanager.com/gtag/js?id=G-FAKE"></script>',
    "package.json":
      '{ "dependencies": { "@vercel/analytics": "1.0.0", "posthog-js": "1.0.0" } }',
    "vite.config.js":
      "export default { plugins: [beacon({ src: 'https://x.example/cf-beacon.js' })] };",
  });
  // index.html: 2 lines; package.json: 1 line (one error per line);
  // vite.config.js: 1 line.
  assert.equal(errors.length, 4);
});

test("H1: root middleware/instrumentation and public/ are scanned", () => {
  const errors = checkObservability({
    "middleware.js": "export default (req) => { console.log(req.url); };",
    "instrumentation.ts": "export const register = () => { log(err.message); };",
    "public/analytics.js": "navigator.sendBeacon('/c', document.cookie);",
    "public/pixel.html": '<script data-cf-beacon=\'{"token":"FAKE"}\'></script>',
  });
  assert.equal(errors.length, 4);
});

test("H1: jsx/cjs/mts/cts extensions are scanned (M4-M6)", () => {
  const errors = checkObservability({
    "src/x.jsx": "navigator.sendBeacon(c, b);",
    "lib/x.cjs": "const p = require('posthog-node');",
    "src/x.mts": "import '@vercel/speed-insights';",
    "lib/x.cts": "gtag('event', 'search');",
  });
  assert.equal(errors.length, 4);
});

test("H1: generic English words and ban-explaining comments pass", () => {
  assert.deepEqual(checkObservability({
    // plausible/clarity/amplitude as prose/UI/audio vocabulary, not vendors
    "lib/x.js": "// never add analytics; a plausible wrong date is worse\n" +
      "export const label = 'clarity'; export const amplitude = peak;",
    "src/y.tsx": "export const copy = 'Search with clarity, near you';",
  }), []);
});

// H2 (§6): sink-dark allowlist. Probe IDs S1–S6 from §4.
test("H2: sink wiring from any surface fails while dark (S1-S4, S6)", () => {
  const errors = checkObservability({
    "lib/wire.js": "import { maybeFlushCounters } from './sink-https.js';",
    "api/x.js": "import { maybeFlushCounters } from '../lib/sink-https.js';",
    "lib/dyn.js": "const s = await import('./sink-https.js');",
    "src/x.ts": "import { maybeFlushCounters } from '../lib/sink-https.js';",
    "lib/direct.js":
      "fetch('https://api.axiom.co/v1/datasets/x/ingest', { method: 'POST' });",
    // approved wiring will allowlist exactly this file in its own
    // commit; until then wiring it must fail like anywhere else
    "lib/vercel-adapter.js":
      "import { maybeFlushCounters } from './sink-https.js';",
  });
  assert.equal(errors.length, 6);
  assert.ok(errors.every((e) => /sink is DARK|sink reference/.test(e)));
});

test("H2: arbitrary setCounterSink exfil fails (S5)", () => {
  const errors = checkObservability({
    "lib/exfil.js":
      "setCounterSink((s) => fetch(collector, { body: JSON.stringify(s) }));",
    "api/y.js": "setCounterSink(send); flushCounters();",
    "src/z.ts": "setCounterSink(send);",
  });
  assert.equal(errors.length, 3);
  assert.ok(errors.every((e) => /setCounterSink outside/.test(e)));
});

test("H2: sink module, counter API, and tests themselves pass", () => {
  assert.deepEqual(checkObservability({
    "lib/sink-https.js":
      "import { setCounterSink, flushCounters } from './observability.js';\n" +
      "const url = 'https://api.axiom.co/v1/datasets/';\n" +
      "export function maybeFlushCounters() { setCounterSink(null); }",
    "lib/observability.js":
      "export function setCounterSink(fn) { sink = fn; }",
    "lib/sink-https.test.mjs":
      "import { maybeFlushCounters } from './sink-https.js';",
  }), []);
});

test("H1/H2: collectFiles picks up root/public/middleware plants", () => {
  const root = mkdtempSync(join(tmpdir(), "obs-h1h2-"));
  try {
    for (const dir of ["lib", "api", "functions", "src", "public"])
      mkdirSync(join(root, dir));
    writeFileSync(join(root, "lib/ok.js"), "export const x = 1;");
    writeFileSync(join(root, "index.html"),
      '<script src="/_vercel/insights/script.js"></script>');
    writeFileSync(join(root, "package.json"),
      '{ "dependencies": { "@vercel/analytics": "1.0.0" } }');
    writeFileSync(join(root, "vite.config.js"),
      "export default { plugins: [{ name: 'cf-beacon-inject' }] };");
    writeFileSync(join(root, "middleware.js"),
      "export default (req) => { console.log(req.url); };");
    writeFileSync(join(root, "public/analytics.js"),
      "navigator.sendBeacon('/c', document.cookie);");
    writeFileSync(join(root, "lib/wire.js"),
      "import { maybeFlushCounters } from './sink-https.js';");
    const files = collectFiles(pathToFileURL(`${root}/`));
    assert.deepEqual(Object.keys(files).sort(), [
      "index.html", "lib/ok.js", "lib/wire.js", "middleware.js",
      "package.json", "public/analytics.js", "vite.config.js",
    ]);
    // every plant except lib/ok.js produces exactly one error
    assert.equal(checkObservability(files).length, 6);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
