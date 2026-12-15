import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseVerifyPage, validateVerifyUrl, verifyEvent, VERIFY_TTL_SEC,
} from "./verify.js";

// Fixtures mirror live pages probed 2026-12-15 (Phoenix).
const ld = (offers, status = "https://schema.org/EventScheduled") =>
  `<script type="application/ld+json">${JSON.stringify({
    "@type": "MusicEvent", name: "X", eventStatus: status, offers,
  })}</script>`;

test("TTL is exactly 30 minutes (owner-set)", () => {
  assert.equal(VERIFY_TTL_SEC, 1800);
});

test("Dice status + price", () => {
  const on = parseVerifyPage("Dice",
    ld({ "@type": "AggregateOffer", lowPrice: "49.75" }) +
    String.raw`\"status\":\"on-sale\"`);
  assert.equal(on.availability, "available");
  assert.equal(on.price, 49.75);
  const out = parseVerifyPage("Dice", String.raw`\"status\":\"sold-out\"`);
  assert.equal(out.availability, "sold_out");
});

test("TicketWeb status.name wins; LD InStock lie ignored", () => {
  const sold = parseVerifyPage("TicketWeb",
    ld({ availability: "http://schema.org/InStock", price: "" }) +
    String.raw`\"status\":{\"dates\":{\"onSaleTime\":\"2026-07-10\"},\"message\":null,\"name\":\"Sold Out\"}`);
  assert.equal(sold.availability, "sold_out");
  const on = parseVerifyPage("TicketWeb",
    ld({ availability: "http://schema.org/InStock", price: "17.54" }) +
    String.raw`\"status\":{\"dates\":{},\"name\":\"On Sale\"} \"isSoldOut\":false`);
  assert.equal(on.availability, "available");
  assert.equal(on.price, 17.54);
  for (const name of ["Protected", "Off Sale"]) {
    const r = parseVerifyPage("TicketWeb",
      String.raw`\"status\":{\"dates\":{},\"name\":\"` + name + String.raw`\"}`);
    assert.equal(r.availability, "unknown", name);
  }
  const allOut = parseVerifyPage("TicketWeb",
    String.raw`\"isSoldOut\":true \"isSoldOut\":true`);
  assert.equal(allOut.availability, "sold_out");
});

test("Songkick/Eventbrite LD availability + price; cancelled flag", () => {
  const sk = parseVerifyPage("Songkick",
    ld([{ availability: "https://schema.org/InStock" }]));
  assert.equal(sk.availability, "available");
  assert.equal(sk.price, null);
  const skOut = parseVerifyPage("Songkick",
    ld([{ availability: "https://schema.org/SoldOut" }]));
  assert.equal(skOut.availability, "sold_out");
  const eb = parseVerifyPage("Eventbrite",
    ld([{ "@type": "AggregateOffer", lowPrice: "10.06", availability: "InStock" }]));
  assert.equal(eb.availability, "available");
  assert.equal(eb.price, 10.06);
  const cx = parseVerifyPage("Songkick",
    ld([{ availability: "https://schema.org/InStock" }],
      "https://schema.org/EventCancelled"));
  assert.equal(cx.cancelled, true);
});

test("JamBase/StubHub never fake availability", () => {
  const jb = parseVerifyPage("JamBase",
    ld([{ category: "primary", price: "", url: "https://venue.example" }]));
  assert.equal(jb.availability, "unknown");
  assert.equal(jb.price, null);
  assert.equal(parseVerifyPage("StubHub", "<html>blocked</html>").availability, "unknown");
  assert.equal(parseVerifyPage("Songkick", "").availability, "unknown");
});

test("URL validation binds source to host", () => {
  assert.ok(validateVerifyUrl("https://dice.fm/event/abc", "Dice"));
  assert.equal(validateVerifyUrl("https://dice.fm/event/abc", "Songkick"), null);
  assert.equal(validateVerifyUrl("https://evil.example/x", "Dice"), null);
  assert.equal(validateVerifyUrl("http://dice.fm/event/abc", "Dice"), null);
  assert.equal(validateVerifyUrl("https://dice.fm/event/abc", "Nope"), null);
});

