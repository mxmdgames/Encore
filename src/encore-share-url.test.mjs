import test from "node:test"; import assert from "node:assert/strict";
import { slugifyName, seoCitySlug, eventSharePath } from "./encore-share-url.js";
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
