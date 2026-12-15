// Types for header-count.js (plain JS, unit-tested as-is).
export interface HeaderCount {
  segment: string;
  sourcesLine: string;
  floorClause: string;
  filtered: boolean;
  plain: boolean;
  throughEligible: boolean;
}
export function viaSourcesFromEvents(
  events?: Array<{ source?: unknown }> | null,
  orderHint?: string[],
): string[];
export function headerCount(opts?: {
  n?: number; raw?: number; city?: string;
  clientNarrowing?: boolean; queryApplied?: boolean; artistQuery?: string;
  dateScoped?: boolean;
  atCap?: boolean; reserveSegment?: string | null;
  sourcesUsed?: string[]; sourcesFailed?: string[];
  sourcesUnknown?: string[];
  sourcesNotCovered?: string[];
  sourcesDegraded?: string[]; sourcesEmpty?: string[];
  sourcesSearched?: string[] | null;
}): HeaderCount;

export interface EmptyStateCopy {
  headline: string;
  sub: string;
  clearLabel: string;
  showRetry: boolean;
  disclosureInSub: boolean;
}
export function emptyStateCopy(opts?: {
  raw?: number; city?: string;
  filtersActive?: boolean; clientNarrowing?: boolean;
  queryApplied?: boolean; artistQuery?: string;
  sourcesFailed?: string[]; sourcesUnknown?: string[];
  sourcesDegraded?: string[];
}): EmptyStateCopy | null;
