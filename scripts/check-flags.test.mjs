// node --test scripts/check-flags.test.mjs (no network)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkFlags, checkWrangler, checkDevVarsExample, checkAppCopy, checkCsp, checkEnvParity, checkMetaPromise, codeEnvNames, collectServerCodeSources, FLAG_VARS, RATE_LIMIT_VARS } from "./check-flags.mjs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const tree = () => ({
  wrangler: read("wrangler.toml"),
  devVarsExample: read(".dev.vars.example"),
  app: read("src/App.tsx"),
  headers: read("public/_headers"),
  vercel: read("vercel.json"),
  codeSources: collectServerCodeSources(new URL("../", import.meta.url)),
  readme: read("README.md"),
  envExample: read(".env.example"),
  gitignore: read(".gitignore"),
  indexHtml: read("index.html"),
});

test("current tree passes the Stage A gate", () => {
  assert.deepEqual(checkFlags(tree()), []);
});

test("any prod \"true\" fails; missing/non-false fails", () => {
  const good = FLAG_VARS.map((v) => `${v} = "false"`).join("\n");
  assert.deepEqual(checkWrangler(good), []);
  for (const v of FLAG_VARS) {
    const on = good.replace(`${v} = "false"`, `${v} = "true"`);
    assert.equal(checkWrangler(on).length, 1, v);
    assert.match(checkWrangler(on)[0], /recorded D-decision/);
  }
  assert.equal(checkWrangler("").length, 4);
  assert.equal(checkWrangler(good.replace('"false"', '"yes"')).length, 1);
});

test("duplicate flag declarations anywhere fail, in any form", () => {
  const good = FLAG_VARS.map((v) => `${v} = "false"`).join("\n");
  const dup = (extra) => checkWrangler(`[vars]\n${good}\n${extra}`);
  // The reported residual: second "true" at EOF under another table,
  // invisible to a first-match check.
  const eof = dup(`\n[observability]\nenabled = true\nENCORE_ENABLE_ITUNES_PREVIEWS = "true"`);
  assert.equal(eof.length, 1);
  assert.match(eof[0], /ENCORE_ENABLE_ITUNES_PREVIEWS is declared 2 times \(lines 2, 9\)/);
  assert.match(eof[0], /duplicate flag declarations are rejected/);
  // Duplicate inside [vars] itself (invalid TOML) and duplicate
  // "false" (ambiguous even though providers stay off) also fail,
  // for every flag.
  for (const v of FLAG_VARS) {
    const errors = checkWrangler(`[vars]\n${good}\n${v} = "false"`);
    assert.equal(errors.length, 1, v);
    assert.match(errors[0], new RegExp(`${v} is declared 2 times`));
  }
  // Forms a ^FLAG = "..." regex would miss still count as duplicates:
  // indented, single-quoted, unquoted, quoted key, dotted key,
  // inline table, sub-key, and table header.
  for (const extra of [
    `  ENCORE_ENABLE_DEEZER_PREVIEWS = "true"`,
    `ENCORE_ENABLE_DEEZER_PREVIEWS = 'true'`,
    `ENCORE_ENABLE_DEEZER_PREVIEWS = true`,
    `"ENCORE_ENABLE_DEEZER_PREVIEWS" = "true"`,
    `vars.ENCORE_ENABLE_DEEZER_PREVIEWS = "true"`,
    `vars = { ENCORE_ENABLE_DEEZER_PREVIEWS = "true" }`,
    `ENCORE_ENABLE_DEEZER_PREVIEWS.sub = "true"`,
    `[vars.ENCORE_ENABLE_DEEZER_PREVIEWS]`,
  ]) {
    const errors = dup(extra);
    assert.ok(errors.some((e) => /ENCORE_ENABLE_DEEZER_PREVIEWS is declared 2 times/.test(e)), extra);
  }
  // Three declarations report the full count.
  assert.match(
    dup(`ENCORE_ENABLE_BANDCAMP_SCRAPE = "false"\nENCORE_ENABLE_BANDCAMP_SCRAPE = "false"`)[0],
    /ENCORE_ENABLE_BANDCAMP_SCRAPE is declared 3 times/,
  );
  // Not declarations: commented mentions (own line or trailing) and
  // flag names inside string values do not count.
  assert.deepEqual(dup(`# ENCORE_ENABLE_ITUNES_PREVIEWS = "true" would enable it`), []);
  assert.deepEqual(
    checkWrangler(good.replace('"false"', '"false" # ENCORE_ENABLE_ITUNES_PREVIEWS = "true" is forbidden')),
    [],
  );
  assert.deepEqual(dup(`note = "ENCORE_ENABLE_ITUNES_PREVIEWS = \\"true\\" is forbidden"`), []);
  assert.deepEqual(dup(`note = """\nENCORE_ENABLE_ITUNES_PREVIEWS = "true"\n"""`), []);
  assert.deepEqual(dup(`arr = [\n["ENCORE_ENABLE_ITUNES_PREVIEWS"],\n]`), []);
});

