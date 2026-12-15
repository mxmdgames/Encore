// Types for encore-api-shim.js (plain JS, unit-tested as-is). Return shapes
// mirror the artifact actions App.tsx was written against; fields App.tsx
// reads are typed, the rest pass through. Keep in sync with the shim.
export class ApiError extends Error {
  status: number;
  code: string;
  path: string;
  body: any;
  retryAfterSec: number | null;
  constructor(status: number, code: string, message: string, path: string, body?: any, retryAfterSec?: number | null);
}
import type { ProviderFlags } from "./provider-copy.js";
export type { ProviderFlags };
import type { SearchBounds } from "../lib/search-bounds.js";
export type { SearchBounds };
// Reserve-visibility coverage (encore-select.js): tier fields are NEW
// picks partitioning `returned`; *Cards are the composition census.
export interface ReserveTierCoverage {
  picks: number; eligibleNew: number; remaining: number;
  exit: "budget" | "exhausted" | "cap" | "no-progress";
  starved: boolean;
}
export type SourceSlug = "songkick" | "ticketmaster" | "eventbrite"
  | "stubhub" | "jambase" | "dice";
// Per-lane credited counts (zz-coverage-persource-spec §1): returned =
// rows admitted to the merge pool, postFilter = credited rows in the
// selection pool, surviving = credited rows in the returned list.
// status is sourceStates[slug].state verbatim (one classifier).
export interface PerSourceCoverage {
  returned: number; postFilter: number; surviving: number;
  status: SourceStateKind;
}
export interface EventsCoverage {
  scope: "payload"; poolSize: number; returned: number; cap: number;
  quotas: { core: number; festival: number; suburb: number; dice: number };
  core: number; festivalReserve: number; suburbReserve: number;
  diceReserve: number; fill: number;
  festival: ReserveTierCoverage;
  suburb: ReserveTierCoverage & {
    buckets: number; bucketsPicked: number; bucketsInPayload: number;
  };
  // eligibleCredited: unpicked-at-Dice-tier-start pool rows credited
  // to Dice (merged-away included), parallel to eligibleNew.
  dice: ReserveTierCoverage & { eligibleCredited: number };
  festivalCards: number; suburbCards: number; diceCards: number;
  // Surviving rows credited to Dice, beside winner-source diceCards.
  diceCreditedCards: number;
  festivalStarved: boolean; suburbStarved: boolean; diceStarved: boolean;
  // Tri-state searchBounds.poolTruncated verbatim: true = proven
  // truncated, false = proven clean, null = unknown. The reserve
  // count frame prints an exact pool total only on false.
  poolTruncated: boolean | null;
  perSource: Record<SourceSlug, PerSourceCoverage>;
  // Per attempted JamBase allowlist city ("City|ST"); present iff the
  // fan-out was attempted and a valid record arrived. Absent (never
  // {}) means not attempted or unknown, never "all empty".
  suburbLanes?: Record<string, "ok" | "empty" | "failed" | "timeout">;
}
export const EVENT_SOURCES: [string, string][];
export const LINEUP_DEADLINE_MS: number;
// Source-state classification (1622 §2 / 1645 §§1-3): closed scope set
// (single source: lib/source-state-vocab.js, shared with
// observability), always six entries in EVENT_SOURCES order.
// reason/notes are classification/test data only — never rendered raw.
export { NOT_COVERED_REASONS } from "../lib/source-state-vocab.js";
export type SourceStateKind = "ok" | "empty" | "partial" | "down"
  | "timeout" | "not-covered" | "unknown";
export interface SourceState {
  slug: string; label: string; source: string;
  state: SourceStateKind;
  httpStatus: number; // actual status; 0 = transport failure/abort
  count: number | null; // envelope count pre-merge; null if absent
  degraded: boolean; // verbatim envelope degraded === true
  reason: string | null; notes: string[];
  // Per-lane resolved poolTruncated (lanePoolTruncated tri-state),
  // stamped for answered lanes only; null = unknown or lane never
  // answered (no per-source claim). Banner truncation copy keys on
  // this, never on the capped_200 note; aggregate tri-state lives on
  // searchBounds.poolTruncated, coverage.poolTruncated projects it.
  poolTruncated: boolean | null;
  status: string | null; // verbatim envelope status
  placeCity: string | null; placeState: string | null;
}
export function sourceStateCopy(
  entry: SourceState, fallbackCity?: string | null): string | null;
