// Post-build stale-dist guard tests (zz-dist-headers-check.md).
// Temp dirs only — the real dist/ is never read or mutated here.
// node --test scripts/check-dist-headers.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDistHeaders } from "./check-dist-headers.mjs";

const HEADERS = `/*
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  Content-Security-Policy: default-src 'self'; script-src 'self'; frame-src https://www.youtube-nocookie.com; frame-ancestors 'none'
  Referrer-Policy: strict-origin-when-cross-origin
`;
const INDEX = `<!doctype html><html><head><meta charset="UTF-8" /><title>Encore</title></head><body></body></html>\n`;

// Build a throwaway tree; pass null to omit a file.
function tree(t, { publicHeaders = HEADERS, distHeaders = HEADERS, index = INDEX } = {}) {
  const root = mkdtempSync(join(tmpdir(), "encore-dist-headers-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "public"), { recursive: true });
  mkdirSync(join(root, "dist"), { recursive: true });
  if (publicHeaders !== null) writeFileSync(join(root, "public/_headers"), publicHeaders);
  if (distHeaders !== null) writeFileSync(join(root, "dist/_headers"), distHeaders);
  if (index !== null) writeFileSync(join(root, "dist/index.html"), index);
  return root;
}
const withMeta = (meta) => INDEX.replace("<title>", `${meta}<title>`);

// Optional public copies, as in the real tree. `copies` maps a name to
// [publicContent, distContent]; null omits that side, and omitting the
// name entirely omits both (the where-present skip case).
const COPIES = {
  "_redirects": "/*    /index.html   200\n",
  "_routes.json": '{\n  "version": 1,\n  "include": ["/api/*"],\n  "exclude": []\n}\n',
  "version.json": '{ "build": "encore-20261215-641f8a3e81f9" }\n',
};
function treeWithCopies(t, copies, opts = {}) {
  const root = tree(t, opts);
  for (const [name, [pub, dist]] of Object.entries(copies)) {
    if (pub !== null) writeFileSync(join(root, "public", name), pub);
    if (dist !== null) writeFileSync(join(root, "dist", name), dist);
  }
  return root;
}
const identicalCopies = () =>
  Object.fromEntries(Object.entries(COPIES).map(([n, c]) => [n, [c, c]]));

test("identical dist/_headers and no CSP meta passes", (t) => {
  const { errors, summary } = checkDistHeaders(tree(t));
  assert.deepEqual(errors, []);
  assert.match(summary, /byte-identical/);
  assert.match(summary, /no CSP meta/);
});

test("drifted dist/_headers fails with exact diff summary", (t) => {
  const stale = HEADERS.replace("max-age=31536000", "max-age=60");
  const { errors } = checkDistHeaders(tree(t, { distHeaders: stale }));
  assert.match(errors[0], /not byte-identical/);
  const joined = errors.join("\n");
  assert.match(joined, /public\/_headers: \d+ bytes, sha256 [0-9a-f]{64}/);
  assert.match(joined, /dist\/_headers:\s+\d+ bytes, sha256 [0-9a-f]{64}/);
  assert.match(joined, /first differing byte at offset \d+/);
  assert.match(joined, /- public line 2:.*max-age=31536000/);
  assert.match(joined, /\+ dist\s+line 2:.*max-age=60/);
});

test("trailing-newline-only drift still fails and is explained", (t) => {
  const { errors } = checkDistHeaders(tree(t, { distHeaders: HEADERS + "\n" }));
  assert.match(errors.join("\n"), /not byte-identical/);
  assert.match(errors.join("\n"), /first differing byte/);
});

test("missing dist/_headers fails", (t) => {
  const { errors } = checkDistHeaders(tree(t, { distHeaders: null }));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /dist\/_headers: cannot read \(ENOENT\)/);
});

test("missing public/_headers fails", (t) => {
  const { errors } = checkDistHeaders(tree(t, { publicHeaders: null }));
  assert.match(errors.join("\n"), /public\/_headers: cannot read \(ENOENT\)/);
});

test("missing dist/index.html fails", (t) => {
  const { errors } = checkDistHeaders(tree(t, { index: null }));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /dist\/index\.html: cannot read \(ENOENT\)/);
});