test("duplicate flag lines in .dev.vars.example fail", () => {
  const good = FLAG_VARS.map((v) => `# ${v}=false`).join("\n");
  assert.deepEqual(checkDevVarsExample(good), []);
  for (const extra of [
    `# ENCORE_ENABLE_ITUNES_PREVIEWS=false`,
    `# ENCORE_ENABLE_ITUNES_PREVIEWS=true`,
    `ENCORE_ENABLE_ITUNES_PREVIEWS=true`,
  ]) {
    const errors = checkDevVarsExample(`${good}\n${extra}`);
    assert.equal(errors.length, 1, extra);
    assert.match(errors[0], /declared 2 times/);
  }
});

test("provider names in App copy fail; comments pass", () => {
  assert.deepEqual(checkAppCopy("// previews courtesy of iTunes\nconst x = 1;"), []);
  assert.deepEqual(checkAppCopy("{/* SoundCloud embeds */}\nconst x = 1;"), []);
  assert.equal(checkAppCopy('const s = "courtesy of iTunes and Deezer";').length, 1);
  assert.equal(checkAppCopy("<p>Full tracks via Bandcamp</p>").length, 1);
  assert.equal(checkAppCopy("const s = `on Apple Music`;").length, 1);
});

test("CSP: soundcloud/bandcamp allowance or host drift fails", () => {
  const { headers, vercel } = tree();
  assert.deepEqual(checkCsp(headers, vercel), []);
  const drifted = vercel.replace("frame-src https://www.youtube-nocookie.com",
    "frame-src https://w.soundcloud.com https://www.youtube-nocookie.com");
  assert.ok(checkCsp(headers, drifted).length >= 1);
  const bothAllow = [
    headers.replace("script-src 'self';", "script-src 'self' https://w.soundcloud.com;"),
    vercel.replace("script-src 'self';", "script-src 'self' https://w.soundcloud.com;"),
  ];
  assert.ok(checkCsp(...bothAllow).some((e) => /while those providers are off/.test(e)));
});

