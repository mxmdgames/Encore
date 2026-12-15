// Types for encore-player-chain.js (plain JS, unit-tested as-is).
export const EMBED_END_MARGIN_MS: { bandcamp: number; soundcloud: number };
export function embedAdvanceDelayMs(track: {
  embedUrl?: string | null;
  durationSec?: number | null;
  source?: string;
}): number | null;
export function nextIndex(opts: {
  index: number;
  length: number;
  delta: number;
  repeat?: boolean;
}): number;
