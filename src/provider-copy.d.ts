// Types for provider-copy.js (plain JS, unit-tested as-is).
export interface ProviderFlags {
  itunes: boolean;
  deezer: boolean;
  soundcloud: boolean;
  bandcamp: boolean;
}
export type ProviderKey = keyof ProviderFlags;
export const PROVIDER_SOURCE: Record<ProviderKey, string>;
export function providerKeyForSource(source: unknown): ProviderKey | null;
export function isProviderSource(source: unknown, key: ProviderKey): boolean;
export function normalizeProviders(providers: unknown): ProviderFlags | null;
export function anyProviderOn(providers: unknown): boolean;
export function killedProviders(prev: unknown, next: unknown): ProviderKey[];
export function sourceAllowed(source: unknown, providers: unknown): boolean;
export function sourceLabel(t: {
  kind: string; title: string; durationSec: number | null; source: string;
}): string;
export type EmptyOutcome = "off" | "unavailable" | "checked" | "unknown";
export function emptyOutcome(info?: {
  providers?: unknown;
  sourcesChecked?: string[] | null;
  sourcesUnavailable?: string[] | null;
}): EmptyOutcome;
export interface ProviderCopy {
  intro: string | null;
  footer: string | null;
  homeFooter: string | null;
  capability: "unknown" | "on" | "off";
  audioOn: boolean;
  homeHero: string;
  savedHeader: string;
  savedEmpty: string | null;
  vlogCopy(isFuture: boolean, year: string): string;
  albumsCredit: string | null;
  emptyChecked(artist: string): string;
  emptyOff: string;
  emptyUnavailable(artist: string): string;
  emptyUnknown: string;
  emptyFor(
    artist: string,
    info?: {
      providers?: unknown;
      sourcesChecked?: string[] | null;
      sourcesUnavailable?: string[] | null;
    },
  ): string;
  playAria(label: string): string;
  albumAria(title: string, year: number | null | undefined): string;
  artistLinkLabel(artist: string, key: ProviderKey): string | null;
}
export function providerCopy(providers: ProviderFlags | null | undefined): ProviderCopy;
export interface ListenMoreResolved {
  spotify?: { href: string; direct: boolean } | null;
  apple?: { href: string; direct: boolean } | null;
  youtube?: { href: string; direct: boolean } | null;
}
export function listenMoreLinks(
  artist: string,
  resolved?: ListenMoreResolved | null,
): { label: string; href: string; dim: boolean; direct: boolean }[];
