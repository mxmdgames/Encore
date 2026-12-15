// Reserve selection + visibility coverage for the hosting payload
// (zz-reserve-visibility-1755.md §3 minimal slice).
//
// Selection is the artifact tier order, run once over the deduped,
// date/artist-filtered pool in pool order (chronological for browse,
// artist-ranked for a query; this module never re-sorts or mutates):
//   core 80 -> festival <=20 new -> suburb round-robin <=25 new ->
//   Dice <=10 new -> chronological fill, hard cap 120.
// This replaces the hosting shim's old first-100 + <=40-festivals slice
// (<=140): tier picks cannot be reported for tiers that do not run, and
// a quota-0 suburb/Dice "tier" would break the §3.4 invariants.
//
// Coverage semantics (§3.1-3.2, counts only, no new fetches):
// - core/festivalReserve/suburbReserve/diceReserve/fill are NEW picks
//   per tier: disjoint, bounded by quota, partitioning `returned`.
// - festivalCards/suburbCards/diceCards are the composition census of
//   the returned list (winner-source for Dice). Census >= picks; the
//   census alone never evidences the reserve.
// - Each reserve tier carries eligibleNew (unpicked eligible rows at
//   tier start), remaining (= eligibleNew - picks) and exit
//   (budget|exhausted|cap, plus suburb-only no-progress), so scarcity,
//   already-covered, cap starvation and cursor starvation are distinct
//   states. starved <=> picks < quota && remaining > 0, exactly
//   derivable from the counts (asserted in encore-select.test.mjs).
// - cap and quotas are echoed: starvation is picks-vs-quota, and a
//   quota change must not silently reinterpret stored payloads.
// - scope:"payload": coverage describes this getEvents selection pool
//   (post-dedupe/date/artist filters in the shim), not display filters.
//   Unlike the artifact, artist mode here selects from the artist pool,
//   so the partition describes the returned list in every mode.
// - Suburb eligibility requires a non-empty city != searched city
//   (norm-compared, state-blind bucket key as in the artifact): a
//   null-city row is unknown locality, never a suburb bucket.
// - Dice eligibility is winner-source only; credited Dice presence
//   (merged-away rows) is measured separately via the internal _srcs
//   union dedupeEvents preserves (zz-coverage-persource-spec §3):
//   dice.eligibleCredited is the unpicked-at-Dice-tier-start credited
//   parallel of eligibleNew, diceCreditedCards the credited parallel
//   of diceCards. Untagged rows earn no credit (never inferred from
//   e.source). perSource/suburbLanes are assembled by the shim;
//   poolTruncated is added by the shim as a projection of
//   searchBounds.poolTruncated (lib/search-bounds.js resolver).

import { norm } from "./encore-merge.js";

export const RESERVE_CAP = 120;
export const RESERVE_QUOTAS = Object.freeze({
  core: 80,
  festival: 20,
  suburb: 25,
  dice: 10,
});

