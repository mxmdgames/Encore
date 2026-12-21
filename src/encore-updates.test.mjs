// Prompt gate: only after a heart (caller), once per session,
// never again for an artist/venue already signed up on this
// device. Dismissal ends it for the session only.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  UPDATES_PROMPT_KEY,
  promptKey,
  readPromptState,
  shouldPrompt,
} from "./encore-updates.js";

const fresh = { signedUpKeys: [] };

test("shouldPrompt: fresh user, then session gate closes", () => {
  const key = promptKey("Tyla", "Marquee Theatre");
  assert.equal(shouldPrompt({ state: fresh, sessionShown: false, key }), true);
  assert.equal(shouldPrompt({ state: fresh, sessionShown: true, key }), false);
});

test("shouldPrompt: no repeat for signed-up artist/venue, others still prompt", () => {
  const key = promptKey("Tyla", "Marquee Theatre");
  const state = { signedUpKeys: [key] };
  assert.equal(shouldPrompt({ state, sessionShown: false, key }), false);
  assert.equal(
    shouldPrompt({ state, sessionShown: false, key: promptKey("Björk", "Marquee Theatre") }),
    true,
  );
  assert.equal(
    shouldPrompt({ state, sessionShown: false, key: promptKey("Tyla", "Crescent Ballroom") }),
    true,
  );
});

test("promptKey normalizes case, accents, punctuation", () => {
  assert.equal(promptKey("Björk", "The Van Buren"), promptKey("bjork", "the van buren!"));
  assert.equal(promptKey("AC/DC", null), "ac dc|");
});

test("v2 key: pre-fix signedUp/dismissedAt state does not suppress", () => {
  assert.match(UPDATES_PROMPT_KEY, /-v2$/);
  const legacyOnly = {
    getItem: (k) =>
      k === "encore:updates-prompt"
        ? JSON.stringify({ signedUp: true, dismissedAt: Date.now() })
        : null,
  };
  assert.deepEqual(readPromptState(legacyOnly), fresh);
});

test("readPromptState tolerates junk storage", () => {
  assert.deepEqual(readPromptState(null), fresh);
  assert.deepEqual(readPromptState({ getItem: () => "not json" }), fresh);
  assert.deepEqual(
    readPromptState({
      getItem: () => JSON.stringify({ signedUpKeys: ["a|b", 42, null] }),
    }),
    { signedUpKeys: ["a|b"] },
  );
});
