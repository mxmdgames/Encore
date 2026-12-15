// Types for encore-city-link.js (city-link pure module,
// zz-city-links-1850.md §2.3). Pure: no DOM, no fetch, no storage.
export interface CityLinkPlace {
  city?: unknown;
  state?: unknown;
}

export interface CityLinkParse {
  kind: "absent" | "invalid" | "slug";
  slug: string | null;
  event: string | null;
}

export function slugifyPlace(place: CityLinkPlace | null | undefined): string | null;
export function parseCityLink(search: string | null | undefined): CityLinkParse;
export function canonicalCityPath(slug: string, event?: string | null): string;
export function buildCityUrl(origin: unknown, slug: string): string | null;
export function queryForSlug(slug: string): string;
export function matchCityCandidate<T extends CityLinkPlace>(
  candidates: readonly T[] | null | undefined,
  slug: string,
): T | null;
