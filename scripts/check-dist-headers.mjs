// Post-build stale-dist guard, wired into `npm run build` AFTER
// `vite build` (which copies public/ -> dist/). check-flags is a
// pre-build gate and deliberately does not look at dist/: failing
// there on a stale dist would block the very build that recopies it.
// This check runs once the copy has happened, so drift can only mean
// the copy did not happen / was tampered with / a manual deploy is
// about to ship an old dist — all fail closed.
//
// Fails unless:
//  (a) public/_headers and dist/_headers both exist and are
//      byte-identical (exact diff summary on drift: sizes, sha256,
//      first differing byte, line-level -/+ diff);
//  (a2) the other public/ copies vite ships verbatim — _redirects,
//      _routes.json, version.json — are byte-identical wherever
//      present: present in public/ requires an identical dist/ copy,
//      present only in dist/ is a stale orphan (deleted from public/
//      but still shipping) and fails, absent from both is skipped.
//      Beyond that list, EVERY regular file under public/
//      (recursive — favicon, robots.txt, .well-known/…, nested
//      subdirs) must have a byte-identical dist/ counterpart at the
//      same relative path; a missing or drifted counterpart fails
//      the same way. Dist-only files at paths public/ does not
//      contain are not checked (generated index.html/assets cannot
//      be told apart from a stale orphan generically), so orphan
//      detection stays with the three listed names above.
//      version.json gets NO generated-file exception: build-id.mjs
//      writes public/version.json before `vite build` in the build
//      script and this check runs after it, so the dist/ copy must
//      equal it byte-for-byte (no build-ID/date/whitespace
//      normalization). A mismatch means a stale/tampered dist/ or a
//      build ID regenerated after the last build — either way the
//      dist/ would attest the wrong build; rebuild, never hand-copy.
//      (Whether the ID itself is fresh for the source is
//      build-id.mjs's job, not this byte check's.)
//  (b) dist/index.html exists, and any CSP it carries in a
//      <meta http-equiv="Content-Security-Policy"> does not
//      contradict the header CSP on the /* rule of public/_headers:
//      every meta directive must exist in the header policy with the
//      exact same source set (meta may omit directives — the header
//      still applies — but may not add, drop sources from, or widen
//      one), duplicate meta tags/directives fail, and directives
//      browsers ignore in meta (frame-ancestors, report-uri,
//      report-to) fail as misleading. A <meta name="referrer"> must
//      match the Referrer-Policy header, and http-equiv metas naming
//      other security headers (ignored by browsers) fail.
// Usage: node scripts/check-dist-headers.mjs [rootDir]
//   rootDir defaults to the repo root; the override exists so tests
//   and a manual pre-deploy check can point at a copied tree.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// Optional public/ copies checked wherever present (see (a2) above).
// _headers is not in this list: it is required on both sides. These
// three stay listed explicitly because only they get stale-orphan
// and absent-from-both-skip semantics; every other public/ file is
// found by the generic walk below and needs no listing.
export const OPTIONAL_PUBLIC_COPIES = ["_redirects", "_routes.json", "version.json"];

// Line-level -/+ diff via LCS. These files are tens of lines; the cap
// only guards against a pathological file flooding the build log.
export function diffSummary(publicBuf, distBuf, name = "_headers") {
  const lines = [
    `public/${name}: ${publicBuf.length} bytes, sha256 ${sha256(publicBuf)}`,
    `dist/${name}:   ${distBuf.length} bytes, sha256 ${sha256(distBuf)}`,
  ];
  let first = 0;
  while (
    first < Math.min(publicBuf.length, distBuf.length) &&
    publicBuf[first] === distBuf[first]
  ) first++;
  const context = (buf) =>
    JSON.stringify(buf.subarray(Math.max(0, first - 20), first + 40).toString("utf8"));
  lines.push(
    `first differing byte at offset ${first}: public ${context(publicBuf)} vs dist ${context(distBuf)}`,
  );
  const a = publicBuf.toString("utf8").split("\n");
  const b = distBuf.toString("utf8").split("\n");
  // LCS lengths table.
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const diff = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) diff.push(`- public line ${i + 1}: ${a[i++]}`);
    else diff.push(`+ dist   line ${j + 1}: ${b[j++]}`);
  }
  while (i < a.length) diff.push(`- public line ${i + 1}: ${a[i++]}`);
  while (j < b.length) diff.push(`+ dist   line ${j + 1}: ${b[j++]}`);
  if (!diff.length)
    lines.push("line diff: none (bytes differ only in line endings / trailing bytes — see offset above)");
  else {
    lines.push(`line diff (- public/${name}, + dist/${name}):`);
    lines.push(...diff.slice(0, 40));
    if (diff.length > 40) lines.push(`… and ${diff.length - 40} more differing line(s)`);
  }
  return lines;
}

