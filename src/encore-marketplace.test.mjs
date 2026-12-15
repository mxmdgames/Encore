// Facebook Marketplace outbound ticket-search tests.
// Run: node --test src/encore-marketplace.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MARKETPLACE_WARNING,
  marketplaceTicketSearch,
} from "./encore-marketplace.js";

test("builds the verified generic search pattern from name + venue city", () => {
  const link = marketplaceTicketSearch({
    name: "Decadence",
    artist: "Decadence",
    city: "Avondale",
  });
  assert.ok(link);
  // Suburb-truthful: Avondale stays Avondale, never the metro.
  assert.equal(link.query, "Decadence tickets Avondale");
  assert.equal(
    link.href,
    "https://www.facebook.com/marketplace/search/?query=Decadence%20tickets%20Avondale",
  );
  assert.equal(link.label, "Resale search on Facebook Marketplace ↗");
  assert.match(link.ariaLabel, /peer-to-peer resale, opens in a new tab/);
  assert.equal(link.warning, MARKETPLACE_WARNING);
});

test("event name wins over artist; artist is the fallback", () => {
  assert.equal(
    marketplaceTicketSearch({ name: "Big Fest", artist: "Headliner", city: "Tempe" }).query,
    "Big Fest tickets Tempe",
  );
  assert.equal(
    marketplaceTicketSearch({ name: "", artist: "Headliner", city: "Tempe" }).query,
    "Headliner tickets Tempe",
  );
  assert.equal(
    marketplaceTicketSearch({ artist: "Headliner", city: "Tempe" }).query,
    "Headliner tickets Tempe",
  );
});

test("diacritics and special chars are kept and safely encoded", () => {
  const cases = [
    ["Björk", "Bj%C3%B6rk%20tickets%20Phoenix"],
    ["Sigur Rós", "Sigur%20R%C3%B3s%20tickets%20Phoenix"],
    ["AC/DC", "AC%2FDC%20tickets%20Phoenix"],
    ["Earth, Wind & Fire", "Earth%2C%20Wind%20%26%20Fire%20tickets%20Phoenix"],
    ["$uicideboy$", "%24uicideboy%24%20tickets%20Phoenix"],
    ['"Weird Al" Yankovic', "%22Weird%20Al%22%20Yankovic%20tickets%20Phoenix"],
    ["100% ?? #tag", "100%25%20%3F%3F%20%23tag%20tickets%20Phoenix"],
  ];
  for (const [name, encoded] of cases) {
    const link = marketplaceTicketSearch({ name, city: "Phoenix" });
    assert.ok(link, name);
    assert.equal(
      link.href,
      `https://www.facebook.com/marketplace/search/?query=${encoded}`,
      name,
    );
    // Exactly one query param: no smuggled params from the name.
    const url = new URL(link.href);
    assert.deepEqual([...url.searchParams.keys()], ["query"]);
    assert.equal(url.searchParams.get("query"), `${name} tickets Phoenix`);
  }
});

test("no coordinates, origin, tracking, or location params ever", () => {
  const link = marketplaceTicketSearch({
    name: "Some Band",
    city: "Glendale",
    // Hostile/irrelevant extras must be ignored by construction.
    lat: 33.44, lng: -112.07, origin: "home", radius: 10, state: "AZ",
  });
  assert.ok(link);
  const url = new URL(link.href);
  assert.equal(url.origin, "https://www.facebook.com");
  assert.equal(url.pathname, "/marketplace/search/");
  assert.deepEqual([...url.searchParams.keys()], ["query"]);
  for (const bad of ["33.44", "-112.07", "radius", "utm_", "exact="]) {
    assert.ok(!link.href.includes(bad), bad);
  }
});

test("missing/placeholder city or name renders no link (no fallback)", () => {
  for (const city of [null, undefined, "", "  ", "TBA", "Unknown", "Secret Location", 42]) {
    assert.equal(
      marketplaceTicketSearch({ name: "Some Band", city }),
      null,
      `city=${String(city)}`,
    );
  }
  for (const name of [null, undefined, "", "  ", "!!!", 42]) {
    assert.equal(
      marketplaceTicketSearch({ name, artist: name, city: "Phoenix" }),
      null,
      `name=${String(name)}`,
    );
  }
  assert.equal(marketplaceTicketSearch(null), null);
  assert.equal(marketplaceTicketSearch(undefined), null);
  assert.equal(marketplaceTicketSearch("Phoenix"), null);
  // Placeholder event name is not a search; a real artist rescues it.
  assert.equal(marketplaceTicketSearch({ name: "TBA", city: "Phoenix" }), null);
  assert.equal(
    marketplaceTicketSearch({ name: "To Be Announced", artist: "TBD", city: "Phoenix" }),
    null,
  );
  assert.equal(
    marketplaceTicketSearch({ name: "TBA", artist: "Real Band", city: "Phoenix" }).query,
    "Real Band tickets Phoenix",
  );
  // Coordinate-shaped city never reaches the outbound query.
  for (const city of ["33.4484, -112.0740", "33.4484,-112.0740"]) {
    assert.equal(
      marketplaceTicketSearch({ name: "Some Band", city }),
      null,
      `city=${city}`,
    );
  }
  assert.equal(
    marketplaceTicketSearch({ name: "Some Band", city: "Phoenix, AZ" }).query,
    "Some Band tickets Phoenix, AZ",
  );
});

test("whitespace/control chars collapse; absurd lengths rejected", () => {
  const link = marketplaceTicketSearch({
    name: "  Some\n\tBand  ",
    city: " San  Diego ",
  });
  assert.equal(link.query, "Some Band tickets San Diego");
  assert.equal(
    marketplaceTicketSearch({ name: "x".repeat(121), city: "Phoenix" }),
    null,
  );
  assert.equal(
    marketplaceTicketSearch({ name: "Band", city: "x".repeat(61) }),
    null,
  );
});

test("copy is honest: search + peer-to-peer + anti-scam, no inventory claim", () => {
  const link = marketplaceTicketSearch({ name: "Some Band", city: "Phoenix" });
  assert.match(link.label, /Resale search/);
  assert.match(link.warning, /Peer-to-peer resale/);
  assert.match(link.warning, /hasn't checked Marketplace/);
  assert.match(link.warning, /restricted to approved sellers/);
  assert.match(link.warning, /aren't covered by Facebook buyer protection/);
  assert.match(link.warning, /screenshot, PDF, or QR photo isn't proof/);
  assert.match(link.warning, /don't pay until it's in your official ticket account/);
  assert.match(link.warning, /Zelle, Venmo, Cash App, or crypto/);
  assert.match(link.warning, /walk away from pressure to pay fast/);
  assert.ok(!/these listings/.test(link.warning));
  assert.match(link.warning, /Facebook sets the search location/);
  assert.match(link.warning, /Never pay by wire, gift card,/);
  // City is a keyword, not a location claim: no "tickets in {city}".
  assert.equal(
    link.ariaLabel,
    "Search Facebook Marketplace for Some Band tickets, Phoenix — " +
      "peer-to-peer resale, opens in a new tab, Facebook login may be required",
  );
  for (const claim of [/near Phoenix/i, /tickets in Phoenix/i, /\$\d/, /available/i, /in stock/i, /\d+ listings/i]) {
    assert.ok(!claim.test(link.label), String(claim));
    assert.ok(!claim.test(link.warning), String(claim));
    assert.ok(!claim.test(link.ariaLabel), String(claim));
  }
});
