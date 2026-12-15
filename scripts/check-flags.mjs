// Stage A deploy check, wired into `npm run build`.
//
// Fails the build unless:
//  (a) wrangler.toml declares all four provider flags explicitly,
//      exactly once each — a duplicate declaration anywhere in the
//      file (inside [vars], under another table, at EOF, dotted,
//      quoted-key, inline-table, or unquoted form) is rejected, so a
//      second line can never hide behind the first match. Commented
//      mentions and flag names inside string values are not
//      declarations and do not count. The same exactly-once rule
//      applies to the commented lines in .dev.vars.example, and
//  (b) none is "true" — until a D-decision record exists, any prod
//      "true" is an unrecorded legal/product decision, so the enabling
//      change must update this check + cite the decision in the same
//      commit (and, for iTunes, land the badge module first);
//  (c) provider names in src/App.tsx occur only in comments — all copy
//      goes through src/provider-copy.js (sourceLabel included);
//  (d) public/_headers and vercel.json agree on every header of every
//      rule (all nine catch-all security headers, which must all be
//      present, plus the cache rules), with no duplicate rule, header,
//      or CSP directive on either side; neither file allows
//      SoundCloud/Bandcamp in any header value (case-insensitive —
//      CSP/PP hosts are), and the frame-src fallback chain
//      (frame-src / child-src / default-src) carries no scheme-only
//      (`https:`) or wildcard source that would allow embeds without
//      naming a host, while those providers are off;
//  (e) .dev.vars.example lists all four flags as false;
//  (f) env parity: every rate-limit env name referenced in code
//      (by name, or referenced from a rate-limit module) is
//      documented in README and listed in both example files
//      (.dev.vars.example, .env.example), and every name listed in
//      an example file is actually read by code — a dead example
//      name (the old SOUNDCLOUD_CLIENT_ID) or a binding listed as
//      env (ENCORE_CACHE) fails. Example files carry no secret
//      values, .env.example flags stay commented false, the plain
//      rate-limit settings in both examples match wrangler.toml,
//      and .gitignore keeps real .env/.dev.vars files out while
//      allowing the .example files;
//  (g) while all four provider flags are false in wrangler.toml, the
//      static meta description in index.html (plus og:/twitter:
//      description, if ever added) carries no sampler/hear/play
//      promise — crawlers and social cards never run the client's
//      capability gate, so static copy must be true in the all-off
//      state. Restoring a sampler claim is part of the enabling
//      D-decision change, alongside updating (b).
// Vercel dashboard env cannot be build-checked; README carries the
// post-deploy /api/health verification for both hosts.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const FLAG_VARS = [
  "ENCORE_ENABLE_ITUNES_PREVIEWS",
  "ENCORE_ENABLE_DEEZER_PREVIEWS",
  "ENCORE_ENABLE_SOUNDCLOUD_SCRAPE",
  "ENCORE_ENABLE_BANDCAMP_SCRAPE",
];

const PROVIDER_NAMES = /iTunes|Deezer|SoundCloud|Bandcamp|Apple Music/;