test("CSP trim is case-insensitive and frame-src scheme/wildcard sources fail", () => {
  const { headers, vercel } = tree();
  const both = (fn) => checkCsp(fn(headers), fn(vercel));
  // CSP/PP hosts are case-insensitive; the ban must be too.
  for (const host of ["https://W.SOUNDCLOUD.COM", "https://*.Bandcamp.com"]) {
    const errors = both((t) => t.replace("frame-src https://www.youtube-nocookie.com", `frame-src ${host}`));
    assert.ok(errors.some((e) => /allows SoundCloud\/Bandcamp/.test(e)), host);
  }
  const ppUpper = checkCsp(
    headers.replace('autoplay=(self "https://www.youtube-nocookie.com")', 'autoplay=(self "https://W.SOUNDCLOUD.COM")'),
    vercel.replace('autoplay=(self \\"https://www.youtube-nocookie.com\\")', 'autoplay=(self \\"https://W.SOUNDCLOUD.COM\\")'),
  );
  assert.ok(ppUpper.some((e) => /Permissions-Policy .* allows SoundCloud\/Bandcamp/.test(e)));
  const ppWildcard = checkCsp(
    headers.replace('autoplay=(self "https://www.youtube-nocookie.com")', "autoplay=*"),
    vercel.replace('autoplay=(self \\"https://www.youtube-nocookie.com\\")', "autoplay=*"),
  );
  assert.ok(ppWildcard.some((e) => /wildcard \(\*\) delegation/.test(e)), "PP autoplay=*");
  // Scheme-only / wildcard frame sources allow SC/BC embeds without
  // naming them, in frame-src or anywhere in its fallback chain.
  const frameHosts = "frame-src https://www.youtube-nocookie.com https://www.youtube.com";
  for (const [label, fn] of [
    ["frame-src https:", (t) => t.replace(frameHosts, "frame-src https:")],
    ["frame-src http:", (t) => t.replace(frameHosts, "frame-src http:")],
    ["frame-src *", (t) => t.replace(frameHosts, "frame-src *")],
    ["frame-src https://*", (t) => t.replace(frameHosts, "frame-src https://*")],
    ["FRAME-SRC HTTPS:", (t) => t.replace(frameHosts, "FRAME-SRC HTTPS:")],
    ["child-src https:", (t) => t.replace("worker-src", "child-src https:; worker-src")],
    ["default-src https:", (t) => t.replace("default-src 'self'", "default-src https:")],
  ]) {
    const errors = both(fn);
    assert.ok(errors.some((e) => /allows embeds from any host/.test(e)), label);
  }
});

test("header parity covers all nine catch-all headers plus cache rules", () => {
  const { headers, vercel } = tree();
  const vcMutate = (fn) => {
    const parsed = JSON.parse(vercel);
    fn(parsed, parsed.headers.find((e) => e.source === "/(.*)"));
    return JSON.stringify(parsed);
  };
  const dropVercel = (key) => vcMutate((_, rule) => { rule.headers = rule.headers.filter((h) => h.key !== key); });
  // Dropping/renaming/changing any non-CSP header on one side fails —
  // the old guard compared CSP + Permissions-Policy only.
  assert.ok(checkCsp(headers, dropVercel("Strict-Transport-Security")).length >= 1, "HSTS dropped in vercel only");
  assert.ok(checkCsp(headers, vcMutate((_, rule) => {
    rule.headers.find((h) => h.key === "Strict-Transport-Security").key = "X-Strict-Transport-Security";
  })).length >= 1, "HSTS renamed in vercel only");
  assert.ok(checkCsp(headers, vcMutate((_, rule) => {
    rule.headers.find((h) => h.key === "Cross-Origin-Opener-Policy").value = "unsafe-none";
  })).some((e) => /Cross-Origin-Opener-Policy .* differs/.test(e)), "COOP value drift");
  assert.ok(checkCsp(headers, vcMutate((parsed) => {
    parsed.headers[0].headers[0].value = "public";
  })).some((e) => /Cache-Control .* differs/.test(e)), "cache rule drift");
  assert.ok(checkCsp(headers, vcMutate((_, rule) => {
    rule.headers.push({ key: "X-Extra", value: "1" });
  })).length >= 1, "extra header in vercel only");
  assert.ok(checkCsp(headers, vcMutate((parsed) => {
    parsed.headers.push({ source: "/api/(.*)", headers: [{ key: "X-Extra", value: "1" }] });
  })).length >= 1, "extra rule in vercel only");
  assert.ok(checkCsp(headers.replace(/.*Referrer-Policy.*\n/, ""), vercel).length >= 1, "Referrer-Policy dropped in _headers only");
  assert.ok(checkCsp(headers.replace("X-Frame-Options: DENY", "X-Frame-Options: SAMEORIGIN"), vercel)
    .some((e) => /X-Frame-Options .* differs/.test(e)), "XFO value drift");
  assert.ok(checkCsp(`${headers}  X-Extra: 1\n`, vercel).length >= 1, "extra header in _headers only");
  assert.ok(checkCsp(`${headers}\n/api/*\n  X-Extra: 1\n`, vercel).length >= 1, "extra rule in _headers only");
  // Parity alone would pass if both files dropped a header; the
  // required-nine check does not.
  const droppedBoth = checkCsp(headers.replace(/.*Strict-Transport-Security.*\n/, ""), dropVercel("Strict-Transport-Security"));
  assert.ok(droppedBoth.some((e) => /Strict-Transport-Security missing/.test(e)), "HSTS dropped in both");
  // Key casing and header order are not semantic; a value change made
  // identically in both files is a deliberate edit, not drift.
  assert.deepEqual(checkCsp(headers, vcMutate((_, rule) => {
    rule.headers.reverse();
    rule.headers.find((h) => h.key === "Strict-Transport-Security").key = "strict-transport-security";
  })), [], "reorder + key casing pass");
  assert.deepEqual(
    checkCsp(headers.replace("strict-origin-when-cross-origin", "same-origin"),
      vercel.replace("strict-origin-when-cross-origin", "same-origin")),
    [], "identical value change in both passes",
  );
});

