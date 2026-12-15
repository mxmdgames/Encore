// Types for search-bounds.js (artist-search bounds slice 2,
// zz-artist-search-bounds-1755.md §2/§5.2/§6.2–6.3, hosting
// adaptation: per-lane 200 cap, no 600 pool). null = unknown, never
// false; absence (rollback/old deploy) reads as all-unknown.
export interface SearchBounds {
  queryApplied: boolean;
  queryIgnoredReason: "too_short" | null;
  poolSize: number;
  poolEligibleCount: number | null;
  poolDroppedCount: number | null;
  poolTruncated: boolean | null;
  poolThroughDate: string | null;
  diceTruncated: boolean | null;
  diceHorizon: string | null;
  dicePagesFetched: number | null;
  searchedCount: number;
  matchCount: number | null;
  venueOnlyMatchCount: number | null;
  searchTruncated: boolean;
  resultLimit: number;
}

export interface LaneBounds {
  poolEligibleCount: number | null;
  poolDroppedCount: number | null;
  poolTruncated: boolean | null;
  poolThroughDate: string | null;
  diceTruncated: boolean | null;
  diceHorizon: string | null;
  dicePagesFetched: number | null;
}

export declare const SEARCH_RESULT_LIMIT: number;
export declare function unknownSearchBounds(opts?: {
  artistQuery?: string;
  searchedCount?: number;
  matchCount?: number | null;
  venueOnlyMatchCount?: number | null;
}): SearchBounds;
// Explicit all-null bounds for a lane that never ran (down/timeout,
// kill-switch, global budget): unknown, never false/0.
export declare function unknownLaneBounds(): LaneBounds;
export declare function normalizeLaneBounds(raw: unknown): LaneBounds | null;
// The one poolTruncated resolver: laneBounds authoritative,
// capped_200/reason:"capped" legacy aliases, disclosure wins.
export declare function lanePoolTruncated(lane: {
  laneBounds?: unknown; notes?: string[]; reason?: string | null;
} | null | undefined): boolean | null;
export declare function aggregateDiceBounds(
  chains: Array<{
    cursor: "more" | "complete" | "unknown" | "failed";
    horizon?: string | null;
    pagesFetched?: number;
  }>,
): Pick<LaneBounds, "diceTruncated" | "diceHorizon" | "dicePagesFetched">;
export declare function buildSearchBounds(opts: {
  artistQuery?: string;
  searchedCount?: number;
  matchCount?: number | null;
  venueOnlyMatchCount?: number | null;
  lanes?: Array<{
    label: string; answered: boolean; contributed?: boolean;
    laneBounds?: unknown; notes?: string[]; reason?: string | null;
  }>;
}): SearchBounds;
export declare function normalizeSearchBounds(
  raw: unknown,
  fallback?: {
    artistQuery?: string;
    searchedCount?: number;
    matchCount?: number | null;
    venueOnlyMatchCount?: number | null;
  },
): SearchBounds;
export declare function emptySearchCopy(
  bounds: unknown,
  opts: {
    query?: string;
    city?: string;
    windowLabel?: string | null;
    radiusMiles?: number | null;
    sourcesFailed?: string[];
    formatDate?: ((iso: string) => string) | null;
  },
): string;
export declare function searchCountLine(
  bounds: unknown,
  opts: { query?: string; city?: string },
): string | null;
export declare function searchCoverageNote(
  bounds: unknown,
  opts?: { formatDate?: ((iso: string) => string) | null },
): string | null;
