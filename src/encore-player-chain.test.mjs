// Playlist chain: embed end-timer decisions + advance indexing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { embedAdvanceDelayMs, nextIndex, shouldSkipSilentEmbed } from "./encore-player-chain.js";

test("bandcamp advances on duration + load margin", () => {
  assert.equal(
    embedAdvanceDelayMs({ embedUrl: "https://bandcamp.com/EmbeddedPlayer/x", durationSec: 214, source: "Bandcamp" }),
    220000,
  );
});

test("soundcloud timer is a wider missed-finish net", () => {
  assert.equal(
    embedAdvanceDelayMs({ embedUrl: "https://w.soundcloud.com/player/?url=x", durationSec: 180, source: "SoundCloud" }),
    188000,
  );
});

test("no timer for native tracks or unknown duration — never guess an ending", () => {
  assert.equal(embedAdvanceDelayMs({ embedUrl: null, durationSec: 30, source: "iTunes" }), null);
  assert.equal(embedAdvanceDelayMs({ embedUrl: "https://bandcamp.com/EmbeddedPlayer/x", durationSec: null, source: "Bandcamp" }), null);
  assert.equal(embedAdvanceDelayMs({ embedUrl: "https://bandcamp.com/EmbeddedPlayer/x", durationSec: 0, source: "Bandcamp" }), null);
  assert.equal(embedAdvanceDelayMs(null), null);
});

test("advance indexing: bounds, repeat wrap, single-track no self-loop", () => {
  assert.equal(nextIndex({ index: 0, length: 5, delta: 1 }), 1);
  assert.equal(nextIndex({ index: 4, length: 5, delta: 1 }), -1);
  assert.equal(nextIndex({ index: 4, length: 5, delta: 1, repeat: true }), 0);
  assert.equal(nextIndex({ index: 0, length: 5, delta: -1, repeat: true }), 4);
  assert.equal(nextIndex({ index: 0, length: 1, delta: 1, repeat: true }), -1);
  assert.equal(nextIndex({ index: 0, length: 0, delta: 1 }), -1);
});

test("silent SC embed auto-skips only with a next track; BC never", () => {
  assert.equal(shouldSkipSilentEmbed({ source: "SoundCloud", confirmed: false, hasNext: true }), true);
  assert.equal(shouldSkipSilentEmbed({ source: "SoundCloud", confirmed: false, hasNext: false }), false);
  assert.equal(shouldSkipSilentEmbed({ source: "SoundCloud", confirmed: true, hasNext: true }), false);
  assert.equal(shouldSkipSilentEmbed({ source: "Bandcamp", confirmed: false, hasNext: true }), false);
});
