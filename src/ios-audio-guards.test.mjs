// iOS audio guard invariants (zz-ios-audio-state-1725, zz-ios-guards-2210).
// Static source checks: App.tsx has no unit-test harness, so these pin the
// guard shapes a refactor must not silently drop. Run:
//   node --test src/ios-audio-guards.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");

// Slice one top-level-ish function body by name (next "\n  function ").
function fnBody(name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} not found`);
  const next = src.indexOf("\n  function ", start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

test("volume parity: no element volume assignment (iOS ignores it; artifact removed it too)", () => {
  assert.doesNotMatch(src, /\.volume\s*=/);
});

test("audioSession helper exists and unlockAudio calls it before any early return", () => {
  const unlock = fnBody("unlockAudio");
  const call = unlock.indexOf("setPlaybackAudioSession();");
  const firstReturn = unlock.indexOf("return;");
  assert.ok(call !== -1 && firstReturn !== -1 && call < firstReturn);
  assert.match(fnBody("setPlaybackAudioSession"), /audioSession\.type = "playback"/);
});

test("cache-hit card tap sets audioSession synchronously before playTracks", () => {
  const playCard = fnBody("playCard");
  const hit = playCard.indexOf("cachedTracks.length > 0");
  assert.notEqual(hit, -1);
  const branch = playCard.slice(hit);
  const session = branch.indexOf("setPlaybackAudioSession();");
  const play = branch.indexOf("playTracks(event, cachedTracks");
  assert.ok(session !== -1 && play !== -1 && session < play);
});

test("alt-source retry is generation-guarded with AbortError discrimination", () => {
  const handler = fnBody("handleAudioError");
  assert.match(handler, /const gen = \+\+playGenRef\.current;/);
  assert.match(handler, /if \(gen !== playGenRef\.current\) return;/);
  assert.match(handler, /err\.name === "AbortError"/);
  // The unguarded shape must not come back.
  assert.doesNotMatch(handler, /\.catch\(\(\) => setShowTapToPlay\(true\)\)/);
});

test("playCard resolutions are generation-guarded in both fetch branches", () => {
  const playCard = fnBody("playCard");
  // Festival + artist branches: then/catch stale-check, finally only
  // clears the loading id for the still-current generation.
  assert.equal(playCard.match(/if \(fetchGen !== cardFetchGenRef\.current\) return;/g)?.length, 4);
  assert.equal(
    playCard.match(/if \(fetchGen === cardFetchGenRef\.current\) setCardLoadingId\(null\);/g)?.length,
    2,
  );
  // No unconditional loading clear in a finally.
  assert.doesNotMatch(playCard, /\.finally\(\(\) => \{\s*setCardLoadingId\(null\);/);
});

test("newer user intents supersede a pending card fetch", () => {
  for (const name of ["togglePlayPause", "stepTrack", "stopPlayback"]) {
    assert.match(fnBody(name), /\+\+cardFetchGenRef\.current;/, name);
  }
  // Auto-advance must NOT supersede: onEnded/error-skip route through
  // advance(), and the user's pending card tap is the newer intent.
  assert.doesNotMatch(fnBody("advance"), /cardFetchGenRef/);
});

test("startTrack and toggle resume keep their generation guards", () => {
  for (const name of ["startTrack", "togglePlayPause"]) {
    const body = fnBody(name);
    assert.match(body, /const gen = \+\+playGenRef\.current;/, name);
    assert.match(body, /if \(gen !== playGenRef\.current\) return;/, name);
    assert.match(body, /err\.name === "AbortError"/, name);
  }
});

test("dead tracks auto-skip: error, stall watchdog, and silent embed share failCurrentTrack", () => {
  // Media error falls through alt/embed, then skips (never stalls).
  assert.match(fnBody("handleAudioError"), /failCurrentTrack\(\);/);
  // play() rejection: autoplay policy shows the tap; a dead stream
  // routes to the skip path instead of stalling on tap-to-play.
  const start = fnBody("startTrack");
  assert.match(start, /err\.name === "NotAllowedError"/);
  assert.match(start, /handleAudioError\(\)/);
  // Stall watchdog polls the pure verdict; paused never skips.
  assert.match(src, /nativeStallVerdict\(\{/);
  assert.match(src, /if \(audio\.paused\) return;/);
  // Loop guard + skipped marking live in the shared failure path.
  const fail = fnBody("failCurrentTrack");
  assert.match(fail, /skipAfterFailure\(\{/);
  assert.match(fail, /setSkippedKeys/);
  // Confirmed sound resets the failure streak (cap is not cumulative).
  assert.match(src, /onPlaying=\{\(e\) => \{[^}]*skipCountRef\.current = 0;/s);
});
