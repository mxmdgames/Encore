// Types for encore-share-url.js (plain JS, unit-tested as-is).
export function slugifyName(s: unknown): string;
export function seoCitySlug(place: { city?: unknown; state?: unknown } | null | undefined): string | null;
export function eventSharePath(
  event: { artist?: unknown; venue?: unknown; name?: unknown; date?: unknown; city?: unknown; state?: unknown } | null | undefined,
  place: { city?: unknown; state?: unknown } | null | undefined,
  isPlaceholderVenue?: (venue: string) => boolean,
  todayIso?: string,
): string | null;
export function embedSnippetFor(
  event: { artist?: unknown; venue?: unknown; name?: unknown; date?: unknown; city?: unknown; state?: unknown } | null | undefined,
  place: { city?: unknown; state?: unknown } | null | undefined,
  isPlaceholderVenue?: (venue: string) => boolean,
  todayIso?: string,
): string | null;
export function venuePagePath(
  event: { artist?: unknown; venue?: unknown; name?: unknown; date?: unknown; city?: unknown; state?: unknown } | null | undefined,
  place: { city?: unknown; state?: unknown } | null | undefined,
  isPlaceholderVenue?: (venue: string) => boolean,
  todayIso?: string,
): string | null;
