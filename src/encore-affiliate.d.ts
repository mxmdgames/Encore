export const AFFILIATE_SELLERS: string[];
export function affiliateHref(url: string, seller: string | null | undefined, config?: Record<string, string | undefined>): { href: string; paid: boolean };
export const anyAffiliate: (config?: Record<string, string | undefined>) => boolean;
export const PAID_LINK_DISCLOSURE: string;
export const AFFILIATE_CONFIG: Record<string, string | undefined>;
export function outHref(url: string, seller: string | null | undefined, surface: string): string;
