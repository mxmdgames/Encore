// Listing-pool venue site seed (2026-12-29 fix #3, Route A).
//
// The venue-info click crawl resolves a non-registry venue's
// official site from, among other routes, the `site` seed the
// client passes with the read. Before this module the client
// passed only the CLICKED event's own venueUrl — and venueUrl
// is populated opportunistically by the listing lanes (and can
// be lost in merging), so a venue whose clicked listing carried
// no seed ended at "no-site" even when three other listings for
// the same room carried its site. The backfill dry run that
// resolved Crescent Ballroom -> crescentphx.com did it from the
// venue's WHOLE listing pool; this module gives the click path
// the same pool.
//
// Identity: the merge's own venue identity — two events are the
// same venue when norm(canonicalVenueName(venue)) matches, the
// exact key src/encore-merge.js uses for its show key and its
// venueUrl donor choice. (The merge's fuzzy token-overlap net
// is deliberately NOT used here: it exists to dedupe shows, and
// a seed donated across a merely-similar name could send one
// venue's view crawling another business's site. The server
// re-validates any seed and re-checks identity on the fetched
// page, but the client filter is the first gate.)
//
// Preference: the clicked event's own venueUrl first (it is the
// listing the visitor actually opened), then the pool in loaded
// order. Hosts that are never a venue's own site — ticketing,
// aggregators, social, shorteners, affiliate redirectors — are
// skipped, mirroring the server's REJECT_SEED_DOMAINS in
// lib/venue-discovery.js (a light client copy; the server's
// captureVenueUrl + isRejectedSeedHost re-check is authoritative,
// so drift here can only cost a seed, never admit a bad one).
// Pure functions, no fetch/DOM: unit-testable under plain node.

import { norm } from "./encore-merge.js";
import { canonicalVenueName } from "../lib/venue-calendars.js";

const REJECTED_SEED_DOMAINS = new Set([
  // Ticketing (mirrors TICKET_DOMAINS in lib/venue-verify.js).
  "ticketmaster.com", "livenation.com", "axs.com", "etix.com",
  "eventbrite.com", "dice.fm", "seetickets.us", "ticketweb.com",
  "stubhub.com", "vividseats.com", "seatgeek.com", "tixr.com",
  "showclix.com", "prekindle.com", "holdmyticket.com",
  "freshtix.com", "squadup.com", "universe.com", "ticketleap.com",
  "brownpapertickets.com", "eventim.com",
  // Aggregators / listing lanes.
  "songkick.com", "jambase.com", "bandsintown.com",
  // Social.
  "facebook.com", "instagram.com", "twitter.com", "x.com",
  "tiktok.com", "youtube.com", "youtu.be", "tumblr.com",
  "linktr.ee",
  // Directories / search.
  "google.com", "yelp.com", "tripadvisor.com", "wikipedia.org",
  // Shorteners.
  "bit.ly", "tinyurl.com", "t.co", "goo.gl", "rb.gy",
  "shorturl.at", "is.gd", "buff.ly",
  // Affiliate redirectors.
  "prf.hn", "pxf.io", "link.dice.fm", "evyy.net",
  "skimresources.com", "linksynergy.com", "anrdoezrs.net",
  "dpbolvw.net", "jdoqocy.com", "kqzyfj.com", "tkqlhce.com",
  "awin1.com", "shareasale.com",
  // Ourselves.
  "encoreroo.com",
]);

/** Registrable-ish domain of a URL or host (mirrors domainOf in
 * lib/venue-verify.js): strip www, keep last 2 labels (3 for the
 * co.uk class). Null for anything unparseable. */
function domainOf(value) {
  let host = "";
  try { host = new URL(String(value)).hostname.toLowerCase(); }
  catch { return null; }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  if (!host || !host.includes(".")) return null;
  const parts = host.split(".");
  const twoLevel = /^(co|com|org|net|ac|gov)\.[a-z]{2}$/
    .test(parts.slice(-2).join("."));
  return parts.slice(twoLevel ? -3 : -2).join(".");
}

/** True when a host is one that is never a venue's own site. */
export const isRejectedPoolSeedHost = (host) => {
  const domain = domainOf(`https://${String(host ?? "")}`);
  return !domain || REJECTED_SEED_DOMAINS.has(domain);
};

const cleanPoolSeed = (raw) => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  let url;
  try { url = new URL(trimmed); } catch { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (isRejectedPoolSeedHost(url.hostname)) return null;
  return trimmed;
};

/**
 * The best official-site seed for the venue of `targetEvent`,
 * drawn from the app's loaded events: the target event's own
 * venueUrl first, then every other loaded event at the same
 * venue (merge identity) in pool order. Returns the first
 * candidate that survives the rejected-host filter, or null —
 * never a URL carried by a different venue's listing.
 */
export function poolVenueSiteSeed(events, targetEvent) {
  const target = norm(canonicalVenueName(targetEvent?.venue));
  if (!target) return null;
  const candidates = [];
  if (targetEvent?.venueUrl) candidates.push(targetEvent.venueUrl);
  if (Array.isArray(events)) {
    for (const e of events) {
      if (!e || !e.venueUrl || e === targetEvent) continue;
      if (norm(canonicalVenueName(e.venue)) !== target) continue;
      candidates.push(e.venueUrl);
    }
  }
  for (const raw of candidates) {
    const clean = cleanPoolSeed(raw);
    if (clean) return clean;
  }
  return null;
}
