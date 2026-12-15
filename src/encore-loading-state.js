// Loading / placeholder disclosure for the events query
// (zz-loading-states-1730.md §1–2). keepPreviousData means a city/date/
// artist change keeps the PREVIOUS result set on screen while the new
// key fetches, with isPending === false. Without disclosure those cards
// render under the new city's header and count line (mislabeling), and
// an empty previous set asserts "No shows…" mid-fetch (loading-as-empty).
//
// This module is the single decision point: App renders what it says.
// Rules that must never regress:
//  - placeholder cards are never paired with the new city in a header
//    or count claim (suppressCityClaims);
//  - no empty-state claim while pending/fetching/placeholder
//    (suppressEmpty) — an updating panel shows instead;
//  - a visible fetch cue outside the filter panel whenever data on
//    screen is not the settled answer for the current key;
//  - aria-busy tracks pending/fetching; the skeleton grid itself is
//    aria-hidden (status text announces, decorative bars don't).

/** Skeleton geometry: reserve the real card's text stack (name up to
 *  2 lines, date/time, venue/city, price) so cards don't grow on swap.
 *  Classes are Tailwind utilities already used by EventCard/skeleton. */
export const SKELETON_CARDS = 10;
export const SKELETON_LINE_CLASSES = [
  "mt-3 h-4 rounded bg-[#282828]", // name line 1
  "mt-1.5 h-4 w-3/4 rounded bg-[#282828]", // name line 2
  "mt-2 h-3 w-2/3 rounded bg-[#282828]", // date / time
  "mt-1.5 h-3 w-1/2 rounded bg-[#282828]", // venue / city
  "mt-2 h-3 w-1/3 rounded bg-[#282828]", // price
];

/**
 * @param {{isPending?: boolean, isFetching?: boolean,
 *   isPlaceholderData?: boolean, visibleCount?: number,
 *   city?: string}} q  React Query flags + filtered count on screen.
 */
export function placeholderDisclosure(q = {}) {
  const isPending = !!q.isPending;
  const isFetching = !!q.isFetching;
  const isPlaceholder = !!q.isPlaceholderData && !isPending;
  const visibleCount = Number.isFinite(q.visibleCount) ? q.visibleCount : 0;
  const city = typeof q.city === "string" && q.city ? q.city : "you";

  // Same-key refetch (Refresh / background): cards still belong to the
  // current city, but they are not settled — cue, don't mislabel.
  const isRefetch = !isPending && !isPlaceholder && isFetching;
  const mode = isPending
    ? "skeleton"
    : isPlaceholder
      ? visibleCount > 0
        ? "placeholder-cards"
        : "placeholder-empty"
      : isRefetch
        ? visibleCount > 0
          ? "refetch-cards"
          : "refetch-empty"
        : "ready";

  const cueText = isPending
    ? `Finding shows near ${city}…`
    : mode === "placeholder-cards"
      ? `Updating — showing previous results while we load shows near ${city}…`
      : mode === "placeholder-empty"
        ? `Updating — loading shows near ${city}…`
        : isRefetch
          ? "Updating listings…"
          : null;

  return {
    mode,
    isPlaceholder,
    isRefetch,
    /** Visible cue outside the filter panel whenever on-screen data is
     *  not the settled answer (skeleton line counts as its own cue). */
    showFetchCue: mode !== "ready" && mode !== "skeleton",
    cueText,
    /** Header must not name the new city over previous cards. */
    headerText: isPlaceholder ? "Updating shows…" : `Live music near ${city}`,
    /** Count/radius/source claims describe the previous set: suppress
     *  the city pairing and the previous-fetch attributes. */
    suppressCityClaims: isPlaceholder,
    /** Never render a "No shows…" empty claim mid-fetch. */
    suppressEmpty: isPending || isFetching || isPlaceholder,
    ariaBusy: isPending || isFetching,
    /** Dim previous cards so staleness is visible at a glance. */
    dimGrid: isPlaceholder,
    /** Replacement count line while placeholder (no city pairing). */
    countText: isPlaceholder
      ? `${visibleCount} previous result${visibleCount === 1 ? "" : "s"} — updating…`
      : null,
  };
}
