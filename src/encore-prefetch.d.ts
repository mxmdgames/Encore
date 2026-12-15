// Types for encore-prefetch.js (plain JS, unit-tested as-is).
export const SAMPLER_PREFETCH_LIMIT: number;
export function claimDisplayedArtists(
  displayedEvents: readonly { artist: string }[],
  attempted: Set<string>,
  maxArtists: number,
): string[];
export function samplerPrefetchAllowed(
  connection: { saveData?: boolean } | null | undefined,
): boolean;
