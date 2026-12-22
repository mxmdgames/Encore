// /out/{seller}/{surface}?u=… first-party ticket-click counter.
// Aggregate daily counts only (Redis hash encore:stats:YYYY-MM-DD),
// no identifiers/IP/UA stored. Allowlist-validated redirect; affiliate
// template applied server-side from env. Fail-open counting.
import { affiliateHref, affiliateConfigFromEnv } from "./affiliate.js";
import { storeFromEnv, redisCmd } from "./shared-store.js";
import { phoenixDay } from "./usage-meter.js";
import { validSourceBucket } from "./source-bucket.js";

export const OUT_SELLERS = {
  stubhub: "StubHub", "vivid-seats": "Vivid Seats", ticketmaster: "Ticketmaster",
  seatgeek: "SeatGeek", eventbrite: "Eventbrite", dice: "Dice",
  songkick: "Songkick", ticketweb: "TicketWeb", jambase: "JamBase", other: null,
};
export const OUT_SURFACES = ["detail", "price_pill", "schedule", "email"];
const HOSTS = { songkick:["www.songkick.com","songkick.com"], ticketmaster:["www.ticketmaster.com","ticketmaster.com"],
  eventbrite:["www.eventbrite.com","eventbrite.com"], stubhub:["www.stubhub.com","stubhub.com"],
  jambase:["www.jambase.com","jambase.com"], dice:["dice.fm"], ticketweb:["www.ticketweb.com","ticketweb.com"],
  "vivid-seats":["www.vividseats.com","vividseats.com"], seatgeek:[] };
HOSTS.other = Object.values(HOSTS).flat();
function parseHttpsUrl(raw, hosts) {
  if (typeof raw!=="string"||!raw||raw.length>2048||/[\s\\"'<>`]/.test(raw)) return null;
  let u; try{u=new URL(raw)}catch{return null}
  if(u.protocol!=="https:"||u.username||u.password||u.port||!hosts.includes(u.hostname)) return null;
  u.hash=""; u.search=""; return u.href;
}
const BOT_RE = /bot|crawl|spider|slurp|preview|headless/i;
/** Shared bot-UA gate for aggregate counters (clicks + counts). */
export const isBotUserAgent = (ua) => BOT_RE.test(String(ua ?? ""));

export async function handleOut({ request, env = {} }) {
  const url = new URL(request.url);
  const seller = url.searchParams.get("out_seller") || "";
  const surface = url.searchParams.get("out_surface") || "";
  const target = url.searchParams.get("u") || "";
  const bad = () => new Response(JSON.stringify({ error: "bad_out_link" }),
    { status: 400, headers: { "content-type": "application/json" } });
  if (!Object.hasOwn(OUT_SELLERS, seller) || !OUT_SURFACES.includes(surface)) return bad();
  const clean = parseHttpsUrl(target, HOSTS[seller] ?? []);
  if (!clean) return bad();
  const dnt = request.headers.get("dnt") === "1" ||
    request.headers.get("sec-gpc") === "1";
  if (!dnt) {
    const bot = isBotUserAgent(request.headers.get("user-agent"));
    const field = `clicks_${seller.replace("-", "_")}_${surface}${bot ? "_bot" : ""}`;
    // Weekly Intent source attribution: bucket enum only (client
    // session value, re-validated here). Email-surface clicks are
    // email-attributed by construction. Bot clicks never enter
    // source buckets, matching the non-bot WIA definition.
    const bucket = bot ? null
      : validSourceBucket(url.searchParams.get("s")) ??
        (surface === "email" ? "email" : null);
    try {
      const store = storeFromEnv(env);
      if (store) {
        const key = `encore:stats:${phoenixDay()}`;
        await redisCmd(store, ["HINCRBY", key, field, "1"]);
        if (bucket)
          await redisCmd(store, ["HINCRBY", key, `clicks_src_${bucket}`, "1"]);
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
