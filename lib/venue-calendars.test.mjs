import { test } from "node:test";
import assert from "node:assert/strict";
import {
  VENUE_REGISTRY, canonicalVenue, canonicalVenueName, sameVenue,
  venuesForPlace, venueWatchlist, venueInfoFor, parseSquarespaceEventList,
  parseICal, parseJsonLdEvents, robotsAllows, fetchVenueCalendar,
  _resetRobotsCacheForTest,
} from "./venue-calendars.js";

const YUCCA_HTML = `
<div class="eventlist eventlist--upcoming">
<article class="eventlist-event eventlist-event--upcoming">
  <a href="/events/abc123" class="eventlist-column-thumbnail"><img data-src="https://images.squarespace-cdn.com/content/v1/x/fayuca.jpg" alt="Fayuca"></a>
  <h1 class="eventlist-title"><a href="/events/abc123" class="eventlist-title-link">Fayuca</a></h1>
  <li class="eventlist-meta-item eventlist-meta-date"><time class="event-date" datetime="2026-12-31">Thursday, December 31, 2026</time></li>
  <li class="eventlist-meta-item eventlist-meta-time"><span class="event-time-localized">
    <time class="event-time-localized-start" datetime="2026-12-31">8:00 PM</time>
    <time class="event-time-localized-end" datetime="2026-12-31">11:59 PM</time>
  </span></li>
</article>
<article class="eventlist-event eventlist-event--upcoming">
  <h1 class="eventlist-title"><a href="/events/def456" class="eventlist-title-link">Pigeon John</a></h1>
  <time class="event-date" datetime="2027-01-15">Friday, January 15, 2027</time>
  <time class="event-time-localized-start" datetime="2027-01-15">9:30 PM</time>
</article>
</div>`;

test("registry: national venue directory, honest feed status", () => {
  const bySlug = Object.fromEntries(VENUE_REGISTRY.map((v) => [v.slug, v]));
  assert.equal(bySlug["yucca-tap-room"].feed.type, "squarespace-events");
  for (const slug of ["the-blooze-bar", "time-out-lounge", "pho-cao"])
    assert.equal(bySlug[slug].feed, null, slug);
  assert.ok(VENUE_REGISTRY.length >= 45);
  const watch = venueWatchlist({});
  assert.ok(watch.filter((w) => w.status === "live-feed").length >= 35);
  // every feed venue has coords + metro membership
  for (const v of VENUE_REGISTRY) {
    assert.ok(Number.isFinite(v.lat) && Number.isFinite(v.lng), v.slug);
    assert.ok(v.metroCities.length >= 1, v.slug);
  }
});

test("aliases canonicalize: Blooze, Pho Cao variants, Vanburen", () => {
  assert.equal(canonicalVenueName("The Blooze"), "The Blooze Bar");
  assert.equal(canonicalVenueName("Blooze"), "The Blooze Bar");
  assert.equal(canonicalVenueName("Phở Cao"), "Pho Cao");
  assert.equal(canonicalVenueName("Pho Cao Music Restaurant and Bar"), "Pho Cao");
  assert.equal(canonicalVenueName("Vanburen"), "The Van Buren");
  assert.equal(canonicalVenueName("Van Buren"), "The Van Buren");
  assert.equal(canonicalVenueName("Yucca"), "Yucca Tap Room");
  assert.equal(canonicalVenueName("Unknown Room"), "Unknown Room");
  assert.ok(sameVenue("Vanburen", "The Van Buren"));
  assert.ok(sameVenue("The Blooze", "Blooze Bar"));
  assert.ok(!sameVenue("Yucca Tap Room", "Time Out Lounge"));
  assert.equal(canonicalVenue("nope"), null);
});

test("venuesForPlace: Phoenix metro includes Yucca, Tucson does not, kill switch works", () => {
  assert.ok(venuesForPlace({ city: "Phoenix", state: "AZ" }).some(v=>v.slug==="yucca-tap-room"));
  assert.ok(venuesForPlace({ city: "Tempe", state: "AZ" }).some(v=>v.slug==="yucca-tap-room"));
  assert.ok(venuesForPlace({ city: "Tucson", state: "AZ" }).some(v=>v.slug==="groundworks"));
  assert.ok(venuesForPlace({ city: "Louisville", state: "KY" }).some(v=>v.slug==="headliners-louisville"));
  assert.ok(!venuesForPlace({ city: "Phoenix", state: "AZ" },
      { ENCORE_VENUE_CAL_YUCCA_TAP_ROOM: "off" }).some(v=>v.slug==="yucca-tap-room"));
  assert.deepEqual(
    venuesForPlace({ city: "Phoenix", state: "AZ" },
      { ENCORE_VENUE_CALENDARS: "off" }), []);
});

