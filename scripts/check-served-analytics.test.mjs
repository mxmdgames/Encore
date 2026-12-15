// Served-HTML analytics check tests (zz-served-html-analytics-check-0116).
// Synthetic fixtures only — no network (URL mode uses an injected
// fake fetch), real dist/ is never read or mutated here.
// node --test scripts/check-served-analytics.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPath, checkUrl, scanText } from "./check-served-analytics.mjs";

const rules = (text, name = "fixture.html") =>
  scanText(name, text).findings.map((f) => f.rule);

// Clean Encore-shaped output: the generic-word traps the real bundle
// ships (flagsFingerprint, segment, tracking-* CSS, Saved Shows
// localStorage, https artist photos, G- classes) must stay clean.
const CLEAN_HTML = `<!doctype html><html><head><title>Encore</title>
<script type="module" crossorigin src="/assets/index-FAKE.js"></script>
<link rel="stylesheet" href="/assets/index-FAKE.css"></head>
<body><div id="root"></div>
<img src="https://images.example/artist.jpg" width="640" height="640" alt="Artist">
<a href="https://www.google.com/maps/search/?api=1&query=Phoenix">Maps</a>
</body></html>`;
const CLEAN_JS = `
const flagsFingerprint = "i0d0s0b0";
const segment = "concerts"; const trackingId = null;
localStorage.setItem("encore-saved-shows", JSON.stringify([]));
localStorage.setItem("encore-user-prefs", "{}");
fetch("/api/health"); const id = crypto.randomUUID(); // request id only
const img = new Image(); img.src = "https://images.example/venue.jpg";
`;
const CLEAN_CSS = `.tracking-wide{letter-spacing:.1em}.g-4{gap:1rem}.segment{color:red}`;

test("clean Encore-shaped HTML+JS+CSS passes", () => {
  assert.deepEqual(rules(CLEAN_HTML), []);
  assert.deepEqual(rules(CLEAN_JS, "index.js"), []);
  assert.deepEqual(rules(CLEAN_CSS, "index.css"), []);
});

test("R21 four strings each catch (superset of the manual grep)", () => {
  assert.ok(rules(`<script src="/_vercel/insights/script.js"></script>`).includes("vercel-analytics"));
  assert.ok(rules(`<script src="/_vercel/speed-insights/script.js"></script>`).includes("vercel-speed-insights"));
  assert.ok(rules(`<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"FAKE"}'></script>`).includes("cloudflare-beacon"));
  assert.ok(rules(`speed-insights`).includes("vercel-speed-insights"));
});

test("planted vendor shapes catch", () => {
  const cases = [
    [`import { Analytics } from "@vercel/analytics/react"`, "vercel-analytics"],
    [`import { SpeedInsights } from "@vercel/speed-insights/react"`, "vercel-speed-insights"],
    [`<script src="https://www.googletagmanager.com/gtag/js?id=G-FAKEFAKE12"></script>`, "gtag-gtm"],
    [`gtag('event','search',{artist:'FAKE',city:'Phoenix'})`, "gtag-gtm"],
    [`window.dataLayer.push({event:'search'})`, "gtag-gtm"],
    [`posthog.init('phc_FAKEFAKEFAKE'); posthog.capture('search')`, "posthog"],
    [`navigator.sendBeacon('/collect', JSON.stringify({lat:33.45}))`, "send-beacon"],
    [`<script src="https://plausible.io/js/script.js"></script>`, "other-analytics-vendor"],
    [`mixpanel.track('search')`, "other-analytics-vendor"],
    [`amplitude.getInstance().logEvent('search')`, "other-analytics-vendor"],
    [`Sentry.init({dsn:'https://FAKE@o0.ingest.sentry.io/0'})`, "other-analytics-vendor"],
    [`<script src="https://www.clarity.ms/tag/FAKE"></script>`, "other-analytics-vendor"],
    [`fbq('track','PageView')`, "other-analytics-vendor"],
  ];
  for (const [fixture, rule] of cases)
    assert.ok(rules(fixture, "index.js").includes(rule), `expected ${rule} for: ${fixture}`);
});

test("tracking pixels catch; real photos do not", () => {
  assert.ok(rules(`<img src="https://collector.example/p.gif?city=Phoenix" width="1" height="1">`).includes("tracking-pixel"));
  assert.ok(rules(`<img src="https://collector.example/pixel" style="display:none">`).includes("tracking-pixel"));
  assert.ok(rules(`const i=new Image();i.src="https://collector.example/track?vid=FAKE";`, "index.js").includes("tracking-pixel"));
  assert.deepEqual(rules(`<img src="https://images.example/artist.jpg" width="640" height="640">`), []);
});

