// Generic-artist gate — shared pure primitives (zz-generic-gate-
// strengthen-1755.md §§1-4, hosting port §7.1). Fetch-free, web-
// standard only; lib/itunes.js and lib/photos.js import this and
// must not re-implement any part (no private stoplists/length tests).
//
// Invariant: a wrong-artist track, genre, artwork, or face is worse
// than none. Every rule fails closed; coverage loss on generic-
// shaped names is intended. This tree has ONE catalog source
// (iTunes; Deezer flag-gated off pending permission), so a generic-
// tier name cannot corroborate here and must return empty/null —
// do not manufacture corroboration from within iTunes, Wikipedia,
// or search links. If a second catalog source is legitimately
// added, admitSources() below applies unchanged.
// Parity: lib/generic-gate.vectors.json is the shared vector file
// (§7.3); a stoplist edit landing in one tree only must fail the
// other tree's test run. Extend stoplists, never shrink silently.

// Bump on every gate change; cached gated results carrying a stale
// version must be treated as a miss (validateGateEnvelope, §6.2-6.3).
export const GATE_VERSION = 1;

const words = (s) => new Set(s.split(/\s+/).filter(Boolean));

// --- Normalization -------------------------------------------------
// Artist names: diacritics stripped, "&" folds to "and", feat. tail
// cut, punctuation collapsed, leading "the" dropped (stripThe+norm).
export const normArtistName = (s) =>
  String(s ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " and ")
    .replace(/\b(feat|featuring|ft)\b.*$/, "")
    .replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/^the /, "");

// Titles (§1.1): norm plus drop bracketed/parenthesized suffixes and
// trailing qualifiers, drop leading "the". Two titles corroborate
// only on exact normalized equality — never fuzzy/substring.
export const normalizeTitle = (s) =>
  String(s ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " and ")
    .replace(/\([^)]*\)/g, " ").replace(/\[[^\]]*\]/g, " ")
    .replace(/\b(feat|featuring|ft)\b.*$/, "")
    .replace(/\s*-\s*(remaster.*|live.*|remix.*|radio edit.*|single version.*|deluxe.*|explicit.*|clean.*)$/, "")
    .replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/^the /, "");

// --- Stoplists -----------------------------------------------------
// §4.2 expanded name stoplist (existing 14 + minimum additions).
export const NAME_STOPLIST = words(`
  masquerade home love ghost echo nova atlas orion phoenix summer winter
  midnight paradise harmony mirage illusion fantasy dream memory shadow
  silence whisper thunder lightning storm ocean river mountain desert
  forest garden island harbor beacon compass anchor arrow blade crown
  diamond emerald ruby pearl velvet satin marble crystal amber ivory
  scarlet violet indigo azure crimson golden silver copper iron steel
  stone flame ember ash smoke mist fog rain snow frost breeze tide wave
  shore cliff canyon valley summit horizon zenith eclipse comet meteor
  nebula galaxy cosmos orbit lunar solar stellar astral cosmic electric
  magnetic static neon laser prism mirror window doorway staircase
  cathedral temple chapel palace castle tower bridge lighthouse carousel
  carnival festival parade circus theatre theater cinema museum library
  school college academy society collective assembly gathering reunion
  holiday vacation journey voyage adventure escape freedom liberty justice
  mercy grace faith hope charity virtue honor glory victory triumph legend
  myth fable saga chronicle anthem ballad lullaby serenade symphony melody
  rhythm tempo cadence chorus refrain verse lyric poetry prose novel story
  tale diary letter postcard photograph portrait silhouette reflection
  llama alpaca panda koala tiger lion wolf fox bear eagle falcon raven
  crow owl sparrow robin finch willow juniper cedar maple birch aspen
  poppy iris lily rose jasmine magnolia orchid lotus fern moss sage basil
  mint pepper ginger honey sugar candy caramel vanilla cinnamon saffron
  north south east west central coastal alpine arctic tropic equator
  meridian latitude longitude border frontier outpost haven sanctuary
  refuge oasis lagoon delta tundra savanna prairie steppe glacier volcano
  cavern grotto meadow orchard vineyard pasture highland lowland midland
  heartland homeland motherland fatherland twilight dusk dawn sunrise
  sunset daybreak nightfall solstice equinox season spring autumn fall
  january february march april may june july august september october
  november december monday tuesday wednesday thursday friday saturday
  sunday yesterday tomorrow today tonight forever eternity infinity moment
  instant second minute hour decade century millennium era epoch age youth
  childhood equip national`);

