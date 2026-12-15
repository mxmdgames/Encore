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
export function shouldSkipSilentEmbed(opts: {
  source?: string;
  confirmed: boolean;
  hasNext: boolean;
}): boolean;
export const MAX_CONSECUTIVE_SKIPS: number;
export function skipAfterFailure(opts: {
  consecutiveFailures: number;
  hasNext: boolean;
}): "advance" | "stop";
export const NATIVE_STALL_MS: number;
export function nativeStallVerdict(opts: {
  intentPlaying: boolean;
  ended: boolean;
  msSinceAudibleProgress: number;
  msSinceLoadProgress: number;
  readyState: number;
}): boolean;