test("persistent visitor UUID patterns catch; Saved Shows does not", () => {
  assert.ok(rules(`let v=localStorage.getItem("visitor_id");if(!v){v=crypto.randomUUID();localStorage.setItem("visitor_id",v)}`, "index.js")
    .includes("persistent-visitor-id"));
  assert.ok(rules(`document.cookie="device_id="+crypto.randomUUID()+";max-age=31536000"`, "index.js")
    .includes("persistent-visitor-id"));
  assert.ok(rules(`const anonymousId = load()`, "index.js").includes("identifier-key"));
  assert.deepEqual(rules(`localStorage.setItem("encore-saved-shows","[]")`, "index.js"), []);
});

test("de-obfuscation: unicode escapes, string concat, entities", () => {
  assert.ok(rules(String.raw`navigator.send\u0042eacon('/c', data)`, "index.js").includes("send-beacon"));
  assert.ok(rules(`navigator['send' + 'Beacon']('/c', data)`, "index.js").includes("send-beacon"));
  assert.ok(rules(`<script src="/_vercel&#x2f;insights/script.js"></script>`).includes("vercel-analytics"));
});

test("evidence redaction: tokens and measurement IDs never print", () => {
  const { findings } = scanText("index.html",
    `<script src="https://www.googletagmanager.com/gtag/js?id=G-FAKESECRET99"></script>` +
    `<script data-cf-beacon='{"token":"FAKEBEACONTOKEN123456"}' src="https://static.cloudflareinsights.com/beacon.min.js"></script>`);
  const printed = JSON.stringify(findings);
  assert.ok(!printed.includes("FAKESECRET99"), printed);
  assert.ok(!printed.includes("FAKEBEACONTOKEN"), printed);
});

function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), "encore-served-analytics-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

test("checkPath: clean dist tree passes, planted bundle fails", (t) => {
  const clean = tree(t, { "index.html": CLEAN_HTML, "assets/index.js": CLEAN_JS, "assets/index.css": CLEAN_CSS });
  const ok = checkPath(clean);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.scanned.length, 3);
  const planted = tree(t, {
    "index.html": CLEAN_HTML,
    "assets/index.js": CLEAN_JS + `\nnavigator.sendBeacon("https://collector.example/c", "{}");`,
  });
  const bad = checkPath(planted);
  assert.equal(bad.findings.length, 1);
  assert.equal(bad.findings[0].file, join("assets", "index.js"));
});

test("checkPath: missing/empty target is NOT OBSERVED, never clean", (t) => {
  assert.match(checkPath(join(tmpdir(), "encore-no-such-dir-0116")).errors[0], /NOT OBSERVED/);
  const empty = tree(t, { "version.json": "{}" });
  assert.match(checkPath(empty).errors[0], /NOT OBSERVED/);
});

// Fake fetch: records every URL, serves fixtures, zero network.
function fakeFetch(pages) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    const body = pages[String(url)];
    if (body === undefined) return { ok: false, status: 404, url: String(url), text: async () => "" };
    return { ok: true, status: 200, url: String(url), text: async () => body };
  };
  return { impl, calls };
}

test("checkUrl: follows same-origin assets, catches bundle plant, skips cross-origin fetch", async () => {
  const { impl, calls } = fakeFetch({
    "https://encore.example/":
      `<script type="module" src="/assets/index.js"></script>` +
      `<script src="https://cdn.other.example/lib.js"></script>`,
    "https://encore.example/assets/index.js": `posthog.capture('search')`,
  });
  const r = await checkUrl("https://encore.example/", { fetchImpl: impl });
  assert.deepEqual(r.errors, []);
  assert.ok(r.findings.some((f) => f.rule === "posthog" && f.file.endsWith("/assets/index.js")));
  assert.ok(!calls.some((u) => u.includes("cdn.other.example")), `cross-origin fetched: ${calls}`);
});

test("checkUrl: edge-injected analytics in served HTML catches; fetch failure is NOT OBSERVED", async () => {
  const injected = fakeFetch({
    "https://encore.example/": CLEAN_HTML + `<script defer src="/_vercel/insights/script.js"></script>`,
    "https://encore.example/assets/index-FAKE.js": CLEAN_JS,
    "https://encore.example/assets/index-FAKE.css": CLEAN_CSS,
  });
  const r = await checkUrl("https://encore.example/", { fetchImpl: injected.impl });
  assert.ok(r.findings.some((f) => f.rule === "vercel-analytics"));
  const down = await checkUrl("https://encore.example/", {
    fetchImpl: async () => { throw new Error("ECONNREFUSED (fake)"); },
  });
  assert.match(down.errors[0], /NOT OBSERVED/);
  assert.deepEqual(down.findings, []);
});

