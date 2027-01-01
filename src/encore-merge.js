// Client-side event merge/dedupe for the hosting port.
// Faithful JS port of mergeEvents/dedupeEvents/unionLineup/norm/stripThe/
// isJunkPerformer from the artifact server (concert-samplers
// server/src/actions.ts) — needed because Cloudflare free tier has no
// aggregate /api/events: the browser fans out to /api/source/<name> per
// source and merges here (see the Hosting section of README.md).
// Pure functions, no fetch/DOM: unit-testable under plain node.

// Tier M placeholder predicate for dedupe bridging / venue donor /
// venue tokens (PV-43/PV-44): merge choice only, never stored-data
// healing (that is Tier S in encore-saved-local.js).
import { isPlaceholderVenue } from "./encore-placeholder-venue.js";
import { canonicalVenueName } from "../lib/venue-calendars.js";

export const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export const stripThe = (s) => norm(s).replace(/^the /, "");

const LINEUP_CAP = 120;
const isJunkPerformer = (name) =>
  name.length > 45 || /\b(tour|featuring|presents)\b/i.test(name) ||
  / w\/ /i.test(name) || /\bwith\b.+\b(featuring|feat\.)\b/i.test(name);

// unionLineup core + unionInto wrapper (zz-unionlineup-helper-1800.md).
// Textually identical in lib/zz-source-adapters.js and src/encore-merge.js;
// parity vectors in lib/union-lineup-parity.test.mjs bind the two copies.
// Closed opts: includeLoserArtist (core), festivalMerge (wrapper) only --
// no query/center/date/radius input; LINEUP_CAP is never a parameter.
// Pure: inputs and their arrays are never mutated; caller stores the
// returned record back into its dedupe map / host slot.
export function unionLineup(winner, loser, opts = {}) {
  const w = winner ?? {}, l = loser ?? {};
  const wArtists = Array.isArray(w.artists) ? w.artists : [];
  const lArtists = Array.isArray(l.artists) ? l.artists : [];
  const titleKeys = new Set();
  if (w.isFestival && stripThe(w.name)) titleKeys.add(stripThe(w.name));
  if (l.isFestival && stripThe(l.name)) titleKeys.add(stripThe(l.name));
  const wArtistKey = stripThe(w.artist), lArtistKey = stripThe(l.artist);
  const wVenueKey = stripThe(w.venue);
  const seen = new Set(), kept = [];
  const consider = (raw, originArtistKey, synthesized) => {
    if (typeof raw !== "string") return;
    const name = raw.trim();
    const key = stripThe(name);
    if (!name || !key || norm(name) === "the") return; // empty/"The"-only
    if (titleKeys.has(key)) return; // festival title, scoped to name only
    // Junk, with headliner exemption for bill entries only (never synthesized).
    if (isJunkPerformer(name) && (synthesized || key !== originArtistKey)) return;
    if (wVenueKey && key === wVenueKey && key !== wArtistKey) return; // venue
    if (synthesized && (key === stripThe(w.name) || key === wArtistKey ||
        key === wVenueKey)) return;
    if (seen.has(key)) return; // dropped candidates never claim their key
    seen.add(key); kept.push(name);
  };
  for (const n of wArtists) consider(n, wArtistKey, false);
  for (const n of lArtists) consider(n, lArtistKey, false);
  if (opts?.includeLoserArtist) {
    const titleAsArtist = l.isFestival && lArtistKey &&
      lArtistKey === stripThe(l.name);
    if (!titleAsArtist) consider(l.artist, lArtistKey, true);
  }
  const titleRemoved = (arr) => arr.reduce((n, x) =>
    n + (typeof x === "string" && titleKeys.has(stripThe(x)) ? 1 : 0), 0);
  const effectiveCount = (copy, arr) => Math.max(0,
    Math.max(Number.isFinite(copy.lineupCount) ? copy.lineupCount : arr.length,
      arr.length) - titleRemoved(arr));
  const preCap = kept.length;
  const artists = kept.slice(0, LINEUP_CAP);
  const lineupCount = Math.max(preCap,
    effectiveCount(w, wArtists), effectiveCount(l, lArtists));
  const lineupSources = [];
  for (const s of [...(Array.isArray(w.lineupSources) ? w.lineupSources : []),
                   ...(Array.isArray(l.lineupSources) ? l.lineupSources : [])])
    if (typeof s === "string" && s !== "" && !lineupSources.includes(s))
      lineupSources.push(s);
  return {
    artists, lineupCount,
    lineupStatus: w.lineupStatus === "partial" || l.lineupStatus === "partial" ||
        preCap > LINEUP_CAP || lineupCount > artists.length ? "partial"
      : artists.length >= 2 ? "listed" : "headliner-only",
    lineupSources,
  };
}
export function unionInto(winner, loser, opts = {}) {
  const w = winner ?? {}, l = loser ?? {};
  let festivalPatch;
  if (opts?.festivalMerge === "vlog-only") {
    festivalPatch = { vlogEligible: Boolean(w.vlogEligible || l.vlogEligible) };
  } else { // monotonic: never downgrades classification
    const festivalSignals = [];
    for (const s of [...(Array.isArray(w.festivalSignals) ? w.festivalSignals : []),
                     ...(Array.isArray(l.festivalSignals) ? l.festivalSignals : [])])
      if (typeof s === "string" && s !== "" && !festivalSignals.includes(s))
        festivalSignals.push(s);
    festivalPatch = {
      isFestival: Boolean(w.isFestival || l.isFestival),
      festivalBasis: w.festivalBasis === "source-type" ||
          l.festivalBasis === "source-type" ? "source-type"
        : w.festivalBasis === "detected" || l.festivalBasis === "detected" ||
          w.isFestival || l.isFestival ? "detected" : "none",
      festivalSignals,
      vlogEligible: Boolean(w.vlogEligible || l.vlogEligible),
      editionYear: w.editionYear ?? l.editionYear,
    };
  }
  return { ...w, ...unionLineup(w, l, opts), ...festivalPatch };
}