function fakeEnv() {
  return { KV_REST_API_URL: "https://redis.test", KV_REST_API_TOKEN: "t" };
}
function fakeFetch({ pageHtml, pageStatus = 200, vividHtml = "" }) {
  const map = new Map(), ttls = new Map();
  let pageHits = 0;
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).startsWith("https://redis.test")) {
      const cmd = JSON.parse(opts.body);
      let result = null;
      if (cmd[0] === "GET") result = map.get(cmd[1]) ?? null;
      if (cmd[0] === "SET") {
        map.set(cmd[1], cmd[2]);
        ttls.set(cmd[1], Number(cmd[4]));
        result = "OK";
      }
      return { ok: true, status: 200, json: async () => ({ result }) };
    }
    if (String(url).includes("vividseats.com")) {
      return { ok: true, status: 200, text: async () => vividHtml,
        headers: { get: () => "text/html" } };
    }
    pageHits++;
    return {
      ok: pageStatus === 200, status: pageStatus,
      text: async () => pageHtml,
      headers: { get: (h) => h === "content-type" ? "text/html" : null },
      body: null,
    };
  };
  return { fetchImpl, map, ttls, hits: () => pageHits };
}

test("verifyEvent caches verified result 30m; repeat is a hit", async () => {
  const f = fakeFetch({
    pageHtml: String.raw`\"status\":{\"dates\":{},\"name\":\"Sold Out\"}`,
  });
  const args = {
    url: "https://www.ticketweb.com/event/x-tickets/123",
    source: "TicketWeb", artist: "X", date: "2026-12-20",
    city: "Phoenix", state: "AZ", venue: "Valley Bar",
  };
  const nowMs = Date.parse("2026-12-15T12:00:00Z");
  const a = await verifyEvent(args, { env: fakeEnv(), fetchImpl: f.fetchImpl, nowMs });
  assert.equal(a.status, "sold_out");
  assert.equal(a.cache, "miss");
  assert.deepEqual([...f.ttls.values()], [1800]);
  const b = await verifyEvent(args,
    { env: fakeEnv(), fetchImpl: f.fetchImpl, nowMs: nowMs + 10 * 60_000 });
  assert.equal(b.status, "sold_out");
  assert.equal(b.cache, "hit");
  assert.equal(f.hits(), 1);
  // Past 30m: live re-check.
  const c = await verifyEvent(args,
    { env: fakeEnv(), fetchImpl: f.fetchImpl, nowMs: nowMs + 31 * 60_000 });
  assert.equal(c.cache, "miss");
  assert.equal(f.hits(), 2);
});

test("couldn't-verify is honest and not cached", async () => {
  const f = fakeFetch({ pageHtml: "blocked", pageStatus: 403 });
  const args = {
    url: "https://www.stubhub.com/x/event/123/", source: "StubHub",
    artist: "", date: "2026-12-20", city: "Phoenix", state: "AZ",
  };
  const a = await verifyEvent(args, { env: fakeEnv(), fetchImpl: f.fetchImpl });
  assert.equal(a.status, "unknown");
  assert.equal(a.price, null);
  assert.equal(f.map.size, 0);
});

test("resale price labels Vivid and never upgrades availability", async () => {
  const vividHtml = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { initialProductionListData: { items: [{
      name: "Bryan Andrews", performers: [{ name: "Bryan Andrews" }],
      localDate: "2026-12-15", minPrice: 42,
      venue: { city: "Phoenix", state: "AZ", name: "Valley Bar" },
      webPath: "/bryan-andrews-tickets/production/1",
    }] } } },
  })}</script>`;
  const f = fakeFetch({
    pageHtml: ld([{ category: "primary", price: "" }]), vividHtml,
  });
  const a = await verifyEvent({
    url: "https://www.jambase.com/show/bryan-andrews-valley-bar-20261215",
    source: "JamBase", artist: "Bryan Andrews", date: "2026-12-15",
    city: "Phoenix", state: "AZ", venue: "Valley Bar",
  }, { env: fakeEnv(), fetchImpl: f.fetchImpl });
  assert.equal(a.status, "unknown"); // JamBase cannot verify primary
  assert.equal(a.price, 42);
  assert.equal(a.priceSource, "Vivid Seats");
  assert.equal(a.resaleAvailable, true);
});
