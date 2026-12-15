// Playlist chain: embed end-timer decisions + advance indexing.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  embedAdvanceDelayMs,
  MAX_CONSECUTIVE_SKIPS,
  nativeStallVerdict,
  NATIVE_STALL_MS,
  nextIndex,
  shouldSkipSilentEmbed,
  skipAfterFailure,
} from "./encore-player-chain.js";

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

test("dead track advances while a next track exists and streak is under cap", () => {
  assert.equal(skipAfterFailure({ consecutiveFailures: 1, hasNext: true }), "advance");
  assert.equal(
    skipAfterFailure({ consecutiveFailures: MAX_CONSECUTIVE_SKIPS - 1, hasNext: true }),
    "advance",
  );
});

test("skip loop guard: cap stops the streak, queue end stops immediately", () => {
  assert.equal(
    skipAfterFailure({ consecutiveFailures: MAX_CONSECUTIVE_SKIPS, hasNext: true }),
    "stop",
  );
  assert.equal(
    skipAfterFailure({ consecutiveFailures: MAX_CONSECUTIVE_SKIPS + 5, hasNext: true }),
    "stop",
  );
  assert.equal(skipAfterFailure({ consecutiveFailures: 1, hasNext: false }), "stop");
});

test("stall verdict: hung stream with no audible or load progress skips", () => {
  assert.equal(
    nativeStallVerdict({
      intentPlaying: true,
      ended: false,
      msSinceAudibleProgress: NATIVE_STALL_MS,
      msSinceLoadProgress: NATIVE_STALL_MS,
      readyState: 0,
    }),
    true,
  );
});

test("stall verdict: slow buffering with load progress never skips", () => {
  assert.equal(
    nativeStallVerdict({
      intentPlaying: true,
      ended: false,
      msSinceAudibleProgress: 60000,
      msSinceLoadProgress: 500,
      readyState: 2,
    }),
    false,
  );
  // Within the bound, nothing skips yet.
  assert.equal(
    nativeStallVerdict({
      intentPlaying: true,
      ended: false,
      msSinceAudibleProgress: NATIVE_STALL_MS - 1,
      msSinceLoadProgress: NATIVE_STALL_MS - 1,
      readyState: 0,
    }),
    false,
  );
});

test("stall verdict: frozen currentTime at readyState>=3 is a silent stall", () => {
  assert.equal(
    nativeStallVerdict({
      intentPlaying: true,
      ended: false,
      msSinceAudibleProgress: NATIVE_STALL_MS + 1000,
      msSinceLoadProgress: 100,
      readyState: 4,
    }),
    true,
  );
});

test("stall verdict: paused intent or ended track never skips", () => {
  const hung = {
    ended: false,
    msSinceAudibleProgress: 60000,
    msSinceLoadProgress: 60000,
    readyState: 0,
  };
  assert.equal(nativeStallVerdict({ ...hung, intentPlaying: false }), false);
  assert.equal(
    nativeStallVerdict({ ...hung, intentPlaying: true, ended: true }),
    false,
  );
});
