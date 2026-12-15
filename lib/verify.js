// Live sold-out/price verification (2026-12-15: "We should
// check if it's sold out everytime"). City listings are cached up
// to 6h fresh / 24h stale, so cached availability is never truth:
// when a user opens an event detail, the event's own source page
// is re-fetched live (bypassing city cache) and parsed for
// availability + current price. The result is cached per event in
// Redis for exactly 30 minutes (owner-set TTL) so repeated opens
// don't hammer sources; grid cards keep cached data (no per-card
// live checks — cost), detail is truth, and the verified patch
// reflects back into list state for the session.
//
// Per-source capability (probed live 2026-12-15, Phoenix):
//   Dice       status on-sale/sold-out in page state + price. Full.
//   TicketWeb  status.name On Sale/Sold Out/Off Sale + per-ticket
//              isSoldOut + LD price. "Protected" is ambiguous
//              (password/waitlist) -> unknown, never sold-out.
//              NOTE: TicketWeb LD availability lies (InStock on a
//              sold-out page) — never read it for this source.
//   Eventbrite LD AggregateOffer availability + lowPrice. Full.
//   Songkick   LD offer availability (InStock/SoldOut), no price.
//   JamBase    offers carry no availability and empty price ->
//              cannot verify; unknown, never faked.
//   StubHub    event pages 403 bot-wall -> cannot verify.
//   Ticketmaster page fetch attempted; LD availability if served.
// Vivid Seats resale price is checked alongside when the source
// page gives no price: a resale price proves resale availability
// only, never primary availability, and is labeled resale.
// Unknown stays unknown: "couldn't verify" is a first-class state.
import { EVENT_HOSTS, ldJsonEvents, parseHttpsUrl, str } from "./zz-source-adapters.js";
import { cacheHash, cacheStore } from "./city-cache.js";
import { vividPrice } from "./vivid.js";

export const VERIFY_TTL_SEC = 30 * 60; // owner-set: exactly 30 minutes
const MAX_BYTES = 2_500_000;
const TIMEOUT_MS = 6000;
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const VERIFY_SOURCES = {
  Songkick: "songkick", Ticketmaster: "ticketmaster",
  Eventbrite: "eventbrite", StubHub: "stubhub",
  JamBase: "jambase", Dice: "dice", TicketWeb: "ticketweb",
};

const numPrice = (v) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 && n < 100000 ? Math.round(n * 100) / 100 : null;
};

// LD offers across all Event nodes: availability strings + prices.
function ldOffers(html) {
  const avail = [], prices = [];
  let cancelled = false, postponed = false;
  for (const e of ldJsonEvents(html)) {
    const status = str(e.eventStatus) ?? "";
    if (/cancelled/i.test(status)) cancelled = true;
    if (/postponed|rescheduled/i.test(status)) postponed = true;
    const offers = Array.isArray(e.offers) ? e.offers : e.offers ? [e.offers] : [];
    for (const o of offers) {
      if (!o || typeof o !== "object") continue;
      const a = str(o.availability);
      if (a) avail.push(a);
      const p = numPrice(o.lowPrice) ?? numPrice(o.price);
      if (p !== null) prices.push(p);
    }
  }
  return { avail, price: prices.length ? Math.min(...prices) : null, cancelled, postponed };
}

const availFromLd = (avail) => {
  if (avail.some((a) => /soldout/i.test(a))) return "sold_out";
  if (avail.some((a) => /instock|limitedavailability|preorder/i.test(a))) return "available";
  return "unknown";
};

/** Pure per-source page parse. -> {availability, price, cancelled,
 *  postponed, basis} where availability is
 *  "available"|"sold_out"|"unknown". */
