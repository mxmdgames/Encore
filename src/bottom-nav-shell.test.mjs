// Mobile bottom-nav detach regression: on iOS Safari a position:fixed
// bottom bar lags the visual viewport while scrolling down (dynamic
// toolbar collapse), opening a gap below the Home/Search/Saved nav
// until scroll-up. The fix is an app shell — h-dvh root, main scrolls
// internally, bottom stack in normal flow — so the nav physically
// cannot detach. Static source checks (App.tsx has no unit harness).
// Run: node --test src/bottom-nav-shell.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("./theme.css", import.meta.url), "utf8");

test("root is a fixed-height app shell, not a scrolling document", () => {
  assert.match(src, /ref=\{appRootRef\} className="flex h-dvh overflow-hidden /);
  assert.doesNotMatch(src, /min-h-dvh/);
});

test("main is the internal scroll container", () => {
  assert.match(src, /<main className="min-h-0 flex-1 overflow-y-auto /);
});

test("bottom stack is in normal flow, never fixed/backdrop-blurred", () => {
  const stack = src.match(/<div ref=\{stackRef\} className="([^"]*)"/);
  assert.ok(stack, "stack element not found");
  assert.match(stack[1], /\bshrink-0\b/);
  assert.doesNotMatch(stack[1], /\bfixed\b|backdrop-blur|bottom-0/);
});

test("document rubber-band cannot open a gap under the nav", () => {
  assert.match(css, /overscroll-behavior-y:\s*none/);
});
