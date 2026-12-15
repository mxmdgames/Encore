// Types for venue-timezone.js (Encore venue timezone resolver,
// swarm100/zz-venue-tz-resolver-1930.md). One resolver, five rungs,
// no guesses: unknown stays null, never the viewer's zone.
export type TzSource =
  | "source" // rung 1: source-stated IANA zone
  | "venue_coords" // rung 2: venue lat/lng via injected lookup
  | "city_map" // rung 3a: (city, state) correction table
  | "state_map" // rung 3b: STATE_TZ[state]
  | "search_metro" // rung 4: searched place's zone (tz_inferred)
  | "unknown"; // rung 5: venueTimezone is null

export interface VenueTzInput {
  sourceTimezone?: string | null;
  lat?: number | null;
  lng?: number | null;
  city?: string | null;
  state?: string | null;
  searchPlace?: { city?: string | null; state?: string | null } | null;
}

export interface VenueTzResult {
  venueTimezone: string | null;
  tzSource: TzSource;
  warnings: string[];
}

export declare const STATE_TZ: Readonly<Record<string, string>>;
export declare const STATE_ABBR: Readonly<Record<string, string>>;
export declare const CITY_TZ_OVERRIDES: Readonly<Record<string, string>>;
export declare const TZ_SOURCE_RANK: Readonly<Record<TzSource, number>>;

export declare function canonicalZone(raw: unknown): string | null;
export declare function stateAbbr(s: unknown): string | null;
export declare function resolveVenueTimezone(
  input: VenueTzInput,
  opts?: { coordsToTimezone?: (lat: number, lng: number) => string | null },
): VenueTzResult;
export declare function mergeVenueTimezone(
  copies: VenueTzResult[],
  opts?: { preferIndex?: number },
): VenueTzResult;
