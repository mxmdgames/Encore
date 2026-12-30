// Types for the venue-calendars.js exports consumed from TypeScript
// (the module itself is plain JS shared with the server lanes).
export interface VenueInfo {
  agePolicy?: string;
  adaAccess?: string;
  doorPolicy?: string;
}

/**
 * Verified venue info for a venue name, from the registry's optional
 * `info` field (populated only from the venue's own official website).
 * Null when the venue is unknown or has no verified info.
 */
export declare function venueInfoFor(name: string | null | undefined): VenueInfo | null;
export declare function canonicalVenueName(name: string | null | undefined): string | null;
