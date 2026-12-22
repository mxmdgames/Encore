// Types for encore-tonight.js (plain JS, unit-tested as-is).
export interface MixPool<E> {
  kind: string;
  label: string;
  events: E[];
}
type MixEvent = {
  artist?: unknown;
  date: string;
  endDate?: string | null;
  time?: string | null;
};
export const MIX_MIN_SHOWS: number;
export const MIX_MAX_SHOWS: number;
export function weekendRange(todayIso: string): { start: string; end: string };
export function selectMixPool<E extends MixEvent>(
  events: E[],
  opts?: { todayIso?: string; datePreset?: string },
): MixPool<E>;
export function mixCopy(
  pool: { kind: string; label: string; events: unknown[] },
  opts?: {
    city: string;
    genres?: string[];
    maxPrice?: number | null;
    festivalsOnly?: boolean;
  },
): { title: string; sub: string };
export function encodeNightLink(state?: {
  city?: string;
  state?: string | null;
  lat?: number | null;
  lng?: number | null;
  when?: string | null;
  genres?: string[];
  maxPrice?: number | null;
  festivalsOnly?: boolean;
  play?: boolean | "lineup";
  event?: { name?: string; artist?: string | null; venue?: string | null } | null;
}): string;
export interface NightLinkState {
  city: string | null;
  state: string | null;
  coords: { lat: number; lng: number } | null;
  when: string | null;
  genres: string[];
  maxPrice: number | null;
  festivalsOnly: boolean;
  play: boolean;
  playLineup: boolean;
  event: {
    name: string;
    artist: string | null;
    venue: string | null;
    date: string | null;
  } | null;
  alerts: boolean;
  alertArtist: string | null;
  alertVenue: string | null;
}
export function decodeNightParams(search: string): NightLinkState | null;
export function whenRange(
  when: string | null | undefined,
): { start: string; end: string } | null;
export function matchSharedEvent<E>(
  events: E[],
  shared: { name: string; artist?: string | null; venue?: string | null; date?: string | null } | null,
): E | null;