// Everyday common words (classifier two-token rule + title strength).
// Deliberately excludes surname-shaped tokens (lake, smith, brown…):
// first-name + surname-shaped stays distinctive (§4.3, Chris Lake).
export const COMMON_WORDS = words(`
  lazy indian american british english french german royal grand great
  little big small young old new blue red black white green yellow pink
  purple orange grey gray dark light bright wild free happy sad lonely
  sweet bitter crazy perfect beautiful strong higher alive falling rising
  broken lost found gone away back over under again always never sometimes
  heart soul mind body fire gold silver diamond angel devil monster animal
  hero queen king princess baby darling lover friend friends stranger
  somebody nobody everybody anything everything nothing something feeling
  feelings emotion desire temptation obsession addiction surrender memories
  pictures letters stories song music dance dancing party celebrate power
  energy move control together alone run running fly flying breathe believe
  survive sorry goodbye hello wait dream dreams light darkness summer
  winter midnight paradise heaven hell rain ocean river mountain sky stars
  moon sun shine burn burning stay home love free forever tonight dream
  banana apple table chair house road street city town country world life
  death birth blood tears smile kiss touch skin bones spirit ghost echo
  waves lights hearts dreams boys girls kids days nights years time place
  thing things way ways man woman men women boy girl child children people
  good bad best worst first last next long short high low deep shallow
  hard soft rough smooth hot cold warm cool wet dry fast slow loud quiet
  silent golden crystal velvet electric cosmic lunar solar neon static
  magic magical mystery secret hidden sacred holy divine eternal endless
  infinite absolute ultimate supreme prime major minor central general
  special regular normal natural artificial digital analog virtual real
  true false right wrong left right front behind beside between among
  within without across through around about above below before after
  during since until while when where which what who whom whose why how
  all any some none each every other another same different own whole
  half double single triple once twice always often rarely seldom ever
  never already still yet just even also only very too quite rather
  pretty fairly really truly actually basically literally simply merely`);

const FIRST_NAMES = words(`
  chris james john robert michael william david richard joseph thomas
  charles mary patricia jennifer linda elizabeth barbara susan jessica
  sarah karen nancy lisa betty margaret sandra ashley kimberly emily
  michelle amanda melissa deborah stephanie rebecca laura sharon cynthia
  kathleen amy angela shirley anna brenda pamela emma nicole helen samantha
  katherine christine debra rachel carolyn janet ruth maria olivia heather
  diane julie joyce virginia victoria kelly christina lauren joan evelyn
  judith andrea hannah megan cheryl jacqueline martha madison teresa gloria
  sara janice grace julia judy theresa rose beverly denise marilyn amber
  danielle abigail brittany diana natalie sophia alexis lori kayla jane
  maryjane fred george frank paul mark donald steven andrew kenneth joshua
  kevin brian timothy ronald jason jeffrey ryan jacob gary nicholas eric
  jonathan stephen larry justin scott brandon benjamin samuel gregory
  alexander patrick jack dennis jerry tyler aaron jose adam nathan henry
  douglas zachary kyle noah ethan jeremy harold keith christian roger
  arthur lawrence austin sean gerald carl jordan bryan billy bruce gabriel
  logan alan juan albert willie philip wayne ralph roy eugene randy vincent
  russell elijah louis bobby johnny bradley simon luke adam liam oliver
  mateo levi ezra asher caleb isaac owen leo elias silas felix hugo ivan
  omar yusuf ahmed mohammed ali hassan ibrahim priya ananya arjun rohan
  wei fang lei na min jun tao kenji yuki hiroshi sato takashi wei chen`);

