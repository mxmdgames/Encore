// Served-HTML analytics launch check — automation for the README
// "Analytics OFF — launch gate" / deploy-smoke R21+S8 leg, widened
// from the manual 4-string grep to the full analytics shape set.
//
// Why served/built output, not source: Vercel Web Analytics and
// Speed Insights are dashboard toggles injected at the edge,
// same-origin (/_vercel/insights/…), so CSP `script-src 'self'`
// does not block them and absence from the source tree proves
// nothing. Cloudflare's beacon is third-party (CSP would block it),
// but a tracking pixel rides `img-src … https:`. The only evidence
// that counts is the HTML+JS actually served — this scans exactly
// that: a local dist/ tree, a saved served-HTML file, stdin, or a
// live URL plus its same-origin script/style assets.
//
// Usage:
//   node scripts/check-served-analytics.mjs              # ./dist/
//   node scripts/check-served-analytics.mjs dist         # dir, recursive
//   node scripts/check-served-analytics.mjs served.html  # one file
//   node scripts/check-served-analytics.mjs https://<host>/   # post-deploy
//   curl -fsS https://<host>/ | node scripts/check-served-analytics.mjs -
//
// Exit codes (launch-gate semantics, never upgrade NOT OBSERVED):
//   0  PASS — scanned, zero analytics shapes
//   1  FAIL — analytics shape(s) found (names only; token/ID values
//      are redacted from output per the README evidence rule)
//   2  NOT OBSERVED — usage error, missing/empty target, fetch or
//      asset failure: nothing was proven, launch stays barred
//
// Wired (zz-served-analytics-gate-0123.md): final step of
// `npm run build`, after `vite build` + check-dist-headers (pre-vite
// it would scan a stale/absent dist/), plus the parity script
// `npm run check-served-analytics`. In the `&&` chain exit 1 and 2
// both fail the build — fail-closed. A legit cookie/sendBeacon/
// cross-origin-script feature therefore needs a deliberate gate
// amendment here, not a workaround in the bundle.
//
// Blind spots (documented, not solved): the build leg scans dist/
// only and CANNOT see edge/dashboard-toggle injection — that is
// what the post-deploy URL leg is for, and wiring into build does
// not replace the R21/S8 served check. Even the URL leg sees one
// fetch variant: injection gated on UA/geo/consent/bot-detection
// may serve this fetcher a clean page. It inspects bodies plus
// Set-Cookie response headers, not other headers; cross-origin
// asset bodies are not fetched (their URL in the page is itself a
// finding); post-load DOM injection and service-worker traffic are
// visible only insofar as their static shapes appear in the served
// bytes. De-obfuscation covers escapes/entities/concat/atob/
// fromCharCode/reversed literals — runtime-constructed strings
// beyond that (char arithmetic, fetched config) are out of scope:
// this catches accidents and lazy evasion, not a determined
// insider who could edit this gate.
//
// Tests: node --test scripts/check-served-analytics.test.mjs
// (synthetic fixtures only, no network).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------- rules
// Each rule: id, human label, regex (global+case-insensitive added).
// Generic English words Encore legitimately ships (segment,
// tracking-*, flagsFingerprint) are never matched bare — vendor
// rules require a host/package/API context for those.
const RULE_DEFS = [
  // R21's four strings are rules 1–4's cores; kept verbatim so this
  // check is a strict superset of the manual grep.
  ["vercel-analytics", "Vercel Web Analytics",
    /@vercel\/analytics|_vercel\/insights|va\.vercel-scripts\.com|vitals\.vercel-insights\.com|window\.va\b|\bvaq\b/],
  ["vercel-speed-insights", "Vercel Speed Insights",
    /@vercel\/speed-insights|speed-insights|_vercel\/speed-insights/],
  ["cloudflare-beacon", "Cloudflare Web Analytics beacon",
    /cloudflareinsights|cf-beacon|data-cf-beacon/],
  ["gtag-gtm", "Google Analytics / Tag Manager (gtag/GTM)",
    /googletagmanager\.com|google-analytics\.com|analytics\.google\.com|\bgtag\s*\(|gtag\/js\?id=|\bGTM-[A-Z0-9]{4,}\b|\bG-[A-Z0-9]{8,}\b|\bUA-\d{4,}-\d+\b|dataLayer\s*\.\s*push/],
  ["posthog", "PostHog",
    /posthog|\bphc_[A-Za-z0-9]{10,}/],
  ["send-beacon", "navigator.sendBeacon exfiltration channel",
    /\bsendBeacon\b/], // bare word: also catches navigator['sendBeacon'](…)
  ["other-analytics-vendor", "Other analytics/error-tracking vendor",
    /plausible\.io|@plausible|mixpanel|@amplitude|amplitude\.com|amplitude\s*\.\s*(getInstance|init|track)|hotjar|fullstory|clarity\.ms|@microsoft\/clarity|@sentry|sentry\.io|cdn\.segment\.com|connect\.facebook\.net|\bfbq\s*\(|facebook\.com\/tr\b|static\.ads-twitter\.com|snap\.licdn\.com|analytics\.tiktok\.com|bat\.bing\.com|mc\.yandex\.ru|@vercel\/analytics|heap-analytics|cdn\.heapanalytics\.com|fullstory\.com|logrocket|@logrocket|smartlook|mouseflow|inspectlet|crazyegg|optimizely|launchdarkly|@segment\/analytics|rudderstack|jitsu|matomo|piwik/],
  // trackingId/flagsFingerprint stay clean by design (shipped
  // traps); client/session/user/device-fingerprint joined 2026-12-15
  // adversarial pass — Encore has no accounts/sessions to name.
  ["identifier-key", "Persistent visitor/device identifier key",
    /\b(visitor|device|anonymous|distinct|client|session|user)[-_]?(id|uuid|guid|fingerprint)\b|\bfingerprint[-_]?(id|uuid|guid)\b/],
  // Beacon substitutes Encore does not ship (no realtime feature):
  // a socket/event-stream exfil channel, or fetch keepalive (the
  // sendBeacon replacement) — same bare-shape posture as sendBeacon.
  ["exfil-channel", "WebSocket/EventSource/keepalive exfiltration channel",
    /\bnew\s+(?:WebSocket|EventSource)\s*\(|\bkeepalive\s*:\s*(?:true|!0)\b/],
];

const IDENTIFIER_KEY_RE =
  /(visitor|device|anon(ymous)?|distinct|client|session|tracking|fingerprint)[-_ ]?(id|uuid|guid)?\b|(^|[-_ ])(uid|vid|uuid|guid)([-_ ]|$)|user[-_ ]?(id|uuid|guid)\b/i;

// Cheap de-obfuscation pass, rescanned alongside the raw text:
// \uXXXX / \xXX escapes, HTML entities, JSON-escaped slashes,
// %-encoded separators, 'send' + "Beacon" concatenation (any quote
// pairing), `send${'Beacon'}` template interpolation, atob('…')
// base64 literals, String.fromCharCode(115,101,…) numeric literals,
// and 'nocaeBdnes'.split('').reverse().join('') reversed literals.
// Decoded text is only ever rescanned for shapes, never executed.
// This catches accidents and lazy evasion, not a determined insider
// (who could edit this gate) — same threat model as the other checks.
export function normalize(text) {
  return text
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(Number(d)))
    .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&amp;/gi, "&")
    .replace(/\\\//g, "/")
    .replace(/%5f/gi, "_").replace(/%2f/gi, "/").replace(/%2e/gi, ".")
    .replace(/\batob\s*\(\s*(["'`])([A-Za-z0-9+/=_-]{8,512})\1\s*\)/g, (m, _q, b64) => {
      try { return JSON.stringify(Buffer.from(b64, "base64").toString("utf8")); }
      catch { return m; }
    })
    .replace(/\bfromCharCode\s*\(\s*([\d\s,]{1,512})\)/g, (m, nums) => {
      const codes = nums.split(",").map((s) => Number(s.trim())).filter(Number.isFinite);
      return codes.length && codes.every((n) => n >= 0 && n <= 0x10ffff)
        ? JSON.stringify(String.fromCodePoint(...codes)) : m;
    })
    .replace(/(["'`])([^"'`]{3,120})\1\s*\.\s*split\(\s*(["'`])\3\s*\)\s*\.\s*reverse\(\)\s*\.\s*join\(\s*(["'`])\4\s*\)/g,
      (_m, _q, s) => JSON.stringify([...s].reverse().join("")))
    .replace(/\$\{\s*(["'`])([^"'`]*)\1\s*\}/g, "$2")
    .replace(/["'`]\s*\+\s*["'`]/g, "");
}
function safeCodePoint(n) {
  return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
}

// Evidence hygiene: report the matched shape name, never a token,
// beacon value, or measurement ID (README Analytics-OFF gate).
export function redact(s) {
  return s
    .replace(/\b(G|GTM)-[A-Z0-9]{4,}\b/g, "$1-[redacted]")
    .replace(/\bUA-\d+-\d+\b/g, "UA-[redacted]")
    .replace(/\bphc_[A-Za-z0-9]+/g, "phc_[redacted]")
    .replace(/([?&](?:token|key|api[-_]?key|t|tid|cid|uid|id)=)[^&\s"'<>]+/gi, "$1[redacted]")
    .replace(/[A-Za-z0-9_-]{24,}/g, (m) => `${m.slice(0, 4)}…[redacted]`)
    .slice(0, 120);
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

// ------------------------------------------------------- custom shapes
// Tracking pixel in markup: 0/1px or hidden <img>, or an <img> whose
// src is a tracking endpoint. Normal artist-photo <img> (https:,
// real dimensions) must not trip this — img-src https: is shipped.
// Same-origin/relative endpoints count too (first-party collector:
// /pixel, /collect, …) — CSP 'self' does not block those either.
const TRACKING_SRC_RE =
  /\/(pixel|track|tracking|beacon|collect|tr|px)(\/|\?|$)|[?&](tid|cid|uid|vid|visitor|event|e)=|analytics|telemetry/i;
// Same-origin/relative variant, deliberately narrower than the
// remote rule: a first-party collector path segment or identifier
// query param, but not `?e=`/`event=` or a `/track/` segment —
// same-origin artwork/proxy URLs legitimately carry those (the
// remote rule's ?e=//track/ false positive is pre-existing from
// 0116 and is not extended to same-origin here), and not `/tr/`
// (locale route). Tiny/hidden elements catch regardless of path.
const SAME_ORIGIN_TRACKING_SRC_RE =
  /(?:^|\/)(?:pixel|tracking|beacon|collect|telemetry|analytics|px)(?:\/|\?|#|$)|[?&](?:tid|cid|uid|vid|visitor(?:[-_]?id)?)=/i;
const REMOTE_SRC_RE = /^https?:|^\/\//i;
// No network fetch: data:/blob: spacers, about:blank frames, and
// fragment refs are not pixels however tiny/hidden they are.
const NON_NETWORK_SRC_RE = /^(?:data|blob|about):|^#/i;
const isTrackingSrc = (src) =>
  REMOTE_SRC_RE.test(src) ? TRACKING_SRC_RE.test(src)
    : !NON_NETWORK_SRC_RE.test(src) && SAME_ORIGIN_TRACKING_SRC_RE.test(src);
function pixelFindings(name, text, via, out) {
  for (const m of text.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = m[1];
    const get = (k) => attrs.match(new RegExp(`\\b${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    const srcAttr = get("src")?.slice(1).find(Boolean) ?? "";
    const srcset = get("srcset")?.slice(1).find(Boolean) ?? "";
    // Every candidate is judged (a pixel hiding as the second
    // srcset candidate still fetches); a data: srcset is skipped
    // whole — its commas are payload, not candidate separators.
    const candidates = [srcAttr,
      ...(srcset.includes("data:") ? []
        : srcset.split(",").map((c) => c.trim().split(/\s+/)[0] ?? ""))]
      .filter(Boolean);
    const w = get("width")?.slice(1).find(Boolean);
    const h = get("height")?.slice(1).find(Boolean);
    const style = get("style")?.slice(1).find(Boolean) ?? "";
    const tiny = (w !== undefined && Number(w) <= 1) || (h !== undefined && Number(h) <= 1);
    const hidden = /display\s*:\s*none|visibility\s*:\s*hidden|width\s*:\s*[01]px|height\s*:\s*[01]px/i.test(style);
    for (const src of candidates) {
      if (NON_NETWORK_SRC_RE.test(src)) continue;
      if (tiny || hidden)
        out.push(finding("tracking-pixel", "Tracking pixel <img> (tiny/hidden)", name, text, m.index, `<img src=${src}>`, via));
      else if (isTrackingSrc(src))
        out.push(finding("tracking-pixel", "Tracking pixel <img> (tracking endpoint src)", name, text, m.index, `<img src=${src}>`, via));
    }
  }
  // JS pixel: new Image()/createElement('img') with a tracking src,
  // or any .src assignment to a tracking endpoint URL.
  const jsPixel =
    /(?:new\s+Image\s*\([^)]*\)|createElement\s*\(\s*["']img["']\s*\))[^;]{0,200}?\.src\s*=\s*["'`]([^"'`]+)["'`]|\.src\s*=\s*["'`]([^"'`]+)["'`]/gi;
  for (const m of text.matchAll(jsPixel)) {
    const src = m[1] ?? m[2] ?? "";
    if (isTrackingSrc(src))
      out.push(finding("tracking-pixel", "Tracking pixel via JS Image src", name, text, m.index, src, via));
  }
  // CSS background pixel / tiny-or-tracking <iframe>: same shape in
  // other elements. Real embeds (YouTube vlogs, 560x315, no tracking
  // segment) and real background photos must not trip this.
  for (const m of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi))
    if (isTrackingSrc(m[1].trim()))
      out.push(finding("tracking-pixel", "Tracking pixel via CSS url()", name, text, m.index, m[1], via));
  for (const m of text.matchAll(/<iframe\b([^>]*)>/gi)) {
    const attrs = m[1];
    const get = (k) => attrs.match(new RegExp(`\\b${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    const src = get("src")?.slice(1).find(Boolean) ?? "";
    const w = get("width")?.slice(1).find(Boolean);
    const h = get("height")?.slice(1).find(Boolean);
    const style = get("style")?.slice(1).find(Boolean) ?? "";
    const tiny = (w !== undefined && Number(w) <= 1) || (h !== undefined && Number(h) <= 1);
    const hidden = /display\s*:\s*none|visibility\s*:\s*hidden|width\s*:\s*[01]px|height\s*:\s*[01]px/i.test(style);
    if (src && !NON_NETWORK_SRC_RE.test(src) && (tiny || hidden || isTrackingSrc(src)))
      out.push(finding("tracking-pixel", "Tracking <iframe> (tiny/hidden or tracking endpoint src)", name, text, m.index, `<iframe src=${src}>`, via));
  }
}

// Cross-origin code/hints and literal-URL exfil: Encore serves its
// own bundle and talks to its own /api — an absolute-URL <script>,
// preload/preconnect hint, dynamic import(), Worker, or fetch() in
// served bytes is third-party code or a third-party data channel
// (IP/UA leak at minimum) until reviewed, vendor-known or not.
// Variable-URL fetch (React Query etc.) is untouched; only literal
// URLs are judged. Same-origin fetch to a tracking-shaped path is
// the first-party-collector variant of the same shape.
function channelFindings(name, text, via, out) {
  const remote = /^(?:https?:)?\/\//i;
  for (const m of text.matchAll(/<script\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    const src = m[1] ?? m[2] ?? m[3] ?? "";
    if (remote.test(src))
      out.push(finding("cross-origin-script", "Cross-origin <script src> in served output", name, text, m.index, src, via));
  }
  for (const m of text.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = m[1];
    const get = (k) => attrs.match(new RegExp(`\\b${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    const rel = (get("rel")?.slice(1).find(Boolean) ?? "").toLowerCase();
    const href = get("href")?.slice(1).find(Boolean) ?? "";
    if (remote.test(href) && /\b(?:preconnect|dns-prefetch|preload|modulepreload|prefetch)\b/.test(rel))
      out.push(finding("cross-origin-script", `Cross-origin <link rel="${rel}"> hint/preload in served output`, name, text, m.index, href, via));
  }
  for (const m of text.matchAll(/\b(import|Worker|SharedWorker|importScripts)\s*\(\s*["'`]([^"'`]+)["'`]/g))
    if (remote.test(m[2]))
      out.push(finding("cross-origin-script", `Cross-origin ${m[1] === "import" ? "dynamic import()" : "Worker"} URL`, name, text, m.index, m[2], via));
  for (const m of text.matchAll(/\bfetch\s*\(\s*["'`]([^"'`]+)["'`]/g)) {
    if (remote.test(m[1]))
      out.push(finding("exfil-channel", "fetch() to literal cross-origin URL", name, text, m.index, m[1], via));
    else if (/\/(?:pixel|track|tracking|beacon|collect|telemetry|analytics)(?:\/|\?|$)/i.test(m[1]))
      out.push(finding("exfil-channel", "fetch() to same-origin tracking-shaped path", name, text, m.index, m[1], via));
  }
}

// Persistent visitor UUID: identifier-shaped storage/cookie keys, a
// randomUUID minted into persistence/identity context, or any
// document.cookie write (Encore ships none; a cookie write in the
// served bundle is identifier plumbing until reviewed otherwise).
// Saved Shows localStorage (encore-saved-…) must not trip this.
function visitorFindings(name, text, via, out) {
  for (const m of text.matchAll(/\b(localStorage|sessionStorage)\s*(?:\.\s*setItem|\[\s*["'`]setItem["'`]\s*\])\s*\(\s*["'`]([^"'`]{1,80})["'`]/g))
    if (IDENTIFIER_KEY_RE.test(m[2]))
      out.push(finding("persistent-visitor-id", `Persistent visitor ID in ${m[1]}`, name, text, m.index, `${m[1]}.setItem("${m[2]}", …)`, via));
  // Property-assignment storage: localStorage.vid = … / ["vid"] = …
  for (const m of text.matchAll(/\b(localStorage|sessionStorage)\s*(?:\.\s*([A-Za-z_$][\w$-]*)|\[\s*["'`]([^"'`]{1,80})["'`]\s*\])\s*=(?!=)/g)) {
    const key = m[2] ?? m[3] ?? "";
    if (IDENTIFIER_KEY_RE.test(key))
      out.push(finding("persistent-visitor-id", `Persistent visitor ID in ${m[1]}`, name, text, m.index, `${m[1]}.${key} = …`, via));
  }
  // ANY document.cookie assignment (dot or bracket, literal or
  // computed name, incl. aliased `const d=document; d.cookie=…`
  // via the bare `.cookie =` arm): Encore ships no cookie writes,
  // so the write itself is the shape; a literal name only refines
  // the label. Reads/comparisons (document.cookie, ==, ===) and
  // `.cookie(` calls stay clean.
  for (const m of text.matchAll(/(?:\bdocument\s*(?:\.\s*cookie|\[\s*["'`]cookie["'`]\s*\])|\.\s*cookie)\s*=(?!=)\s*(?:["'`]([^"'`=]{1,80})=)?/g)) {
    const label = m[1] && IDENTIFIER_KEY_RE.test(m[1])
      ? "Persistent visitor ID cookie"
      : "document.cookie write in served bundle (identifier plumbing until reviewed)";
    out.push(finding("persistent-visitor-id", label, name, text, m.index,
      m[1] ? `document.cookie = "${m[1]}=…"` : "document.cookie = …", via));
  }
  for (const m of text.matchAll(/<meta\b[^>]*\bhttp-equiv\s*=\s*["']?set-cookie\b[^>]*>/gi))
    out.push(finding("persistent-visitor-id", "Set-Cookie <meta> in served HTML (identifier plumbing until reviewed)", name, text, m.index, "<meta http-equiv=Set-Cookie …>", via));
  // IndexedDB: persistent store Encore does not ship; opening one
  // is identifier/cache plumbing until reviewed (Saved Shows is
  // localStorage and stays clean above).
  for (const m of text.matchAll(/\bindexedDB\s*(?:\.\s*open|\[\s*["'`]open["'`]\s*\])\s*\(/g))
    out.push(finding("persistent-visitor-id", "indexedDB.open in served bundle (persistent store until reviewed)", name, text, m.index, "indexedDB.open(…)", via));
  for (const m of text.matchAll(/\brandomUUID\s*\(/g)) {
    // Identity context only, tight window: a bare request-id
    // randomUUID in a minified bundle sits near *something* storage-
    // shaped by chance, and identifier-keyed setItem/cookie writes
    // are already caught above — this rule's increment is minting
    // code like `mintVisitorId(){ return crypto.randomUUID() }`.
    const window = text.slice(Math.max(0, m.index - 120), m.index + 120);
    if (/document\s*\.\s*cookie|visitor|device|anonymous|distinct|fingerprint/i.test(window))
      out.push(finding("persistent-visitor-id", "randomUUID minted into persistence/identity context", name, text, m.index, "crypto.randomUUID()", via));
  }
}

function finding(rule, label, file, text, index, match, via) {
  return { rule, label, file, line: lineOf(text, index), match: redact(match), via };
}

const MAX_PER_RULE_FILE = 5;
export function scanText(name, text) {
  const raw = [];
  for (const [via, body] of [["raw", text], ["normalized", normalize(text)]]) {
    if (via === "normalized" && body === text) continue;
    for (const [id, label, re] of RULE_DEFS)
      for (const m of body.matchAll(new RegExp(re.source, "gi")))
        raw.push(finding(id, label, name, body, m.index, m[0], via));
    pixelFindings(name, body, via, raw);
    visitorFindings(name, body, via, raw);
    channelFindings(name, body, via, raw);
  }
  // Dedupe raw-vs-normalized duplicates; cap per rule+file so a
  // minified bundle cannot flood the launch record.
  const seen = new Set(), counts = new Map(), findings = [];
  let suppressed = 0;
  for (const f of raw) {
    const key = `${f.rule}|${f.file}|${f.match.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const n = (counts.get(f.rule) ?? 0) + 1;
    counts.set(f.rule, n);
    if (n > MAX_PER_RULE_FILE) { suppressed++; continue; }
    findings.push(f);
  }
  return { findings, suppressed };
}

// ------------------------------------------------------------- targets
const SCANNABLE = new Set([".html", ".htm", ".js", ".mjs", ".cjs", ".css"]);

export function checkPath(target) {
  const errors = [], scanned = [], findings = [];
  let suppressed = 0;
  let st;
  try { st = statSync(target); }
  catch (e) { return { findings, scanned, suppressed, errors: [`${target}: cannot read (${e.code ?? e.message}) — NOT OBSERVED`] }; }
  const files = [];
  if (st.isDirectory()) {
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.isFile() && SCANNABLE.has(extname(entry.name).toLowerCase())) files.push(p);
      }
    };
    walk(target);
    if (!files.length)
      errors.push(`${target}: no .html/.js/.css files found — empty or wrong directory, NOT OBSERVED (rebuild, or point at the served origin)`);
  } else files.push(target);
  for (const file of files) {
    let text;
    try { text = readFileSync(file, "utf8"); }
    catch (e) { errors.push(`${file}: cannot read (${e.code ?? e.message}) — NOT OBSERVED`); continue; }
    const label = st.isDirectory() ? relative(target, file) : file;
    scanned.push({ name: label, bytes: Buffer.byteLength(text) });
    const r = scanText(label, text);
    findings.push(...r.findings); suppressed += r.suppressed;
  }
  return { findings, scanned, suppressed, errors };
}

const MAX_ASSETS = 24;
// Post-deploy: fetch the served page, then its same-origin
// script/style assets (the bundle is where a code-added tracker
// would live; the HTML is where an edge-injected one appears).
// Cross-origin asset URLs are not fetched — a cross-origin analytics
// script is already a finding from its URL in the HTML.
export async function checkUrl(url, { fetchImpl = fetch } = {}) {
  const errors = [], scanned = [], findings = [];
  let suppressed = 0;
  const get = async (u) => {
    const res = await fetchImpl(u, {
      redirect: "follow",
      headers: { accept: "text/html,application/javascript,text/css,*/*" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // Edge injection can also arrive as a Set-Cookie response
    // header (invisible in the body): surface cookie names only.
    const setCookies = res.headers?.getSetCookie?.()
      ?? (res.headers?.get?.("set-cookie") ? [res.headers.get("set-cookie")] : []);
    return { text: await res.text(), finalUrl: res.url || u, setCookies };
  };
  let page;
  try { page = await get(url); }
  catch (e) { return { findings, scanned, suppressed, errors: [`${url}: fetch failed (${e.message}) — NOT OBSERVED, never PASS`] }; }
  const origin = new URL(page.finalUrl).origin;
  const scan = (name, text, setCookies = []) => {
    scanned.push({ name, bytes: Buffer.byteLength(text) });
    const r = scanText(name, text);
    findings.push(...r.findings); suppressed += r.suppressed;
    for (const c of setCookies)
      findings.push(finding("persistent-visitor-id",
        "Set-Cookie response header on served output (edge-injected identifier plumbing until reviewed)",
        name, "", 0, `Set-Cookie: ${String(c).split("=")[0]}=…`, "raw"));
  };
  scan(page.finalUrl, page.text, page.setCookies);
  const assets = new Set();
  for (const m of page.text.matchAll(/\b(?:src|href)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const ref = m[1] ?? m[2];
    let abs;
    try { abs = new URL(ref, page.finalUrl); } catch { continue; }
    if (abs.origin !== origin) continue;
    if (!/\.(?:js|mjs|cjs|css)$/i.test(abs.pathname)) continue;
    assets.add(abs.href);
  }
  if (assets.size > MAX_ASSETS)
    errors.push(`${url}: ${assets.size} same-origin assets exceeds cap ${MAX_ASSETS} — NOT OBSERVED in full, raise the cap deliberately`);
  for (const asset of [...assets].slice(0, MAX_ASSETS)) {
    try { const r = await get(asset); scan(asset, r.text, r.setCookies); }
    catch (e) { errors.push(`${asset}: asset fetch failed (${e.message}) — NOT OBSERVED`); }
  }
  return { findings, scanned, suppressed, errors };
}

// ----------------------------------------------------------------- CLI
const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.length > 1 || args[0] === "--help" || args[0] === "-h") {
    console.error("usage: node scripts/check-served-analytics.mjs [distDir|file|https://host/|-]");
    process.exit(args.length > 1 ? 2 : 0);
  }
  const target = args[0] ?? fileURLToPath(new URL("../dist", import.meta.url));
  let result;
  if (target === "-") {
    const text = readFileSync(0, "utf8");
    const r = scanText("<stdin>", text);
    result = { findings: r.findings, suppressed: r.suppressed, errors: text.trim() ? [] : ["<stdin>: empty input — NOT OBSERVED"], scanned: [{ name: "<stdin>", bytes: Buffer.byteLength(text) }] };
  } else if (/^https?:\/\//i.test(target)) {
    result = await checkUrl(target);
  } else {
    result = checkPath(target);
  }
  const bytes = result.scanned.reduce((n, s) => n + s.bytes, 0);
  if (result.errors.length) {
    console.error("check-served-analytics: NOT OBSERVED");
    for (const e of result.errors) console.error(`  - ${e}`);
    if (result.findings.length) {
      console.error(`  - plus ${result.findings.length} analytics finding(s) in what was scanned:`);
      for (const f of result.findings) console.error(`    - [${f.rule}] ${f.label}: ${f.file}:${f.line} ${JSON.stringify(f.match)}`);
    }
    process.exit(2);
  }
  if (result.findings.length) {
    console.error(`check-served-analytics: FAIL (${result.findings.length} finding(s)${result.suppressed ? `, ${result.suppressed} suppressed` : ""} in ${result.scanned.length} file(s), ${bytes} bytes)`);
    for (const f of result.findings)
      console.error(`  - [${f.rule}] ${f.label}: ${f.file}:${f.line} ${JSON.stringify(f.match)}${f.via === "normalized" ? " (de-obfuscated)" : ""}`);
    console.error("  Analytics must be OFF (README launch gate / R21): turn the dashboard toggle off or remove the code, redeploy, re-run. Record shape names + host only, never token values.");
    process.exit(1);
  }
  console.log(`check-served-analytics: ok (${result.scanned.length} file(s), ${bytes} bytes, zero analytics shapes — R21 strings cf-beacon/cloudflareinsights/_vercel/insights/speed-insights included)`);
}