// Songkick avatar shape (zz-songkick-white-fix-1805.md): the server
// byte-gates these before serving, so a suspect URL arriving here is
// either verified-real or pre-fix cached. Shape alone cannot tell, so
// it ranks below any non-suspect image and can never beat a real photo
// in merge/dedupe preference; it is inherited only when nothing better
// exists (post-gate verified art keeps showing).
const SK_AVATAR_RE =
  /^\/images\/media\/profile_images\/artists\/\d+\/[a-z]+_avatar(\.[a-z0-9]+)?$/i;
export function isSongkickAvatarSuspect(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" &&
      u.hostname === "images.sk-static.com" &&
      SK_AVATAR_RE.test(u.pathname);
  } catch { return false; }
}
export const imageRank = (url) =>
  !url ? 0 : isSongkickAvatarSuspect(url) ? 1 : 2;

// Shared coord validity (zz-maps-fix-1805 §3.5): both-or-neither,
// finite, in range, neither axis 0. Invalid pair => both nulled.
export const validCoordPair = (lat, lng) =>
  Number.isFinite(lat) && lat !== 0 && Math.abs(lat) <= 90 &&
  Number.isFinite(lng) && lng !== 0 && Math.abs(lng) <= 180;
export const hasGeoPair = (e) => e != null && validCoordPair(e.lat, e.lng);
export const hasCentroidPair = (e) =>
  e != null && validCoordPair(e.centroidLat, e.centroidLng);
// Venue pair excludes a legacy city-centroid-tagged lat/lng (§3.3):
// that pair is centroid, and donates only as centroid.
const venuePairOf = (e) =>
  hasGeoPair(e) && e.geoSource !== "city-centroid" ? e : null;
const centroidPairOf = (e) =>
  hasCentroidPair(e) ? { centroidLat: e.centroidLat, centroidLng: e.centroidLng }
  : hasGeoPair(e) && e.geoSource === "city-centroid"
    ? { centroidLat: e.lat, centroidLng: e.lng } : null;