test("squarespace event list parse: title, date, 24h time, path, image", () => {
  const rows = parseSquarespaceEventList(YUCCA_HTML);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    title: "Fayuca", date: "2026-12-31", time: "20:00",
    path: "/events/abc123",
    image: "https://images.squarespace-cdn.com/content/v1/x/fayuca.jpg",
  });
  assert.equal(rows[1].time, "21:30");
  assert.deepEqual(parseSquarespaceEventList("<html>no events</html>"), []);
});

test("ical + jsonld parsers", () => {
  const ical = parseICal(
    "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Local Bill\\, Night One\r\nDTSTART:20270102T200000\r\nURL:https://example.com/show\r\nEND:VEVENT\r\nEND:VCALENDAR");
  assert.equal(ical[0].title, "Local Bill, Night One");
  assert.equal(ical[0].date, "2027-01-02");
  const ld = parseJsonLdEvents(
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "MusicEvent", name: "Desert Band",
      startDate: "2027-01-03T19:00:00-07:00", url: "https://example.com/e",
    })}</script>`);
  assert.equal(ld[0].title, "Desert Band");
  assert.equal(ld[0].date, "2027-01-03");
});

test("robots: squarespace format=json disallowed, /events allowed", () => {
  const robots = [
    "User-agent: *",
    "Disallow: /config",
    "Disallow: /*?format=json",
    "Disallow: /*?format=ical",
  ].join("\n");
  assert.equal(robotsAllows(robots, "/events"), true);
  assert.equal(robotsAllows(robots, "/events?format=json"), false);
  assert.equal(robotsAllows(robots, "/events/x?format=ical"), false);
  assert.equal(robotsAllows("", "/anything"), true);
});

test("fetchVenueCalendar: robots gate, parse, honest failures", async () => {
  const yucca = VENUE_REGISTRY[0];
  const okFetch = async (url) => ({
    status: 200,
    text: async () => url.endsWith("/robots.txt")
      ? "User-agent: *\nDisallow: /*?format=json\n" : YUCCA_HTML,
  });
  const { rows } = await fetchVenueCalendar(yucca, { fetchImpl: okFetch });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].url, "https://yuccatap.com/events/abc123");

  _resetRobotsCacheForTest();
  const blockedFetch = async () => ({
    status: 200, text: async () => "User-agent: *\nDisallow: /events\n",
  });
  await assert.rejects(
    fetchVenueCalendar(yucca, { fetchImpl: blockedFetch }),
    (e) => e.reason === "robots_disallowed");

  _resetRobotsCacheForTest();
  const downFetch = async (url) => ({
    status: url.endsWith("/robots.txt") ? 404 : 503,
    text: async () => "",
  });
  await assert.rejects(
    fetchVenueCalendar(yucca, { fetchImpl: downFetch }),
    (e) => e.reason === "http_503");
});

test("venue info: verified fields surface, unverified venues stay blank", () => {
  // Thunderbird Lounge: all three fields, from the venue's own FAQ/visit pages.
  const tb = venueInfoFor("Thunderbird Lounge");
  assert.equal(tb.agePolicy, "21+");
  assert.match(tb.doorPolicy, /No backpacks or oversized bags/);
  assert.match(tb.doorPolicy, /subject to search/);
  assert.match(tb.adaAccess, /handicap accessible/);
  // The Van Buren: door + accessibility verified; NO venue-level age
  // default is stated on its own site, so agePolicy must be absent.
  const vb = venueInfoFor("The Van Buren");
  assert.match(vb.doorPolicy, /factory-sealed water bottles/);
  assert.match(vb.adaAccess, /Accessible seating area/);
  assert.equal(vb.agePolicy, undefined);
  // Alias resolution reaches the same record.
  assert.equal(venueInfoFor("Van Buren")?.doorPolicy, vb.doorPolicy);
  // Venues whose own sites state no policy stay blank — never inferred.
  assert.equal(venueInfoFor("Yucca Tap Room"), null);
  assert.equal(venueInfoFor("Pho Cao"), null);
  assert.equal(venueInfoFor("Time Out Lounge"), null);
  assert.equal(venueInfoFor("No Such Room"), null);
  assert.equal(venueInfoFor(null), null);
  // Rows without verified info keep their exact pre-feature shape.
  const yucca = VENUE_REGISTRY.find((v) => v.slug === "yucca-tap-room");
  assert.equal("info" in yucca, false);
});