export function parseVerifyPage(source, html) {
  const base = { availability: "unknown", price: null, cancelled: false, postponed: false, basis: "none" };
  if (typeof html !== "string" || !html) return base;
  const ld = ldOffers(html);
  base.cancelled = ld.cancelled;
  base.postponed = ld.postponed;

  if (source === "Dice") {
    const m = html.match(/\\?"status\\?":\\?"(on-sale|sold-out|off-sale)\\?"/);
    const meta = html.match(/product:availability" content="([^"]+)"/)?.[1] ?? "";
    const availability = m
      ? m[1] === "on-sale" ? "available" : m[1] === "sold-out" ? "sold_out" : "unknown"
      : /out of stock/i.test(meta) ? "sold_out"
      : /in stock/i.test(meta) ? "available" : "unknown";
    return { ...base, availability, price: ld.price, basis: m ? "dice-status" : "dice-meta" };
  }
  if (source === "TicketWeb") {
    const name = html.match(/\\?"status\\?":\{\\?"dates\\?"[\s\S]{0,300}?\\?"name\\?":\\?"([^"\\]+)\\?"/)?.[1] ?? null;
    const flags = [...html.matchAll(/isSoldOut\\?":(true|false)/g)].map((x) => x[1] === "true");
    let availability = "unknown";
    if (name === "Sold Out" || (flags.length > 0 && flags.every(Boolean))) availability = "sold_out";
    else if (name === "On Sale" || flags.some((f) => !f)) availability = "available";
    // "Off Sale" (not yet / ended) and "Protected" (password or
    // waitlist) prove neither — unknown, never sold-out.
    return { ...base, availability, price: ld.price, basis: name ? `ticketweb-${name.toLowerCase().replace(/\s+/g, "-")}` : "ticketweb-flags" };
  }
  if (source === "JamBase" || source === "StubHub") {
    // No availability signal exists on these pages (JamBase offers
    // carry none; StubHub bot-walls). Price only if LD ever gives
    // a numeric one; availability stays unknown.
    return { ...base, price: ld.price, basis: "no-signal" };
  }
  // Songkick / Eventbrite / Ticketmaster: schema.org availability.
  return { ...base, availability: availFromLd(ld.avail), price: ld.price, basis: "ld-availability" };
}

export function validateVerifyUrl(rawUrl, source) {
  const key = VERIFY_SOURCES[source];
  if (!key) return null;
  const href = parseHttpsUrl(rawUrl, EVENT_HOSTS[key]);
  if (!href) return null;
  // Strip query/fragment before keying AND fetching: tracking
  // params must not mint distinct cache entries for one event
  // (cache-poisoning / minting surface), and no event page needs
  // its query string to render availability.
  const url = new URL(href);
  url.search = "";
  url.hash = "";
  return { url, key };
}

// Manual-redirect fetch, in-family only (www<->apex), like lineup.
async function fetchVerifyPage(start, key, fetchImpl) {
  const hosts = EVENT_HOSTS[key];
  let current = start;
  for (let hops = 0; hops <= 3; hops++) {
    const res = await fetchImpl(current.href, {
      headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9", accept: "text/html,application/xhtml+xml" },
      redirect: "manual",
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout
        ? AbortSignal.timeout(TIMEOUT_MS) : undefined,
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers?.get?.("location");
      try { res.body?.cancel?.()?.catch?.(() => {}); } catch { /* best effort */ }
      if (!location || hops === 3) throw new Error("redirect_blocked");
      const next = parseHttpsUrl(new URL(location, current).href, hosts);
      if (!next) throw new Error("redirect_blocked");
      current = new URL(next);
      continue;
    }
    if (res.status !== 200) {
      try { res.body?.cancel?.()?.catch?.(() => {}); } catch { /* best effort */ }
      const e = new Error("http"); e.code = res.status; throw e;
    }
    let text = "";
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BYTES) { await reader.cancel().catch(() => {}); break; }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } else {
      text = (await res.text()).slice(0, MAX_BYTES);
    }
    return text;
  }
  throw new Error("redirect_blocked");
}

async function redis(store, command, fetchImpl) {
  const res = await fetchImpl(store.url, {
    method: "POST",
    headers: {
            "Authorization": `Bearer ${store.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!res.ok) throw new Error(`store ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error("store error");
  return data.result;
}

// Cache key binds EVERY input that can change the cached body:
// the Vivid resale fallback is resolved from artist/date/city/
// state/venue, so a result verified for one artist must never
// serve for another sharing the event URL (audit MEDIUM 3).
export const verifyKeyText = ({ source, url, artist = "", date = null, city = null, state = null, venue = "" }) =>
  ["verify:v2", source, url,
    String(artist).trim().toLowerCase(), date ?? "",
    String(city ?? "").trim().toLowerCase(), state ?? "",
    String(venue).trim().toLowerCase()].join("|");

/**
 * Live-verify one event. Never throws for upstream outcomes.
 * -> {status:"available"|"sold_out"|"unknown", price, priceSource,
 *     resaleAvailable, cancelled, postponed, source, basis,
 *     checkedAt, cache:"hit"|"miss"|"off"}
 * Verified results (status known, or a live price found) cache
 * 30m in Redis; couldn't-verify is not cached, so a retry can
 * actually re-check instead of cementing an outage.
 */
export async function verifyEvent(
  { url, source, artist = "", date = null, city = null, state = null, venue = "" } = {},
  { env, fetchImpl = fetch, nowMs } = {},
) {
  const now = nowMs ?? Date.now();
  const checked = validateVerifyUrl(url, source);
  const unknown = (basis) => ({
    status: "unknown", price: null, priceSource: null,
    resaleAvailable: false, cancelled: false, postponed: false,
    source: source ?? null, basis,
    checkedAt: new Date(now).toISOString(), cache: "miss",
  });
  if (!checked) return unknown("unsupported");

  const store = cacheStore(env);
  const keyText = verifyKeyText({
    source, url: checked.url.href, artist, date, city, state, venue,
  });
  let hash = null;
  if (store) {
    try {
      hash = await cacheHash(keyText);
      const raw = await redis(store, ["GET", `encore:verify:v2:${hash}`], fetchImpl);
      if (raw) {
        const entry = JSON.parse(raw);
        if (entry && typeof entry.storedAt === "number" && entry.body &&
            now - entry.storedAt < VERIFY_TTL_SEC * 1000)
          return { ...entry.body, cache: "hit" };
      }
    } catch { /* cache fault: live check stands */ }
  }

  let page = null, fetchBasis = "fetch-failed";
  try {
    const html = await fetchVerifyPage(checked.url, checked.key, fetchImpl);
    page = parseVerifyPage(source, html);
  } catch (err) {
    fetchBasis = err?.name === "TimeoutError" || err?.name === "AbortError"
      ? "timeout"
      : typeof err?.code === "number" ? `http_${err.code}` : "fetch-failed";
  }

  // Vivid resale price alongside, only when the source page gave
  // no price of its own. Resale presence never upgrades primary
  // availability; it is reported as its own labeled fact.
  let vivid = null;
  if ((!page || page.price === null) && artist) {
    try {
      const v = await vividPrice({ artist, date, city, state, venue }, { fetchImpl });
      if (v.price !== null) vivid = v;
    } catch { /* resale unknown */ }
  }

  const body = {
    status: page?.availability ?? "unknown",
    price: page?.price ?? vivid?.price ?? null,
    priceSource: page?.price != null ? source : vivid ? "Vivid Seats" : null,
    priceUrl: page?.price != null ? checked.url.href : vivid?.url ?? null,
    resaleAvailable: Boolean(vivid),
    cancelled: Boolean(page?.cancelled),
    postponed: Boolean(page?.postponed),
    source,
    basis: page ? page.basis : fetchBasis,
    checkedAt: new Date(now).toISOString(),
    cache: store ? "miss" : "off",
  };

  const verified = body.status !== "unknown" || body.price !== null ||
    body.cancelled || body.postponed;
  if (store && verified) {
    try {
      hash ??= await cacheHash(keyText);
      await redis(store, ["SET", `encore:verify:v2:${hash}`,
        JSON.stringify({ storedAt: now, body }),
        "EX", String(VERIFY_TTL_SEC)], fetchImpl);
    } catch { /* silent: result stands uncached */ }
  }
  return body;
}