// Every flag declaration in the file, as { name, line } — not just the
// first canonical match. A declaration is a flag name used as a key:
// bare or quoted, alone or as any segment of a dotted key
// (`vars.FLAG = ...`, `FLAG.sub = ...`), at line start or inside an
// inline table (`vars = { FLAG = ... }`), with any value form
// (quoted, single-quoted, or bare `true`), or as a segment of a table
// header (`[vars.FLAG]`). Tokenizing (rather than line regexes) is
// what keeps commented-out mentions and flag names inside string
// values from counting, while still catching forms a `^FLAG = "..."`
// regex would miss. This is a counter, not a TOML parser: anything
// key-shaped that names a flag counts, and duplicates fail closed.
function flagDeclarations(text) {
  const tokens = [];
  let line = 1;
  let lineStart = true; // no token yet on this line (table-header test)
  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (ch === "\n") { line++; lineStart = true; i++; continue; }
    if (ch === " " || ch === "\t" || ch === "\r") { i++; continue; }
    if (ch === "#") { while (i < text.length && text[i] !== "\n") i++; continue; }
    const atLineStart = lineStart;
    lineStart = false;
    if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      const quote = text.slice(i, i + 3);
      const end = text.indexOf(quote, i + 3);
      const stop = end === -1 ? text.length : end;
      const value = text.slice(i + 3, stop);
      tokens.push({ type: "string", value, line, atLineStart });
      line += value.split("\n").length - 1;
      i = end === -1 ? text.length : end + 3;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch && text[j] !== "\n") {
        if (ch === '"' && text[j] === "\\") j++;
        j++;
      }
      tokens.push({ type: "string", value: text.slice(i + 1, j), line, atLineStart });
      i = j < text.length && text[j] === ch ? j + 1 : j;
      continue;
    }
    if ("{}[],.=".includes(ch)) {
      tokens.push({ type: "punct", value: ch, line, atLineStart });
      i++;
      continue;
    }
    let j = i;
    while (j < text.length && !' \t\r\n,{}[]=#."\''.includes(text[j])) j++;
    tokens.push({ type: "bare", value: text.slice(i, j), line, atLineStart });
    i = j;
  }

  const declarations = [];
  const isKey = (t) => t && (t.type === "bare" || t.type === "string");
  // Segments of the dotted key starting at token k, plus the index
  // just past it; null if token k does not start a key.
  const keyChain = (k) => {
    if (!isKey(tokens[k])) return null;
    const segments = [tokens[k]];
    let j = k + 1;
    while (tokens[j]?.value === "." && isKey(tokens[j + 1])) {
      segments.push(tokens[j + 1]);
      j += 2;
    }
    return { segments, next: j };
  };
  const record = (segments) => {
    for (const seg of segments)
      if (FLAG_VARS.includes(seg.value)) declarations.push({ name: seg.value, line: seg.line });
  };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    // Table header at line start: [vars.FLAG] / [[FLAG]]. The
    // previous-token guard keeps a nested-array element on its own
    // line (`arr = [\n["FLAG"],\n]`) from looking like a header.
    if (t.value === "[" && t.atLineStart && !["[", ",", "=", "{"].includes(tokens[k - 1]?.value)) {
      let j = k + 1;
      if (tokens[j]?.value === "[") j++;
      const chain = keyChain(j);
      if (chain && tokens[chain.next]?.value === "]") record(chain.segments);
      continue;
    }
    if (tokens[k - 1]?.value === ".") continue; // mid-chain; parsed from its start
    const chain = keyChain(k);
    if (chain && tokens[chain.next]?.value === "=") record(chain.segments);
  }
  return declarations;
}

export function checkWrangler(text) {
  const errors = [];
  const declarations = flagDeclarations(text);
  for (const name of FLAG_VARS) {
    const found = declarations.filter((d) => d.name === name);
    if (found.length > 1)
      errors.push(
        `wrangler.toml: ${name} is declared ${found.length} times (lines ${found.map((d) => d.line).join(", ")}) — duplicate flag declarations are rejected anywhere in the file; keep exactly one explicit declaration`,
      );
    const m = text.match(new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, "m"));
    if (!m) errors.push(`wrangler.toml: ${name} is not declared explicitly`);
    else if (m[1] === "true")
      errors.push(
        `wrangler.toml: ${name} = "true" — enabling a provider in prod requires a recorded D-decision; update this check and cite it in the same commit`,
      );
    else if (m[1] !== "false")
      errors.push(`wrangler.toml: ${name} = "${m[1]}" — prod value must be exactly "false" until a recorded decision enables it`);
  }
  return errors;
}

export function checkDevVarsExample(text) {
  const errors = [];
  for (const name of FLAG_VARS) {
    const found = text.match(new RegExp(`^[ \\t]*#?[ \\t]*${name}[ \\t]*=`, "gm")) ?? [];
    if (found.length > 1)
      errors.push(
        `.dev.vars.example: ${name} is declared ${found.length} times — duplicate flag declarations are rejected; keep exactly one commented-out false line`,
      );
    if (!new RegExp(`^#\\s*${name}=false\\s*$`, "m").test(text))
      errors.push(`.dev.vars.example: ${name} must be listed commented out as false`);
  }
  return errors;
}

