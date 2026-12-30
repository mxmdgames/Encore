// Types for venue-pool-seed.js (plain JS, unit-tested as-is).
export function isRejectedPoolSeedHost(host: unknown): boolean;
export function poolVenueSiteSeed(
  events: Array<{ venue?: unknown; venueUrl?: unknown }> | null | undefined,
  targetEvent: { venue?: unknown; venueUrl?: unknown } | null | undefined,
): string | null;