test("duplicate rules, headers, and CSP directives fail on both hosts", () => {
  const { headers, vercel } = tree();
  const vcMutate = (fn) => {
    const parsed = JSON.parse(vercel);
    fn(parsed, parsed.headers.find((e) => e.source === "/(.*)"));
    return JSON.stringify(parsed);
  };
  // A second /* rule (Cloudflare merges matching rules) hiding a CSP
  // behind the first-match regex was the reported bypass.
  assert.ok(checkCsp(`${headers}\n/*\n  Content-Security-Policy: default-src 'self'\n`, vercel)
    .some((e) => /duplicate rule for \/\*/.test(e)), "second /* rule in _headers");
  assert.ok(checkCsp(`${headers}  Content-Security-Policy: default-src 'self'\n`, vercel)
    .some((e) => /duplicate Content-Security-Policy header/.test(e)), "duplicate CSP in _headers rule");
  assert.ok(checkCsp(`${headers}  content-security-policy: default-src 'self'\n`, vercel)
    .some((e) => /duplicate .* header/.test(e)), "duplicate CSP, different key casing");
  assert.ok(checkCsp(headers, vcMutate((_, rule) => {
    rule.headers.push({ key: "Content-Security-Policy", value: "default-src 'self'" });
  })).some((e) => /duplicate Content-Security-Policy header/.test(e)), "duplicate CSP entry in vercel");
  assert.ok(checkCsp(headers, vcMutate((parsed, rule) => {
    parsed.headers.push({ source: "/(.*)", headers: [{ key: "Content-Security-Policy", value: "default-src 'self'" }] });
    void rule;
  })).some((e) => /duplicate header rule/.test(e)), "duplicate source entry in vercel");
  const dupDirective = checkCsp(
    headers.replace("frame-src https://", "frame-src 'none'; frame-src https://"),
    vercel.replace("frame-src https://", "frame-src 'none'; frame-src https://"),
  );
  assert.ok(dupDirective.some((e) => /duplicate frame-src directive/.test(e)), "duplicate CSP directive");
  // Shapes parity cannot model fail closed instead of being ignored.
  assert.ok(checkCsp(headers, vcMutate((_, rule) => { rule.has = [{ type: "header", key: "x-test" }]; }))
    .some((e) => /unsupported condition/.test(e)), "conditional vercel rule");
  assert.ok(checkCsp(`${headers}  ! Content-Security-Policy\n`, vercel).length >= 1, "detach line in _headers");
  assert.ok(checkCsp(headers, "{").some((e) => /invalid JSON/.test(e)), "malformed vercel.json");
});

