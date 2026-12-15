// Exact-string contract tests for encore-radius-copy.js
// (zz-radius-copy-1735 A–F + zz-geo-privacy-closure-1735 step 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aggregateRadius, distanceBadge, radiusClause, radiusCountLine,
  radiusSentence,
} from "./encore-radius-copy.js";

const applied = (radiusMiles = 50, festivalRadiusMiles = 100) => ({
  radiusApplied: true, radiusMiles, festivalRadiusMiles,
  centerBasis: "centroid",
});
const metro = {
  radiusApplied: false, radiusMiles: null, festivalRadiusMiles: null,
  centerBasis: "none",
};
const L = "Phoenix, AZ";

test("aggregateRadius: applied / metro / partial / stale / disagreement", () => {
  assert.deepEqual(aggregateRadius([applied(), applied()]), {
    radiusApplied: true, radiusPartial: false, radiusMiles: 50,
    festivalRadiusMiles: 100, centerBasis: "centroid",
    radiusScope: "radius", widened: false,
  });
  // Capped metro tiers pass through measured, never defaulted.
  assert.equal(aggregateRadius([applied(50, 50)]).festivalRadiusMiles, 50);
  // Product path today: no coords forwarded, every envelope metro.
  assert.deepEqual(aggregateRadius([metro, metro]), {
    radiusApplied: false, radiusPartial: false, radiusMiles: null,
    festivalRadiusMiles: null, centerBasis: "none",
    radiusScope: "metro", widened: false,
  });
  // Mixed contributing sources: partial, no blanket mileage.
  const mixed = aggregateRadius([applied(), applied(), metro]);
  assert.equal(mixed.radiusApplied, false);
  assert.equal(mixed.radiusPartial, true);
  assert.equal(mixed.radiusMiles, null);
  assert.equal(mixed.festivalRadiusMiles, null);
  assert.equal(mixed.centerBasis, "centroid");
  assert.equal(mixed.radiusScope, "metro");
  // Legacy/stale envelopes (missing fields, bare true, array, null)
  // are unproven: unanimously stale is metro, never applied/partial.
  for (const stale of [{}, { radiusApplied: true }, [], null, undefined,
    { radiusApplied: true, radiusMiles: 50, centerBasis: "centroid" },
    { radiusApplied: false, radiusMiles: 50, festivalRadiusMiles: null,
      centerBasis: "none" }]) {
    const r = aggregateRadius([stale, stale]);
    assert.equal(r.radiusApplied, false, JSON.stringify(stale));
    assert.equal(r.radiusPartial, false, JSON.stringify(stale));
    assert.equal(r.radiusMiles, null);
    assert.equal(r.radiusScope, "metro");
  }
  // Stale mixed with measured applied is partial.
  assert.equal(aggregateRadius([applied(), {}]).radiusPartial, true);
  // Mileage disagreement: smaller measured tiers + partial.
  const disagree = aggregateRadius([applied(50, 100), applied(25, 50)]);
  assert.equal(disagree.radiusApplied, true);
  assert.equal(disagree.radiusPartial, true);
  assert.equal(disagree.radiusMiles, 25);
  assert.equal(disagree.festivalRadiusMiles, 50);
  // No envelopes at all (every lane down): metro, no claim.
  assert.deepEqual(aggregateRadius([]), aggregateRadius([metro]));
  assert.deepEqual(aggregateRadius(null), aggregateRadius([metro]));
});

test("radiusCountLine applied: split counts, capped, festivals-only, widened", () => {
  const base = { label: L, radiusApplied: true, radiusMiles: 50,
    festivalRadiusMiles: 100, radiusScope: "radius" };
  // A1 both kinds, split counts sum to the displayed total.
  assert.equal(radiusCountLine({ ...base, count: 12, clubCount: 9,
    festivalCount: 3 }),
    "9 shows within ~50 mi of Phoenix, AZ · 3 festivals up to 100 mi");
  assert.equal(radiusCountLine({ ...base, count: 2, clubCount: 1,
    festivalCount: 1 }),
    "1 show within ~50 mi of Phoenix, AZ · 1 festival up to 100 mi");
  // A2 one kind only.
  assert.equal(radiusCountLine({ ...base, count: 9, clubCount: 9,
    festivalCount: 0 }), "9 shows within ~50 mi of Phoenix, AZ");
  assert.equal(radiusCountLine({ ...base, count: 3, clubCount: 0,
    festivalCount: 3 }), "3 festivals up to 100 mi from Phoenix, AZ");
  // A3 capped metro: no festival clause.
  assert.equal(radiusCountLine({ ...base, festivalRadiusMiles: 50,
    count: 12, clubCount: 9, festivalCount: 3 }),
    "12 shows within ~50 mi of Phoenix, AZ");
  // A4 festivals-only: festival tier, never suppressed/club tier.
  assert.equal(radiusCountLine({ ...base, festivalsOnly: true, count: 3,
    clubCount: 0, festivalCount: 3 }),
    "3 festivals within ~100 mi of Phoenix, AZ");
  assert.equal(radiusCountLine({ ...base, festivalsOnly: true,
    festivalRadiusMiles: 50, count: 1, clubCount: 0, festivalCount: 1 }),
    "1 festival within ~50 mi of Phoenix, AZ");
  // B1/B2 widened (artifact-shaped input; hosting never widens).
  assert.equal(radiusCountLine({ ...base, widened: true, radiusMiles: 100,
    count: 12, clubCount: 9, festivalCount: 3 }),
    "12 shows within ~100 mi of Phoenix, AZ · widened from ~50 mi — few shows closer in");
  assert.equal(radiusCountLine({ ...base, widened: true, radiusMiles: 100,
    festivalRadiusMiles: 50, count: 12, clubCount: 9, festivalCount: 3 }),
    "9 shows within ~100 mi of Phoenix, AZ · widened from ~50 mi — few shows closer in · 3 festivals within ~50 mi");
  // B3 festivals-only widened: no widened clause.
  assert.equal(radiusCountLine({ ...base, widened: true, radiusMiles: 100,
    festivalsOnly: true, count: 3, clubCount: 0, festivalCount: 3 }),
    "3 festivals within ~100 mi of Phoenix, AZ");
});

