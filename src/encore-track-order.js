// Full-track priority (2026-12-15): whenever an exact-artist
// full SoundCloud/Bandcamp song is available it plays before iTunes
// 30s previews, in Tonight Mix and samplers generally. Ordering is
// stable within each kind (provider order preserved); a preview
// whose title already has a full version is dropped so the same
// song never plays twice in one queue. Exact-artist guards live
// upstream (lib/embeds.js) and are untouched here.
//
// Autoplayable-full refinement (2026-12-15): encrypted-HLS-only
// SoundCloud tracks resolve to embed-only (no native audioUrl),
// and cross-origin embed iframes cannot autoplay on iOS — a queue
// that leads with (or advances into) one goes silent. Bandcamp
// always resolves native mp3, which is why it autoplays. So only
// a full track WITH native audio counts as full for priority and
// preview-twin dropping: the playable iTunes twin of an
// embed-only SoundCloud song stays, native fulls lead, previews
// follow, and embed-only fulls go last (still in the queue —
// desktop embeds autoplay, and the player auto-skips a silent
// embed mid-queue rather than stalling).

const normTitle = (title) =>
  String(title ?? "")
    .toLowerCase()
    .replace(/\((feat\.?|featuring|with)[^)]*\)/gi, "")
    // Keep qualifiers like (Live): a different recording, not a twin.
    // Unicode letters survive so non-Latin titles never collapse to "".
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Full track that can actually autoplay in the native element. */
export const autoplayableFull = (t) =>
  t?.kind === "full" && Boolean(t?.audioUrl);

/** Full track stuck in an embed iframe (silent on iOS autoplay). */
export const embedOnlyFull = (t) =>
  t?.kind === "full" && !t?.audioUrl && Boolean(t?.embedUrl);

/**
 * Order tracks native-full-first, then previews (twins of native
 * fulls dropped), then embed-only fulls. Tracks are
 * { kind: "full" | "preview", title, artist, audioUrl, embedUrl }.
 */
export function orderFullFirst(tracks) {
  const list = Array.isArray(tracks) ? tracks : [];
  const full = list.filter(autoplayableFull);
  const embedFull = list.filter((t) => t?.kind === "full" && !autoplayableFull(t));
  if (full.length === 0 && embedFull.length === 0) return [...list];
  const fullTitles = new Set(
    full.flatMap((t) => {
      const title = normTitle(t.title);
      return title ? [`${String(t.artist ?? "").toLowerCase()}|${title}`] : [];
    }),
  );
  const previews = list.filter(
    (t) =>
      t?.kind !== "full" &&
      !(normTitle(t.title) && fullTitles.has(`${String(t.artist ?? "").toLowerCase()}|${normTitle(t.title)}`)),
  );
  return [...full, ...previews, ...embedFull];
}

// Sprinkle (2026-12-15): in multi-artist mixes, preview-only
// artists (iTunes 30s, no SoundCloud/Bandcamp) must never be left
// off the playlist or exiled to a back-to-back 30s tail. Full
// tracks keep priority placement — a full track leads, and previews
// are distributed as evenly as possible into the gaps after each
// full track, so the longest preview run is minimized given the
// counts. Within each kind the incoming order (date/billing/round)
// is preserved. Nobody is dropped: output is a permutation.
// Only native-audio fulls count as the sprinkling anchors;
// embed-only fulls sprinkle with the previews (they cannot lead
// an autoplaying queue on iOS).
export function sprinkleMix(tracks) {
  const list = Array.isArray(tracks) ? tracks : [];
  const full = list.filter(autoplayableFull);
  const rest = list.filter((t) => !autoplayableFull(t));
  if (rest.length === 0) return [...list];
  if (full.length === 0) {
    // No autoplayable anchor: audible previews before embed-only
    // fulls so the queue starts with sound, stable within each.
    return [
      ...rest.filter((t) => t?.kind !== "full"),
      ...rest.filter((t) => t?.kind === "full"),
    ];
  }
  // Gap sizes after each full track differ by at most one; larger
  // gaps are spaced evenly (Bresenham) so early previews don't bunch.
  const base = Math.floor(rest.length / full.length);
  const extra = rest.length % full.length;
  const out = [];
  let p = 0;
  full.forEach((track, i) => {
    out.push(track);
    const big =
      Math.floor(((i + 0.5) * extra) / full.length) >
      Math.floor(((i - 0.5) * extra) / full.length);
    const gap = base + (big ? 1 : 0);
    for (let k = 0; k < gap; k++) out.push(rest[p++]);
  });
  return out;
}