// --- Env parity ------------------------------------------------------
const ALL_ENV_VARS = [...FLAG_VARS, ...RATE_LIMIT_VARS, "YOUTUBE_API_KEY"];
const exampleText = () => [
  ...FLAG_VARS.map((v) => `# ${v}=false`),
  "# ENCORE_RATE_LIMIT_MODE=enforce",
  "# ENCORE_API_DEGRADED=0",
  "# ENCORE_RATE_LIMIT_SECRET=",
  "# YOUTUBE_API_KEY=",
].join("\n");
const goodParity = (overrides = {}) => ({
  codeSources: [{
    path: "lib/rate-limit.js",
    text: [
      ...ALL_ENV_VARS.map((v) => `env?.${v}`),
      "env?.ENCORE_CACHE", // binding, not env
      "import.meta.env?.VITE_API_BASE", // public frontend config
    ].join("\n"),
  }],
  readme: ALL_ENV_VARS.join("\n"),
  devVarsExample: exampleText(),
  envExample: exampleText(),
  gitignore: [".env", ".env.*", "!.env.example", ".dev.vars", ".dev.vars.*", "!.dev.vars.example"].join("\n"),
  wrangler: [
    ...FLAG_VARS.map((v) => `${v} = "false"`),
    'ENCORE_RATE_LIMIT_MODE = "enforce"',
    'ENCORE_API_DEGRADED = "0"',
  ].join("\n"),
  ...overrides,
});
const withoutLine = (text, name) => text.split("\n").filter((l) => !l.includes(name)).join("\n");

test("env parity: documented surface passes; binding and VITE_ names are not env", () => {
  assert.deepEqual(checkEnvParity(goodParity()), []);
  // The real tree, through the same inputs the build gate uses.
  const t = tree();
  assert.deepEqual(checkEnvParity(t), []);
  assert.ok(!t.devVarsExample.includes("SOUNDCLOUD_CLIENT_ID"), "dead name removed from .dev.vars.example");
  assert.ok(!t.envExample.includes("SOUNDCLOUD_CLIENT_ID"), "dead name absent from .env.example");
});

test("env parity: rate-limit name in code missing from README or an example file fails", () => {
  for (const name of RATE_LIMIT_VARS) {
    const noReadme = checkEnvParity(goodParity({ readme: withoutLine(ALL_ENV_VARS.join("\n"), name) }));
    assert.ok(noReadme.some((e) => e.includes(name) && /missing from README/.test(e)), `${name} README`);
    for (const field of ["devVarsExample", "envExample"]) {
      const errors = checkEnvParity(goodParity({ [field]: withoutLine(exampleText(), name) }));
      assert.ok(errors.some((e) => e.includes(name) && /referenced in code but missing/.test(e)), `${name} ${field}`);
    }
  }
  // A brand-new rate-limit name referenced in code, in any read
  // form, fails until it is documented and listed everywhere —
  // then it passes.
  for (const readForm of [
    "env?.ENCORE_RATE_LIMIT_NEW",
    "env.ENCORE_RATE_LIMIT_NEW",
    'env["ENCORE_RATE_LIMIT_NEW"]',
    "process.env.ENCORE_RATE_LIMIT_NEW",
    "const { ENCORE_RATE_LIMIT_NEW } = env;",
  ]) {
    const codeSources = [...goodParity().codeSources, { path: "lib/rate-limit.js", text: readForm }];
    const errors = checkEnvParity(goodParity({ codeSources }));
    assert.equal(errors.length, 3, readForm); // README + both examples
    assert.ok(errors.every((e) => e.includes("ENCORE_RATE_LIMIT_NEW")), readForm);
    assert.deepEqual(checkEnvParity(goodParity({
      codeSources,
      readme: `${ALL_ENV_VARS.join("\n")}\nENCORE_RATE_LIMIT_NEW`,
      devVarsExample: `${exampleText()}\n# ENCORE_RATE_LIMIT_NEW=`,
      envExample: `${exampleText()}\n# ENCORE_RATE_LIMIT_NEW=`,
    })), [], `${readForm} documented`);
  }
  // Scope boundary: non-rate-limit names (conditional
  // production-only sink names, platform-provided VERCEL_ENV) are
  // not forced into README/example parity by this gate — listing
  // them in local examples would be wrong. The same name read from
  // a rate-limit module is in scope even if not RATE_LIMIT-shaped.
  const sink = [...goodParity().codeSources,
    { path: "lib/sink-https.js", text: "env?.SOME_SINK_TOKEN\nenv?.VERCEL_ENV" }];
  assert.deepEqual(checkEnvParity(goodParity({ codeSources: sink })), []);
  const inRateLimit = [...goodParity().codeSources,
    { path: "lib/rate-limit.js", text: "env?.ENCORE_API_PAUSED" }];
  assert.equal(checkEnvParity(goodParity({ codeSources: inRateLimit })).length, 3);
  // Partial gate inputs fail closed instead of skipping.
  assert.ok(checkEnvParity({}).length >= 4);
  assert.ok(checkFlags({ ...tree(), envExample: undefined }).some((e) => /envExample input missing/.test(e)));
});