// Merge two records of the same show. A source-typed festival record wins
// name/artist/lineup/dates; the loser contributes a ticket link or price
// the winner lacks. (Verbatim behavior from the artifact server.)
export function mergeEvents(a, b) {
  const festRank = (e) => (e.festivalBasis === "source-type" ? 0 : e.isFestival ? 1 : 2);
  const winner = festRank(a) <= festRank(b) ? a : b;
  const loser = winner === a ? b : a;
  // Atomic pairs (§3.4): winner's venue pair, else loser's, else
  // null/null — never a splice, never a partial/invalid pair kept.
  const geo = venuePairOf(winner) ?? venuePairOf(loser);
  const centroid = centroidPairOf(winner) ?? centroidPairOf(loser);
  // Place tuple is atomic (PV-45/PV-46, M3 Option A+): venue+city+
  // state+tags come from ONE record — never a venue from one city
  // spliced onto another (Avondale stays Avondale). Prefer a complete
  // (real venue + real city) winner, then a complete loser; otherwise
  // the winner stands (placeholder venue keeps winner locality, no
  // maps link). A complete loser never replaces a DIFFERENT real
  // winner venue merely to gain a city (F05 cost row: winner venue
  // kept, city stays null); it is adopted when the winner venue is
  // placeholder or asserts the same venue (F09).
  const completePlace = (e) =>
    !isPlaceholderVenue(e.venue) && !isPlaceholderVenue(e.city);
  const place = completePlace(winner) || !completePlace(loser) ||
      (!isPlaceholderVenue(winner.venue) &&
        norm(winner.venue) !== norm(loser.venue))
    ? winner : loser;
  const locality = place;
  const venueDonor = place;
  // Contained-name preference: when the two venue strings are one
  // room under a short and a long name (token containment, same city),
  // the merged record carries the more specific name — "Roosevelt
  // Row Marketplace", not "Roosevelt" — whichever record won the
  // place tuple. City/state still come from the place donor (the
  // records agree on locality by construction of this check).
  const mergedVenue =
    typeof loser.venue === "string" && typeof winner.venue === "string" &&
    loser.venue.length > winner.venue.length &&
    norm(winner.city) === norm(loser.city) &&
    venueSimilar(venueTokens(winner.venue), venueTokens(loser.venue))
      ? loser.venue
      : venueDonor.venue;
  // Lineup union + monotonic festival patch (1800 sections 4/5); the core's
  // scoped title rule replaces the old post-hoc name/artist filter, so a
  // detected festival's real headliner survives. Transplants below never
  // overwrite the four lineup or five festival fields.
  const merged = unionInto(winner, loser);
  const swapTicketUrl =
    winner.festivalBasis === "source-type" &&
    (loser.source === "Ticketmaster" || loser.source === "StubHub");
  const ticketUrl = swapTicketUrl ? loser.url : winner.url;
  // ticketSource travels with the (possibly swapped) ticket URL so the
  // CTA and saved-record validation name the seller the link goes to,
  // never the listing source (zz-hybrid-record-1900 B1/S2).
  const ticketSource = swapTicketUrl
    ? loser.ticketSource ?? loser.source ?? null
    : winner.ticketSource ?? winner.source ?? null;
  // Cost tuple is atomic (H1): price+priceSource+priceUrl+priceFrom all
  // come from ONE donor, keyed on who has the price — a winner price
  // with null source/url must never borrow the loser's seller/link.
  const priceDonor = winner.price != null ? winner : loser;
  // Sold-out state likewise carries its donor (H2), tri-state like the
  // artifact: true > false > null. Null+null stays null — never invent
  // an affirmative not-sold-out claim neither source made.
  const soldOutDonor = winner.soldOut === true ? winner
    : loser.soldOut === true ? loser : null;
  // Age policy likewise carries its donor: the winner's source-stated
  // policy wins; a silent winner takes the loser's stated one. Null when
  // neither source stated one — never invented.
  const ageDonor = winner.ageRestriction ? winner
    : loser.ageRestriction ? loser : null;
  // Door note likewise carries its donor (per-show, source-stated,
  // verbatim sentence from the listing text; layer 1, 2026-12-29).
  const doorDonor = winner.doorNote ? winner
    : loser.doorNote ? loser : null;
  // Venue website seed likewise carries its donor: the click-crawl
  // passes it to the venue-info read as the official-site hint for
  // non-registry venues (2026-12-29). The server re-validates it.
  const venueUrlDonor = winner.venueUrl ? winner
    : loser.venueUrl ? loser : null;
  // Credited-source union (zz-coverage-persource-spec §3.2): internal
  // _srcs tags the shim stamps at envelope admission (envelope lane,
  // never the row's own source string) union across winner/loser so a
  // merged-away lane still counts as present. Missing/non-array =>
  // no credit; never inferred from e.source, so untagged direct
  // dedupeEvents callers get no fabricated credit. The shim strips
  // _srcs before the result payload; it must never reach Saved/logs.
  const srcs = [...new Set(
    [a, b].flatMap((e) => (Array.isArray(e._srcs) ? e._srcs : []))
      .filter((s) => typeof s === "string" && s !== ""),
  )];
  // Alternate ticket link: a distinct losing ticket URL survives the
  // merge as a labeled alternate instead of being dropped (the SEO
  // dedupe in lib/seo-pages.js keeps the same pair of fields). An alt
  // minted by an earlier merge carries through. Absent when there is
  // no second link — never fabricated.
  const altTicket =
    loser.url && loser.url !== ticketUrl
      ? { altUrl: loser.url, altTicketSource: loser.ticketSource ?? loser.source ?? null }
      : winner.altUrl && winner.altUrl !== ticketUrl
        ? { altUrl: winner.altUrl, altTicketSource: winner.altTicketSource ?? null }
        : loser.altUrl && loser.altUrl !== ticketUrl
          ? { altUrl: loser.altUrl, altTicketSource: loser.altTicketSource ?? null }
          : null;
  return {
    ...merged,
    _srcs: srcs,
    url: ticketUrl,
    ticketSource,
    ...(altTicket ?? {}),
    image: imageRank(loser.image) > imageRank(winner.image)
      ? loser.image : winner.image ?? loser.image,
    time: winner.time ?? loser.time,
    endDate: winner.endDate ?? loser.endDate,
    venue: mergedVenue ?? null,
    city: locality.city ?? null,
    state: locality.state ?? null,
    lat: geo ? geo.lat : null,
    lng: geo ? geo.lng : null,
    centroidLat: centroid ? centroid.centroidLat : null,
    centroidLng: centroid ? centroid.centroidLng : null,
    // Provenance tags follow their label/pair donor; junk/missing null.
    // "defaulted" remains readable for legacy records; adapters no
    // longer emit it (backfill removed, §5.2).
    citySource: locality.city &&
        ["asserted", "normalized", "defaulted"].includes(locality.citySource)
      ? locality.citySource : null,
    stateSource: locality.state &&
        ["asserted", "defaulted"].includes(locality.stateSource)
      ? locality.stateSource : null,
    geoSource: geo && geo.geoSource === "venue" ? "venue" : null,
    // Distance claim only with the winner's own venue pair.
    distanceMiles: geo === winner ? winner.distanceMiles ?? null : null,
    price: priceDonor.price ?? null,
    priceSource: priceDonor.price != null ? priceDonor.priceSource ?? null : null,
    priceUrl: priceDonor.price != null ? priceDonor.priceUrl ?? null : null,
    priceFrom: priceDonor.priceFrom ?? true,
    soldOut: soldOutDonor ? true
      : winner.soldOut === false || loser.soldOut === false ? false : null,
    soldOutSource: soldOutDonor ? soldOutDonor.soldOutSource ?? null : null,
    ageRestriction: ageDonor ? ageDonor.ageRestriction : null,
    ageRestrictionSource: ageDonor ? ageDonor.ageRestrictionSource ?? null : null,
    doorNote: doorDonor ? doorDonor.doorNote : null,
    doorNoteSource: doorDonor ? doorDonor.doorNoteSource ?? null : null,
    venueUrl: venueUrlDonor ? venueUrlDonor.venueUrl : null,
  };
}

