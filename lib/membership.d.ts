// Types for membership.js (Encore membership seam, hosting L1
// extraction). Mirrors zz-inv-l1-impl-1850.md §§3.1/3.3 exactly.
// Types only, no runtime code. Note: hosting `npm run typecheck`
// covers src/ only and does not check lib/; this file is parity /
// future surface for the later artifact copy.

export interface MembershipCenter {
  lat: number;
  lng: number;
}

export interface MembershipEvent {
  /** Final coords, or null (partial coords count as coord-less). */
  lat: number | null;
  lng: number | null;
  /** As filed, never rewritten. */
  city: string;
  /** Opaque, compared exactly (never case-folded). */
  state: string | null;
  /** Classification is the caller's. */
  isFestival: boolean;
}

export interface MembershipPolicy {
  /** > 0 finite; 50 in production. */
  clubRadiusMiles: number;
  /** > 0 finite; 50 dense / 100 else in production. */
  festivalRadiusMiles: number;
  /** membershipKey() values. */
  coordlessKeepSet: Set<string>;
  /** null = state guard inert. */
  allowedStates: Set<string> | null;
  noCenter: "metro" | "exact-only";
}

export interface MembershipInput {
  center: MembershipCenter | null;
  event: MembershipEvent;
  policy: MembershipPolicy;
}

export type MembershipReason =
  | "wrong-state"
  | "no-center-metro"
  | "no-center-exact-keep"
  | "no-center-exact-drop"
  | "invalid-coords"
  | "in-radius"
  | "out-of-radius"
  | "coordless-keep"
  | "coordless-drop";

export type MembershipBasis =
  | "measured"
  | "keep-set"
  | "metro-membership"
  | "exact-local"
  | "state-guard"
  | "invalid";

export interface MembershipDecision {
  include: boolean;
  reason: MembershipReason;
  basis: MembershipBasis;
  /** center !== null, nothing else. */
  radiusApplied: boolean;
  radiusMilesApplied: number | null;
  /** Unrounded; null if unmeasurable. */
  distanceMilesRaw: number | null;
  /** Math.round(distanceMilesRaw), or null. */
  distanceMiles: number | null;
}

export declare function decideMembership(
  input: MembershipInput,
): Readonly<MembershipDecision>;
export declare function haversineMiles(
  lat1: number, lng1: number, lat2: number, lng2: number,
): number;
export declare function membershipKey(
  city: string, state: string | null,
): string;
