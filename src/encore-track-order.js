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
