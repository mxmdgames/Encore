// Genre filter logic: dynamic options from resolved genres,
// canonicalization of provider spelling variants, any-billed-artist
// matching, honest unknown handling.
// Run: node --test src/encore-genre.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalGenre,
  eventArtists,
  eventGenres,
  eventMatchesGenres,
  genreOptions,
  genreResolutionQueue,
  unknownGenreCount,
} from "./encore-genre.js";

test("canonicalGenre folds near-duplicates, keeps unknown spellings", () => {
  assert.equal(canonicalGenre("Hip-Hop/Rap"), "Hip-Hop/Rap");
  assert.equal(canonicalGenre("Hip Hop"), "Hip-Hop/Rap");
  assert.equal(canonicalGenre("rap"), "Hip-Hop/Rap");
  assert.equal(canonicalGenre("R&B/Soul"), "R&B/Soul");
  assert.equal(canonicalGenre("R&B"), "R&B/Soul");
  assert.equal(canonicalGenre("Heavy Metal"), "Metal");
  assert.equal(canonicalGenre("Singer/Songwriter"), "Singer/Songwriter");
  assert.equal(canonicalGenre("singer-songwriter"), "Singer/Songwriter");
  assert.equal(canonicalGenre("  Alternative  "), "Alternative");
  assert.equal(canonicalGenre("Zydeco"), "Zydeco");
  assert.equal(canonicalGenre(""), null);
  assert.equal(canonicalGenre(null), null);
  assert.equal(canonicalGenre(undefined), null);
});

const events = [
  { artist: "Rock Headliner", artists: ["Rock Headliner", "Pop Opener"] },
  { artist: "Rapper", artists: ["Rapper"] },
  { artist: "Mystery Act", artists: [] },
  { artist: "Festival", artists: ["Festival", "Rapper", "Rock Headliner"] },
];
const genreMap = {
  "Rock Headliner": "Rock",
  "Pop Opener": "Pop",
  Rapper: "Hip Hop",
  Festival: "Dance",
};

test("eventArtists: headliner first, deduped, lineup capped", () => {
  assert.deepEqual(eventArtists(events[0]), ["Rock Headliner", "Pop Opener"]);
  assert.deepEqual(eventArtists({ artist: "A", artists: ["A", "B", "C"] }, 1), ["A", "B"]);
  assert.deepEqual(eventArtists(null), []);
});

test("options derive from loaded events with per-event counts", () => {
  const options = genreOptions(events, genreMap);
  const byGenre = Object.fromEntries(options.map((o) => [o.genre, o.count]));
  assert.deepEqual(byGenre, { Rock: 2, Pop: 1, "Hip-Hop/Rap": 2, Dance: 1 });
  assert.equal(options[0].count, 2); // sorted count desc
});

test("any billed artist matches; unknown hidden unless included", () => {
  assert.equal(eventMatchesGenres(events[0], genreMap, ["Pop"]), true);
  assert.equal(eventMatchesGenres(events[3], genreMap, ["Rock"]), true);
  assert.equal(eventMatchesGenres(events[1], genreMap, ["Rock"]), false);
  assert.equal(eventMatchesGenres(events[2], genreMap, ["Rock"]), false);
  assert.equal(eventMatchesGenres(events[2], genreMap, ["Rock"], true), true);
  assert.equal(eventMatchesGenres(events[2], genreMap, []), true);
  assert.equal(unknownGenreCount(events, genreMap), 1);
  assert.deepEqual(eventGenres(events[2], genreMap), []);
});

test("resolution queue: headliners first, attempted excluded", () => {
  const queue = genreResolutionQueue(events, new Set(["Rapper"]));
  assert.deepEqual(queue.slice(0, 3), ["Rock Headliner", "Mystery Act", "Festival"]);
  assert.ok(!queue.includes("Rapper"));
  assert.ok(queue.includes("Pop Opener"));
});
