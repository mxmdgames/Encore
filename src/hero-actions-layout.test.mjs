// Event-detail hero actions: Share playlist stacks UNDER Get tickets.
// A single flex-nowrap overflow-x-auto row pushed Share half
// off-screen on mobile (375px). Static source checks (App.tsx has
// no unit harness).
// Run: node --test src/hero-actions-layout.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
// Slice the hero action block: play button through marketplace link.
const start = src.indexOf("Hero actions stack vertically");
const end = src.indexOf("marketplace.warning", start);
assert.ok(start > -1 && end > start, "hero action block not found");
const hero = src.slice(start, end);

test("hero action row does not horizontally scroll or nowrap-overflow", () => {
  assert.doesNotMatch(hero, /overflow-x-auto|flex-nowrap/);
});

test("Get tickets and Share playlist stack in a column, share second", () => {
  assert.match(hero, /flex min-w-0 flex-col items-start gap-2\.5/);
  const tickets = hero.indexOf("Get tickets on");
  const share = hero.lastIndexOf("Share playlist");
  assert.ok(tickets > -1 && share > tickets, "share must come after tickets");
});

test("hero pills are width-capped so none can overflow 375px", () => {
  for (const label of ["Get tickets on", "Share playlist", "marketplace.label"]) {
    const i = hero.lastIndexOf(label);
    assert.ok(i > -1, `${label} not found`);
    // The className governing this pill sits just before its label.
    const before = hero.slice(Math.max(0, i - 600), i);
    assert.match(before, /max-w-full/, `${label} pill lacks max-w-full`);
  }
});
