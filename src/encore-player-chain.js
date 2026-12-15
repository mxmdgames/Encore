// Playlist chain logic (2026-12-15: "function like a Spotify
// playlist" — auto-advance across every provider, no tap between
// songs). Pure decisions live here so the advance state machine is
// unit-testable without a browser:
//
// - Native previews: <audio> ended event (exact).
// - SoundCloud: Widget finish event (exact), duration timer as
//   fallback if finish is ever missed.
// - Bandcamp: no widget API exists, so end is detected by a
//   duration timer (duration from the iTunes twin of the same
//   recording, filled server-side) plus an honest margin for
//   embed load/autoplay latency. Unknown duration = no timer;
//   the queue never guesses an ending it cannot know.

export const EMBED_END_MARGIN_MS = {
  // Bandcamp autoplay starts after iframe load; margin covers load
  // latency so we never cut the song's tail.
  bandcamp: 6000,
  // SoundCloud finish is primary; timer is only a missed-event net.
  soundcloud: 8000,
};

/**
 * Milliseconds from track start until auto-advance should fire for
 * an embed track, or null when no timer may run (native track —
 * ended event owns it — or unknown duration).
 */
export function embedAdvanceDelayMs(track) {
  if (!track?.embedUrl) return null;
  const dur = Number(track.durationSec);
  if (!Number.isFinite(dur) || dur <= 0) return null;
  const source = String(track.source ?? "").toLowerCase();
  const margin =
    EMBED_END_MARGIN_MS[source] ?? EMBED_END_MARGIN_MS.bandcamp;
  return dur * 1000 + margin;
}

/**
 * A SoundCloud embed that never confirmed playback (iOS blocks
 * cross-origin iframe autoplay; encrypted-HLS-only tracks have no
 * native stream to fall back to) must not stall the queue in
 * silence: when a next track exists, auto-skip to it. With no next
 * track, stay and surface the honest tap-inside-the-player state.
 * Bandcamp embeds cannot confirm either way and do autoplay, so
 * they are never skipped on silence alone.
 */
export function shouldSkipSilentEmbed({ source, confirmed, hasNext }) {
  return (
    String(source ?? "").toLowerCase() === "soundcloud" &&
    !confirmed &&
    Boolean(hasNext)
  );
}

/**
 * Dead-track skipping (2026-12-15: "We need to skip songs that
 * won't play"). A track that errors, stalls, or stays silent
 * auto-advances, but a queue where everything is dead (offline,
 * provider down) must stop gracefully instead of skip-looping
 * forever — especially with repeat on. Cap consecutive failures;
 * any track that actually sounds (or finishes) resets the count,
 * so the cap is on a failure streak, never cumulative.
 */
export const MAX_CONSECUTIVE_SKIPS = 10;

/**
 * After a failure, advance or stop? `consecutiveFailures` counts
 * the failure being handled (1 = first in the streak). Advance
 * only while a next track exists and the streak is under the cap.
 */
export function skipAfterFailure({ consecutiveFailures, hasNext }) {
  if (!hasNext) return "stop";
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures < 1)
    return "advance";
  return consecutiveFailures >= MAX_CONSECUTIVE_SKIPS ? "stop" : "advance";
}

/**
 * Native <audio> stall bound: no audible progress AND no load
 * progress for this long = the track will not play; skip it.
 * Load progress (buffered range growing) resets the load clock,
 * so a slow connection that is still downloading is never
 * skipped merely for buffering. But once the element claims it
 * can play through (readyState >= 3) while currentTime stays
 * frozen, buffering is no longer the explanation — that is a
 * silent stall and skips on the audible clock alone.
 */
export const NATIVE_STALL_MS = 6000;

export function nativeStallVerdict({
  intentPlaying,
  ended,
  msSinceAudibleProgress,
  msSinceLoadProgress,
  readyState,
}) {
  if (!intentPlaying || ended) return false;
  if (!Number.isFinite(msSinceAudibleProgress)) return false;
  if (msSinceAudibleProgress < NATIVE_STALL_MS) return false;
  if (Number(readyState) >= 3) return true;
  return (
    Number.isFinite(msSinceLoadProgress) &&
    msSinceLoadProgress >= NATIVE_STALL_MS
  );
}

/**
 * Next queue index for an advance step. Returns -1 when the queue
 * ends (caller stops, unless repeat wraps). Manual next/prev and
 * auto-advance share this so UI disabled-states stay truthful.
 */
export function nextIndex({ index, length, delta, repeat = false }) {
  if (!Number.isFinite(index) || !Number.isFinite(length) || length <= 0)
    return -1;
  const next = index + delta;
  if (next >= 0 && next < length) return next;
  if (repeat && length > 1) return ((next % length) + length) % length;
  return -1;
}
