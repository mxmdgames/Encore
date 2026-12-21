// Affiliate ticket-link swap — render-time only, env-gated, no IDs in repo.
// Config maps seller name -> tracked-link template containing "{url}"
// (replaced with the URL-encoded canonical ticket URL). Absent/empty
// template = plain link, no disclosure, no sponsored rel. Canonical
// event.url/priceUrl are never mutated (validators/cache/saved rely on them).
export const AFFILIATE_SELLERS = ["StubHub","Vivid Seats","Ticketmaster","SeatGeek","Eventbrite","Dice","Songkick","TicketWeb","JamBase"];
export function affiliateHref(url, seller, config = {}) {
  if (typeof url !== "string" || !url.startsWith("https://")) return { href: url, paid: false };
  const tpl = seller ? config[seller] : null;
  if (typeof tpl !== "string" || !tpl.startsWith("https://") || !tpl.includes("{url}"))
    return { href: url, paid: false };
  return { href: tpl.replace("{url}", encodeURIComponent(url)), paid: true };
}
export const anyAffiliate = (config = {}) =>
  AFFILIATE_SELLERS.some((s) => typeof config[s] === "string" && config[s].includes("{url}"));
export const PAID_LINK_DISCLOSURE =
  "Paid ticket links: Encore may earn a commission if you buy tickets through links on this page, at no extra cost to you. Prices and availability are set by the seller and can change.";

// Server config for email digests: same templates, non-VITE names.
export function affiliateConfigFromEnv(env = {}) {
  return {
    "StubHub": env.ENCORE_AFF_STUBHUB,
    "Vivid Seats": env.ENCORE_AFF_VIVID_SEATS,
    "Ticketmaster": env.ENCORE_AFF_TICKETMASTER,
    "SeatGeek": env.ENCORE_AFF_SEATGEEK,
    "Eventbrite": env.ENCORE_AFF_EVENTBRITE,
    "Dice": env.ENCORE_AFF_DICE,
    "Songkick": env.ENCORE_AFF_SONGKICK,
    "TicketWeb": env.ENCORE_AFF_TICKETWEB,
    "JamBase": env.ENCORE_AFF_JAMBASE,
  };
}