// Strip block comments (incl. JSX {/* */}) and full-line // comments;
// provider names anywhere else in App.tsx (strings, JSX text, trailing
// comments) fail. Stricter than "comments/types only" on purpose: copy
// has exactly one home, src/provider-copy.js.
export function checkAppCopy(text) {
  const stripped = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
  const errors = [];
  stripped.split("\n").forEach((line, i) => {
    if (PROVIDER_NAMES.test(line))
      errors.push(`src/App.tsx: provider name outside a comment (stripped line ${i + 1}): ${line.trim().slice(0, 120)} — route copy through src/provider-copy.js`);
  });
  return errors;
}

// Header parity + Stage A embed trim. Both files are parsed into
// rule -> header maps (keys compared case-insensitively, values
// exactly) instead of first-match regexes: Cloudflare merges every
// matching _headers rule and Vercel applies every matching entry, so
// a second CSP hiding behind the first would reach the wire. Every
// occurrence is therefore kept for the banned-host / frame-src scans,
// and duplicates (rule, header key in any casing, CSP directive) are
// errors in their own right. Header values themselves are not pinned
// here — a deliberate value change made identically in both files
// passes; dropping one of the nine catch-all headers from both does
// not, so removal takes a guard edit in the same commit.
const REQUIRED_CATCH_ALL_HEADERS = [
  "Strict-Transport-Security",
  "Content-Security-Policy",
  "X-Content-Type-Options",
  "X-Frame-Options",
  "Referrer-Policy",
  "Permissions-Policy",
  "Cross-Origin-Opener-Policy",
  "Cross-Origin-Resource-Policy",
  "X-DNS-Prefetch-Control",
];
// Hosts are case-insensitive in CSP and Permissions-Policy, so the
// ban must be too: https://W.SOUNDCLOUD.COM is a working embed origin.
// 2026-12-15 enabling decision (artifact parity): exact embed hosts
// w.soundcloud.com + bandcamp.com are allowed; any other SC/BC host
// (subdomains, lookalikes) stays banned.
const BANNED_EMBED_HOSTS = /(?:[a-z0-9-]+\.)?(?:soundcloud|bandcamp)\.com/i;
const ALLOWED_EMBED_HOSTS = new Set(["w.soundcloud.com", "bandcamp.com"]);
const hasBannedEmbedHost = (value) =>
  [...String(value).matchAll(/(?:[a-z0-9-]+\.)?(?:soundcloud|bandcamp)\.com/gi)]
    .some((m) => !ALLOWED_EMBED_HOSTS.has(m[0].toLowerCase()));
// frame-src falls back to child-src, then default-src, so a
// scheme-only or wildcard source in any of the three allows embeds
// from any host without naming SoundCloud/Bandcamp. (img-src /
// media-src https: are a separate, already-known allowance and are
// deliberately not policed here.)
const FRAME_FALLBACK_DIRECTIVES = new Set(["frame-src", "child-src", "default-src"]);
const SCHEME_ONLY_SOURCE = /^[a-z][a-z0-9+.-]*:$/i;

function parseHeadersFile(text, errors) {
  const rules = new Map(); // path -> Map(lowerKey -> { key, value })
  const occurrences = []; // every header line, duplicates included
  let current = null;
  let currentPath = null;
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\r$/, "");
    if (!line.trim() || line.trimStart().startsWith("#")) return;
    if (!/^\s/.test(line)) {
      currentPath = line.trim();
      if (rules.has(currentPath)) {
        errors.push(
          `public/_headers: duplicate rule for ${currentPath} (line ${i + 1}) — Cloudflare merges matching rules, so a second rule can add headers behind the first; keep exactly one rule per path`,
        );
        current = new Map(); // parse on, but parity uses the first rule
      } else {
        current = new Map();
        rules.set(currentPath, current);
      }
      return;
    }
    const trimmed = line.trim();
    // Cloudflare detach syntax ("! Header-Name") removes a header set
    // by an earlier rule; it has no Vercel equivalent, so it is kept
    // as its own key and parity rejects it.
    const colon = trimmed.startsWith("!") ? -1 : trimmed.indexOf(":");
    const key = (colon === -1 ? trimmed : trimmed.slice(0, colon)).trim();
    const value = colon === -1 ? "" : trimmed.slice(colon + 1).trim();
    if (!current) {
      errors.push(`public/_headers: header line before any rule (line ${i + 1}): ${trimmed.slice(0, 120)}`);
      return;
    }
    if (!key || (colon === -1 && !trimmed.startsWith("!"))) {
      errors.push(`public/_headers: malformed header line ${i + 1}: ${trimmed.slice(0, 120)}`);
      return;
    }
    occurrences.push({ source: currentPath, key, value });
    const lower = key.toLowerCase();
    if (current.has(lower))
      errors.push(
        `public/_headers: duplicate ${key} header in rule ${currentPath} (line ${i + 1}) — duplicate header definitions are rejected; keep exactly one`,
      );
    else current.set(lower, { key, value });
  });
  return { rules, occurrences, ok: true };
}