export function selectWithCoverage(pool, searchedCity) {
  const searched = norm(searchedCity);
  const isSuburb = (e) => {
    const city = norm(e.city);
    return city !== "" && city !== searched;
  };
  const picked = new Set();
  const take = (list, quota) => {
    let picks = 0;
    for (const e of list) {
      if (picked.size >= RESERVE_CAP || picks >= quota) break;
      if (!picked.has(e)) {
        picked.add(e);
        picks++;
      }
    }
    return picks;
  };
  const eligibleNew = (pred) =>
    pool.reduce((n, e) => n + (!picked.has(e) && pred(e) ? 1 : 0), 0);
  const tier = (quota, picks, eligible, exit) => ({
    picks,
    eligibleNew: eligible,
    remaining: eligible - picks,
    exit,
    starved: picks < quota && eligible - picks > 0,
  });
  // List tiers stop for exactly three reasons: quota met, eligibility
  // ran out, or the cap was already full. remaining===0 is scarcity /
  // already-covered even when the cap is also full — never starvation.
  const listExit = (quota, picks, eligible) =>
    picks === quota ? "budget" : eligible - picks === 0 ? "exhausted" : "cap";

  const core = take(pool, RESERVE_QUOTAS.core);

  const festivalEligible = eligibleNew((e) => e.isFestival);
  const festivalPicks = take(
    pool.filter((e) => e.isFestival),
    RESERVE_QUOTAS.festival,
  );
  const festival = tier(
    RESERVE_QUOTAS.festival,
    festivalPicks,
    festivalEligible,
    listExit(RESERVE_QUOTAS.festival, festivalPicks, festivalEligible),
  );

  const suburbByCity = new Map();
  for (const e of pool) {
    if (!isSuburb(e)) continue;
    const key = norm(e.city);
    const list = suburbByCity.get(key) ?? [];
    list.push(e);
    suburbByCity.set(key, list);
  }
  const suburbEligible = eligibleNew(isSuburb);
  let suburbPicks = 0;
  const bucketsPicked = new Set();
  let round = 0;
  while (suburbPicks < RESERVE_QUOTAS.suburb && picked.size < RESERVE_CAP) {
    let progressed = false;
    for (const [key, list] of suburbByCity) {
      const e = list[round];
      if (
        e &&
        !picked.has(e) &&
        suburbPicks < RESERVE_QUOTAS.suburb &&
        picked.size < RESERVE_CAP
      ) {
        picked.add(e);
        suburbPicks++;
        bucketsPicked.add(key);
        progressed = true;
      }
    }
    if (!progressed) break;
    round++;
  }
  const suburbRemaining = suburbEligible - suburbPicks;
  const suburbExit =
    suburbPicks === RESERVE_QUOTAS.suburb
      ? "budget"
      : suburbRemaining === 0
        ? "exhausted"
        : picked.size >= RESERVE_CAP
          ? "cap"
          : "no-progress";
  const suburb = {
    ...tier(RESERVE_QUOTAS.suburb, suburbPicks, suburbEligible, suburbExit),
    buckets: suburbByCity.size,
    bucketsPicked: bucketsPicked.size,
    bucketsInPayload: 0, // filled from the capped list below
  };

  const diceEligible = eligibleNew((e) => e.source === "Dice");
  // Credited parallel, same instant (after core/festival/suburb picks,
  // before Dice picks): unpicked pool rows whose _srcs union includes
  // the Dice lane, incl. rows merged into another source's winner.
  const creditedDice = (e) =>
    Array.isArray(e._srcs) && e._srcs.includes("dice");
  const diceEligibleCredited = eligibleNew(creditedDice);
  const dicePicks = take(
    pool.filter((e) => e.source === "Dice"),
    RESERVE_QUOTAS.dice,
  );
  const dice = {
    ...tier(
      RESERVE_QUOTAS.dice,
      dicePicks,
      diceEligible,
      listExit(RESERVE_QUOTAS.dice, dicePicks, diceEligible),
    ),
    eligibleCredited: diceEligibleCredited,
  };

  const fill = take(pool, RESERVE_CAP);
  const events = pool.filter((e) => picked.has(e));

  suburb.bucketsInPayload = new Set(
    events.filter(isSuburb).map((e) => norm(e.city)),
  ).size;

  return {
    events,
    coverage: {
      scope: "payload",
      poolSize: pool.length,
      returned: events.length,
      cap: RESERVE_CAP,
      quotas: { ...RESERVE_QUOTAS },
      core,
      festivalReserve: festival.picks,
      suburbReserve: suburb.picks,
      diceReserve: dice.picks,
      fill,
      festival,
      suburb,
      dice,
      festivalCards: events.filter((e) => e.isFestival).length,
      suburbCards: events.filter(isSuburb).length,
      diceCards: events.filter((e) => e.source === "Dice").length,
      diceCreditedCards: events.filter(creditedDice).length,
      festivalStarved: festival.starved,
      suburbStarved: suburb.starved,
      diceStarved: dice.starved,
    },
  };
}