const SOURCE_RANK = { Songkick: 0, Dice: 1, Ticketmaster: 2, TicketWeb: 2, StubHub: 3, JamBase: 4, Eventbrite: 5, "Venue calendars": 6 };

const venueTokens = (v) =>
  isPlaceholderVenue(v) ? new Set()
  : new Set(norm(v).split(" ").filter((t) => t.length > 2 && !["the","music","theatre","theater","hall","center","centre","arena","stadium","pavilion","amphitheatre","amphitheater"].includes(t)));

// Venue-name similarity for dedupe: token Jaccard >= 0.4, OR full
// containment — every token of the shorter name appears in the
// longer ("Roosevelt" inside "Roosevelt Row Marketplace": JamBase
// truncates to the short name where Songkick carries the full one,
// and 1/3 Jaccard fell under the threshold, splitting one show into
// two listings, 2027-01-01). Containment is only ever consulted
// where artist + date + near start time already agree (pass 1
// compatible / pass 2's artist checks), so it cannot pull two
// different shows together on its own.
const venueSimilar = (vt1, vt2) => {
  if (!vt1.size || !vt2.size) return false;
  const [small, large] = vt1.size <= vt2.size ? [vt1, vt2] : [vt2, vt1];
  if ([...small].every((t) => large.has(t))) return true;
  const inter = [...vt1].filter((t) => vt2.has(t)).length;
  const union = new Set([...vt1, ...vt2]).size;
  return union > 0 && inter / union >= 0.4;
};

