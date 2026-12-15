// Types for encore-genre.js (plain JS, unit-tested as-is).
export interface GenreOption {
  genre: string;
  count: number;
}
type GenreEvent = { artist?: unknown; artists?: unknown };
export function canonicalGenre(raw?: unknown): string | null;
export function eventArtists(event?: GenreEvent | null, maxLineup?: number): string[];
export function eventGenres(
  event: GenreEvent,
  genreMap: Record<string, string>,
): string[];
export function genreOptions(
  events: GenreEvent[],
  genreMap: Record<string, string>,
): GenreOption[];
export function unknownGenreCount(
  events: GenreEvent[],
  genreMap: Record<string, string>,
): number;
export function eventMatchesGenres(
  event: GenreEvent,
  genreMap: Record<string, string>,
  selected: string[],
  includeUnknown?: boolean,
): boolean;
export function genreResolutionQueue(
  events: GenreEvent[],
  attempted: Set<string>,
  maxLineup?: number,
): string[];