function parseVercelHeaders(text, errors) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    errors.push(`vercel.json: invalid JSON (${e.message})`);
    return { rules: new Map(), occurrences: [], ok: false };
  }
  if (!Array.isArray(parsed.headers)) {
    errors.push("vercel.json: headers array missing");
    return { rules: new Map(), occurrences: [], ok: false };
  }
  const rules = new Map();
  const occurrences = [];
  for (const entry of parsed.headers) {
    if (!entry || typeof entry.source !== "string" || !Array.isArray(entry.headers)) {
      errors.push("vercel.json: header entry without a string source / headers array");
      continue;
    }
    // has/missing conditions would make a rule apply conditionally in
    // a way parity cannot model; fail closed rather than ignore them.
    const extra = Object.keys(entry).filter((k) => k !== "source" && k !== "headers");
    if (extra.length)
      errors.push(
        `vercel.json: header rule ${entry.source} carries unsupported condition key(s) ${extra.join(", ")} — conditional header rules are rejected; update this check if one is ever intended`,
      );
    let rule;
    if (rules.has(entry.source)) {
      errors.push(
        `vercel.json: duplicate header rule for ${entry.source} — Vercel applies every matching entry, so a second entry can add headers behind the first; keep exactly one entry per source`,
      );
      rule = new Map();
    } else {
      rule = new Map();
      rules.set(entry.source, rule);
    }
    for (const h of entry.headers) {
      if (!h || typeof h.key !== "string" || typeof h.value !== "string") {
        errors.push(`vercel.json: header entry in rule ${entry.source} without a string key/value`);
        continue;
      }
      occurrences.push({ source: entry.source, key: h.key, value: h.value });
      const lower = h.key.toLowerCase();
      if (rule.has(lower))
        errors.push(
          `vercel.json: duplicate ${h.key} header in rule ${entry.source} — duplicate header definitions are rejected; keep exactly one`,
        );
      else rule.set(lower, { key: h.key, value: h.value });
    }
  }
  return { rules, occurrences, ok: true };
}

function checkCspDirectives(where, source, value, errors) {
  const seen = new Set();
  for (const part of value.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const directive = tokens[0].toLowerCase();
    if (seen.has(directive))
      errors.push(
        `${where}: duplicate ${directive} directive in Content-Security-Policy on ${source} — browsers ignore later duplicates, so the policy is ambiguous; keep exactly one`,
      );
    seen.add(directive);
    if (!FRAME_FALLBACK_DIRECTIVES.has(directive)) continue;
    for (const token of tokens.slice(1)) {
      if (token.includes("*") || SCHEME_ONLY_SOURCE.test(token))
        errors.push(
          `${where}: Content-Security-Policy ${directive} source "${token}" on ${source} allows embeds from any host without naming one, while SoundCloud/Bandcamp are off (Stage A CSP trim) — name exact hosts, or update this check with the enabling decision`,
        );
    }
  }
}

// Cloudflare "/*" / "/assets/*" is Vercel "/(.*)" / "/assets/(.*)".
function normalizeCfSource(path) {
  return path.endsWith("/*") ? `${path.slice(0, -1)}(.*)` : path;
}

