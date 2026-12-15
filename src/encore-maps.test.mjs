// Maps search-tier tests (zz-maps-fix-1805.md §8, slice 1 fixtures).
// Run: node --test src/encore-maps.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { isPlaceholderVenue, mapsLinks } from "./encore-maps.js";

const FORBIDDEN = [
  "/maps/dir/",
  "destination=",
  "daddr=",
  "origin=",
  "saddr=",
  "travelmode=",
  "dir_action=",
  "ll=",
  "utm_",
  "Directions",
];

function assertCleanPair(links) {
  assert.ok(links, "expected links");
  assert.equal(links.tier, "search");
  for (const link of [links.google, links.apple]) {
    for (const bad of FORBIDDEN) {
      assert.ok(!link.href.includes(bad), `${bad} in ${link.href}`);
      assert.ok(!link.label.includes(bad), `${bad} in label`);
      assert.ok(!link.ariaLabel.includes(bad), `${bad} in ariaLabel`);
    }
    assert.ok(link.href.startsWith("https://"));
  }
  // Both providers always, Google first by construction.
  assert.ok(links.google.href.includes("google.com"));
  assert.ok(links.apple.href.includes("maps.apple.com"));
}

test("F2 search-tier hrefs and labels", () => {
  const links = mapsLinks({ venue: "Example Hall", city: "Avondale", state: "AZ" });
  assertCleanPair(links);
  assert.equal(
    links.google.href,
    "https://www.google.com/maps/search/?api=1&query=Example%20Hall%2C%20Avondale%2C%20AZ",
  );
  assert.equal(
    links.apple.href,
    "https://maps.apple.com/?q=Example%20Hall%2C%20Avondale%2C%20AZ",
  );
  assert.equal(links.google.label, "Search for Example Hall in Google Maps ↗");
  assert.equal(links.apple.label, "Search for Example Hall in Apple Maps ↗");
  assert.equal(
    links.google.ariaLabel,
    "Search for Example Hall, Avondale in Google Maps (opens in a new tab)",
  );
  assert.equal(
    links.apple.ariaLabel,
    "Search for Example Hall, Avondale in Apple Maps (opens in a new tab)",
  );
});

test("F2b invalid/absent state omits the state segment", () => {
  for (const state of [null, undefined, "", "Arizona", "A1", "AZZ", "  ", 42]) {
    const links = mapsLinks({ venue: "Example Hall", city: "Avondale", state });
    assertCleanPair(links);
    assert.equal(
      links.google.href,
      "https://www.google.com/maps/search/?api=1&query=Example%20Hall%2C%20Avondale",
      JSON.stringify(state),
    );
  }
  // Lowercase / padded valid code normalises.
  const links = mapsLinks({ venue: "Example Hall", city: "Avondale", state: " az " });
  assert.ok(links.google.href.endsWith("Avondale%2C%20AZ"));
});

test("F4 TBA/empty venue never links, coords are not an input", () => {
  for (const venue of ["Venue TBA", "", "   ", null, undefined]) {
    // Extra coord fields (centroid or venue-precision) must be ignored.
    assert.equal(
      mapsLinks({ venue, city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 }),
      null,
      JSON.stringify(venue),
    );
  }
});

test("F5 placeholder variants never link", () => {
  const variants = [
    "TBA", "TBD", "venue tba", " Venue TBA ", "Unknown", "N/A", "-",
    "--", "—", "?", "na", "none", "null", "Venue TBD",
    "To Be Announced", "venue to be determined", "Unknown Venue",
    "Venue Unknown", "Venue TBA (Main Room)", "Venue TBA - Main Room",
    "TBA (Main Room)", "TBD: Main Room", "Venue TBA.", "TBA!",
    "Venue  TBA", "", null, undefined, 0, {},
  ];
  for (const venue of variants) {
    assert.equal(isPlaceholderVenue(venue), true, JSON.stringify(venue));
    assert.equal(
      mapsLinks({ venue, city: "Tempe", state: "AZ" }),
      null,
      JSON.stringify(venue),
    );
  }
});

test("F5b real venue containing a placeholder word still links", () => {
  assert.equal(isPlaceholderVenue("The Unknown Room"), false);
  const links = mapsLinks({ venue: "The Unknown Room", city: "Tempe", state: "AZ" });
  assertCleanPair(links);
  assert.ok(links.google.href.includes("The%20Unknown%20Room%2C%20Tempe%2C%20AZ"));
});

test("F6/F9 missing/empty/placeholder city never links", () => {
  for (const city of ["", "  ", null, undefined, "TBA", "Unknown", "N/A", "-"]) {
    assert.equal(
      mapsLinks({ venue: "Example Hall", city, state: "AZ" }),
      null,
      JSON.stringify(city),
    );
  }
  // City-only (no venue) also null.
  assert.equal(mapsLinks({ venue: null, city: "Tempe", state: "AZ" }), null);
  assert.equal(mapsLinks(null), null);
  assert.equal(mapsLinks(undefined), null);
});