// Catch-all (/*) headers from a _headers file: lowerKey -> value.
// First occurrence wins; duplicates/parity are check-flags' job.
function catchAllHeaders(text) {
  const headers = new Map();
  let inCatchAll = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(line)) { inCatchAll = line.trim() === "/*"; continue; }
    if (!inCatchAll) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(key)) headers.set(key, line.slice(colon + 1).trim());
  }
  return headers;
}

// directive -> sorted source tokens; duplicates reported, not merged
// (browsers ignore later duplicates, so the policy would be ambiguous).
function parseCsp(value, where, errors) {
  const directives = new Map();
  for (const part of value.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const name = tokens[0].toLowerCase();
    if (directives.has(name))
      errors.push(`${where}: duplicate ${name} directive — keep exactly one`);
    else directives.set(name, tokens.slice(1).sort());
  }
  return directives;
}

const META_IGNORED_CSP_DIRECTIVES = new Set(["frame-ancestors", "report-uri", "report-to"]);
// http-equiv values browsers ignore (only CSP, content-type, refresh,
// default-style etc. do anything); naming a security header here
// looks like protection that is not in effect.
const IGNORED_HTTP_EQUIV = new Set([
  "strict-transport-security", "x-content-type-options", "x-frame-options",
  "referrer-policy", "permissions-policy", "cross-origin-opener-policy",
  "cross-origin-resource-policy", "x-dns-prefetch-control",
]);

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