export function checkCsp(headersText, vercelText) {
  const errors = [];
  const cf = parseHeadersFile(headersText, errors);
  const vc = parseVercelHeaders(vercelText, errors);

  for (const [where, parsed] of [["public/_headers", cf], ["vercel.json", vc]]) {
    for (const { source, key, value } of parsed.occurrences) {
      if (hasBannedEmbedHost(value))
        errors.push(
          `${where}: ${key} on ${source} allows SoundCloud/Bandcamp while those providers are off (Stage A CSP trim)`,
        );
      if (key.toLowerCase() === "content-security-policy")
        checkCspDirectives(where, source, value, errors);
      // Same any-host shape in Permissions-Policy: autoplay=* /
      // fullscreen=* delegates to every origin, SC/BC included,
      // without naming them.
      if (key.toLowerCase() === "permissions-policy" && value.includes("*"))
        errors.push(
          `${where}: Permissions-Policy on ${source} carries a wildcard (*) delegation to any origin while SoundCloud/Bandcamp are off (Stage A CSP trim) — name exact origins, or update this check with the enabling decision`,
        );
    }
  }

  // All nine catch-all headers must be present on both hosts, not
  // merely in parity (parity alone passes if both files drop one).
  for (const [where, parsed, catchAll] of [
    ["public/_headers", cf, "/*"],
    ["vercel.json", vc, "/(.*)"],
  ]) {
    if (!parsed.ok) continue;
    const rule = parsed.rules.get(catchAll);
    if (!rule) {
      errors.push(`${where}: catch-all rule ${catchAll} missing`);
      continue;
    }
    for (const name of REQUIRED_CATCH_ALL_HEADERS)
      if (!rule.has(name.toLowerCase())) errors.push(`${where}: ${name} missing from catch-all rule ${catchAll}`);
  }

  // Full parity: every rule, every header (the nine plus cache rules).
  if (cf.ok && vc.ok) {
    const cfNorm = new Map();
    for (const [path, rule] of cf.rules) {
      const norm = normalizeCfSource(path);
      if (cfNorm.has(norm))
        errors.push(`public/_headers: rules ${path} and an earlier rule both normalize to ${norm} — keep exactly one`);
      else cfNorm.set(norm, rule);
    }
    for (const source of new Set([...cfNorm.keys(), ...vc.rules.keys()])) {
      const fromCf = cfNorm.get(source);
      const fromVc = vc.rules.get(source);
      if (!fromCf) { errors.push(`vercel.json: header rule ${source} has no public/_headers counterpart`); continue; }
      if (!fromVc) { errors.push(`public/_headers: header rule ${source} has no vercel.json counterpart`); continue; }
      for (const lower of new Set([...fromCf.keys(), ...fromVc.keys()])) {
        const a = fromCf.get(lower);
        const b = fromVc.get(lower);
        if (!a) errors.push(`vercel.json: ${b.key} on ${source} has no public/_headers counterpart`);
        else if (!b) errors.push(`public/_headers: ${a.key} on ${source} has no vercel.json counterpart`);
        else if (a.value.trim() !== b.value.trim())
          errors.push(`${a.key} on ${source} differs between public/_headers and vercel.json`);
      }
    }
  }
  return errors;
}

// --- Env parity (f) -------------------------------------------------
// The rate-limit trio is named explicitly because it is the surface
// that drifted undocumented; the parity scan itself is general, so a
// future env name in any server module is held to the same rule.
export const RATE_LIMIT_VARS = [
  "ENCORE_RATE_LIMIT_MODE",
  "ENCORE_API_DEGRADED",
  "ENCORE_RATE_LIMIT_SECRET",
];
// Plain (non-secret) rate-limit settings declared in wrangler.toml
// [vars]; both example files must mirror the declared setting.
const RATE_LIMIT_PLAIN_VARS = ["ENCORE_RATE_LIMIT_MODE", "ENCORE_API_DEGRADED"];
// Platform bindings reachable via `env` that are NOT env vars and
// must never be provisioned/listed as one.
const BINDING_NAMES = new Set(["ENCORE_CACHE"]);
const SECRET_NAME = /(?:SECRET|API_KEY|TOKEN|PASSWORD|PRIVATE)/;
// Example files are names-only for secrets: empty, or the redaction
// placeholder, and nothing else. Values are never echoed in errors.
const PLACEHOLDER_VALUES = new Set(["", "<redacted>", "redacted"]);

