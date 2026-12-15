// Prompt gate: only after a heart (caller), once per session,
// never after signup, 30-day cooldown after dismissal.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DISMISS_COOLDOWN_MS,
  readPromptState,
  shouldPrompt,
} from "./encore-updates.js";

const fresh = { signedUp: false, dismissedAt: null };

test("shouldPrompt: fresh user once, then session gate closes", () => {
  assert.equal(shouldPrompt({ state: fresh, now: 1000, sessionShown: false }), true);
  assert.equal(shouldPrompt({ state: fresh, now: 1000, sessionShown: true }), false);
});

test("shouldPrompt: never after signup", () => {
  assert.equal(
    shouldPrompt({ state: { signedUp: true, dismissedAt: null }, now: 1000, sessionShown: false }),
    false,
  );
});

test("shouldPrompt: dismissal cooldown, then eligible again", () => {
  const state = { signedUp: false, dismissedAt: 1000 };
  assert.equal(shouldPrompt({ state, now: 1000 + DISMISS_COOLDOWN_MS - 1, sessionShown: false }), false);
  assert.equal(shouldPrompt({ state, now: 1000 + DISMISS_COOLDOWN_MS, sessionShown: false }), true);
});

test("readPromptState tolerates junk storage", () => {
  assert.deepEqual(readPromptState(null), fresh);
  assert.deepEqual(readPromptState({ getItem: () => "not json" }), fresh);
  assert.deepEqual(
    readPromptState({ getItem: () => JSON.stringify({ signedUp: true }) }),
    { signedUp: true, dismissedAt: null },
  );
});
