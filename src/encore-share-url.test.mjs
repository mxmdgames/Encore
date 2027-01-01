import test from "node:test"; import assert from "node:assert/strict";
import { slugifyName, seoCitySlug, eventSharePath, venuePagePath, embedSnippetFor } from "./encore-share-url.js";
import { slugify } from "../lib/seo-pages.js";

test("slugifyName matches server slugify exactly", () => {
  for (const n of ["The National", "Bogart's", "Sigur Rós", "Earth, Wind & Fire",
    "191 Toole", "AC/DC", "  Weird   Spaces  ", "The The"]) {
    assert.equal(slugifyName(n), slugify(n), n);
  }
});

test("seoCitySlug exact + metro suburbs, state must match", () => {
  assert.equal(seoCitySlug({ city: "Tucson", state: "AZ" }), "tucson");
  assert.equal(seoCitySlug({ city: "Cincinnati", state: "OH" }), "cincinnati");
  assert.equal(seoCitySlug({ city: "Newport", state: "KY" }), "cincinnati");
  assert.equal(seoCitySlug({ city: "Newport", state: "CA" }), null);
  assert.equal(seoCitySlug({ city: "Tempe", state: "AZ" }), "phoenix");
  assert.equal(seoCitySlug({ city: "Chandler", state: "AZ" }), "phoenix");
  assert.equal(seoCitySlug({ city: "Austin", state: "TX" }, undefined, "2026-12-21"), null);
  assert.equal(seoCitySlug({ city: "", state: "AZ" }), null);
  assert.equal(seoCitySlug(null), null);
});

test("eventSharePath artist first, venue fallback, fail-closed", () => {
  const tucson = { city: "Tucson", state: "AZ" };
  assert.equal(
    eventSharePath({ date: "2026-12-23", artist: "Dom Flemons", venue: "191 Toole" }, tucson, undefined, "2026-12-21"),
    "/artist/tucson/dom-flemons");
  assert.equal(
    eventSharePath({ date: "2026-12-23", artist: "Test Act", venue: "Bogart's" }, { city: "Newport", state: "KY" }, undefined, "2026-12-21"),
    "/artist/cincinnati/test-act");
  // Generic artist -> venue page, never a generic artist page.
  assert.equal(
    eventSharePath({ date: "2026-12-23", artist: "Phoenix", venue: "Rialto Theatre" }, tucson, undefined, "2026-12-21"),
    "/venue/tucson/rialto-theatre");
  // Unknown city -> null (caller keeps night link + autoplay).
  assert.equal(eventSharePath({ date: "2026-12-23", artist: "Test Act", venue: "Some Room" },
    { city: "Austin", state: "TX" }, undefined, "2026-12-21"), null);
  // Placeholder venue never mints.
  assert.equal(eventSharePath({ date: "2026-12-23", artist: "Phoenix", venue: "Venue TBA" }, tucson,
    (v) => v === "Venue TBA", "2026-12-21"), null);
  assert.equal(eventSharePath(null, tucson), null);
  // Non-concert + out-of-window never mint (server pool would 404).
  assert.equal(eventSharePath({ date: "2026-12-23", artist: "Trivia Night", venue: "Rialto Theatre" }, tucson, undefined, "2026-12-21"), null);
  assert.equal(eventSharePath({ date: "2027-06-01", artist: "Test Act", venue: "Rialto Theatre" }, tucson, undefined, "2026-12-21"), null);
  assert.equal(eventSharePath({ date: "2026-12-19", artist: "Test Act", venue: "Rialto Theatre" }, tucson, undefined, "2026-12-21"), null);
  assert.equal(eventSharePath({date:"2026-12-21",artist:"Dom Flemons",venue:"191 Toole",city:"Tucson",state:"AZ"},{city:"Phoenix",state:"AZ"},undefined,"2026-12-22"),"/artist/tucson/dom-flemons");
  for(const n of ["Christmas Lights","Ladies Night","Paint and Sip Night","Craft Fair","Volunteer Training"]) assert.equal(eventSharePath({date:"2026-12-23",artist:n,venue:"Rialto Theatre"},tucson,undefined,"2026-12-21"),null,n);
});