export function dedupeEvents(events) {
  // Pass 1: same artist+date is necessary but NOT sufficient — two real
  // shows that night (different venue, matinee+evening, different city)
  // must both survive. Within an artist|date bucket, merge only records
  // compatible on venue, time, and locality; pass 2 remains the fuzzy net
  // for cross-source listings of one show. (F1, zz-id-collision-1705.)
  const timeMins = (t) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t ?? ""));
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const compatible = (a, b) => {
    const sa = String(a.state ?? "").trim().toUpperCase();
    const sb = String(b.state ?? "").trim().toUpperCase();
    if (sa && sb && sa !== sb) return false;
    const ta = timeMins(a.time);
    const tb = timeMins(b.time);
    if (ta !== null && tb !== null && Math.abs(ta - tb) > 90) return false;
    if (isPlaceholderVenue(a.venue) || isPlaceholderVenue(b.venue)) {
      // Unannounced venue bridges only within one city (suburb filing
      // keeps the real venue name, so it merges via the venue path).
      const ca = norm(a.city);
      const cb = norm(b.city);
      // Null city is unknown, not same-city (§5.4).
      return Boolean(ca) && ca === cb;
    }
    if (norm(canonicalVenueName(a.venue)) === norm(canonicalVenueName(b.venue))) return true;
    return venueSimilar(venueTokens(a.venue), venueTokens(b.venue));
  };
  // Widened identity key (artifact parity, zz-eventbrite/dice-state-1725):
  // artist|date|venue|90-min bucket|city|state. An exact-key survivor is
  // preferred; compatible() remains the fallback so suburb filing
  // (Phoenix/Avondale, same venue), TBA venue, venue-name variants, and
  // doors-vs-showtime drift across a bucket boundary still merge — the
  // literal key alone would split those (zz-dedupe-pass1-applied-1850).
  const showKey = (e) => {
    const mins = timeMins(e.time);
    return [stripThe(e.artist), e.date, norm(canonicalVenueName(e.venue)),
      mins === null ? "notime" : Math.floor(mins / 90),
      norm(e.city), String(e.state ?? "").trim().toUpperCase()].join("|");
  };
  const rankOf = (e) => SOURCE_RANK[e.source] ?? 9;
  // Rank 5 (Eventbrite) is excluded from image preference: its organizer
  // art must never promote a title-as-artist record over a richer
  // imageless record. mergeEvents still inherits the photo onto the
  // winner, so nothing is lost. Same-source (5 vs 5) keeps preference.
  const prefImageRank = (e, other) =>
    rankOf(e) === 5 && rankOf(other) !== 5 ? 0 : imageRank(e.image);
  const byKey = new Map(); // artist|date -> survivor records (1+ shows)
  for (const e of events) {
    const key = `${stripThe(e.artist)}|${e.date}`;
    const bucket = byKey.get(key) ?? [];
    // Exact key only when it carries venue or city identity; two
    // null-venue/null-city records are not thereby the same show.
    let idx = norm(e.venue) || norm(e.city)
      ? bucket.findIndex((s) => showKey(s) === showKey(e)) : -1;
    if (idx === -1) idx = bucket.findIndex((s) => compatible(s, e));
    if (idx === -1) {
      bucket.push(e);
      byKey.set(key, bucket);
      continue;
    }
    const existing = bucket[idx];
    const winner =
      e.festivalBasis === "source-type" && existing.festivalBasis !== "source-type"
        ? e
        : existing.festivalBasis === "source-type" && e.festivalBasis !== "source-type"
          ? existing
          : prefImageRank(e, existing) > prefImageRank(existing, e) ||
              (prefImageRank(e, existing) === prefImageRank(existing, e) &&
                rankOf(e) < rankOf(existing))
            ? e
            : existing;
    const loser = winner === e ? existing : e;
    bucket[idx] = mergeEvents(winner, loser);
  }
  // Second pass: same date + similar venue + shared distinctive artist
  // token = same show listed differently across sources.
  const GENERIC = new Set(["the","and","with","featuring","feat","tour","live","christmas","presents","official","night","show","concert","music","festival","fest","band","brothers","sisters","experience","world","usa","america","holiday","special","evening"]);
  const artistTokens = (a) => norm(a).split(" ").filter((t) => t.length >= 4 && !GENERIC.has(t));
  const merged = [];
  for (const e of [...byKey.values()].flat().sort(
    (a, b) => (SOURCE_RANK[a.source] ?? 9) - (SOURCE_RANK[b.source] ?? 9),
  )) {
    const dup = merged.find((m) => {
      // Same-name cities in different states are different shows; never
      // let pass 2 undo pass 1's locality discrimination.
      const sm = String(m.state ?? "").trim().toUpperCase();
      const se = String(e.state ?? "").trim().toUpperCase();
      if (sm && se && sm !== se) return false;
      const festPair = m.festivalBasis === "source-type" || e.festivalBasis === "source-type";
      const overlap = m.date <= (e.endDate ?? e.date) && e.date <= (m.endDate ?? m.date);
      if (festPair && overlap) {
        const after = (x) => /afterparty|after party|aftershow|after show/i.test(x.name);
        if (after(m) !== after(e)) return false;
        const nameTokens = (x) =>
          new Set(norm(x.name).split(" ").filter((t) => t.length >= 4 && !GENERIC.has(t)));
        const nt1 = nameTokens(m);
        if ([...nameTokens(e)].some((t) => nt1.has(t))) return true;
        if (venueSimilar(venueTokens(m.venue), venueTokens(e.venue))) {
          const mActs = new Set((m.artists ?? []).map(stripThe));
          if ((e.artists ?? []).some((a) => mActs.has(stripThe(a)))) return true;
          if (mActs.has(stripThe(e.artist)) || (e.artists ?? []).some((a) => stripThe(a) === stripThe(m.artist))) return true;
        }
        return false;
      }
      if (m.date !== e.date) return false;
      const tribute = (x) => /tribute|salute to|music of|plays the/i.test(x.name);
      if (tribute(m) !== tribute(e)) return false;
      if (m.isFestival !== e.isFestival && (m.endDate || e.endDate)) return false;
      if (m.time && e.time) {
        const toMin = (t) => {
          const [h = 0, min = 0] = t.split(":").map(Number);
          return h * 60 + min;
        };
        if (Math.abs(toMin(m.time) - toMin(e.time)) > 90) return false;
      }
      if (!venueSimilar(venueTokens(m.venue), venueTokens(e.venue))) return false;
      const at1 = new Set(artistTokens(m.artist));
      if (artistTokens(e.artist).some((t) => at1.has(t))) return true;
      const mArtists = new Set((m.artists ?? []).map(stripThe));
      if ((e.artists ?? []).some((a) => mArtists.has(stripThe(a)))) return true;
      return stripThe(m.name) === stripThe(e.artist) || stripThe(e.name) === stripThe(m.artist);
    });
    if (dup) Object.assign(dup, mergeEvents(dup, e));
    else merged.push({ ...e });
  }
  // Effective-date sort (artifact parity): an ongoing multi-day
  // event sorts as today, not its past start date.
  const today = new Date().toLocaleDateString("en-CA");
  const eff = (e) => e.endDate && e.date < today && today <= e.endDate ? today : e.date;
  return merged.sort((a, b) => {
    const da = eff(a), db = eff(b);
    return da === db ? (a.time ?? "").localeCompare(b.time ?? "") : da.localeCompare(db);
  },
  );
}
