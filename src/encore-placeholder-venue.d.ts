// Types for encore-placeholder-venue.js (shared two-tier
// placeholder place predicate, zz-saved-healing-edge.md §5).
// Tier M (isPlaceholderVenue) gates maps/display; Tier S
// (isUnambiguousPlaceholderPlace) is the only tier allowed to
// rewrite stored venue/city to null.
export const PLACEHOLDER_VENUE_NAMES: readonly string[];
export const STORAGE_PLACEHOLDER_PLACE_NAMES: readonly string[];

export function normalizePlaceName(value: unknown): string | null;
export function isPlaceholderVenue(value: unknown): boolean;
export function isPlaceholderPlace(value: unknown): boolean;
export function isPlaceholderCity(value: unknown): boolean;
export function isUnambiguousPlaceholderPlace(value: unknown): boolean;
export function displayVenueName(value: unknown): string;