test("env parity: example names no code reads fail (dead name, binding, duplicate)", () => {
  for (const field of ["devVarsExample", "envExample"]) {
    const dead = checkEnvParity(goodParity({ [field]: `${exampleText()}\n# SOUNDCLOUD_CLIENT_ID=` }));
    assert.ok(dead.some((e) => /SOUNDCLOUD_CLIENT_ID is listed but no code reads it/.test(e)), field);
    const binding = checkEnvParity(goodParity({ [field]: `${exampleText()}\n# ENCORE_CACHE=` }));
    assert.ok(binding.some((e) => /ENCORE_CACHE is a Cloudflare KV binding, not an env var/.test(e)), field);
    const dup = checkEnvParity(goodParity({ [field]: `${exampleText()}\n# ENCORE_RATE_LIMIT_MODE=enforce` }));
    assert.ok(dup.some((e) => /ENCORE_RATE_LIMIT_MODE is listed 2 times/.test(e)), field);
  }
  // Commented mentions and bare string literals are not reads, so
  // they neither satisfy a dead example entry nor demand docs.
  const names = codeEnvNames([{ path: "lib/x.js", text: [
    "// env?.ENCORE_RATE_LIMIT_GHOST",
    "/* env?.ENCORE_RATE_LIMIT_GHOST */",
    'const label = "ENCORE_RATE_LIMIT_GHOST";',
  ].join("\n") }]);
  assert.ok(!names.has("ENCORE_RATE_LIMIT_GHOST"));
});

test("env parity: secret values, true flags, and plain-setting drift in examples fail", () => {
  const fake = "not-a-real-secret-value";
  for (const field of ["devVarsExample", "envExample"]) {
    const errors = checkEnvParity(goodParity({
      [field]: exampleText().replace("# ENCORE_RATE_LIMIT_SECRET=", `# ENCORE_RATE_LIMIT_SECRET=${fake}`),
    }));
    assert.ok(errors.some((e) => /ENCORE_RATE_LIMIT_SECRET carries a non-placeholder value/.test(e)), field);
    assert.ok(!errors.join("\n").includes(fake), "error must not echo the value");
  }
  // .env.example flags stay commented false, like .dev.vars.example.
  for (const bad of ["# ENCORE_ENABLE_ITUNES_PREVIEWS=true", "ENCORE_ENABLE_ITUNES_PREVIEWS=false"]) {
    const errors = checkEnvParity(goodParity({
      envExample: exampleText().replace("# ENCORE_ENABLE_ITUNES_PREVIEWS=false", bad),
    }));
    assert.ok(errors.some((e) => /\.env\.example: ENCORE_ENABLE_ITUNES_PREVIEWS must be listed commented out as false/.test(e)), bad);
  }
  // Plain rate-limit settings in either example must match wrangler.
  for (const field of ["devVarsExample", "envExample"]) {
    const drift = checkEnvParity(goodParity({
      [field]: exampleText().replace("ENCORE_RATE_LIMIT_MODE=enforce", "ENCORE_RATE_LIMIT_MODE=off"),
    }));
    assert.ok(drift.some((e) => /ENCORE_RATE_LIMIT_MODE does not match the setting declared in wrangler\.toml/.test(e)), field);
  }
  const undeclared = checkEnvParity(goodParity({
    wrangler: withoutLine(goodParity().wrangler, "ENCORE_API_DEGRADED"),
  }));
  assert.ok(undeclared.some((e) => /wrangler\.toml: ENCORE_API_DEGRADED is not declared/.test(e)));
});