test("CSP meta that agrees (subset, reordered sources) passes", (t) => {
  const index = withMeta(
    `<meta http-equiv="Content-Security-Policy" content="frame-src https://www.youtube-nocookie.com; default-src 'self'">`,
  );
  assert.deepEqual(checkDistHeaders(tree(t, { index })).errors, []);
  // Commented-out meta is inert and must not trip the gate.
  const commented = withMeta(
    `<!-- <meta http-equiv="Content-Security-Policy" content="default-src *"> -->`,
  );
  assert.deepEqual(checkDistHeaders(tree(t, { index: commented })).errors, []);
});

test("CSP meta contradicting the header fails", (t) => {
  const cases = [
    // widened source set
    `<meta http-equiv="content-security-policy" content="frame-src https:">`,
    // directive with no header counterpart
    `<meta content="img-src https:" http-equiv="Content-Security-Policy">`,
    // ignored-in-meta directive
    `<meta http-equiv="Content-Security-Policy" content="frame-ancestors 'none'">`,
    // duplicate directive / empty content / second meta tag
    `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; default-src 'self'">`,
    `<meta http-equiv="Content-Security-Policy" content="">`,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'self'">` +
      `<meta http-equiv="Content-Security-Policy" content="default-src 'self'">`,
  ];
  for (const meta of cases) {
    const { errors } = checkDistHeaders(tree(t, { index: withMeta(meta) }));
    assert.ok(errors.length >= 1, `expected failure for ${meta}`);
    assert.match(errors.join("\n"), /dist\/index\.html/);
  }
});

test("referrer meta must match Referrer-Policy; ignored http-equiv fails", (t) => {
  const ok = withMeta(`<meta name="referrer" content="strict-origin-when-cross-origin">`);
  assert.deepEqual(checkDistHeaders(tree(t, { index: ok })).errors, []);
  const bad = withMeta(`<meta name="referrer" content="unsafe-url">`);
  assert.match(checkDistHeaders(tree(t, { index: bad })).errors.join("\n"), /contradicts Referrer-Policy/);
  const ignored = withMeta(`<meta http-equiv="X-Frame-Options" content="DENY">`);
  assert.match(checkDistHeaders(tree(t, { index: ignored })).errors.join("\n"), /ignored by browsers/);
});

test("CLI: exit 0 on identical tree, 1 on drifted tree (temp roots)", (t) => {
  const script = fileURLToPath(new URL("./check-dist-headers.mjs", import.meta.url));
  const okRun = spawnSync(process.execPath, [script, tree(t)], { encoding: "utf8" });
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.match(okRun.stdout, /check-dist-headers: ok/);
  const badRun = spawnSync(
    process.execPath,
    [script, tree(t, { distHeaders: HEADERS.replace("'self'; frame-src", "'self' https:; frame-src") })],
    { encoding: "utf8" },
  );
  assert.equal(badRun.status, 1);
  assert.match(badRun.stderr, /check-dist-headers: FAIL/);
  assert.match(badRun.stderr, /not byte-identical/);
});

test("optional copies absent from both sides are skipped", (t) => {
  const { errors, summary } = checkDistHeaders(tree(t));
  assert.deepEqual(errors, []);
  assert.match(summary, /no optional public copies present/);
  assert.match(summary, /absent in both, skipped: _redirects, _routes\.json, version\.json/);
});

test("identical _redirects/_routes.json/version.json copies pass and are listed", (t) => {
  const { errors, summary } = checkDistHeaders(treeWithCopies(t, identicalCopies()));
  assert.deepEqual(errors, []);
  assert.match(summary, /public copies byte-identical: _redirects \(\d+ bytes\), _routes\.json \(\d+ bytes\), version\.json \(\d+ bytes\)/);
  assert.doesNotMatch(summary, /skipped/);
});