test("CLI exit codes: 0 clean / 1 planted / 2 not-observed (temp trees + stdin)", (t) => {
  const script = fileURLToPath(new URL("./check-served-analytics.mjs", import.meta.url));
  const clean = tree(t, { "index.html": CLEAN_HTML, "assets/index.js": CLEAN_JS });
  const okRun = spawnSync(process.execPath, [script, clean], { encoding: "utf8" });
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.match(okRun.stdout, /check-served-analytics: ok/);
  const planted = tree(t, { "index.html": `<script src="/_vercel/insights/script.js"></script>` });
  const badRun = spawnSync(process.execPath, [script, planted], { encoding: "utf8" });
  assert.equal(badRun.status, 1);
  assert.match(badRun.stderr, /FAIL/);
  assert.match(badRun.stderr, /vercel-analytics/);
  const missing = spawnSync(process.execPath, [script, join(tmpdir(), "encore-no-such-dir-0116")], { encoding: "utf8" });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /NOT OBSERVED/);
  const stdin = spawnSync(process.execPath, [script, "-"], { encoding: "utf8", input: CLEAN_HTML });
  assert.equal(stdin.status, 0, stdin.stderr);
});

// Adversarial growth (zz-served-analytics-fix, follow-up to gate
// 0123): shapes probed in scratch first, then pinned here. Clean
// traps at the end guard the widened rules against false positives
// on shapes Encore legitimately ships.
test("adversarial cookie variants catch; reads/comparisons stay clean", () => {
  for (const fixture of [
    `document['cookie']="vid="+x`,
    `document.cookie=name+"="+x+";max-age=31536000"`,
    `document.cookie="theme=dark;max-age=31536000"`,
    `const d=document;d.cookie="vid="+x`,
    "document.cookie=`vid=${x};max-age=31536000`",
    `<meta http-equiv="Set-Cookie" content="vid=FAKE;max-age=31536000">`,
  ]) assert.ok(rules(fixture, "index.js").includes("persistent-visitor-id"), fixture);
  assert.deepEqual(rules(`const c=document.cookie;if(document.cookie===""){}`, "index.js"), []);
});

test("adversarial sendBeacon obfuscation catches", () => {
  for (const fixture of [
    `navigator['send'+"Beacon"]('/c',d)`,
    "navigator[`send${'Beacon'}`]('/c',d)",
    `navigator[atob('c2VuZEJlYWNvbg==')]('/c',d)`,
    `navigator[String.fromCharCode(115,101,110,100,66,101,97,99,111,110)]('/c',d)`,
    `navigator['nocaeBdnes'.split('').reverse().join('')]('/c',d)`,
    `const s=document.createElement('script');s.src=atob('aHR0cHM6Ly93d3cuZ29vZ2xldGFnbWFuYWdlci5jb20v')`,
  ]) assert.ok(rules(fixture, "index.js").length > 0, fixture);
  assert.ok(rules(`navigator[atob('c2VuZEJlYWNvbg==')]('/c',d)`, "index.js").includes("send-beacon"));
});

test("adversarial visitor-ID variants catch; shipped traps stay clean", () => {
  for (const fixture of [
    `const clientId=load()`, `const sessionId=load()`, `const userId=load()`,
    `const deviceFingerprint=fp()`, `const visitorID=load()`,
    `localStorage["setItem"]("vid",x)`, `localStorage.vid=x`,
    `localStorage["vid"]=x`, `indexedDB.open("encore-db")`,
  ]) assert.ok(rules(fixture, "index.js").length > 0, fixture);
  assert.deepEqual(rules(`const flagsFingerprint="i0d0s0b0";const trackingId=null;`, "index.js"), []);
  assert.deepEqual(rules(`localStorage.setItem("encore-saved-shows","[]")`, "index.js"), []);
});

test("cross-origin code/hints and exfil channels catch; same-origin stays clean", () => {
  const cases = [
    [`<script src="https://collector.example/t.js"></script>`, "cross-origin-script"],
    [`<script src="//collector.example/t.js"></script>`, "cross-origin-script"],
    [`<link rel="preconnect" href="https://collector.example">`, "cross-origin-script"],
    [`import("https://collector.example/t.js")`, "cross-origin-script"],
    [`new Worker("https://collector.example/w.js")`, "cross-origin-script"],
    [`fetch("https://collector.example/c",{method:"POST",body:d})`, "exfil-channel"],
    [`fetch("/collect",{method:"POST",body:d})`, "exfil-channel"],
    [`fetch("/api/search",{method:"POST",body:d,keepalive:true})`, "exfil-channel"],
    [`new WebSocket("wss://collector.example/ws")`, "exfil-channel"],
    [`new EventSource("/events")`, "exfil-channel"],
    [`<iframe src="https://collector.example/pixel" width="1" height="1"></iframe>`, "tracking-pixel"],
    [`<img srcset="https://collector.example/pixel 1x" width="1" height="1">`, "tracking-pixel"],
    [`.x{background:url(https://collector.example/pixel?vid=FAKE)}`, "tracking-pixel"],
  ];
  for (const [fixture, rule] of cases)
    assert.ok(rules(fixture, "index.js").includes(rule), `expected ${rule} for: ${fixture}`);
  // Legit shipped shapes: same-origin bundle/API, variable-URL
  // fetch (React Query), YouTube vlog embed, real photos.
  assert.deepEqual(rules(CLEAN_HTML + CLEAN_JS, "index.js"), []);
  assert.deepEqual(rules(`fetch("/api/health");fetch(url,opts);import("/assets/lazy.js")`, "index.js"), []);
  assert.deepEqual(rules(`<iframe src="https://www.youtube.com/embed/FAKE" width="560" height="315"></iframe>`), []);
  assert.deepEqual(rules(`.x{background:url(https://images.example/venue.jpg)}`, "index.css"), []);
});

