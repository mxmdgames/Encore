// Types for artist-search.js (shared artist-search matcher, searchable-
// alias hybrid part A). Search-only: expansions are matching terms,
// never identity, display, dedupe, cache, or upstream-query input.
export interface ArtistSearchEventInput {
  artist?: unknown;
  name?: unknown;
  venue?: unknown;
  artists?: unknown;
  searchableAliases?: unknown;
}

export interface MatchesArtistQueryOptions {
  /** Legacy opt-in, now ignored: venue matching is first-class. */
  includeVenue?: boolean;
}

export declare const SEARCH_ALIASES: Readonly<
  Record<string, readonly string[]>
>;

export declare function normalizeSearchText(s: unknown): string;

export declare function expandArtistQuery(query: unknown): string[];

export declare function matchesArtistQuery(
  event: ArtistSearchEventInput | null | undefined,
  query: unknown,
  options?: MatchesArtistQueryOptions,
): boolean;

export declare function effectiveArtistQuery(query: unknown): string;
export declare function isArtistQueryApplied(query: unknown): boolean;
export declare function artistQueryIgnoredReason(
  query: unknown,
): "too_short" | null;
export declare function artistMatchTier(
  event: ArtistSearchEventInput | null | undefined,
  query: unknown,
): 0 | 1 | 2 | null;
export declare function rankArtistMatches<T extends ArtistSearchEventInput>(
  events: readonly T[] | null | undefined,
  query: unknown,
): T[];
