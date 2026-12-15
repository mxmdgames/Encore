// Full-track priority (Kim, 2026-12-15): whenever an exact-artist
// full SoundCloud/Bandcamp song is available it plays before iTunes
// 30s previews, in Tonight Mix and samplers generally. Ordering is
// stable within each kind (provider order preserved); a preview
// whose title already has a full version is dropped so the same
// song never plays twice in one queue. Exact-artist guards live
// upstream (lib/embeds.js) and are untouched here.

const normTitle = (title) =>
  String(title ?? "")
    .toLowerCase()
    .replace(/\((feat\.?|featuring|with)[^)]*\)/gi, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Order tracks full-first, dropping preview twins of full tracks.
 * Tracks are { kind: "full" | "preview", title, artist }.
 */
export function orderFullFirst(tracks) {
  const list = Array.isArray(tracks) ? tracks : [];
  const full = list.filter((t) => t?.kind === "full");
  if (full.length === 0) return [...list];
  const fullTitles = new Set(
    full.map((t) => `${String(t.artist ?? "").toLowerCase()}|${normTitle(t.title)}`),
  );
  const previews = list.filter(
    (t) =>
      t?.kind !== "full" &&
      !fullTitles.has(`${String(t.artist ?? "").toLowerCase()}|${normTitle(t.title)}`),
  );
  return [...full, ...previews];
}

// Sprinkle (Kim, 2026-12-15): in multi-artist mixes, preview-only
// artists (iTunes 30s, no SoundCloud/Bandcamp) must never be left
// off the playlist or exiled to a back-to-back 30s tail. Full
// tracks keep priority placement — a full track leads, and previews
// are distributed as evenly as possible into the gaps after each
// full track, so the longest preview run is minimized given the
// counts. Within each kind the incoming order (date/billing/round)
// is preserved. Nobody is dropped: output is a permutation.
export function sprinkleMix(tracks) {
  const list = Array.isArray(tracks) ? tracks : [];
  const full = list.filter((t) => t?.kind === "full");
  const previews = list.filter((t) => t?.kind !== "full");
  if (full.length === 0 || previews.length === 0) return [...list];
  // Gap sizes after each full track differ by at most one; larger
  // gaps are spaced evenly (Bresenham) so early previews don't bunch.
  const base = Math.floor(previews.length / full.length);
  const extra = previews.length % full.length;
  const out = [];
  let p = 0;
  full.forEach((track, i) => {
    out.push(track);
    const big =
      Math.floor(((i + 0.5) * extra) / full.length) >
      Math.floor(((i - 0.5) * extra) / full.length);
    const gap = base + (big ? 1 : 0);
    for (let k = 0; k < gap; k++) out.push(previews[p++]);
  });
  return out;
}