// Every <meta> tag's attributes (lowercased names, entity-decoded
// values), comments stripped first — a commented-out meta is inert.
export function parseMetaTags(html) {
  const stripped = html.replace(/<!--[\s\S]*?-->/g, "");
  const tags = [];
  for (const m of stripped.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = new Map();
    for (const a of m[1].matchAll(/([a-zA-Z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/g))
      if (!attrs.has(a[1].toLowerCase()))
        attrs.set(a[1].toLowerCase(), decodeEntities(a[2] ?? a[3] ?? a[4] ?? ""));
    tags.push(attrs);
  }
  return tags;
}

function checkIndexMeta(html, headerCsp, referrerPolicy, errors) {
  const metas = parseMetaTags(html);
  const cspMetas = metas.filter(
    (a) => (a.get("http-equiv") ?? "").trim().toLowerCase() === "content-security-policy",
  );
  for (const attrs of metas) {
    const equiv = (attrs.get("http-equiv") ?? "").trim().toLowerCase();
    if (IGNORED_HTTP_EQUIV.has(equiv))
      errors.push(
        `dist/index.html: <meta http-equiv="${equiv}"> is ignored by browsers — the real value must come from the _headers header; remove the meta`,
      );
    if ((attrs.get("name") ?? "").trim().toLowerCase() === "referrer") {
      const content = (attrs.get("content") ?? "").trim().toLowerCase();
      if (!referrerPolicy)
        errors.push("dist/index.html: <meta name=\"referrer\"> present but public/_headers /* has no Referrer-Policy to agree with");
      else if (content !== referrerPolicy.trim().toLowerCase())
        errors.push(
          `dist/index.html: <meta name="referrer" content="${content}"> contradicts Referrer-Policy "${referrerPolicy}" in public/_headers`,
        );
    }
  }
  if (cspMetas.length > 1)
    errors.push(`dist/index.html: ${cspMetas.length} CSP meta tags — keep at most one`);
  if (!cspMetas.length) return "no CSP meta";
  const content = cspMetas[0].get("content") ?? "";
  if (!content.trim()) {
    errors.push("dist/index.html: CSP meta tag with empty/missing content");
    return "empty CSP meta";
  }
  if (!headerCsp) {
    errors.push("dist/index.html: CSP meta present but public/_headers /* has no Content-Security-Policy to agree with");
    return "CSP meta without header CSP";
  }
  const header = parseCsp(headerCsp, "public/_headers Content-Security-Policy", errors);
  const meta = parseCsp(content, "dist/index.html CSP meta", errors);
  for (const [name, sources] of meta) {
    if (META_IGNORED_CSP_DIRECTIVES.has(name)) {
      errors.push(
        `dist/index.html: CSP meta directive ${name} is ignored in meta tags — it only takes effect as a header; remove it from the meta`,
      );
      continue;
    }
    const headerSources = header.get(name);
    if (!headerSources)
      errors.push(
        `dist/index.html: CSP meta directive ${name} (${sources.join(" ") || "no sources"}) has no counterpart in the header CSP — meta and header policies must not diverge`,
      );
    else if (sources.join(" ") !== headerSources.join(" "))
      errors.push(
        `dist/index.html: CSP meta ${name} "${sources.join(" ")}" contradicts header CSP ${name} "${headerSources.join(" ")}"`,
      );
  }
  return "CSP meta agrees with header CSP";
}

function readOrError(root, rel, errors, hint) {
  try {
    return readFileSync(join(root, rel));
  } catch (e) {
    errors.push(`${rel}: cannot read (${e.code ?? e.message}) — ${hint}`);
    return null;
  }
}

// For where-present copies: ENOENT is a state (absent), any other
// read failure (directory, permissions, …) is an error — fail closed
// rather than treating an unreadable copy as absent.
function readOptional(root, rel, errors) {
  try {
    return { buf: readFileSync(join(root, rel)) };
  } catch (e) {
    if (e.code === "ENOENT") return { buf: null };
    errors.push(
      `${rel}: cannot read (${e.code ?? e.message}) — an unreadable public/ copy cannot be verified against dist/; fix it and rebuild, do not deploy this dist`,
    );
    return { buf: null, unreadable: true };
  }
}

// Every regular file under public/, recursively, as relative paths
// with "/" separators, in sorted order per directory. Decisions:
// empty directories are ignored (no bytes ship, and vite does not
// reliably copy them — requiring a dist/ counterpart would
// false-fail); a symlink to a regular file is followed and
// byte-checked like the file itself (the pre-walk behaviour for the
// listed copies, kept); a symlink to anything else, a broken
// symlink, or a non-regular entry (fifo/socket/device) fails
// closed — vite's copy semantics for those are undefined here, and
// a directory symlink could cycle or escape public/. _headers is
// excluded: its stricter required check covers it, and a broken
// _headers must report once, there. An unreadable directory fails
// closed; a missing public/ itself is already reported via
// public/_headers, so it adds no second error here.
function walkPublic(root, errors) {
  const found = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(join(root, "public", rel), { withFileTypes: true });
    } catch (e) {
      if (!(rel === "" && e.code === "ENOENT"))
        errors.push(
          `public/${rel}: cannot list (${e.code ?? e.message}) — an unlistable public/ directory cannot be verified against dist/; fix it and rebuild, do not deploy this dist`,
        );
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (child === "_headers") continue;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) found.push(child);
      else if (entry.isSymbolicLink()) {
        let st;
        try {
          st = statSync(join(root, "public", child));
        } catch (e) {
          errors.push(
            `public/${child}: cannot stat symlink target (${e.code ?? e.message}) — a broken or unreadable symlink in public/ cannot be verified against dist/; fix it and rebuild, do not deploy this dist`,
          );
          continue;
        }
        if (st.isFile()) found.push(child);
        else
          errors.push(
            `public/${child}: symlink to a non-regular file — only regular files (or symlinks to them) can be byte-checked against dist/; replace it with a regular file and rebuild, do not deploy this dist`,
          );
      } else {
        errors.push(
          `public/${child}: not a regular file — only regular files (or symlinks to them) can be byte-checked against dist/; remove it and rebuild, do not deploy this dist`,
        );
      }
    }
  };
  walk("");
  return found;
}

const COPY_STALE_HINT = {
  "_redirects": "stale redirect rules would ship",
  "_routes.json": "stale function routing would ship",
  "version.json":
    "dist would attest the wrong build (a build ID regenerated after the last build also lands here)",
};

