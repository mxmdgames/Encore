import test from "node:test"; import assert from "node:assert/strict";
import { poolVenueSiteSeed, isRejectedPoolSeedHost } from "./venue-pool-seed.js";

// Route A (2026-12-29 fix #3): the venue-info click crawl's site
// seed comes from the venue's whole loaded listing pool, not just
// the clicked event. These tests pin the selection rules and the
// wrong-venue safety the brief requires.

const ev = (venue, venueUrl, extra = {}) => ({ venue, venueUrl, ...extra });

test("pool seed: a sibling listing donates the venue's site when the clicked event has none", () => {
  const clicked = ev("Crescent Ballroom", "");
  const pool = [
    clicked,
    ev("Some Other Room", "https://someother.example.com/"),
    ev("Crescent Ballroom", "https://www.crescentphx.com/"),
    ev("Crescent Ballroom", "https://tickets.example.com/crescent"),
  ];
  assert.equal(
    poolVenueSiteSeed(pool, clicked),
    "https://www.crescentphx.com/");
});

test("pool seed: the clicked event's own venueUrl wins over the pool", () => {
  const clicked = ev("Crescent Ballroom", "https://www.crescentphx.com/");
  const pool = [
    ev("Crescent Ballroom", "https://crescent-other.example.com/"),
    clicked,
  ];
  assert.equal(
    poolVenueSiteSeed(pool, clicked),
    "https://www.crescentphx.com/");
});

test("pool seed: venue identity follows the merge identity (norm of the canonical name)", () => {
  // Case, punctuation and whitespace differences collapse under
  // the merge's norm(canonicalVenueName(...)) identity, so a
  // sibling listed as "Crescent  Ballroom" seeds a click on
  // "crescent ballroom".
  const clicked = ev("crescent ballroom", null);
  const pool = [ev("Crescent  Ballroom", "https://www.crescentphx.com/")];
  assert.equal(
    poolVenueSiteSeed(pool, clicked),
    "https://www.crescentphx.com/");
});

test("pool seed: a wrong-venue URL is never sent for a different venue's view", () => {
  const clicked = ev("Valley Bar", "");
  const pool = [
    ev("Crescent Ballroom", "https://www.crescentphx.com/"),
    ev("Marquee Theatre", "https://www.marqueetheatreaz.com/"),
  ];
  assert.equal(poolVenueSiteSeed(pool, clicked), null);
});

test("pool seed: rejected hosts are skipped, in the clicked event and in the pool", () => {
  const clicked = ev("Crescent Ballroom",
    "https://www.ticketmaster.com/crescent-ballroom-tickets");
  const pool = [
    clicked,
    ev("Crescent Ballroom", "https://www.facebook.com/crescentballroom"),
    ev("Crescent Ballroom", "https://bit.ly/crescent"),
    ev("Crescent Ballroom", "https://www.crescentphx.com/"),
  ];
  assert.equal(
    poolVenueSiteSeed(pool, clicked),
    "https://www.crescentphx.com/");
  // And when every candidate is a rejected host, there is no seed.
  assert.equal(
    poolVenueSiteSeed(
      [ev("Crescent Ballroom", "https://dice.fm/crescent")],
      ev("Crescent Ballroom", "https://www.eventbrite.com/e/123")),
    null);
});

test("pool seed: unusable inputs yield null, never a guess", () => {
  assert.equal(poolVenueSiteSeed([], null), null);
  assert.equal(poolVenueSiteSeed(null, { venue: "Crescent Ballroom" }), null);
  assert.equal(poolVenueSiteSeed([], { venue: "" }), null);
  assert.equal(
    poolVenueSiteSeed(
      [ev("Crescent Ballroom", "not a url"), ev("Crescent Ballroom", 42)],
      ev("Crescent Ballroom", "")),
    null);
});

test("isRejectedPoolSeedHost: ticketing/social/shortener hosts rejected, venue hosts pass", () => {
  for (const h of ["www.ticketmaster.com", "dice.fm", "m.facebook.com",
    "bit.ly", "linktr.ee", "www.songkick.com", "encoreroo.com"]) {
    assert.equal(isRejectedPoolSeedHost(h), true, h);
  }
  for (const h of ["www.crescentphx.com", "crescentphx.com",
    "www.marqueetheatreaz.com", "mim.org"]) {
    assert.equal(isRejectedPoolSeedHost(h), false, h);
  }
});