test("F7 suburb city as listed; searched city nowhere in hrefs", () => {
  const links = mapsLinks({ venue: "Example Hall", city: "Avondale", state: "AZ" });
  assertCleanPair(links);
  assert.ok(links.google.href.includes("Avondale"));
  assert.ok(!links.google.href.includes("Phoenix"));
  assert.ok(!links.apple.href.includes("Phoenix"));
});

test("F10 special characters encode exactly, single parameter", () => {
  const links = mapsLinks({ venue: "A & B #1 + Café", city: "Tempe", state: "AZ" });
  assertCleanPair(links);
  assert.equal(
    links.google.href,
    "https://www.google.com/maps/search/?api=1&query=A%20%26%20B%20%231%20%2B%20Caf%C3%A9%2C%20Tempe%2C%20AZ",
  );
  assert.equal(
    links.apple.href,
    "https://maps.apple.com/?q=A%20%26%20B%20%231%20%2B%20Caf%C3%A9%2C%20Tempe%2C%20AZ",
  );
  // Exactly one query parameter carries the destination.
  assert.equal(new URL(links.google.href).searchParams.get("query"),
    "A & B #1 + Café, Tempe, AZ");
  assert.equal([...new URL(links.apple.href).searchParams.keys()].length, 1);
});

test("F12 Dice-shaped record: text search pair, centroid absent", () => {
  const links = mapsLinks({
    venue: "Example Hall", city: "Tempe", state: "AZ",
    lat: 33.4255, lng: -111.94, // city centroid riding along
  });
  assertCleanPair(links);
  for (const link of [links.google, links.apple]) {
    assert.ok(!link.href.includes("33.4255"));
    assert.ok(!link.href.includes("-111.94"));
    assert.ok(!link.href.includes("0%2C0"));
    assert.ok(!link.href.includes("undefined"));
    assert.ok(!link.href.includes("NaN"));
  }
});

test("whitespace in venue/city collapses; no dangling comma", () => {
  const links = mapsLinks({ venue: "  Example   Hall ", city: " Avondale  ", state: null });
  assertCleanPair(links);
  assert.equal(
    links.google.href,
    "https://www.google.com/maps/search/?api=1&query=Example%20Hall%2C%20Avondale",
  );
  assert.equal(links.google.label, "Search for Example Hall in Google Maps ↗");
});

test("hrefs are a pure function of venue/city/state (leak check)", () => {
  const base = { venue: "Example Hall", city: "Avondale", state: "AZ" };
  const a = mapsLinks(base);
  // Extra fields a caller might carry (searched city, user coords,
  // event coords) cannot change the hrefs byte-for-byte.
  const b = mapsLinks({
    ...base, searchedCity: "Phoenix", userLat: 33.3, userLng: -111.9,
    lat: 33.45, lng: -112.07, zip: "85323",
  });
  assert.deepEqual(b, a);
});

// ---- Maps Tier M narrower guard (zz-saved-healing-edge.md §5/§6) ----
test("maps Tier M: §6 placeholder column never links", () => {
  const suppressed = [
    "Venue TBA (Main Room)", "Venue TBA - Main Room", "TBA (Main Room)",
    "TBA", "TBD", "T.B.A.", "Venue: TBA", "(tbd)", "Location TBA",
    "Secret Location", "To Be Confirmed", "N/A", "—", "–", "?", "", "  ",
    // Ambiguous bare words / ambiguous head + delimiter: stored
    // verbatim by Tier S, still suppressed here.
    "Unknown", "None", "Null", "NA",
    "Unknown - Main Room", "Unknown (Main Room)",
  ];
  for (const venue of suppressed) {
    assert.equal(isPlaceholderVenue(venue), true, JSON.stringify(venue));
    assert.equal(
      mapsLinks({ venue, city: "Tempe", state: "AZ" }),
      null,
      JSON.stringify(venue),
    );
  }
  // Placeholder city suppresses too, incl. the Tier-S-kept "Unknown".
  assert.equal(mapsLinks({ venue: "Example Hall", city: "Unknown", state: "AZ" }), null);
});

test("maps Tier M: head+space names link (MP-20 required-link)", () => {
  const linkable = [
    "Unknown Mortal Orchestra", "Unknown Pleasures", "Unknown Bar",
    "TBA Brooklyn", "TBA Hall", "TBD Fest", "None Such Club",
    "None More Black", "Null Cell", "Na Na Na", "The Unknown Room",
    "Secret Location Sessions",
    // Accepted residual: delimiter-less suffixed sentinel reads as a
    // name; adapter root fix (venue: null) owns it.
    "Venue TBA Main Room",
  ];
  for (const venue of linkable) {
    assert.equal(isPlaceholderVenue(venue), false, JSON.stringify(venue));
    const links = mapsLinks({ venue, city: "Tempe", state: "AZ" });
    assertCleanPair(links);
    assert.ok(
      links.google.href.includes(encodeURIComponent(`${venue}, Tempe, AZ`)),
      venue,
    );
  }
});
