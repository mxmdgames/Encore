// Types for encore-saved-local.js (shared Saved Shows store, plain JS,
// unit-tested as-is). Event shape mirrors the getEvents payload fields
// the store allowlists; keep in sync with validateEvent.
export interface SavedEvent {
  id: string;
  name: string;
  artist: string;
  venue: string | null;
  city: string | null;
  state: string | null;
  citySource: "asserted" | "normalized" | "defaulted" | null;
  stateSource: "asserted" | "defaulted" | null;
  geoSource: "venue" | null;
  date: string;
  time: string | null;
  endDate: string | null;
  url: string;
  source: string;
  ticketSource: string | null;
  artists: string[];
  lineupStatus: "listed" | "partial" | "headliner-only" | null;
  lineupSources: string[];
  lat: number | null;
  lng: number | null;
  centroidLat: number | null;
  centroidLng: number | null;
  image: string | null;
  isFestival: boolean;
  festivalBasis: "source-type" | "detected" | "none" | null;
  festivalSignals: string[];
  lineupCount: number | null;
  editionYear: number | null;
  vlogEligible: boolean;
  distanceMiles: number | null;
  price: number | null;
  priceSource: string | null;
  priceUrl: string | null;
  soldOut: boolean;
  soldOutSource: string | null;
  priceFrom: boolean;
}

export const SAVED_KEY: string;
export const LEGACY_SAVED_KEY: string;
export const SAVED_CAP: number;
export const SAVED_QUARANTINE_KEY: string;

export function norm(s: unknown): string;
export function slugify(s: unknown): string;
export function identityKey(e: Partial<SavedEvent>): string;
export function festivalKey(e: Partial<SavedEvent>): string;
export function eventsMatch(a: Partial<SavedEvent>, b: Partial<SavedEvent>): boolean;
export function createSavedMatcher(
  savedEvents: Partial<SavedEvent>[],
): (e: Partial<SavedEvent>) => boolean;
export function migrateEventId<T extends Partial<SavedEvent>>(event: T): T;

export function safeHref(url: unknown, source?: unknown): string | undefined;
export function safePriceHref(url: unknown, priceSource?: unknown): string | undefined;
export function safeImageSrc(url: unknown): string | undefined;
export function validateEvent(raw: unknown): SavedEvent | null;
export function isValidEvent(e: unknown): boolean;

export function probeSavedStorage(): boolean;
export function savedIsSessionOnly(): boolean;
export function savedStatus(): {
  count: number;
  sessionOnly: boolean;
  storageBroken: boolean;
  futureVersion: boolean;
  quarantined: number;
  quarantineFailed: boolean;
};

export function listSaved(): { events: SavedEvent[] };
export function isSaved(event: Partial<SavedEvent>): boolean;
export function toggleSaved(args: { event: unknown }): {
  saved: boolean;
  full?: boolean;
  refused?: string;
};
export function clearSaved(): { removed: number };
export function subscribeSaved(cb: () => void): () => void;
export function exportSaved(): string;
export function importSaved(json: string | unknown): {
  added: number;
  total: number;
  full?: boolean;
};
export function _resetSavedForTests(): void;