export function sourceDisclosureLines(
  sourceStates: SourceState[], fallbackCity?: string | null): {
  banner: string[]; footnotes: string[]; checked: string[];
  searched: string[]; hasBanner: boolean;
};
// lineupDeadlineMs: internal test override only, never passed by App.tsx.
export function createApi(opts?: { fetchImpl?: typeof fetch; lineupDeadlineMs?: number }): typeof api;
export const api: {
  geocode(args: { query: string }): Promise<{
    status: "ok" | "not_found" | "unavailable"; place: any; candidates: any[];
  }>;
  reverseGeocode(args: { lat: number; lng: number }): Promise<{ status: string; place: any; message: string | null }>;
  getEvents(args: {
    city: string; state?: string | null;
    startDate?: string | null; endDate?: string | null;
    artistQuery?: string; forceRefresh?: boolean;
    // Public 2dp place centroid only, asserted at the call site;
    // shim gate omits anything else (metro membership stands).
    lat?: number | null; lng?: number | null;
    coordSource?: "centroid";
  }): Promise<{
    events: any[]; coverage: EventsCoverage;
    // Search bounds (slice 2): always emitted by the shim; client
    // treats absence (rollback) as all-unknown via normalizeSearchBounds.
    searchBounds: SearchBounds;
    sourcesUsed: string[]; sourcesFailed: string[];
    sourcesDegraded: string[];
    // Header count honesty (1730): answered lanes / searched-empty lanes.
    sourcesSearched: string[]; sourcesEmpty: string[];
    // sourceStates is the only per-state projection; groupings
    // (not-covered/partial/down/timeout/empty) derive from it.
    sourceStates: SourceState[];
    degraded: boolean;
    // Oldest answering source's data time; null = no time claim
    // (no lane answered, or an answering lane's time is unknown).
    fetchedAt: string | null;
    freshness: "fresh" | "cached" | "mixed" | "unknown";
    // True exactly when some merged data is a proven stored copy.
    fromCache: boolean;
    sourceFreshness: { source: string; fetchedAt: string | null;
      ageSec: number | null; cacheStatus: string | null;
      cached: boolean }[];
    forceRefresh: boolean; refreshSuppressed: boolean;
    retryAfterSec: number | null;
    // Measured radius aggregate (encore-radius-copy.js): mileages
    // null unless a radius actually ran; partial = disagreement
    // across contributing sources (copy renders no mileage).
    radiusApplied: boolean; radiusPartial: boolean;
    radiusMiles: number | null; festivalRadiusMiles: number | null;
    centerBasis: "centroid" | "none";
    radiusScope: "radius" | "metro" | "exact-local";
    widened: boolean;
    buildId: string | null;
  }>;
  enrichPrices(args: { items: any[] }): Promise<{ prices: { id: string; price: number; url: string }[] }>;
  verifyEvent(args: {
    url: string; source: string; artist?: string; date?: string | null;
    city?: string | null; state?: string | null; venue?: string | null;
  }): Promise<{
    status: "available" | "sold_out" | "unknown";
    price: number | null; priceSource: string | null; priceUrl: string | null;
    resaleAvailable: boolean; cancelled: boolean; postponed: boolean;
    source: string; checkedAt: string | null;
    cache: "hit" | "miss" | "off";
  }>;
  getVlogs(args: Record<string, unknown>): Promise<{ videos: any[]; searchUrl: string }>;
  getArtistImages(args: { artists: string[] }): Promise<{ images: { artist: string; image: string | null }[] }>;
  getLineup(args: Record<string, unknown>): Promise<{
    artists: string[]; lineupStatus: string; lineupSources: string[];
    lineupCount: number | null;
    status: "ok" | "empty" | "unsupported" | "down" | "timeout";
    degraded: boolean; reason: string | null; fetchedAt: string | null;
  }>;
  health(): Promise<any>;
  getArtistSchedule(args: { artist: string; id?: string | null; slug?: string | null }): Promise<{
    status: "ok" | "empty" | "ambiguous" | "no_exact_match" | "down" | "timeout";
    artist: { id: string; slug: string; name: string; upcomingCount: number | null } | null;
    candidates: { id: string; slug: string; name: string; upcomingCount: number | null }[];
    events: any[];
    degraded: boolean;
  }>;
  getArtistAudio(args: { artist: string }): Promise<{
    info: any; tracks: any[]; sourcesUsed: string[];
    // Stage A capability contract: providers null = unknown (both legs
    // failed); sourcesUnavailable non-empty = a leg failed, not
    // checked-empty.
    providers: ProviderFlags | null;
    flagsFingerprint: string | null;
    sourcesChecked: string[];
    sourcesUnavailable: string[];
    [k: string]: any;
  }>;
  getLineupAudio(args: { artists: string[] }): Promise<{
    results: {
      artist: string;
      tracks: any[];
      status: "ok" | "empty" | "timeout";
      genre: string | null;
      artwork: string | null;
      providers: ProviderFlags | null;
      flagsFingerprint: string | null;
      sourcesChecked: string[];
      sourcesUnavailable: string[];
    }[];
  }>;
  getArtistMeta(args: { artists: string[] }): Promise<{ meta: { artist: string; genre: string | null; artwork: string | null }[] }>;
  listSaved(args?: Record<string, never>): Promise<{ events: any[] }>;
  toggleSaved(args: { event: any }): Promise<{
    saved: boolean;
    full?: boolean;
    refused?: string;
  }>;
};
export default api;