// §4.1.4 productive pattern: common + generic noun.
const GENERIC_NOUNS = words(`
  school club society collective project band boys girls kids hearts waves
  lights dreams brothers sisters experience orchestra ensemble choir quartet
  trio duo group company association union league crew gang posse family
  parade festival carnival circus theatre theater cinema museum library
  academy college gathering reunion assembly holiday vacation journey`);

const STOPWORDS = words(`the of a an and in on to for with at by from as is it its my your his her our their me you we they he she i`);

// §2.2 common-title stoplist seed (exact normalized titles).
export const COMMON_TITLE_STOPLIST = new Set([
  ...words(`intro outro interlude prelude skit untitled demo reprise overture
    finale home love stay fire gold alive free falling forever tonight
    yesterday tomorrow dream dreams heart light dark darkness run running
    fly flying higher stronger beautiful perfect sorry goodbye hello wait
    breathe believe survive hero angel devil ghost monster animal wild young
    summer winter midnight paradise heaven hell rain thunder lightning ocean
    river mountain sky stars moon sun shine burn burning broken lost found
    gone away back over under again always never sometimes crazy sweet bitter
    lonely alone together control power energy move dance dancing party
    celebrate freedom hope faith glory victory champion legend icon queen
    king princess baby honey darling lover friend friends stranger somebody
    nobody everybody anything everything nothing something feeling feelings
    emotion desire temptation obsession addiction surrender escape memories
    photograph pictures letters story stories song music rhythm melody
    harmony symphony lullaby serenade ballad anthem`),
  "bonus track", "hidden track",
  "my love", "your love", "true love", "first love", "last dance",
  "all night", "all day", "one more time", "take me home", "come home",
  "going home", "back home", "hold on", "let go", "let it go", "wake up",
  "stand up", "get up", "fall down", "break free", "run away", "fly away",
  "fade away", "slip away", "drift away", "walk away", "turn away",
  "look away", "stay with me", "stay alive", "stay strong", "be mine",
  "be yourself", "be free", "be happy", "be strong", "feel alive",
  "feel free", "feel good", "feeling good", "feeling alive", "good vibes",
  "good times", "good life", "good night", "good morning", "happy birthday",
  "merry christmas", "silent night", "white christmas", "last christmas",
  "new beginning", "new day", "new life", "new world", "brave new world",
  "whole world", "my world", "your world", "end of the world",
  "edge of the world", "top of the world", "king of the world",
]);

// --- Classifier (§4) -----------------------------------------------
const commonish = (t) =>
  NAME_STOPLIST.has(t) || COMMON_WORDS.has(t) || GENERIC_NOUNS.has(t);

export function classifyArtistName(artist) {
  const raw = String(artist ?? "").trim();
  const n = normArtistName(raw);
  const generic = (reason) => ({ tier: "generic", reasons: [reason] });
  if (!n || !/[a-z]/.test(n)) return generic("empty_or_nondistinctive");
  const tokens = n.split(" ");
  if (tokens.length === 1) {
    const t = tokens[0];
    if (t.length <= 5) return generic("single_token_short"); // CECE/DONK/Equip/Llama
    if (NAME_STOPLIST.has(t) || COMMON_WORDS.has(t)) return generic("single_token_common_word");
    // All-caps acronym shape, no vowel (6-letter case; ≤5 above).
    if (/^[A-Z]{6}$/.test(raw) && !/[AEIOU]/.test(raw)) return generic("acronym_shape");
    // Exact reduplication (CeCe-class, longer forms).
    if (t.length >= 6 && t.length % 2 === 0 && t.slice(0, t.length / 2) === t.slice(t.length / 2))
      return generic("reduplication");
    return { tier: "distinctive", reasons: ["coined_single_token"] };
  }
  if (tokens.length === 2) {
    const [a, b] = tokens;
    if (GENERIC_NOUNS.has(a) || GENERIC_NOUNS.has(b)) {
      const other = GENERIC_NOUNS.has(a) ? b : a;
      if (commonish(other) || FIRST_NAMES.has(other)) return generic("common_plus_generic_noun");
    }
    if (commonish(a) && commonish(b)) return generic("two_common_tokens");
    if (FIRST_NAMES.has(a) && FIRST_NAMES.has(b)) return generic("two_first_names");
    // First name counts as common only against a §4.2 concept/place/
    // animal token — not a surname-shaped one (Chris Lake, §4.3).
    if ((FIRST_NAMES.has(a) && NAME_STOPLIST.has(b)) ||
        (FIRST_NAMES.has(b) && NAME_STOPLIST.has(a)))
      return generic("first_name_plus_common_word");
    return { tier: "distinctive", reasons: ["two_token_distinctive"] };
  }
  // ≥3 tokens: generic only for an all-common phrase carrying a
  // generic noun (Indian School Band); Earth, Wind & Fire stays
  // distinctive. Fail-closed direction only.
  if (tokens.every((t) => commonish(t) || STOPWORDS.has(t)) &&
      tokens.some((t) => GENERIC_NOUNS.has(t)))
    return generic("common_phrase_generic_noun");
  return { tier: "distinctive", reasons: ["multi_token_distinctive"] };
}