// Server env names referenced by code, as Map name -> [paths].
// Recognized reads: env.NAME, env?.NAME, process.env.NAME,
// context.env.NAME, env["NAME"] / env?.['NAME'], and destructuring
// `const { NAME } = env` (incl. rename/default). Commented mentions
// (block or full-line) and bare string literals (e.g. the
// provider-flags name map) are not reads. VITE_* names are public
// frontend config, not server env, and are out of scope here.
export function codeEnvNames(sources) {
  const found = new Map();
  const record = (name, path) => {
    if (!name || name.startsWith("VITE_")) return;
    if (!found.has(name)) found.set(name, []);
    if (path && !found.get(name).includes(path)) found.get(name).push(path);
  };
  for (const source of sources ?? []) {
    const path = typeof source === "string" ? "" : source.path ?? "";
    const text = (typeof source === "string" ? source : source.text ?? "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n");
    for (const m of text.matchAll(/\benv\s*(?:\?\.|\.)\s*([A-Z][A-Z0-9_]*)/g)) record(m[1], path);
    for (const m of text.matchAll(/\benv\s*(?:\?\.)?\s*\[\s*["'`]([A-Z][A-Z0-9_]*)["'`]\s*\]/g)) record(m[1], path);
    for (const m of text.matchAll(/\{([^{}]*)\}\s*=\s*(?:[A-Za-z_$][\w$]*\s*(?:\?\.|\.)\s*)?env\b/g))
      for (const part of m[1].split(",")) {
        const name = part.trim().match(/^([A-Z][A-Z0-9_]*)\s*(?::|=|$)/);
        if (name) record(name[1], path);
      }
  }
  return found;
}

// NAME=value lines of an example env file, commented or not, as
// { name, value, line, commented }. Prose comments that merely
// mention a name mid-sentence are not entries.
export function exampleEnvEntries(text) {
  const entries = [];
  String(text ?? "").split("\n").forEach((raw, i) => {
    const m = raw.match(/^\s*(#)?\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) return;
    entries.push({
      name: m[2],
      value: m[3].replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1"),
      line: i + 1,
      commented: Boolean(m[1]),
    });
  });
  return entries;
}

export function checkEnvParity({ codeSources, readme, devVarsExample, envExample, gitignore, wrangler } = {}) {
  const errors = [];
  for (const [field, value] of Object.entries({ codeSources, readme, devVarsExample, envExample }))
    if (value === undefined || value === null)
      errors.push(`env parity: ${field} input missing — the gate fails closed rather than skipping the check`);
  if (errors.length) return errors;

  const code = codeEnvNames(codeSources);
  const examples = [
    [".dev.vars.example", exampleEnvEntries(devVarsExample)],
    [".env.example", exampleEnvEntries(envExample)],
  ];
  const exampleNames = examples.map(([, entries]) => new Set(entries.map((e) => e.name)));

  // Code -> docs/examples, scoped to rate-limit names: the trio,
  // any RATE_LIMIT-named var, or any env name referenced from a
  // rate-limit module (a future kill-switch name there counts even
  // if it is not RATE_LIMIT-shaped). Other surfaces are deliberately
  // out of this direction — e.g. conditional production-only sink
  // names and platform-provided names (VERCEL_ENV) must NOT be
  // listed in local example files, and Stage A flags are gated
  // above. A rate-limit name README or either example file lacks
  // is exactly the drift that left dashboards unprovisioned.
  const isRateLimitName = (name) =>
    RATE_LIMIT_VARS.includes(name)
    || name.includes("RATE_LIMIT")
    || (code.get(name) ?? []).some((p) => /rate-limit/.test(p));
  for (const name of [...code.keys()].sort()) {
    if (BINDING_NAMES.has(name) || !isRateLimitName(name)) continue;
    const where = code.get(name).length ? ` (referenced in ${code.get(name).join(", ")})` : "";
    if (!new RegExp(`\\b${name}\\b`).test(readme))
      errors.push(`README.md: env name ${name}${where} is referenced in code but missing from README — document it in the env table in the same change`);
    examples.forEach(([file], i) => {
      if (!exampleNames[i].has(name))
        errors.push(`${file}: env name ${name}${where} is referenced in code but missing from ${file} — list it (names only, no secret values) in the same change`);
    });
  }

  // Examples -> code: a listed name no code reads invites
  // provisioning a dead secret; duplicates and secret values in an
  // example file fail for the same reason.
  for (const [file, entries] of examples) {
    const seen = new Map();
    for (const entry of entries) {
      if (seen.has(entry.name))
        errors.push(`${file}: ${entry.name} is listed ${entries.filter((e) => e.name === entry.name).length} times (lines ${entries.filter((e) => e.name === entry.name).map((e) => e.line).join(", ")}) — duplicate example entries are rejected; keep exactly one`);
      seen.set(entry.name, entry);
      if (BINDING_NAMES.has(entry.name))
        errors.push(`${file}: ${entry.name} is a Cloudflare KV binding, not an env var — remove it from ${file}; do not provision it as env`);
      else if (!code.has(entry.name))
        errors.push(`${file}: ${entry.name} is listed but no code reads it — remove the dead entry, or wire the code that reads it in the same change`);
      if (SECRET_NAME.test(entry.name) && !PLACEHOLDER_VALUES.has(entry.value))
        errors.push(`${file}: ${entry.name} carries a non-placeholder value (line ${entry.line}) — example files are names only; secrets live in the dashboard / secret store, never in repo`);
    }
  }

  // .env.example Stage A flags: exactly one commented false each,
  // same rule checkDevVarsExample applies to .dev.vars.example.
  const envEntries = examples[1][1];
  for (const name of FLAG_VARS) {
    const found = envEntries.filter((e) => e.name === name);
    if (found.length === 1 && !(found[0].commented && found[0].value === "false"))
      errors.push(`.env.example: ${name} must be listed commented out as false`);
  }

  // Plain rate-limit settings mirror wrangler.toml [vars] in both
  // examples, so local dev cannot silently run a different mode or
  // kill-switch state than the declared prod setting.
  if (wrangler !== undefined && wrangler !== null) {
    for (const name of RATE_LIMIT_PLAIN_VARS) {
      const declared = wrangler.match(new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, "m"));
      if (!declared) {
        errors.push(`wrangler.toml: ${name} is not declared explicitly in [vars] — rate-limit plain settings must be declared, not left to code defaults`);
        continue;
      }
      for (const [file, entries] of examples) {
        const entry = entries.find((e) => e.name === name);
        if (entry && entry.value !== declared[1])
          errors.push(`${file}: ${name} does not match the setting declared in wrangler.toml — keep the examples in parity with [vars]`);
      }
    }
  }

  // Real env files stay out of git; the .example files stay in.
  // Negations only work after the ignore patterns they except.
  if (gitignore !== undefined && gitignore !== null) {
    const lines = gitignore.split("\n").map((l) => l.trim());
    for (const required of [".env", ".env.*", "!.env.example", ".dev.vars", ".dev.vars.*", "!.dev.vars.example"])
      if (!lines.includes(required))
        errors.push(`.gitignore: ${required} rule missing — real .env/.dev.vars files must be ignored while the .example files are allowed`);
    for (const [ignore, negation] of [[".env.*", "!.env.example"], [".dev.vars.*", "!.dev.vars.example"]])
      if (lines.includes(ignore) && lines.includes(negation) && lines.indexOf(negation) < lines.indexOf(ignore))
        errors.push(`.gitignore: ${negation} must come after ${ignore} or the example file is ignored too`);
  }
  return errors;
}

// Server code sources for the parity scan: functions/, api/, lib/,
// src/ (tests and generated files excluded — tests set fake env,
// generated files are build output, never hand-edited).
export function collectServerCodeSources(root) {
  const sources = [];
  const walk = (rel) => {
    for (const entry of readdirSync(new URL(`${rel}/`, root), { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.(?:js|mjs|ts|tsx|mts)$/.test(entry.name)
        && !/\.test\./.test(entry.name) && !/\.generated\./.test(entry.name))
        sources.push({ path, text: readFileSync(new URL(path, root), "utf8") });
    }
  };
  for (const dir of ["functions", "api", "lib", "src"]) walk(dir);
  return sources.sort((a, b) => a.path.localeCompare(b.path));
}

// --- Meta promise (g) ------------------------------------------------
// Static description copy cannot capability-gate, so while every
// provider flag is false in prod config it must not promise audio:
// no sampler/hear/play/listen/preview/Lineup Mix wording. If a flag
// is ever "true", this guard stands down — but checkWrangler (b)
// still fails that build until the enabling D-decision change
// updates it, so a promise can only ship with the recorded decision.
// A missing description meta fails closed: deleting the tag is not a
// way around the promise check.
const META_PROMISE = /\b(samplers?|hear|hears|hearing|play|plays|playing|playback|player|listen|listening|previews?|lineup\s+mix)\b/i;
const META_DESCRIPTION_KEYS = new Set(["description", "og:description", "twitter:description"]);

export function checkMetaPromise(indexHtml, wrangler) {
  if (indexHtml === undefined || indexHtml === null)
    return ["index.html: input missing — the meta promise gate fails closed rather than skipping the check"];
  const anyOn = FLAG_VARS.some((name) =>
    new RegExp(`^${name}\\s*=\\s*"true"`, "m").test(wrangler ?? ""));
  if (anyOn) return [];
  const errors = [];
  let sawDescription = false;
  for (const tag of indexHtml.match(/<meta\b[^>]*>/gi) ?? []) {
    const attr = (name) =>
      tag.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i"))?.[1] ??
      tag.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, "i"))?.[1];
    const key = (attr("name") ?? attr("property") ?? "").toLowerCase();
    if (!META_DESCRIPTION_KEYS.has(key)) continue;
    if (key === "description") sawDescription = true;
    const content = attr("content") ?? "";
    const promise = content.match(META_PROMISE);
    if (promise)
      errors.push(
        `index.html: meta ${key} promises audio ("${promise[0]}") while all four provider flags are false in wrangler.toml — static copy cannot capability-gate, so keep it neutral (dates/venues/prices/ticket links) until an enabling D-decision turns a provider on`,
      );
  }
  if (!sawDescription)
    errors.push("index.html: no meta description found — the promise gate fails closed rather than passing on a missing tag");
  return errors;
}

export function checkFlags({ wrangler, devVarsExample, app, headers, vercel, codeSources, readme, envExample, gitignore, indexHtml }) {
  const errors = [
    ...checkWrangler(wrangler),
    ...checkDevVarsExample(devVarsExample),
    ...checkAppCopy(app),
    ...checkCsp(headers, vercel),
    ...checkMetaPromise(indexHtml, wrangler),
  ];
  // Env parity runs whenever any parity input is supplied (the build
  // entry point always supplies all of them); a partial supply fails
  // closed inside checkEnvParity instead of silently skipping.
  if ([codeSources, readme, envExample, gitignore].some((v) => v !== undefined))
    errors.push(...checkEnvParity({ codeSources, readme, devVarsExample, envExample, gitignore, wrangler }));
  return errors;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const root = new URL("../", import.meta.url);
  const read = (rel) => readFileSync(new URL(rel, root), "utf8");
  const errors = checkFlags({
    wrangler: read("wrangler.toml"),
    devVarsExample: read(".dev.vars.example"),
    app: read("src/App.tsx"),
    headers: read("public/_headers"),
    vercel: read("vercel.json"),
    codeSources: collectServerCodeSources(root),
    readme: read("README.md"),
    envExample: read(".env.example"),
    gitignore: read(".gitignore"),
    indexHtml: read("index.html"),
  });
  if (errors.length) {
    console.error("check-flags: FAIL");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log("check-flags: ok (all four provider flags explicit false, copy gated, meta description promise-free while all-off, headers in parity, CSP trimmed, rate-limit env in parity across code/README/example files, no dead example names)");
}