test("embedSnippetFor mints the iframe snippet only for a valid share target", () => {
  const tucson = { city: "Tucson", state: "AZ" };
  assert.equal(
    embedSnippetFor({ date: "2026-12-23", artist: "Dom Flemons", venue: "191 Toole" }, tucson, undefined, "2026-12-21"),
    '<iframe src="https://encoreroo.com/embed/artist/tucson/dom-flemons" width="100%" height="166" frameborder="0" allow="autoplay; encrypted-media" title="Encore player"></iframe>');
  // Generic artist falls back to the venue embed, like the share path.
  assert.equal(
    embedSnippetFor({ date: "2026-12-23", artist: "Phoenix", venue: "Rialto Theatre" }, tucson, undefined, "2026-12-21"),
    '<iframe src="https://encoreroo.com/embed/venue/tucson/rialto-theatre" width="100%" height="166" frameborder="0" allow="autoplay; encrypted-media" title="Encore player"></iframe>');
  // Fail-closed: unknown city, non-concert, out-of-window, no event.
  assert.equal(embedSnippetFor({ date: "2026-12-23", artist: "Test Act", venue: "Some Room" },
    { city: "Austin", state: "TX" }, undefined, "2026-12-21"), null);
  assert.equal(embedSnippetFor({ date: "2026-12-23", artist: "Trivia Night", venue: "Rialto Theatre" }, tucson, undefined, "2026-12-21"), null);
  assert.equal(embedSnippetFor({ date: "2027-06-01", artist: "Test Act", venue: "Rialto Theatre" }, tucson, undefined, "2026-12-21"), null);
  assert.equal(embedSnippetFor(null, tucson), null);
});

test("venuePagePath curated bare slug, dynamic fallback, fail-closed", () => {
  const phoenix = { city: "Phoenix", state: "AZ" };
  // Curated room in its own city -> bare /venue/<slug>.
  assert.equal(
    venuePagePath({ date: "2026-12-23", artist: "Test Act", venue: "The Van Buren", city: "Phoenix", state: "AZ" }, phoenix, undefined, "2026-12-21"),
    "/venue/the-van-buren");
  // Alias + Tempe room on the phoenix pool.
  assert.equal(
    venuePagePath({ date: "2026-12-23", artist: "Test Act", venue: "Marquee Theater", city: "Tempe", state: "AZ" }, phoenix, undefined, "2026-12-21"),
    "/venue/marquee-theatre");
  // Curated page exists regardless of this event's date window.
  assert.equal(
    venuePagePath({ date: "2027-06-01", artist: "Test Act", venue: "Rialto Theatre", city: "Tucson", state: "AZ" }, { city: "Tucson", state: "AZ" }, undefined, "2026-12-21"),
    "/venue/rialto-theatre");
  // No SEO city known, but the event's city text names the room's city.
  assert.equal(
    venuePagePath({ date: "2026-12-23", artist: "Test Act", venue: "The Van Buren", city: "Phoenix" }, null, undefined, "2026-12-21"),
    "/venue/the-van-buren");
  // Same-named room in another known city is a different room.
  assert.equal(
    venuePagePath({ date: "2026-12-23", artist: "Test Act", venue: "Black Cat", city: "Portland", state: "OR" }, { city: "Portland", state: "OR" }, undefined, "2026-12-21"),
    null);
  assert.equal(
    venuePagePath({ date: "2026-12-23", artist: "Test Act", venue: "Black Cat", city: "Washington", state: "DC" }, null, undefined, "2026-12-21"),
    "/venue/black-cat");
  // Non-curated room -> dynamic share page under eventSharePath rules.
  assert.equal(
    venuePagePath({ date: "2026-12-23", artist: "Test Act", venue: "Thunderbird Lounge", city: "Phoenix", state: "AZ" }, phoenix, undefined, "2026-12-21"),
    "/venue/phoenix/thunderbird-lounge");
  // ... and only inside the server pool window / for concert listings.
  assert.equal(
    venuePagePath({ date: "2027-06-01", artist: "Test Act", venue: "Thunderbird Lounge", city: "Phoenix", state: "AZ" }, phoenix, undefined, "2026-12-21"),
    null);
  assert.equal(
    venuePagePath({ date: "2026-12-23", artist: "Trivia Night", venue: "Thunderbird Lounge", city: "Phoenix", state: "AZ" }, phoenix, undefined, "2026-12-21"),
    null);
  // Unknown city, placeholder venue, missing event -> null.
  assert.equal(
    venuePagePath({ date: "2026-12-23", artist: "Test Act", venue: "Some Room", city: "Austin", state: "TX" }, { city: "Austin", state: "TX" }, undefined, "2026-12-21"),
    null);
  assert.equal(
    venuePagePath({ date: "2026-12-23", artist: "Test Act", venue: "Venue TBA", city: "Phoenix", state: "AZ" }, phoenix, (v) => v === "Venue TBA", "2026-12-21"),
    null);
  assert.equal(venuePagePath(null, phoenix), null);
});
