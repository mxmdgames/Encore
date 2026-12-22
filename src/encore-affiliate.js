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

// Browser config: VITE_ vars are public by design (affiliate IDs appear
// in hrefs anyway). Set in Vercel dashboard when a program approves Encore,
// e.g. VITE_ENCORE_AFF_STUBHUB=https://<network>/...?url={url}
const env = (typeof import.meta !== "undefined" && import.meta.env) || {};
export const AFFILIATE_CONFIG = {
  "StubHub": env.VITE_ENCORE_AFF_STUBHUB,
  "Vivid Seats": env.VITE_ENCORE_AFF_VIVID_SEATS,
  "Ticketmaster": env.VITE_ENCORE_AFF_TICKETMASTER,
  "SeatGeek": env.VITE_ENCORE_AFF_SEATGEEK,
  "Eventbrite": env.VITE_ENCORE_AFF_EVENTBRITE,
  "Dice": env.VITE_ENCORE_AFF_DICE,
  "Songkick": env.VITE_ENCORE_AFF_SONGKICK,
  "TicketWeb": env.VITE_ENCORE_AFF_TICKETWEB,
  "JamBase": env.VITE_ENCORE_AFF_JAMBASE,
};

const SLUGS={"StubHub":"stubhub","Vivid Seats":"vivid-seats","Ticketmaster":"ticketmaster","SeatGeek":"seatgeek","Eventbrite":"eventbrite","Dice":"dice","Songkick":"songkick","TicketWeb":"ticketweb","JamBase":"jambase"};
// Source bucket enum (encore-count.js session value) rides the
// click counter for Weekly Intent attribution; enum only, the
// server re-validates it. Absent/invalid -> no param.
const SRC_BUCKETS=new Set(["organic","youtube","instagram","tiktok","facebook","share","email","direct","venue"]);
export const outHref=(url,seller,surface)=>{
  let s="";try{const v=sessionStorage.getItem("encore-source-bucket");if(SRC_BUCKETS.has(v))s=`&s=${v}`;}catch{}
  return `/out/${SLUGS[seller]??"other"}/${surface}?u=${encodeURIComponent(url)}${s}`;
};
