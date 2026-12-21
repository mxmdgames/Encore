// Prompt gate (2026-12-21): EVERY heart press prompts unless
// already subscribed to that artist or venue. No session gate,
// no dismissal cooldown.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  UPDATES_PROMPT_KEY,
  promptKey,
  readPromptState,
  shouldPrompt,
} from "./encore-updates.js";

const fresh = { signedUpKeys: [], signedUpArtists: [], signedUpVenues: [] };

test("shouldPrompt: fresh user always prompts, repeatedly", () => {
  for (let i = 0; i < 5; i++)
    assert.equal(
      shouldPrompt({ state: fresh, artist: "Tyla", venue: "Marquee Theatre" }),
      true,
    );
});

test("subscribed artist suppresses at any venue; other artists prompt", () => {
  const state = { ...fresh, signedUpArtists: ["tyla"] };
  assert.equal(shouldPrompt({ state, artist: "Tyla", venue: "Marquee Theatre" }), false);
  assert.equal(shouldPrompt({ state, artist: "Tyla", venue: "Crescent Ballroom" }), false);
  assert.equal(shouldPrompt({ state, artist: "Björk", venue: "Marquee Theatre" }), true);
});

test("subscribed venue suppresses any artist; other venues prompt", () => {
  const state = { ...fresh, signedUpVenues: ["marquee theatre"] };
  assert.equal(shouldPrompt({ state, artist: "Tyla", venue: "Marquee Theatre" }), false);
  assert.equal(shouldPrompt({ state, artist: "Björk", venue: "Marquee Theatre" }), false);
  assert.equal(shouldPrompt({ state, artist: "Tyla", venue: "Crescent Ballroom" }), true);
});

test("legacy exact-pair signup counts as artist + venue subscribed", () => {
  const storage = {
    getItem: (k) =>
      k === UPDATES_PROMPT_KEY
        ? JSON.stringify({ signedUpKeys: [promptKey("Tyla", "Marquee Theatre")] })
        : null,
  };
  const state = readPromptState(storage);
  assert.equal(shouldPrompt({ state, artist: "Tyla", venue: "Elsewhere" }), false);
  assert.equal(shouldPrompt({ state, artist: "Björk", venue: "Marquee Theatre" }), false);
  assert.equal(shouldPrompt({ state, artist: "Björk", venue: "Elsewhere" }), true);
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
    { signedUpKeys: ["a|b"], signedUpArtists: ["a"], signedUpVenues: ["b"] },
  );
});