// Returns { errors, summary } — summary is the ok-line detail.
export function checkDistHeaders(root) {
  const errors = [];
  const publicBuf = readOrError(root, "public/_headers", errors,
    "the source of truth for headers is missing; restore it before building/deploying");
  const distBuf = readOrError(root, "dist/_headers", errors,
    "vite copies public/ -> dist/ during build, so a missing dist copy means the build did not run or dist is incomplete — rebuild, do not deploy this dist");
  const indexBuf = readOrError(root, "dist/index.html", errors,
    "the built entry page is missing — rebuild, do not deploy this dist");

  if (publicBuf && distBuf && !publicBuf.equals(distBuf)) {
    errors.push(
      "dist/_headers is not byte-identical to public/_headers (stale or tampered dist — rebuild so vite recopies public/, do not hand-edit dist/):\n" +
        diffSummary(publicBuf, distBuf).map((l) => `      ${l}`).join("\n"),
    );
  }

  const copiesChecked = [];
  const copiesSkipped = [];
  // Listed optionals first (their orphan/skip semantics apply even
  // when absent from public/), then every other public/ file the
  // walk found. Dist-only paths are never enumerated, so generated
  // dist/index.html and dist/assets/* cannot false-fail.
  const copyNames = [...new Set([...OPTIONAL_PUBLIC_COPIES, ...walkPublic(root, errors)])];
  for (const name of copyNames) {
    const staleHint = COPY_STALE_HINT[name] ?? "a stale copy of the public file would ship";
    const pub = readOptional(root, `public/${name}`, errors);
    const dist = readOptional(root, `dist/${name}`, errors);
    if (pub.unreadable || dist.unreadable) continue;
    if (!pub.buf && !dist.buf) {
      copiesSkipped.push(name);
    } else if (pub.buf && !dist.buf) {
      errors.push(
        `dist/${name}: missing, but public/${name} exists (${pub.buf.length} bytes, sha256 ${sha256(pub.buf)}) — vite copies public/ -> dist/ during build, so a missing dist copy means the build did not run or dist is incomplete; rebuild, do not deploy this dist`,
      );
    } else if (!pub.buf && dist.buf) {
      errors.push(
        `dist/${name}: present (${dist.buf.length} bytes, sha256 ${sha256(dist.buf)}) but public/${name} does not exist — stale orphan: deleted from public/ but still shipping (${staleHint}); rebuild so dist/ is regenerated, do not hand-delete from dist/`,
      );
    } else if (!pub.buf.equals(dist.buf)) {
      errors.push(
        `dist/${name} is not byte-identical to public/${name} (stale or tampered dist — ${staleHint}; rebuild so vite recopies public/, do not hand-edit dist/):\n` +
          diffSummary(pub.buf, dist.buf, name).map((l) => `      ${l}`).join("\n"),
      );
    } else {
      copiesChecked.push(`${name} (${pub.buf.length} bytes)`);
    }
  }

  let metaSummary = "index.html not checked";
  if (indexBuf) {
    const headers = publicBuf ? catchAllHeaders(publicBuf.toString("utf8")) : new Map();
    if (publicBuf && !headers.has("content-security-policy"))
      errors.push("public/_headers: no Content-Security-Policy on the /* rule — cannot verify dist/index.html against a header CSP");
    metaSummary = checkIndexMeta(
      indexBuf.toString("utf8"),
      headers.get("content-security-policy"),
      headers.get("referrer-policy"),
      errors,
    );
  }

  const copiesSummary =
    (copiesChecked.length
      ? `public copies byte-identical: ${copiesChecked.join(", ")}`
      : "no optional public copies present") +
    (copiesSkipped.length ? ` (absent in both, skipped: ${copiesSkipped.join(", ")})` : "");
  const summary = publicBuf && distBuf
    ? `dist/_headers byte-identical to public/_headers (${publicBuf.length} bytes, sha256 ${sha256(publicBuf).slice(0, 12)}…), ${copiesSummary}, dist/index.html: ${metaSummary}`
    : metaSummary;
  return { errors, summary };
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error("check-dist-headers: FAIL\n  - usage: node scripts/check-dist-headers.mjs [rootDir]");
    process.exit(1);
  }
  const root = args[0] ?? fileURLToPath(new URL("../", import.meta.url));
  const { errors, summary } = checkDistHeaders(root);
  if (errors.length) {
    console.error("check-dist-headers: FAIL");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`check-dist-headers: ok (${summary})`);
}
