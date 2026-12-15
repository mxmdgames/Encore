// Plain-node tests: node --test lib/artist-search-vectors.test.mjs
// Shared artist-search matcher parity vectors
// (encore/swarm100/zz-matcher-vectors.md): the matcher is duplicated
// between the artifact tree and hosting lib/artist-search.js, so the
// vectors in artist-search.vectors.json are the contract both copies
// must satisfy — same pattern as generic-gate.vectors.json. Behavior
// cases live in the JSON, not here; extend the JSON (never shrink
// silently) and mirror it to the artifact tree in the same change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SEARCH_ALIASES,
  artistMatchTier,
  artistQueryIgnoredReason,
  effectiveArtistQuery,
  expandArtistQuery,
  isArtistQueryApplied,
  matchesArtistQuery,
  normalizeSearchText,
  rankArtistMatches,
} from "./artist-search.js";

const vectors = JSON.parse(
  readFileSync(new URL("./artist-search.vectors.json", import.meta.url), "utf8"),
);

test("parity vectors: file shape (version, sections present, names unique)", () => {
  assert.equal(vectors.matcherVersion, 2);
  for (const section of ["normalize", "effectiveQuery", "expand", "tiers", "venuePlaceholders", "rank"])
    assert.ok(Array.isArray(vectors[section]) && vectors[section].length > 0, section);
  for (const section of ["tiers", "rank"]) {
    const names = vectors[section].map((v) => v.name);
    assert.equal(new Set(names).size, names.length, `${section} names unique`);
  }
  for (const v of [...vectors.tiers, ...vectors.venuePlaceholders])
    assert.ok([0, 1, 2, null].includes(v.tier), JSON.stringify(v));
});

test("parity vectors: normalize (z/é/a!/th, diacritics, base ø/æ/ß unfolded; matcher folds)", () => {
  for (const v of vectors.normalize)
    assert.equal(normalizeSearchText(v.input), v.expected, JSON.stringify(v.input));
});

test("parity vectors: effective query (2-normalized-char predicate)", () => {
  for (const v of vectors.effectiveQuery) {
    const label = JSON.stringify(v.query);
    assert.equal(effectiveArtistQuery(v.query), v.effective, label);
    assert.equal(isArtistQueryApplied(v.query), v.applied, label);
    assert.equal(artistQueryIgnoredReason(v.query), v.ignoredReason, label);
    // Cross-field consistency: applied iff a non-empty effective query.
    assert.equal(v.applied, v.effective !== "", label);
  }
});

test("parity vectors: whole-query alias expansion + alias table snapshot", () => {
  for (const v of vectors.expand)
    assert.deepEqual(expandArtistQuery(v.query), v.expected, JSON.stringify(v.query));
  // Table parity: a row added/removed in one tree only fails here.
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(SEARCH_ALIASES).map(([k, vs]) => [k, [...vs]]),
    ),
    vectors.aliases,
  );
});

test("parity vectors: match tiers + matches (exact/substring/venue/null/browse)", () => {
  for (const v of vectors.tiers) {
    assert.equal(artistMatchTier(v.event, v.query), v.tier, v.name);
    assert.equal(matchesArtistQuery(v.event, v.query), v.matches, v.name);
    // Legacy venue opt-out must not change any vector outcome.
    assert.equal(
      matchesArtistQuery(v.event, v.query, { includeVenue: false }),
      v.matches,
      `${v.name} (includeVenue:false ignored)`,
    );
  }
});

test("parity vectors: placeholder venues never venue-match", () => {
  for (const v of vectors.venuePlaceholders) {
    const event = { artist: "Some Act", name: "Some Act", venue: v.venue, artists: ["Some Act"] };
    assert.equal(
      artistMatchTier(event, v.query),
      v.tier,
      `${JSON.stringify(v.venue)} / ${JSON.stringify(v.query)}`,
    );
    // Artist match still works on placeholder-venue rows.
    assert.equal(matchesArtistQuery(event, "some act"), true, JSON.stringify(v.venue));
  }
});

test("parity vectors: rank order (tier, stable, browse unchanged)", () => {
  for (const v of vectors.rank) {
    const ranked = rankArtistMatches(v.events, v.query);
    assert.deepEqual(ranked.map((e) => e.id), v.expectedIds, v.name);
    // Ranking never mutates or drops fields from the input rows.
    assert.deepEqual(
      ranked.map((e) => v.events.find((x) => x.id === e.id)),
      ranked,
      `${v.name} (rows unmutated)`,
    );
  }
});
