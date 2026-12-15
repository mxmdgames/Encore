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