test("drifted optional copy fails with exact diff, per file", (t) => {
  const drifted = {
    "_redirects": "/*    /index.html   301\n",
    "_routes.json": COPIES["_routes.json"].replace('"/api/*"', '"/api/*", "/admin/*"'),
    "version.json": '{ "build": "encore-20261214-000000000000" }\n',
  };
  for (const [name, stale] of Object.entries(drifted)) {
    const copies = identicalCopies();
    copies[name] = [COPIES[name], stale];
    const { errors } = checkDistHeaders(treeWithCopies(t, copies));
    assert.equal(errors.length, 1, `${name}: ${errors.join("\n")}`);
    const esc = name.replace(".", "\\.");
    assert.match(errors[0], new RegExp(`dist/${esc} is not byte-identical to public/${esc}`));
    assert.match(errors[0], new RegExp(`public/${esc}: \\d+ bytes, sha256 [0-9a-f]{64}`));
    assert.match(errors[0], new RegExp(`dist/${esc}:\\s+\\d+ bytes, sha256 [0-9a-f]{64}`));
    assert.match(errors[0], /first differing byte at offset \d+/);
    assert.match(errors[0], /- public line \d+:/);
    assert.match(errors[0], /\+ dist\s+line \d+:/);
  }
});

test("copy in public/ but missing from dist/ fails, per file", (t) => {
  for (const name of Object.keys(COPIES)) {
    const { errors } = checkDistHeaders(treeWithCopies(t, { [name]: [COPIES[name], null] }));
    assert.equal(errors.length, 1, `${name}: ${errors.join("\n")}`);
    assert.match(errors[0], new RegExp(`dist/${name.replace(".", "\\.")}: missing, but public/`));
  }
});

test("copy only in dist/ is a stale orphan and fails, per file", (t) => {
  for (const name of Object.keys(COPIES)) {
    const { errors } = checkDistHeaders(treeWithCopies(t, { [name]: [null, COPIES[name]] }));
    assert.equal(errors.length, 1, `${name}: ${errors.join("\n")}`);
    assert.match(errors[0], /stale orphan/);
    assert.match(errors[0], new RegExp(`dist/${name.replace(".", "\\.")}: present`));
  }
});

test("version.json gets no generated-file exception", (t) => {
  // Same build ID, different bytes (whitespace/trailing newline): the
  // byte check must not normalize it away.
  const reformatted = checkDistHeaders(
    treeWithCopies(t, { "version.json": [COPIES["version.json"], '{"build":"encore-20261215-641f8a3e81f9"}'] }),
  );
  assert.equal(reformatted.errors.length, 1);
  assert.match(reformatted.errors[0], /dist\/version\.json is not byte-identical/);
  // Build ID regenerated into public/ after the last build (predev /
  // manual build-id run): dist genuinely attests the old build.
  const regenerated = checkDistHeaders(
    treeWithCopies(t, {
      "version.json": ['{ "build": "encore-20261215-aaaaaaaaaaaa" }\n', COPIES["version.json"]],
    }),
  );
  assert.equal(regenerated.errors.length, 1);
  assert.match(regenerated.errors[0], /attest the wrong build/);
  assert.match(regenerated.errors[0], /encore-20261215-aaaaaaaaaaaa/);
  assert.match(regenerated.errors[0], /encore-20261215-641f8a3e81f9/);
});

test("CLI: exit 0 with all copies identical, 1 on drifted _redirects", (t) => {
  const script = fileURLToPath(new URL("./check-dist-headers.mjs", import.meta.url));
  const okRun = spawnSync(process.execPath, [script, treeWithCopies(t, identicalCopies())], { encoding: "utf8" });
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.match(okRun.stdout, /public copies byte-identical: _redirects/);
  const copies = identicalCopies();
  copies["_redirects"] = [COPIES["_redirects"], "/old    /new   301\n"];
  const badRun = spawnSync(process.execPath, [script, treeWithCopies(t, copies)], { encoding: "utf8" });
  assert.equal(badRun.status, 1);
  assert.match(badRun.stderr, /dist\/_redirects is not byte-identical to public\/_redirects/);
});

