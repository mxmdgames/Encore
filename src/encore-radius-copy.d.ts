// Types for encore-radius-copy.js (plain JS, unit-tested as-is).

export interface RadiusEnvelope {
  radiusApplied?: unknown;
  radiusMiles?: unknown;
  festivalRadiusMiles?: unknown;
  centerBasis?: unknown;
}

export interface RadiusAggregate {
  radiusApplied: boolean;
  radiusPartial: boolean;
  radiusMiles: number | null;
  festivalRadiusMiles: number | null;
  centerBasis: "centroid" | "none";
  radiusScope: "radius" | "metro" | "exact-local";
  widened: boolean;
}

export function aggregateRadius(
  envelopes: readonly (RadiusEnvelope | null | undefined)[] | null | undefined,
): RadiusAggregate;

export interface RadiusCopyInput {
  count?: number;
  clubCount?: number | null;
  festivalCount?: number | null;
  label?: string;
  festivalsOnly?: boolean;
  radiusApplied?: boolean;
  radiusPartial?: boolean;
  radiusMiles?: number | null;
  festivalRadiusMiles?: number | null;
  radiusScope?: "radius" | "metro" | "exact-local" | null;
  widened?: boolean;
}

export function radiusCountLine(input?: RadiusCopyInput): string;

export function radiusClause(input?: RadiusCopyInput): string | null;

export function radiusSentence(input?: RadiusCopyInput): string;

export function distanceBadge(
  distanceMiles: number | null | undefined,
  label: string | null | undefined,
): string | null;
