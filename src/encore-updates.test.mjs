// Prompt gate (2026-12-21): EVERY heart press prompts unless
// already subscribed to that artist or venue. No session gate,
// no dismissal cooldown.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  UPDATES_PROMPT_KEY,
  peekPrompt,
  promptKey,
  readPromptState,
  recordSignup,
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

test("recordSignup single scope does not suppress the other side", () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  try {
    // Artist-only at Marquee: Tyla never prompts, Marquee still does.
    recordSignup("Tyla", "Marquee Theatre", "artist");
    assert.equal(peekPrompt("Tyla", "Crescent Ballroom"), false);
    assert.equal(peekPrompt("Björk", "Marquee Theatre"), true);
    // Venue-only: that venue stops, the artist elsewhere still prompts.
    recordSignup("Björk", "Crescent Ballroom", "venue");
    assert.equal(peekPrompt("Anyone", "Crescent Ballroom"), false);
    assert.equal(peekPrompt("Björk", "Valley Bar"), true);
    // Both: either side suppresses.
    recordSignup("Radiohead", "Valley Bar", "both");
    assert.equal(peekPrompt("Radiohead", "Elsewhere"), false);
    assert.equal(peekPrompt("Anyone", "Valley Bar"), false);
  } finally {
    delete globalThis.localStorage;
  }
});

test("scope-aware stored key does not expand to both sides", () => {
  const storage = {
    getItem: (k) =>
      k === UPDATES_PROMPT_KEY
        ? JSON.stringify({
            signedUpKeys: [promptKey("Tyla", "Marquee Theatre")],
            signedUpArtists: ["tyla"],
            signedUpVenues: [],
          })
        : null,
  };
  const state = readPromptState(storage);
  assert.deepEqual(state.signedUpVenues, []);
  assert.equal(shouldPrompt({ state, artist: "Björk", venue: "Marquee Theatre" }), true);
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
