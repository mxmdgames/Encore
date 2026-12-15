// Types for encore-marketplace.js (Facebook Marketplace outbound
// ticket-search deep link). Pure: no DOM, no fetch, no storage.
// Coordinates/origin are deliberately not part of the input type:
// they can never enter the Marketplace URL.
export interface MarketplaceEventInput {
  name?: unknown;
  artist?: unknown;
  city?: unknown;
}

export interface MarketplaceTicketSearch {
  href: string;
  label: string;
  ariaLabel: string;
  warning: string;
  query: string;
}

export const MARKETPLACE_WARNING: string;
export function marketplaceTicketSearch(
  event: MarketplaceEventInput | null | undefined,
): MarketplaceTicketSearch | null;