test("env parity: .gitignore must ignore real env files and allow the examples", () => {
  const good = goodParity().gitignore;
  for (const dropped of [".env", ".env.*", "!.env.example", ".dev.vars", ".dev.vars.*", "!.dev.vars.example"]) {
    const errors = checkEnvParity(goodParity({
      gitignore: good.split("\n").filter((l) => l !== dropped).join("\n"),
    }));
    assert.ok(errors.some((e) => e.includes(`.gitignore: ${dropped} rule missing`)), dropped);
  }
  const reordered = checkEnvParity(goodParity({
    gitignore: ["!.env.example", ".env", ".env.*", "!.dev.vars.example", ".dev.vars", ".dev.vars.*"].join("\n"),
  }));
  assert.ok(reordered.some((e) => /!.env\.example must come after/.test(e)));
  assert.ok(reordered.some((e) => /!.dev\.vars\.example must come after/.test(e)));
});

// --- Meta promise ----------------------------------------------------
test("meta promise: sampler/hear/play copy fails while all flags false; neutral passes", () => {
  const allOff = FLAG_VARS.map((v) => `${v} = "false"`).join("\n");
  const meta = (content, key = 'name="description"') =>
    `<html><head><meta ${key} content="${content}" /></head></html>`;
  const neutral = "Encore — live music near you, tonight. Dates, venues, prices, and ticket links for shows near you.";
  assert.deepEqual(checkMetaPromise(meta(neutral), allOff), []);
  // The real tree's index.html is promise-free in the all-off state.
  assert.deepEqual(checkMetaPromise(read("index.html"), read("wrangler.toml")), []);
  for (const promise of [
    "Encore — live music near you, tonight. Hear a sampler of every show before you buy.",
    "Tap any show to hear a sampler before you buy.",
    "Play the Lineup Mix for every festival bill.",
    "Preview each artist with in-app audio samplers.",
    "Listen to the lineup before you go.",
  ]) {
    const errors = checkMetaPromise(meta(promise), allOff);
    assert.equal(errors.length, 1, promise);
    assert.match(errors[0], /promises audio .* while all four provider flags are false/);
  }
  // og:/twitter: descriptions are held to the same rule, in either
  // attribute order; a neutral og tag alongside passes.
  for (const key of ['property="og:description"', 'name="twitter:description"']) {
    const html = `${meta(neutral)}<meta ${key} content="Hear a sampler of every show." />`;
    assert.equal(checkMetaPromise(html, allOff).length, 1, key);
  }
  const reversed = `<meta content="Hear a sampler of every show." name="description" />`;
  assert.equal(checkMetaPromise(reversed, allOff).length, 1, "content-first attribute order");
  assert.deepEqual(
    checkMetaPromise(`${meta(neutral)}<meta property="og:description" content="${neutral}" />`, allOff),
    [], "neutral og:description passes",
  );
  // Fail closed: missing tag or missing input is not a pass.
  assert.equal(checkMetaPromise("<html><head><title>Encore</title></head></html>", allOff).length, 1);
  assert.equal(checkMetaPromise(undefined, allOff).length, 1);
});

test("meta promise: one provider on stands the guard down (D-decision rule still blocks prod)", () => {
  const promise = `<meta name="description" content="Hear a sampler of every show before you buy." />`;
  for (const v of FLAG_VARS) {
    const oneOn = FLAG_VARS.map((f) => `${f} = "${f === v ? "true" : "false"}"`).join("\n");
    assert.deepEqual(checkMetaPromise(promise, oneOn), [], v);
    // The full gate still fails that config: enabling needs the
    // recorded D-decision update to checkWrangler, not just copy.
    assert.ok(checkWrangler(oneOn).some((e) => /recorded D-decision/.test(e)), v);
  }
  // Through the full gate: promise + all-off fails, neutral passes.
  const t = tree();
  assert.ok(
    checkFlags({ ...t, indexHtml: t.indexHtml.replace(
      "Dates, venues, prices, and ticket links for shows near you.",
      "Hear a sampler of every show before you buy.",
    ) }).some((e) => /meta description promises audio/.test(e)),
    "checkFlags catches the mutated meta",
  );
  assert.deepEqual(checkFlags(t), [], "neutral tree passes the full gate");
});