test("radiusCountLine partial / metro / exact-local / legacy: no mileage", () => {
  assert.equal(radiusCountLine({ label: L, count: 12, radiusPartial: true,
    radiusApplied: true, radiusMiles: 50, festivalRadiusMiles: 100 }),
    "12 shows near Phoenix, AZ · distance filter applied to some sources only");
  assert.equal(radiusCountLine({ label: L, count: 1, festivalsOnly: true,
    radiusPartial: true }),
    "1 festival near Phoenix, AZ · distance filter applied to some sources only");
  // C1/C2 metro — the hosting product path until forwarding lands.
  assert.equal(radiusCountLine({ label: L, count: 12, ...metro,
    radiusScope: "metro" }),
    "12 shows near Phoenix, AZ · metro listings — some venues may be farther out");
  assert.equal(radiusCountLine({ label: L, count: 1, festivalsOnly: true,
    ...metro, radiusScope: "metro" }),
    "1 festival near Phoenix, AZ · metro listings — some venues may be farther out");
  // D1/D2 exact-local.
  assert.equal(radiusCountLine({ label: L, count: 12,
    radiusScope: "exact-local" }), "12 shows in Phoenix, AZ");
  assert.equal(radiusCountLine({ label: L, count: 2, festivalsOnly: true,
    radiusScope: "exact-local" }), "2 festivals in Phoenix, AZ");
  // E legacy/missing/applied-without-mileage: metro, zero radius digits.
  for (const legacy of [{}, { radiusApplied: true },
    { radiusApplied: true, radiusMiles: null, festivalRadiusMiles: null },
    { radiusMiles: 50, festivalRadiusMiles: 100 }]) {
    const line = radiusCountLine({ label: L, count: 12, ...legacy });
    assert.equal(line,
      "12 shows near Phoenix, AZ · metro listings — some venues may be farther out",
      JSON.stringify(legacy));
    assert.ok(!/\d+ mi|widened/.test(line), line);
  }
});

test("radiusClause / radiusSentence: framed-segment forms", () => {
  assert.equal(radiusClause({ label: L, ...metro, radiusScope: "metro" }),
    "metro listings — some venues may be farther out");
  assert.equal(radiusClause({ label: L, radiusPartial: true }),
    "distance filter applied to some sources only");
  assert.equal(radiusClause({ label: L, radiusApplied: true,
    radiusMiles: 50, festivalRadiusMiles: 100, festivalCount: 3 }),
    "shows within ~50 mi of Phoenix, AZ · festivals up to 100 mi");
  assert.equal(radiusClause({ label: L, radiusApplied: true,
    radiusMiles: 50, festivalRadiusMiles: 50, festivalCount: 3 }),
    "within ~50 mi of Phoenix, AZ");
  assert.equal(radiusClause({ label: L, radiusApplied: true,
    radiusMiles: 50, festivalRadiusMiles: 100, festivalsOnly: true }),
    "within ~100 mi of Phoenix, AZ");
  assert.equal(radiusClause({ label: L, radiusScope: "exact-local" }), null);
  assert.equal(radiusSentence({ label: L, ...metro, radiusScope: "metro" }),
    " Metro listings — some venues may be farther out.");
  assert.equal(radiusSentence({ label: L, radiusPartial: true }),
    " Distance filter applied to some sources only.");
});

test("distanceBadge: anchored, thresholded, never away", () => {
  assert.equal(distanceBadge(23, L), "≈23 mi from Phoenix, AZ");
  assert.equal(distanceBadge(10, L), "≈10 mi from Phoenix, AZ");
  assert.equal(distanceBadge(9, L), null);
  assert.equal(distanceBadge(null, L), null);
  assert.equal(distanceBadge(undefined, L), null);
  // No known anchor (saved shows): drop, never re-anchor silently.
  assert.equal(distanceBadge(23, undefined), null);
  assert.equal(distanceBadge(23, ""), null);
});