export const isGenericArtistName = (artist) =>
  classifyArtistName(artist).tier === "generic";

// --- Title strength (§2) -------------------------------------------
// Title-common is its own axis: NAME_STOPLIST concept words
// (illusion, harbor, meadow) are not automatically title-common —
// "act of illusion" must stay strong (§2.1 Masquerade example).
const titleTokenCommon = (t) =>
  STOPWORDS.has(t) || COMMON_WORDS.has(t) || COMMON_TITLE_STOPLIST.has(t);

export function isCommonTitle(title) {
  return titleStrength(title) === "common";
}

export function titleStrength(title) {
  const n = normalizeTitle(title);
  if (!n) return "common";
  if (COMMON_TITLE_STOPLIST.has(n)) return "common";
  const tokens = n.split(" ");
  if (tokens.length === 1) {
    const t = tokens[0];
    if (t.length <= 6 || titleTokenCommon(t)) return "common";
    return "distinctive"; // coined single token: never strong alone
  }
  const content = tokens.filter((t) => !STOPWORDS.has(t));
  if (!content.length || content.every(titleTokenCommon)) return "common";
  const longNonCommon = content.filter((t) => t.length >= 4 && !titleTokenCommon(t));
  if (!longNonCommon.length) return "common";
  // Strong: ≥3 tokens, length ≥12, ≥1 long non-common token. (The
  // spec's example "act of illusion" is strong; "of" counts as a
  // token there, so token count is over all normalized tokens.)
  if (tokens.length >= 3 && n.length >= 12) return "strong";
  if (n.length >= 8) return "distinctive";
  return "common"; // too short to corroborate: fail closed
}

// --- Corroboration / admission (§3) --------------------------------
export const CATALOG_SOURCES = new Set(["itunes", "deezer"]);
const sourceKey = (s) => String(s ?? "").trim().toLowerCase();

function titleSets(perSourceTitles) {
  const entries = perSourceTitles instanceof Map
    ? [...perSourceTitles.entries()]
    : Object.entries(perSourceTitles ?? {});
  const out = new Map();
  for (const [source, titles] of entries) {
    const set = new Map(); // normalized -> strength (common removed)
    for (const t of titles ?? []) {
      const n = normalizeTitle(t);
      if (!n || set.has(n)) continue;
      const strength = titleStrength(n);
      if (strength !== "common") set.set(n, strength);
    }
    out.set(sourceKey(source), set);
  }
  return out;
}

function sharedTitles(a, b) {
  const shared = [];
  for (const [title, strength] of a) if (b.has(title)) shared.push({ title, strength });
  return shared;
}
// Edge iff ≥2 non-common shared titles, or ≥1 strong (§3.1; a strong
// title also counts toward the 2-title threshold).
const isEdge = (shared) =>
  shared.length >= 2 || shared.some((s) => s.strength === "strong");

export function corroborationEdges(perSourceTitles) {
  const sets = titleSets(perSourceTitles);
  const edges = new Map([...sets.keys()].map((s) => [s, new Set()]));
  const sources = [...sets.keys()];
  for (let i = 0; i < sources.length; i++)
    for (let j = i + 1; j < sources.length; j++) {
      if (isEdge(sharedTitles(sets.get(sources[i]), sets.get(sources[j])))) {
        edges.get(sources[i]).add(sources[j]);
        edges.get(sources[j]).add(sources[i]);
      }
    }
  return edges;
}