test("checkUrl: edge Set-Cookie response header catches, name only", async () => {
  const impl = async (url) => ({
    ok: true, status: 200, url: String(url),
    headers: { getSetCookie: () => ["vid=FAKESECRETVALUE; Max-Age=31536000; Path=/"] },
    text: async () => CLEAN_HTML,
  });
  // Asset fetches 404-free path: CLEAN_HTML assets also get the
  // header via this fake; assert at least the page finding and
  // that the cookie value never prints.
  const r = await checkUrl("https://encore.example/", { fetchImpl: impl });
  assert.ok(r.findings.some((f) => f.rule === "persistent-visitor-id" && /Set-Cookie/.test(f.label)));
  assert.ok(!JSON.stringify(r.findings).includes("FAKESECRETVALUE"));
});

// Same-origin pixel amendment (zz-served-analytics-pixel): a
// first-party collector rides img-src/CSS/iframe under CSP 'self',
// so pixel shapes are judged same-origin too — with a narrower
// same-origin endpoint rule so artwork ?e=//track/ URLs, Saved
// Shows keys, and YouTube embeds stay clean.
test("same-origin pixel shapes catch (img/CSS url/iframe/JS .src)", () => {
  for (const fixture of [
    `<img src="/pixel?vid=FAKE" width="1">`,
    `<img src="/collect" width="640" height="640">`,
    `<img src="collect?vid=FAKE" width="640">`,
    `<img src="/c?x=1" width="1" height="1">`,
    `<img src="/spacer.gif" style="display:none">`,
    `<img src="/a.jpg" srcset="/a.jpg 1x, /pixel?vid=FAKE 2x" width="640">`,
    `<iframe src="/collect" width="560" height="315"></iframe>`,
    `<iframe src="/c" width="0" height="0"></iframe>`,
  ]) assert.ok(rules(fixture).includes("tracking-pixel"), fixture);
  assert.ok(rules(`.x{background:url(/pixel?vid=FAKE)}`, "index.css").includes("tracking-pixel"));
  assert.ok(rules(`.x{background:url('/collect')}`, "index.css").includes("tracking-pixel"));
  assert.ok(rules(`el.src="/collect?vid=FAKE";`, "index.js").includes("tracking-pixel"));
});

test("same-origin pixel traps stay clean (artwork/Saved Shows/YouTube)", () => {
  for (const fixture of [
    `<img src="/api/artwork/FAKE.jpg?e=1234567890" width="640" height="640">`,
    `<img src="/images/track/cover.jpg" width="640" height="640">`,
    `<img src="/images/pixel-art.png" width="640">`,
    `<img src="/assets/logo.png" width="120" height="40">`,
    `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="1" height="1">`,
    `<img src="/a-640.jpg" srcset="/a-320.jpg 320w, /a-640.jpg 640w" width="640">`,
    `<iframe src="https://www.youtube-nocookie.com/embed/FAKE?autoplay=1&rel=0" width="560" height="315"></iframe>`,
    `<iframe src="/embed/lineup" width="560" height="315"></iframe>`,
    `<iframe src="about:blank" style="display:none"></iframe>`,
  ]) assert.deepEqual(rules(fixture), [], fixture);
  assert.deepEqual(rules(`.x{background:url(/api/artwork/FAKE.jpg?e=123)}`, "index.css"), []);
  assert.deepEqual(rules(`@font-face{src:url(/assets/font.woff2)}`, "index.css"), []);
  assert.deepEqual(rules(`localStorage.setItem("encore:saved","[]");localStorage.setItem("encore-saved-shows-v1","[]")`, "index.js"), []);
  assert.deepEqual(rules(`img.src="/api/artwork/FAKE.jpg?e=123";`, "index.js"), []);
});
