// Types for encore-track-order.js (plain JS, unit-tested as-is).
export function autoplayableFull<T extends { kind: string; audioUrl?: string | null }>(
  track: T,
): boolean;
export function embedOnlyFull<
  T extends { kind: string; audioUrl?: string | null; embedUrl?: string | null },
>(track: T): boolean;
export function orderFullFirst<T extends { kind: string; title: string; artist: string }>(
  tracks: T[],
): T[];
export function sprinkleMix<T extends { kind: string }>(tracks: T[]): T[];
