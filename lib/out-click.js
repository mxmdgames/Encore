// /out/{seller}/{surface}?u=… first-party ticket-click counter.
// Aggregate daily counts only (Redis hash encore:stats:YYYY-MM-DD),
// no identifiers/IP/UA stored. Allowlist-validated redirect; affiliate
// template applied server-side from env. Fail-open counting.
import { EVENT_HOSTS, OFFER_HOSTS, parseHttpsUrl } from "./zz-source-adapters.js";
import { affiliateHref, affiliateConfigFromEnv } from "./affiliate.js";
import { storeFromEnv, redisCmd } from "./shared-store.js";

export const OUT_SELLERS = {
  stubhub: "StubHub", "vivid-seats": "Vivid Seats", ticketmaster: "Ticketmaster",
  seatgeek: "SeatGeek", eventbrite: "Eventbrite", dice: "Dice",
  songkick: "Songkick", ticketweb: "TicketWeb", jambase: "JamBase", other: null,
};
export const OUT_SURFACES = ["detail", "price_pill", "schedule", "email"];
const HOSTS = { ...EVENT_HOSTS, "vivid-seats": ["www.vividseats.com", "vividseats.com"],
  seatgeek: [], other: OFFER_HOSTS };
const BOT_RE = /bot|crawl|spider|slurp|preview|headless/i;

export async function handleOut({ request, env = {} }) {
  const url = new URL(request.url);
  const seller = url.searchParams.get("out_seller") || "";
  const surface = url.searchParams.get("out_surface") || "";
  const target = url.searchParams.get("u") || "";
  const bad = () => new Response(JSON.stringify({ error: "bad_out_link" }),
    { status: 400, headers: { "content-type": "application/json" } });
  if (!Object.hasOwn(OUT_SELLERS, seller) || !OUT_SURFACES.includes(surface)) return bad();
  const clean = parseHttpsUrl(target, HOSTS[seller] ?? [], { stripQuery: true });
  if (!clean) return bad();
  const dnt = request.headers.get("dnt") === "1" ||
    request.headers.get("sec-gpc") === "1";
  if (!dnt) {
    const bot = BOT_RE.test(request.headers.get("user-agent") || "");
    const field = `clicks_${seller.replace("-", "_")}_${surface}${bot ? "_bot" : ""}`;
    try {
      const store = storeFromEnv(env);
      if (store) {
        const key = `encore:stats:${new Date().toISOString().slice(0, 10)}`;
        await redisCmd(store, ["HINCRBY", key, field, "1"]);
        await redisCmd(store, ["EXPIRE", key, String(400 * 24 * 3600)]);
      }
    } catch { /* fail-open */ }
  }
  const { href } = affiliateHref(clean, OUT_SELLERS[seller], affiliateConfigFromEnv(env));
  return new Response(null, { status: 302,
    headers: { location: href, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
export const outHref = (url, sellerSlug, surface) =>
  `/out/${sellerSlug}/${surface}?u=${encodeURIComponent(url)}`;