// Generic public/ walk: any regular file under public/ (recursive)
// needs a byte-identical dist/ counterpart, listed or not.
function put(root, rel, content) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

test("nested/unlisted public files identical pass; dist-only assets ignored", (t) => {
  const root = treeWithCopies(t, identicalCopies());
  put(root, "public/robots.txt", "User-agent: *\nAllow: /\n");
  put(root, "dist/robots.txt", "User-agent: *\nAllow: /\n");
  put(root, "public/.well-known/security.txt", "Contact: mailto:security@example.invalid\n");
  put(root, "dist/.well-known/security.txt", "Contact: mailto:security@example.invalid\n");
  // Generated dist-only files must not false-fail.
  put(root, "dist/assets/index-abc123.js", "console.log(1);\n");
  put(root, "dist/assets/index-abc123.css", "body{}\n");
  const { errors, summary } = checkDistHeaders(root);
  assert.deepEqual(errors, []);
  assert.match(summary, /robots\.txt \(\d+ bytes\)/);
  assert.match(summary, /\.well-known\/security\.txt \(\d+ bytes\)/);
});

test("drifted nested public file fails with exact diff naming the path", (t) => {
  const root = tree(t);
  put(root, "public/.well-known/security.txt", "Contact: mailto:new@example.invalid\n");
  put(root, "dist/.well-known/security.txt", "Contact: mailto:old@example.invalid\n");
  const { errors } = checkDistHeaders(root);
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /dist\/\.well-known\/security\.txt is not byte-identical to public\/\.well-known\/security\.txt/);
  assert.match(errors[0], /public\/\.well-known\/security\.txt: \d+ bytes, sha256 [0-9a-f]{64}/);
  assert.match(errors[0], /first differing byte at offset \d+/);
  assert.match(errors[0], /- public line 1:.*new@example\.invalid/);
  assert.match(errors[0], /\+ dist\s+line 1:.*old@example\.invalid/);
});

test("nested public file missing from dist/ fails", (t) => {
  const root = tree(t);
  put(root, "public/images/og.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  const { errors } = checkDistHeaders(root);
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /dist\/images\/og\.png: missing, but public\/images\/og\.png exists \(\d+ bytes, sha256 [0-9a-f]{64}\)/);
});

test("favicon-style binary drift fails with sizes, sha256, offset", (t) => {
  const root = tree(t);
  const icon = Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10, 0x00, 0x00]);
  const stale = Buffer.from(icon);
  stale[6] = 0x20;
  put(root, "public/favicon.ico", icon);
  put(root, "dist/favicon.ico", stale);
  const { errors } = checkDistHeaders(root);
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /dist\/favicon\.ico is not byte-identical to public\/favicon\.ico/);
  assert.match(errors[0], /public\/favicon\.ico: 10 bytes, sha256 [0-9a-f]{64}/);
  assert.match(errors[0], /dist\/favicon\.ico:\s+10 bytes, sha256 [0-9a-f]{64}/);
  assert.match(errors[0], /first differing byte at offset 6/);
});

test("empty public subdir ignored; symlink to regular file byte-checked", (t) => {
  const root = tree(t);
  mkdirSync(join(root, "public/empty/nested"), { recursive: true });
  put(root, "public/robots.txt", "User-agent: *\n");
  put(root, "dist/robots.txt", "User-agent: *\n");
  symlinkSync(join(root, "public/robots.txt"), join(root, "public/robots-link.txt"));
  put(root, "dist/robots-link.txt", "User-agent: *\n");
  const { errors, summary } = checkDistHeaders(root);
  assert.deepEqual(errors, []);
  assert.match(summary, /robots-link\.txt \(\d+ bytes\)/);
});

test("broken symlink in public/ fails closed", (t) => {
  const root = tree(t);
  symlinkSync(join(root, "public/does-not-exist.txt"), join(root, "public/broken.txt"));
  const { errors } = checkDistHeaders(root);
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /public\/broken\.txt: cannot stat symlink target \(ENOENT\)/);
});
