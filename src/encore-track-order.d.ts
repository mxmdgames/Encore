// Types for encore-track-order.js (plain JS, unit-tested as-is).
export function orderFullFirst<T extends { kind: string; title: string; artist: string }>(
  tracks: T[],
): T[];
export function sprinkleMix<T extends { kind: string }>(tracks: T[]): T[];