// Admission (§3.3): a source is admitted iff it has an edge to
// another source and at least one endpoint is a catalog source
// (SoundCloud↔Bandcamp alone admits neither). Release is least-
// privilege: ≥2 shared titles = full set; exactly 1 strong =
// corroborated title(s) only. Same-stranger residual is accepted,
// not solved (§3.3.5) — admission proves sources agree, not that
// they mean the billed act.
export function admitSources(perSourceTitles) {
  const sets = titleSets(perSourceTitles);
  const sources = [...sets.keys()];
  const admitted = new Map(); // source -> {partners, release, titles}
  let sawCommonOnly = false, sawNonCatalogEdge = false;
  // Common-only detection needs raw shared titles incl. common.
  const rawEntries = perSourceTitles instanceof Map
    ? [...perSourceTitles.entries()] : Object.entries(perSourceTitles ?? {});
  const rawSets = new Map(rawEntries.map(([s, ts]) => [
    sourceKey(s), new Set([...(ts ?? [])].map(normalizeTitle).filter(Boolean)),
  ]));
  for (let i = 0; i < sources.length; i++)
    for (let j = i + 1; j < sources.length; j++) {
      const [a, b] = [sources[i], sources[j]];
      const shared = sharedTitles(sets.get(a), sets.get(b));
      if (!isEdge(shared)) {
        const rawShared = [...(rawSets.get(a) ?? [])].filter((t) => rawSets.get(b)?.has(t));
        if (rawShared.length && rawShared.every((t) => titleStrength(t) === "common"))
          sawCommonOnly = true;
        continue;
      }
      if (!CATALOG_SOURCES.has(a) && !CATALOG_SOURCES.has(b)) {
        sawNonCatalogEdge = true;
        continue;
      }
      const release = shared.length >= 2 ? "full" : "corroborated_only";
      for (const [src, partner] of [[a, b], [b, a]]) {
        const prev = admitted.get(src);
        if (!prev || (prev.release !== "full" && release === "full"))
          admitted.set(src, { partners: [partner], release, titles: shared.map((s) => s.title) });
        else if (!prev.partners.includes(partner)) prev.partners.push(partner);
      }
    }
  const admittedList = [...admitted.keys()];
  const reason = admittedList.length ? "generic_admitted"
    : sawNonCatalogEdge ? "generic_non_catalog_pair_only"
    : sawCommonOnly ? "generic_common_title_only"
    : "generic_uncorroborated_all_sources";
  return {
    admitted: admittedList,
    admission: Object.fromEntries(admitted),
    reason,
  };
}

// Uniqueness guard (§3.2): a title corroborating two same-name
// candidates in one source is evidence for neither. Returns the
// index of the uniquely corroborated candidate, or -1.
export function uniquelyCorroboratedCandidate(candidateTitleLists, referenceTitles) {
  const ref = titleSets({ ref: referenceTitles }).get("ref");
  const hits = [];
  (candidateTitleLists ?? []).forEach((titles, i) => {
    const set = titleSets({ c: titles }).get("c");
    if (isEdge(sharedTitles(set, ref))) hits.push(i);
  });
  return hits.length === 1 ? hits[0] : -1;
}

// Cache envelope validation (§§6.2-6.3, 7.2): classify first; a
// generic-tier envelope with stale gateVersion, no admitted
// sources, or no catalog source among them is a miss. Cache may
// skip network; it may never skip the classifier.
export function validateGateEnvelope(envelope, artist) {
  if (!envelope || typeof envelope !== "object") return false;
  if (envelope.gateVersion !== GATE_VERSION) return false;
  if (!isGenericArtistName(artist)) return true;
  const admitted = Array.isArray(envelope.admittedSources) ? envelope.admittedSources : [];
  return admitted.some((s) => CATALOG_SOURCES.has(sourceKey(s)));
}
