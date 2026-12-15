// Types for encore-maps.js (maps search-tier links,
// zz-maps-fix-1805.md slice 1). Pure: no DOM, no fetch, no storage.
// Coordinates are deliberately not part of the input type: they can
// never build a maps destination.
export interface MapsEventInput {
  venue?: unknown;
  city?: unknown;
  state?: unknown;
}

export interface MapsLink {
  href: string;
  label: string;
  ariaLabel: string;
}

export interface MapsLinks {
  tier: "search";
  google: MapsLink;
  apple: MapsLink;
}

export function isPlaceholderVenue(venue: unknown): boolean;
export function isPlaceholderPlace(value: unknown): boolean;
export function displayVenueName(value: unknown): string;
export function mapsLinks(
  event: MapsEventInput | null | undefined,
): MapsLinks | null;
