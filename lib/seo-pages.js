// SEO city guides + artist/venue share pages: server-rendered at
// request time from live source lanes (shared city cache first, live
// fan-out on miss in api/not-found.js). No hardcoded events, no
// personal data, no new serverless functions (rides api/not-found.js).
//
// Quality gates (2026-12-21 audit, encore-brand/seo/04): a page is
// indexable only when BOTH layers are alive — unique editorial that
// passes the swap test (lib/seo-content.js) AND enough distinct
// music events after dedupe + non-concert removal. Otherwise the
// page still serves users with noindex,follow and stays out of the
// sitemap. Degraded data is labeled and noindexed, never silently
// presented as complete; a minority of stale/missing source lanes
// is labeled but no longer hides a whole city (2026-12-22, Kim
// approved) when the fresh lanes are recent and counts pass.
// Counts shown are always the
// post-dedupe, music-only counts, matching the visible rows.
import { affiliateHref, affiliateConfigFromEnv, PAID_LINK_DISCLOSURE } from "./affiliate.js";
import { parseHttpsUrl, OFFER_HOSTS } from "./zz-source-adapters.js";
import { CITY_GUIDES } from "./seo-content.js";
import { isGenericArtistName } from "./generic-gate.js";
import { canonicalVenue, venueInfoFor } from "./venue-calendars.js";
import { mergeVenueInfo } from "./venue-info.js";
import { SOCIAL_LINKS, SOCIAL_ORG_JSONLD } from "./encore-social.js";
const SOCIAL_ORG_JSONLD_WITH_ID={"@id":"https://encoreroo.com/#org",...SOCIAL_ORG_JSONLD};

export const CITIES = {
  phoenix: { slug:"phoenix", name:"Phoenix", state:"AZ", lat:"33.45", lng:"-112.07", tz:"America/Phoenix", near:["tucson","albuquerque","denver"] },
  louisville: { slug:"louisville", name:"Louisville", state:"KY", lat:"38.25", lng:"-85.76", tz:"America/Kentucky/Louisville", near:["cincinnati","denver","phoenix"] },
  denver: { slug:"denver", name:"Denver", state:"CO", lat:"39.74", lng:"-104.99", tz:"America/Denver", near:["colorado-springs","albuquerque","phoenix"] },
  // Tier 1 rollout (audit file 03): routes exist for users from day
  // one; indexability is earned per-render by the gates below, so a
  // thin week (e.g. Christmas) is noindex and a normal week that
  // clears the thresholds becomes indexable without a deploy.
  tucson: { slug:"tucson", name:"Tucson", state:"AZ", lat:"32.22", lng:"-110.97", tz:"America/Phoenix", near:["phoenix","albuquerque","denver"] },
  cincinnati: { slug:"cincinnati", name:"Cincinnati", state:"OH", lat:"39.10", lng:"-84.51", tz:"America/New_York", near:["louisville","denver","phoenix"] },
  "colorado-springs": { slug:"colorado-springs", name:"Colorado Springs", state:"CO", lat:"38.83", lng:"-104.82", tz:"America/Denver", near:["denver","albuquerque","phoenix"] },
  albuquerque: { slug:"albuquerque", name:"Albuquerque", state:"NM", lat:"35.08", lng:"-106.65", tz:"America/Denver", near:["phoenix","tucson","denver"] },
  // Tier 2 rollout (2026-12-21): biggest search markets with the
  // deepest verified venue-calendar feeds in the registry
  // (Portland 6, Philadelphia 4, Washington 4, Atlanta 3).
  portland: { slug:"portland", name:"Portland", state:"OR", lat:"45.52", lng:"-122.68", tz:"America/Los_Angeles", near:["denver","phoenix","albuquerque"] },
  atlanta: { slug:"atlanta", name:"Atlanta", state:"GA", lat:"33.75", lng:"-84.39", tz:"America/New_York", near:["louisville","cincinnati","washington-dc"] },
  philadelphia: { slug:"philadelphia", name:"Philadelphia", state:"PA", lat:"39.95", lng:"-75.16", tz:"America/New_York", near:["washington-dc","cincinnati","louisville"] },
  "washington-dc": { slug:"washington-dc", name:"Washington", state:"DC", lat:"38.91", lng:"-77.04", tz:"America/New_York", near:["philadelphia","atlanta","cincinnati"] },
};
export const cityForRoute = route => CITIES[String(route||"").replace(/-(tonight|weekend)$/,"")] || null;

// Curated venue pages: recurring music rooms with a unique note.
// citySlug = which city's live pool feeds the page. Dynamic venue
// share pages (/venue/<city>/<slug>) cover every other real room
// that appears in live listings; curated slugs keep the bare
// /venue/<slug> canonical.
export const VENUES = {
  "crescent-ballroom": { name:"Crescent Ballroom", city:"Phoenix", citySlug:"phoenix", aliases:["Crescent Ballroom"], blurb:"Downtown Phoenix's beloved mid-size room on 2nd Avenue — indie, punk, and touring acts in an intimate hall with a great patio." },
  "valley-bar": { name:"Valley Bar", city:"Phoenix", citySlug:"phoenix", aliases:["Valley Bar"], blurb:"A basement hideaway in downtown Phoenix for intimate indie, folk, and local bills — arrive early, capacity is cozy." },
  "the-rebel-lounge": { name:"The Rebel Lounge", city:"Phoenix", citySlug:"phoenix", aliases:["The Rebel Lounge","Rebel Lounge"], blurb:"Phoenix's punk and indie clubhouse on Indian School Road, hosting all-ages energy and touring underground acts." },
  "the-van-buren": { name:"The Van Buren", city:"Phoenix", citySlug:"phoenix", aliases:["The Van Buren","Van Buren"], blurb:"A historic downtown Phoenix theater turned modern concert hall — bigger touring names with room to move." },
  "marquee-theatre": { name:"Marquee Theatre", city:"Tempe", citySlug:"phoenix", aliases:["Marquee Theatre","Marquee Theater"], blurb:"Tempe's long-running theater for rock, metal, hip-hop, and EDM bills just off Mill Avenue." },
  "yucca-tap-room": { name:"Yucca Tap Room", city:"Tempe", citySlug:"phoenix", aliases:["Yucca Tap Room"], blurb:"Tempe's dive-bar institution: loud, local-first shows and touring punk in a room with real history." },
  "headliners-music-hall": { name:"Headliners Music Hall", city:"Louisville", citySlug:"louisville", aliases:["Headliners Music Hall","Headliners"], blurb:"Louisville's workhorse mid-size room off Bardstown Road: touring indie, Americana, and the local bills that graduate to it." },
  "mercury-ballroom": { name:"Mercury Ballroom", city:"Louisville", citySlug:"louisville", aliases:["Mercury Ballroom"], blurb:"Downtown Louisville's room for touring acts a step below arena scale, with a proper stage and a crowd that came to listen." },
  "zanzabar": { name:"Zanzabar", city:"Louisville", citySlug:"louisville", aliases:["Zanzabar"], blurb:"Pinball bar meets live room in Germantown, booking punk, indie, and metal bills with a loyal local following." },
  "the-whirling-tiger": { name:"The Whirling Tiger", city:"Louisville", citySlug:"louisville", aliases:["The Whirling Tiger","Whirling Tiger"], blurb:"A Butchertown room with a dance-floor heart, good for bills that blur gig and party." },
  "ogden-theatre": { name:"Ogden Theatre", city:"Denver", citySlug:"denver", aliases:["Ogden Theatre","Ogden Theater"], blurb:"The Colfax theater for touring indie and electronic bills a step below arena scale, sightlines and sound both a cut above club level." },
  "larimer-lounge": { name:"Larimer Lounge", city:"Denver", citySlug:"denver", aliases:["Larimer Lounge","The Larimer Lounge"], blurb:"RiNo's small-room staple: local bills, touring underground acts, and the occasional show that sells out before you hear about it." },
  "mission-ballroom": { name:"Mission Ballroom", city:"Denver", citySlug:"denver", aliases:["Mission Ballroom"], blurb:"Denver's modern room near downtown, built for dance and big touring productions, with a floor that moves." },
  "hi-dive": { name:"Hi-Dive", city:"Denver", citySlug:"denver", aliases:["Hi-Dive","Hi Dive"], blurb:"A South Broadway dive with a serious booking hand: punk, indie, and local bills in a room that feels like a secret." },
  "rialto-theatre": { name:"Rialto Theatre", city:"Tucson", citySlug:"tucson", aliases:["Rialto Theatre","Rialto Theater"], blurb:"Downtown Tucson's historic theater for touring indie, rock, and roots bills, where the bigger club shows land." },
  "club-congress": { name:"Club Congress", city:"Tucson", citySlug:"tucson", aliases:["Club Congress"], blurb:"The Hotel Congress club in downtown Tucson: dance nights, touring acts, and local bills in the middle of the nightlife." },
  "191-toole": { name:"191 Toole", city:"Tucson", citySlug:"tucson", aliases:["191 Toole","191 E. Toole","191 E Toole"], blurb:"The Rialto's smaller sibling room in Tucson for punk, indie, and local bills that want a floor, not seats." },
  "groundworks": { name:"Groundworks", city:"Tucson", citySlug:"tucson", aliases:["Groundworks","Groundworks Tucson"], blurb:"Tucson's all-ages, community-run room, and the first place to look for the next local band before anyone else books them." },
  "fox-tucson-theatre": { name:"Fox Tucson Theatre", city:"Tucson", citySlug:"tucson", aliases:["Fox Tucson Theatre","Fox Theatre Tucson"], blurb:"Tucson's restored downtown movie palace for seated touring shows and marquee nights a few blocks from the Rialto." },
  "la-rosa": { name:"La Rosa", city:"Tucson", citySlug:"tucson", aliases:["La Rosa","La Rosa Tucson"], blurb:"A midtown Tucson listening room with a roots and borderlands lean, where the calendar rewards checking even when you know none of the names." },
  "century-room": { name:"The Century Room", city:"Tucson", citySlug:"tucson", aliases:["The Century Room","Century Room"], blurb:"Tucson's midtown jazz and listening room, carrying a near-nightly calendar of small-room bills worth hearing before you pick." },
  "bogarts": { name:"Bogart's", city:"Cincinnati", citySlug:"cincinnati", aliases:["Bogart's","Bogarts"], blurb:"The Clifton room by the university for touring rock, indie and hip-hop, with a floor that has seen generations of Cincinnati shows." },
  "taft-theatre": { name:"Taft Theatre", city:"Cincinnati", citySlug:"cincinnati", aliases:["Taft Theatre","Taft Theater"], blurb:"Downtown Cincinnati's historic theater for seated touring bills and the bigger names that skip the clubs." },
  "southgate-house-revival": { name:"Southgate House Revival", city:"Newport", citySlug:"cincinnati", aliases:["Southgate House Revival","The Southgate House Revival"], blurb:"Newport's multi-room church-turned-venue across the Ohio River: sanctuary, ballroom and lounge calendars under one roof." },
  "ludlow-garage": { name:"Ludlow Garage", city:"Cincinnati", citySlug:"cincinnati", aliases:["Ludlow Garage"], blurb:"Clifton's listening room in a former garage, booking roots, jazz and singer-songwriter bills for a seated crowd." },
  "megacorp-pavilion": { name:"MegaCorp Pavilion", city:"Newport", citySlug:"cincinnati", aliases:["MegaCorp Pavilion","Megacorp Pavilion"], blurb:"Newport's riverfront pavilion for the larger touring bills, especially in outdoor season." },
  "memorial-hall-cincinnati": { name:"Memorial Hall", city:"Cincinnati", citySlug:"cincinnati", aliases:["Memorial Hall","Memorial Hall Cincinnati"], blurb:"The Over-the-Rhine hall for roots, theater and special-event bills in a room with real history." },
  "northside-tavern": { name:"Northside Tavern", city:"Cincinnati", citySlug:"cincinnati", aliases:["Northside Tavern"], blurb:"Cincinnati's Northside neighborhood room for local bills and touring acts that want a bar floor, not a theater seat." },
  "mississippi-studios": { name:"Mississippi Studios", city:"Portland", citySlug:"portland", aliases:["Mississippi Studios"], blurb:"North Portland's beloved small room on Mississippi Avenue: listening-room sound, local bills and touring acts on their way up." },
  "wonder-ballroom": { name:"Wonder Ballroom", city:"Portland", citySlug:"portland", aliases:["Wonder Ballroom"], blurb:"Portland's east-side ballroom for indie, hip-hop and dance bills, a former lodge hall that still feels like a neighborhood secret." },
  "holocene": { name:"Holocene", city:"Portland", citySlug:"portland", aliases:["Holocene"], blurb:"Portland's inner-east room where electronic, experimental and dance bills blur into one late night." },
  "polaris-hall": { name:"Polaris Hall", city:"Portland", citySlug:"portland", aliases:["Polaris Hall"], blurb:"A small east-side Portland hall booking indie, punk and local bills with a loyal neighborhood crowd." },
  "the-earl": { name:"The Earl", city:"Atlanta", citySlug:"atlanta", aliases:["The Earl","Earl"], blurb:"East Atlanta's defining small room: local bills, touring underground acts and a front bar that is half the ritual." },
  "star-community-bar": { name:"Star Community Bar", city:"Atlanta", citySlug:"atlanta", aliases:["Star Community Bar","Star Bar"], blurb:"Little Five Points' dive with a stage, booking punk, country and local bills under a ceiling of Elvis portraits." },
  "the-drunken-unicorn": { name:"The Drunken Unicorn", city:"Atlanta", citySlug:"atlanta", aliases:["The Drunken Unicorn","Drunken Unicorn"], blurb:"Atlanta's basement club for punk, metal and electronic bills at the loud end of the calendar." },
  "union-transfer": { name:"Union Transfer", city:"Philadelphia", citySlug:"philadelphia", aliases:["Union Transfer"], blurb:"Callowhill's former train station turned concert hall, where touring indie bills land at their best size in Philadelphia." },
  "johnny-brendas": { name:"Johnny Brenda's", city:"Philadelphia", citySlug:"philadelphia", aliases:["Johnny Brenda's","Johnny Brendas"], blurb:"Fishtown's upstairs room above a corner bar: indie, punk and local bills with a crowd that shows up for openers." },
  "underground-arts": { name:"Underground Arts", city:"Philadelphia", citySlug:"philadelphia", aliases:["Underground Arts"], blurb:"Philadelphia's Callowhill basement for electronic, punk and experimental bills, loud and late." },
  "kung-fu-necktie": { name:"Kung Fu Necktie", city:"Philadelphia", citySlug:"philadelphia", aliases:["Kung Fu Necktie"], blurb:"Fishtown's tiny room for punk, metal and the bills too weird for anywhere else in Philadelphia." },
  "930-club": { name:"9:30 Club", city:"Washington", citySlug:"washington-dc", aliases:["9:30 Club","930 Club"], blurb:"Washington's U Street institution for touring indie and rock at exactly the right size." },
  "black-cat": { name:"Black Cat", city:"Washington", citySlug:"washington-dc", aliases:["Black Cat"], blurb:"Washington's 14th Street club for punk, indie and local bills, backstage room included." },
  "songbyrd": { name:"Songbyrd", city:"Washington", citySlug:"washington-dc", aliases:["Songbyrd","Songbyrd Music House"], blurb:"Adams Morgan's listening room booking indie, folk and roots bills for a seated Washington crowd." },
  "dc9": { name:"DC9", city:"Washington", citySlug:"washington-dc", aliases:["DC9","DC9 Nightclub"], blurb:"Washington's Shaw rooftop-bar club for local bills and touring acts on their way up." },
};
export const SEO_ROUTES = [...Object.keys(CITIES).flatMap(c=>[c,`${c}-tonight`,`${c}-weekend`]),"venue","venue-share","artist-share","embed-artist","embed-venue","robots","sitemap"];

const esc = s => String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
export const normName = s => String(s??"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/&/g," and ").replace(/^the\s+/,"").replace(/[^a-z0-9]+/g," ").trim();
const norm = normName;
export const slugify = s => normName(s).replace(/\s+/g,"-");

// --- Non-concert classification (audit file 04 §4) -----------------
// A listing counts as a concert only if it is a music performance by
// a named act (named DJ sets included). Trivia, karaoke, open mics
// without a billed act, light displays, pop-up bars, comedy, themed
// club nights with no named performer, classes/parties and film
// screenings are "also on": shown in a labeled section, excluded
// from counts, MusicEvent schema and the playable mix. Patterns are
// anchored to the event title so a band named e.g. "Trivia Night"
// with a real bill is the accepted, rare false positive class —
// fail toward honesty about what the row is.
const NON_CONCERT = [
  /\btrivia\b/i, /\bkaraoke\b/i, /\bopen mic\b/i, /\blights under\b/i,
  /\bholiday (light|lights|pop[- ]?up)\b/i, /\bpop[- ]?up bar\b/i,
  /\bgingerbread\b/i, /\bstand[- ]?up comedy\b/i, /\bcomedy (show|night|special)\b/i,
  /\blive comedy\b/i, /\bpaint (and|&|n) sip\b/i, /\bsip and paint\b/i,
  /\bbingo\b/i, /\bmovie (night|screening)\b/i, /\bfilm screening\b/i,
  /\bwatch party\b/i, /\blight display\b/i, /\bchristmas lights\b/i,
  /\bcraft (fair|market)\b/i, /\bfarmers market\b/i, /\bclass(es)?\b.*\b(workshop|lesson)\b/i,
  /\b(ladies|girls|guys) night\b/i, /\btheme(d)? (club )?night\b/i,
  /\bdueling pianos\b/i, /\bmagic show\b/i, /\bvariety show\b/i,
  /\bvolunteer orientation\b/i, /\borientation\b/i, /\bworkshop\b/i,
  /\bseminar\b/i, /\bvolunteer (training|shift|meeting)\b/i,
];
export function isNonConcert(e){
  const title = `${e?.artist||""} ${e?.name && e.name!==e.artist ? e.name : ""}`;
  return NON_CONCERT.some(re=>re.test(title));
}

// --- Venue-name normalization + dedupe (audit file 04 §5) ----------
// Same room under source variants collapses to one canonical name:
// "The Larimer Lounge" = "Larimer Lounge", "HQ" = "HQ Denver",
// "The Church" = "The Church Nightclub", "191 E. Toole" = "191 Toole",
// sub-rooms fold to their house ("Revival Room, Southgate House
// Revival" -> Southgate House Revival; "Tree House at Larimer
// Lounge" -> Larimer Lounge) so same-night collisions merge.
const VENUE_ALIASES = new Map(Object.entries({
  "hq":"hq denver", "church":"church nightclub", "191 e toole":"191 toole",
  "tucson convention center":"tucson arena",
  "louisville palace theater":"louisville palace",
  "bogarts":"bogart s", "pike s peak center":"pikes peak center",
  "lulu s downtown":"lulus downtown", "revel abq":"revel", "the revel":"revel",
  "revel entertainment center":"revel",
  "linda ronstadt music hall formerly tucson music hall":"linda ronstadt music hall",
}));
export function canonicalVenueKey(venue){
  let v = norm(venue);
  v = v.replace(/\s+at\s+.+$/,"");            // "Tree House at Larimer Lounge" handled below via suffix check
  const at = norm(venue).match(/^.+ at (.+)$/);
  if(at && at[1].split(" ").length>=2) v = at[1];
  const comma = String(venue||"").split(",");
  if(comma.length>1 && norm(comma[comma.length-1]).split(" ").length>=2
     && !/^\d/.test(comma[comma.length-1].trim())) v = norm(comma[comma.length-1]);
  v = v.replace(/\s+(sanctuary|revival room|lounge)$/,"");
  return VENUE_ALIASES.get(v) || v;
}
// Venue identity beyond exact canonical-key equality (2027-01-01):
// sources truncate the same room's name differently — JamBase lists
// "Roosevelt" where Songkick carries "Roosevelt Row Marketplace" —
// so two keys are the same room when every token of the shorter key
// appears in the longer. Only consulted inside dedupeEvents, where
// artist + date + near start time must already agree, so containment
// alone can never pull two different shows together. The contained
// key must be a real name (>=4 chars): fragments ("hq", alias-mapped
// above) and bare numbers never bridge on their own.
export function sameVenueIdentity(ka, kb){
  if(!ka || !kb) return false;
  if(ka===kb) return true;
  const [short,long] = ka.length<=kb.length ? [ka,kb] : [kb,ka];
  if(short.length<4) return false;
  const longTokens = new Set(long.split(" "));
  return short.split(" ").every(t=>longTokens.has(t));
}
// Artist-variant similarity: exact, containment ("Wes Watkins" in
// "Wes Watkins Ensemble", "Colorado Symphony" in "Colorado Symphony
// Orchestra"), or a shared head token sequence. Only ever applied
// within same canonical venue + date + near start time, so a film
// title billed at a symphony hall ("Disney" at Boettcher, same time
// as the orchestra) merges via the venue/time rule below.
function artistVariant(a,b){
  const x=norm(a), y=norm(b);
  if(!x||!y) return false;
  if(x===y) return true;
  const [s,l]=x.length<y.length?[x,y]:[y,x];
  return s.length>=4 && (l.startsWith(s+" ")||l.endsWith(" "+s));
}
const timeMin = t => /^\d{2}:\d{2}/.test(t||"") ? Number(t.slice(0,2))*60+Number(t.slice(3,5)) : null;
export function dedupeEvents(events){
  const kept=[];
  const score=x=>(x.price!=null?2:0)+(x.time?1:0)+(x.url?1:0)+(x.image?1:0);
  for(const e of events||[]){
    if(!e?.date||!e?.artist) continue;
    const url=parseHttpsUrl(e.priceUrl||e.url,OFFER_HOSTS,{stripQuery:true})||parseHttpsUrl(e.url,OFFER_HOSTS,{stripQuery:true});
    const clean={...e,url:url||null};
    const vk=canonicalVenueKey(e.venue), tm=timeMin(e.time);
    const idx=kept.findIndex(k=>{
      if(k.date!==e.date||!vk||!sameVenueIdentity(canonicalVenueKey(k.venue),vk)) return false;
      const km=timeMin(k.time);
      const dt = tm!=null&&km!=null ? Math.abs(tm-km) : (tm==null&&km==null ? 0 : null);
      if(dt===null) return false;
      // Artist variants merge within 90 min (sources disagree on
      // doors vs showtime); wholly different titles merge only
      // within 30 min and only when one is a generic/presenter
      // label for the other's show (symphony vs film title).
      if(artistVariant(k.artist,e.artist)) return dt<=90;
      return dt<=30 && (norm(k.artist).split(" ").length<=2 || norm(e.artist).split(" ").length<=2);
    });
    if(idx===-1) kept.push(clean);
    else {
      const prev=kept[idx];
      const base=score(clean)>score(prev)?clean:prev, other=base===clean?prev:clean;
      // The more specific venue name survives the merge ("Roosevelt
      // Row Marketplace", not the truncated "Roosevelt"), whichever
      // record won on score: compare canonical keys, longer wins.
      const venue=canonicalVenueKey(clean.venue).length>canonicalVenueKey(prev.venue).length
        ? clean.venue : prev.venue;
      // Both sources' ticket links survive: the primary url follows
      // the existing base-first rule; a distinct losing url is kept
      // as the labeled alternate instead of being dropped. An alt
      // minted by an earlier merge carries through a third merge.
      const primaryUrl=base.url||other.url;
      const altOf=r=>r.url&&r.url!==primaryUrl?{altUrl:r.url,altTicketSource:r.ticketSource||r.source||null}
        : r.altUrl&&r.altUrl!==primaryUrl?{altUrl:r.altUrl,altTicketSource:r.altTicketSource||null}:null;
      const alt=altOf(other)||altOf(base);
      kept[idx]={...base, venue,
        artist:prev.artist.length>=clean.artist.length?prev.artist:clean.artist,
        price:base.price??other.price, url:primaryUrl,
        image:base.image||other.image, time:base.time||other.time,
        soldOut:base.soldOut??other.soldOut,
        ...(alt||{})};
    }
  }
  return kept.sort((a,b)=>a.date.localeCompare(b.date)||String(a.time||"99").localeCompare(String(b.time||"99"))||String(a.artist).localeCompare(String(b.artist)));
}
// Split a raw pool into music (counted, schema, mix) and also-on.
export function splitEvents(events){
  const deduped=dedupeEvents(events);
  return { music:deduped.filter(e=>!isNonConcert(e)), alsoOn:deduped.filter(isNonConcert) };
}

export function cityToday(tz="America/Phoenix",nowMs=Date.now()){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(nowMs));
  const o=Object.fromEntries(parts.map(p=>[p.type,p.value])); return `${o.year}-${o.month}-${o.day}`;
}
export const phoenixToday=(nowMs=Date.now())=>cityToday("America/Phoenix",nowMs);
export function tzOffset(tz,isoDate){
  const noon=new Date(`${isoDate}T12:00:00Z`);
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:tz,timeZoneName:"longOffset"}).formatToParts(noon);
  const raw=parts.find(p=>p.type==="timeZoneName")?.value||"GMT";
  const m=raw.match(/GMT([+-]\d{1,2})(?::(\d{2}))?/); if(!m) return "Z";
  return `${m[1][0]}${m[1].slice(1).padStart(2,"0")}:${m[2]||"00"}`;
}
const addDays=(iso,n)=>{const d=new Date(iso+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
const dow=iso=>new Date(iso+"T12:00:00Z").getUTCDay();
export function windowFor(route, today){
  if(String(route).endsWith("-tonight")) return {start:today,end:today};
  if(CITIES[route]) return {start:today,end:addDays(today,6)};
  if(route==="venue"||route==="venue-share"||route==="artist-share") return {start:today,end:addDays(today,30)};
  if(String(route).endsWith("-weekend")){
    const d=dow(today);
    let fri; if(d===5) fri=today; else if(d===6) fri=addDays(today,-1); else if(d===0) fri=addDays(today,-2);
    else fri=addDays(today,5-d);
    return {start:fri<today?today:fri, end:addDays(fri,2), fri, sun:addDays(fri,2)};
  }
  return {start:today,end:addDays(today,6)};
}
const fmtDay=iso=>new Intl.DateTimeFormat("en-US",{timeZone:"UTC",weekday:"long",month:"short",day:"numeric"}).format(new Date(iso+"T12:00:00Z"));
const fmtShort=iso=>new Intl.DateTimeFormat("en-US",{timeZone:"UTC",month:"short",day:"numeric"}).format(new Date(iso+"T12:00:00Z"));
function fmtTime(t){ if(!t||!/^\d{2}:\d{2}/.test(t)) return ""; let [h,m]=t.split(":").map(Number); const ap=h>=12?"PM":"AM"; h=h%12||12; return `${h}:${String(m).padStart(2,"0")} ${ap}`; }

// Music-only, deduped, windowed list (the counted/shown concerts).
export function filterEvents(events,route,slug,today){
  const w=windowFor(route,today);
  let list=splitEvents(events).music.filter(e=>e.date>=w.start&&e.date<=w.end);
  if(route==="venue"){ const v=VENUES[slug]; if(!v) return []; const aliases=v.aliases.map(norm); list=list.filter(e=>aliases.includes(norm(e.venue))||canonicalVenueKey(e.venue)===canonicalVenueKey(v.name)); }
  return list.slice(0,60);
}
export function alsoOnEvents(events,route,today){
  const w=windowFor(route,today);
  return splitEvents(events).alsoOn.filter(e=>e.date>=w.start&&e.date<=w.end).slice(0,12);
}

// --- Indexability gates -------------------------------------------
export const GATE = { city:{events:15,venues:5,days:4}, tonight:{events:3}, weekend:{events:6}, venue:{events:3} };
export const STALE_MS = { tonight:6*3600_000, other:24*3600_000 };
// Swap test, mechanically: editorial exists, is substantive, names
// this city's real rooms/areas, and no section text is shared with
// another city (a swapped-name page would share its copy).
export function editorialPasses(slug){
  const g=CITY_GUIDES[slug]; if(!g) return false;
  const intro=(g.intro||[]).join(" ");
  if(intro.length<500||(g.areas||[]).length<3||(g.venues||[]).length<6
     ||(g.faq||[]).length<4||(g.planning||"").length<250||!g.metro) return false;
  const mine=new Set([intro,g.planning,...g.areas.map(a=>a.text),...g.venues.map(v=>v.text)]);
  for(const [other,og] of Object.entries(CITY_GUIDES)){
    if(other===slug) continue;
    const theirs=[(og.intro||[]).join(" "),og.planning,...og.areas.map(a=>a.text),...og.venues.map(v=>v.text)];
    if(theirs.some(t=>mine.has(t))) return false;
  }
  return true;
}
export function gateFor({route,slug=null,music=[],today,degraded=false,refreshedAtMs=null,nowMs=Date.now(),partial=false,stale=false,lanes=null,freshRefreshedAtMs=null}){
  const reasons=[]; const notes=[];
  const kind=String(route).endsWith("-tonight")?"tonight":String(route).endsWith("-weekend")?"weekend":route==="venue"?"venue":"city";
  const staleLimit=kind==="tonight"?STALE_MS.tonight:STALE_MS.other;
  // One stale/partial lane must not hide a whole city (2026-12-22):
  // when bad lanes are a minority (<=1/3, at least 2 fresh lanes)
  // and events are present, stale/partial alone does not noindex.
  // The freshness banner still labels it. Without lane counts the
  // gate fails closed exactly as before.
  // Partial lanes (answered with events, incompletely — the
  // degraded class) count as bad lanes exactly like stale/missing:
  // they are real data with a disclosed gap, neither fresh-clean
  // nor absent.
  const badLanes=lanes?(lanes.stale||0)+(lanes.missing||0)+(lanes.partial||0):null;
  const tolerated=!degraded&&!!lanes&&lanes.total>0&&badLanes>0
    &&badLanes*3<=lanes.total&&(lanes.fresh||0)>=2&&music.length>0;
  if(degraded) reasons.push("degraded");
  if(partial&&!tolerated) reasons.push("partial");
  if(stale&&!tolerated) reasons.push("stale");
  if(tolerated) notes.push((lanes.stale||0)>0?"stale-lane-tolerated":"partial-lane-tolerated");
  // Age is judged on the fresh lanes when tolerance applies:
  // refreshedAtMs is the OLDEST lane (kept for the honest banner),
  // so one old lane would otherwise drag a fresh city past the
  // tonight limit. freshRefreshedAtMs = oldest fresh lane.
  const ageBaseMs=tolerated&&Number.isFinite(freshRefreshedAtMs)?freshRefreshedAtMs:refreshedAtMs;
  if(!Number.isFinite(ageBaseMs)) reasons.push("freshness-unknown");
  else if(nowMs-ageBaseMs>staleLimit&&!reasons.includes("stale")) reasons.push("stale");
  const venues=new Set(music.map(e=>canonicalVenueKey(e.venue)).filter(Boolean)).size;
  const days=new Set(music.map(e=>e.date)).size;
  const stats={events:music.length,venues,days,...(lanes?{lanes}:{})};
  if(kind==="city"){
    if(!editorialPasses(route)) reasons.push("editorial");
    if(music.length<GATE.city.events) reasons.push(`events ${music.length}<${GATE.city.events}`);
    if(venues<GATE.city.venues) reasons.push(`venues ${venues}<${GATE.city.venues}`);
    if(days<GATE.city.days) reasons.push(`days ${days}<${GATE.city.days}`);
  } else if(kind==="tonight"){
    const tonight=music.filter(e=>e.date===today);
    stats.events=tonight.length;
    if(tonight.length<GATE.tonight.events) reasons.push(`tonight ${tonight.length}<${GATE.tonight.events}`);
  } else if(kind==="weekend"){
    if(music.length<GATE.weekend.events) reasons.push(`weekend ${music.length}<${GATE.weekend.events}`);
  } else if(kind==="venue"){
    if(!VENUES[slug]?.blurb) reasons.push("editorial");
    if(music.length<GATE.venue.events) reasons.push(`venue ${music.length}<${GATE.venue.events}`);
  }
  return { indexable:reasons.length===0, reasons, notes, stats, kind };
}

// --- Rendering -----------------------------------------------------
const CSS=`body{margin:0;background:#000;color:#fff;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.5}main{max-width:760px;margin:0 auto;padding:20px 16px 48px}a{color:#1ed760}header,footer{max-width:760px;margin:0 auto;padding:16px}nav a{margin-right:14px;color:#ccc;text-decoration:none}.logo{font-size:28px;font-weight:800;color:#fff;text-decoration:none}.tag{color:#aaa;font-size:14px}h1{font-size:34px;line-height:1.1}h2{margin-top:32px;color:#1ed760}.card{background:#141414;border-radius:14px;padding:14px 16px;margin:10px 0}.artist{font-size:19px;font-weight:700}.muted{color:#aaa}.cta{display:inline-block;background:#1ed760;color:#000;font-weight:700;padding:12px 18px;border-radius:999px;text-decoration:none;margin:8px 8px 0 0}.tickets{display:inline-block;border:1px solid #444;color:#fff;padding:11px 16px;border-radius:999px;text-decoration:none;margin-top:8px}.badge{color:#ff6b6b;font-weight:700}.banner{border:1px solid #665500;background:#221d00;border-radius:12px;padding:12px 16px}footer{color:#888;font-size:14px}footer a{color:#aaa;margin-right:12px}img.hero{max-width:100%;border-radius:14px}`;
const OG_ALT="Encore — Music by the people for the people. Live music near you, playable tonight.";
function head({title,desc,canonical,ogImage,indexable=true,jsonld=null,oembed=null}){
  const img=ogImage&&/^https:\/\//.test(ogImage)?ogImage:"https://encoreroo.com/og-image.png";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${esc(canonical)}">${oembed?`<link rel="alternate" type="application/json+oembed" href="${esc(oembed)}" title="Encore player">`:""}${indexable?"":`<meta name="robots" content="noindex, follow">`}<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(canonical)}"><meta property="og:type" content="website"><meta property="og:site_name" content="Encore"><meta property="og:image" content="${esc(img)}"><meta property="og:image:alt" content="${esc(OG_ALT)}"><meta name="theme-color" content="#000000"><link rel="icon" href="/favicon.ico" sizes="48x48 32x32 16x16"><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png"><link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(img)}"><meta name="twitter:image:alt" content="${esc(OG_ALT)}"><style>${CSS}</style>${jsonld?`<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g,"\\u003c")}</script>`:""}</head>`;
}
function chrome(city,inner){
  return `<body><header><a class="logo" href="/">Encore</a> <span class="tag">Music by the people for the people</span><nav><a href="/${city.slug}">Concerts in ${esc(city.name)}</a><a href="/${city.slug}/tonight">Tonight</a><a href="/${city.slug}/this-weekend">This Weekend</a><a href="/submit">Submit a show</a></nav></header><main>${inner}</main><footer><a href="/">Encore home</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/disclosure">Disclosure</a><a href="mailto:hello@encoreroo.com">hello@encoreroo.com</a><span>Follow Encore:</span>${SOCIAL_LINKS.map(l=>`<a href="${l.href}" rel="me noopener" target="_blank">${l.label}</a>`).join("")}</footer></body></html>`;
}
function eventSchema(list,city,canonical){
  return {"@type":"ItemList",itemListElement:list.map((e,i)=>{
    const item={"@type":"MusicEvent",name:`${e.artist} at ${e.venue||city.name}`,startDate:e.time?`${e.date}T${e.time.slice(0,5)}:00${tzOffset(city.tz,e.date)}`:e.date,eventStatus:"https://schema.org/EventScheduled",eventAttendanceMode:"https://schema.org/OfflineEventAttendanceMode",location:{"@type":"MusicVenue",name:e.venue||city.name,address:{"@type":"PostalAddress",addressLocality:e.city||city.name,addressRegion:e.state||city.state,addressCountry:"US"}},performer:[{"@type":"MusicGroup",name:e.artist}],url:canonical};
    if(e.price!=null&&e.url) item.offers={"@type":"Offer",url:e.url,price:Number(e.price).toFixed(2),priceCurrency:"USD",availability:e.soldOut?"https://schema.org/SoldOut":"https://schema.org/InStock"};
    return {"@type":"ListItem",position:i+1,item};
  })};
}
// Per-row play link is the app's per-bill deep link
// (play=lineup + ev/artist/venue, matched in the recipient's pool),
// so "Hear this lineup" cues that show, not the whole night.
function rowsHtml(list,city,aff){
  let anyPaid=false; const byDay=new Map();
  for(const e of list){ if(!byDay.has(e.date))byDay.set(e.date,[]); byDay.get(e.date).push(e); }
  let body="";
  for(const [date,rows] of byDay){
    body+=`<h2>${esc(fmtDay(date))}</h2>`;
    for(const e of rows){
      const seller=e.priceSource||e.ticketSource||e.source||null; const resale=/stubhub|vivid/i.test(String(seller||""))||e.resale;
      const link=e.url?affiliateHref(e.url,seller,aff):{href:null,paid:false}; if(link.paid)anyPaid=true;
      const altSeller=e.altTicketSource||null; const altResale=/stubhub|vivid/i.test(String(altSeller||""));
      const altLink=e.altUrl?affiliateHref(e.altUrl,altSeller,aff):{href:null,paid:false}; if(altLink.paid)anyPaid=true;
      const price=e.price!=null?(Number(e.price)===0?"Free":`from $${Number(e.price).toFixed(Number(e.price)%1?2:0)}`):"";
      const curatedVenue=e.venue?Object.entries(VENUES).find(([,v])=>v.citySlug===city.slug&&canonicalVenueKey(v.name)===canonicalVenueKey(e.venue)):null;
      const venueShare=e.venue?` <a href="${curatedVenue?`/venue/${curatedVenue[0]}`:`/venue/${city.slug}/${slugify(e.venue)}`}">${esc(e.venue)} shows</a>`:"";
      const artistShare=!isGenericArtistName(e.artist)?` <a href="/artist/${city.slug}/${slugify(e.artist)}">${esc(e.artist)} in ${esc(city.name)}</a>`:"";
      const hearQ=new URLSearchParams({city:city.name,state:city.state,when:e.date,play:"lineup",ev:e.name||e.artist,artist:e.artist}); if(e.venue)hearQ.set("venue",e.venue);
      body+=`<article class="card"><div class="artist">${esc(e.artist)}</div><div class="muted">${esc(e.venue||"Venue TBA")}${e.city?` · ${esc(e.city)}${e.state?`, ${esc(e.state)}`:""}`:""}${e.time?` · ${esc(fmtTime(e.time))}`:""}${price?` · ${esc(price)}`:""}${e.soldOut?' · <span class="badge">Sold out</span>':""}</div><a class="cta" href="/?${esc(hearQ.toString())}">▶ Hear this lineup</a>${link.href&&!e.soldOut?` <a class="tickets" href="${esc(link.href)}" rel="${link.paid?"sponsored nofollow noopener":"nofollow noopener"}">Tickets${seller?` · ${esc(seller)}`:""}${resale?" · Resale":""}${link.paid?" · Paid link":""}</a>`:""}${altLink.href&&!e.soldOut?` <a class="tickets" href="${esc(altLink.href)}" rel="${altLink.paid?"sponsored nofollow noopener":"nofollow noopener"}">Tickets${altSeller?` · ${esc(altSeller)}`:""}${altResale?" · Resale":""}${altLink.paid?" · Paid link":""}</a>`:""}<div class="muted">${venueShare}${artistShare}</div></article>`;
    }
  }
  return {body,anyPaid};
}
function guideSections(city,kind){
  const g=CITY_GUIDES[city.slug]; if(!g) return "";
  if(kind!=="city"){
    return `<h2>How to hear the lineup</h2><p>The play button above opens Encore on this window with its mix ready to play, and each listing's date button opens Encore on that show's date: full tracks where available, clearly labeled previews where not, openers included. ${esc(kind==="tonight"?g.tonightLine:g.weekendLine)} Ticket links name their source, resale is labeled as resale, and a price is shown only when the source itself lists one.</p><p><a href="/${city.slug}">Read the full ${esc(city.name)} concert guide</a> for neighborhoods, venues worth knowing, and how a night out works here.</p>`;
  }
  const venueSlugByName=new Map(Object.entries(VENUES).filter(([,v])=>v.citySlug===city.slug).map(([s,v])=>[norm(v.name),s]));
  const areas=g.areas.map(a=>`<h3>${esc(a.name)}</h3><p>${esc(a.text)}</p>`).join("");
  const venues=g.venues.map(v=>{
    const s=venueSlugByName.get(norm(v.name));
    const link=s?`<a href="/venue/${s}">${esc(v.name)} shows</a>`:`<a href="/venue/${city.slug}/${slugify(v.name)}">${esc(v.name)} shows</a>`;
    return `<div class="card"><div class="artist">${esc(v.name)}</div><p>${esc(v.text)}</p><p>${link}</p></div>`;
  }).join("");
  const faq=g.faq.map(f=>`<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("");
  return `<h2>Where shows happen in ${esc(city.name)}</h2>${areas}`
    +`<h2>Venues worth knowing</h2>${venues}`
    +`<h2>How to hear the lineup</h2><p>The bills on this page are playable in Encore before you buy: the Tonight Mix runs through tonight's shows in order, and each listing's date button opens Encore on that show's date, where that day's mix and each show's lineup play openers included. Full tracks play where available and previews are labeled as previews, never dressed up as full songs. ${esc(g.tonightLine)} When a bill wins by ear, its ticket link names the source, resale is labeled as resale, and a price appears only when the source lists one.</p>`
    +`<h2>Planning a night out in ${esc(city.name)}</h2><p>${esc(g.planning)}</p>`
    +`<h2>${esc(city.name)} concert questions</h2>${faq}`;
}
// Conversion block: SEO/share visitors get one explicit tap into the
// prefilled email-alerts signup (double opt-in, no spam) and a
// user-initiated share link. No inline JS (CSP script-src 'self'):
// sms/mailto compose in the visitor's own app, nothing auto-sends.
function alertsShareCta(city,{artist=null,venue=null,canonical,shareText,source="seo"}={}){
  // Attribution preservation: the alerts deep link carries only an
  // aggregate source bucket (seo/venue/share) so Weekly Intent can
  // tell which surface converted. No identifiers, nothing stored
  // beyond the bucket enum (lib/source-bucket.js).
  const q=new URLSearchParams({city:city.name,state:city.state,alerts:"1",utm_source:source,utm_medium:source==="share"?"social":source==="venue"?"referral":"organic"});
  if(artist)q.set("artist",artist);
  if(venue)q.set("venue",venue);
  const who=artist||venue;
  const text=shareText||`Hear ${city.name} concert lineups before you buy the ticket:`;
  const friendUrl=`${canonical}?utm_source=share&utm_medium=social`;
  return `<section class="card"><h2>Never miss a show${who?` — ${esc(who)}`:` in ${esc(city.name)}`}</h2>`
    +`<p>Free email alerts${who?` for ${esc(who)}`:" for artists and venues you pick"} near ${esc(city.name)}: current dates right away, new-date alerts, and a weekly reminder when your favorites have upcoming dates. One confirmation email first — no spam, unsubscribe anytime.</p>`
    +`<p><a class="cta" href="/?${esc(q.toString())}">Get free email alerts</a> `
    +`<a class="tickets" href="sms:?&amp;body=${encodeURIComponent(`${text} ${friendUrl}`)}">Text this to a friend</a> `
    +`<a class="tickets" href="mailto:?subject=${encodeURIComponent(`Concerts in ${city.name} — hear the lineup first`)}&amp;body=${encodeURIComponent(`${text} ${friendUrl}`)}">Email this to a friend</a></p></section>`;
}
function exploreLinks(city,kind){
  const near=city.near.map(s=>CITIES[s]).filter(Boolean);
  const curated=Object.entries(VENUES).filter(([,v])=>v.citySlug===city.slug)
    .map(([s,v])=>`<a href="/venue/${s}">${esc(v.name)} shows</a>`).join(" · ");
  return `<nav><h2>Keep exploring</h2>`
    +`<p><a href="/${city.slug}">Concerts in ${esc(city.name)} this week</a> · <a href="/${city.slug}/tonight">Concerts tonight in ${esc(city.name)}</a> · <a href="/${city.slug}/this-weekend">Concerts this weekend in ${esc(city.name)}</a></p>`
    +(curated?`<p>${esc(city.name)} venues: ${curated}</p>`:"")
    +`<p>Nearby guides: ${near.map(c=>`<a href="/${c.slug}">Concerts in ${esc(c.name)}</a> · <a href="/${c.slug}/tonight">${esc(c.name)} tonight</a>`).join(" · ")}</p>`
    +`<p>Run a room or put on shows in ${esc(city.name)}? <a href="/submit">Submit a show</a> — verified before anything publishes. Or <a href="/">open Encore</a> and hear what's on near you.</p></nav>`;
}
// Resolved venue info for SEO renders: registry `info` merged under
// the approved crawler overlay (lib/venue-info.js layer 2), keyed by
// registry slug. Overlay is loaded by the handler from the store;
// absent overlay = registry only, exactly the pre-layer-2 behavior.
const resolvedInfoFor = (name, overlay) => {
  const reg = venueInfoFor(name);
  if (!overlay) return reg;
  const slug = canonicalVenue(name)?.slug;
  return mergeVenueInfo(reg, slug ? overlay[slug] ?? null : null);
};
export function renderSeoPage({route,slug=null,events=[],nowMs=Date.now(),env={},degraded=false,refreshedAtMs=null,stale=false,partial=false,lanes=null,freshRefreshedAtMs=null,venueInfoOverlay=null}){
  const venue=route==="venue"?VENUES[slug]:null;
  const city=venue?CITIES[venue.citySlug]:cityForRoute(route)||CITIES.phoenix;
  const kind=String(route).endsWith("-weekend")?"weekend":String(route).endsWith("-tonight")?"tonight":route==="venue"?"venue":"city";
  const when=kind==="weekend"?"weekend":kind==="tonight"?"tonight":"week";
  const today=cityToday(city.tz,nowMs), win=windowFor(route,today);
  const music=degraded?[]:filterEvents(events,route,slug,today);
  const also=degraded||kind==="venue"?[]:alsoOnEvents(events,route,today);
  // Tonight: tonight's concerts are the page; tomorrow is a labeled
  // extra, never counted as tonight (audit finding 2).
  let tomorrow=[];
  if(kind==="tonight"&&!degraded){
    tomorrow=splitEvents(events).music.filter(e=>e.date===addDays(today,1)).slice(0,10);
  }
  const gate=gateFor({route,slug,music,today,degraded,refreshedAtMs,nowMs,partial,stale,lanes,freshRefreshedAtMs});
  const g=CITY_GUIDES[city.slug];
  const count=music.length;
  let title,h1,desc,path,intro;
  if(kind==="tonight"){
    path=`/${city.slug}/tonight`;
    title=`Concerts Tonight in ${city.name} (${fmtShort(today)}) | Encore`;
    h1=`Concerts tonight in ${city.name} — ${fmtDay(today)}`;
    desc=count?`${count} concert${count===1?"":"s"} in ${city.name} tonight at ${[...new Set(music.map(e=>e.venue).filter(Boolean))].slice(0,3).join(", ")}. Hear tonight's lineups in Encore before you pick.`:`A quiet night for concerts in ${city.name} tonight. See tomorrow's shows and hear the lineups in Encore.`;
    intro=g?g.tonightLine:`Hear tonight's ${city.name} lineups before you pick.`;
  } else if(kind==="weekend"){
    path=`/${city.slug}/this-weekend`;
    title=`Concerts This Weekend in ${city.name} (${fmtShort(win.start)}–${fmtShort(win.end)}) | Encore`;
    h1=`${city.name} concerts this weekend — ${fmtDay(win.start)} to ${fmtDay(win.end)}`;
    desc=`${count} ${city.name} concert${count===1?"":"s"} ${fmtShort(win.start)}–${fmtShort(win.end)}. Plan the weekend by ear: playable lineups, venues labeled by city, ticket sources named.`;
    intro=g?g.weekendLine:`Plan the ${city.name} weekend by ear.`;
  } else if(kind==="venue"){
    path=`/venue/${slug}`;
    title=`${venue.name} Shows & Concerts — ${venue.city} | Encore`;
    h1=`Upcoming shows at ${venue.name}`;
    desc=`${count} upcoming concert${count===1?"":"s"} at ${venue.name}, ${venue.city}. Hear every band on the bill in Encore before you buy.`;
    intro=venue.blurb;
  } else {
    path=`/${city.slug}`;
    title=`Concerts in ${city.name} — Hear the Lineup Before You Pick | Encore`;
    h1=`Concerts in ${city.name}`;
    const topVenues=[...new Set(music.map(e=>e.venue).filter(Boolean))].slice(0,3).join(", ");
    desc=`Hear ${city.name} lineups before you pick — ${count} concert${count===1?"":"s"} this week${topVenues?` at ${topVenues}`:""}, playable in Encore, ticket sources labeled.`;
    intro="";
  }
  // Verified venue info (registry; venue's own website only) on venue
  // pages. Absent for venues without verified info — never guessed.
  const vInfo=kind==="venue"&&venue?resolvedInfoFor(venue.name,venueInfoOverlay):null;
  const venueInfoHtml=vInfo?`<h2>Good to know</h2>`
    +(vInfo.agePolicy?`<p><strong>Age policy:</strong> ${esc(vInfo.agePolicy)} — as stated by the venue</p>`:"")
    +(vInfo.doorPolicy?`<p><strong>At the door:</strong> ${esc(vInfo.doorPolicy)}</p><p class="muted">That is the venue's stated policy — door enforcement can vary night to night.</p>`:"")
    +(vInfo.adaAccess?`<p><strong>Accessibility:</strong> ${esc(vInfo.adaAccess)}</p>`:"")
    :"";
  const canonical=`https://encoreroo.com${path}`;
  const aff=affiliateConfigFromEnv(env);
  const {body,anyPaid}=rowsHtml(music,city,aff);
  const tomorrowHtml=tomorrow.length?`<h2>Tomorrow in ${esc(city.name)}</h2><p class="muted">Not tonight — tomorrow's first concerts, listed separately so tonight's count stays honest.</p>${rowsHtml(tomorrow,city,aff).body}`:"";
  const alsoHtml=also.length?`<h2>Also on in ${esc(city.name)} (not concerts)</h2><p class="muted">Trivia, karaoke, comedy, light displays and similar nights from the same feeds. Not counted above, not in the playable mix.</p>${also.map(e=>`<div class="card"><div class="artist">${esc(e.artist)}</div><div class="muted">${esc(fmtDay(e.date))} · ${esc(e.venue||"Venue TBA")}${e.city?` · ${esc(e.city)}`:""}${e.time?` · ${esc(fmtTime(e.time))}`:""}</div></div>`).join("")}`:"";
  // Dynamic, data-derived summary: busiest rooms + filed-under cities
  // actually present this window. No invented genre/price claims.
  let summary="";
  if(count&&kind!=="venue"){
    const byVenue=new Map(), byCity=new Map();
    for(const e of music){ if(e.venue)byVenue.set(e.venue,(byVenue.get(e.venue)||0)+1); if(e.city)byCity.set(e.city,(byCity.get(e.city)||0)+1); }
    const top=[...byVenue.entries()].sort((a,b)=>b[1]-a[1]).slice(0,4).map(([v,n])=>`${v} (${n})`).join(", ");
    const cities=[...byCity.entries()].sort((a,b)=>b[1]-a[1]).map(([c,n])=>`${c} (${n})`).join(", ");
    summary=`<p class="muted">Busiest rooms in this window: ${esc(top)}. Shows by city: ${esc(cities)}.</p>`;
  }
  const refreshedMs=Number.isFinite(refreshedAtMs)?refreshedAtMs:null;
  const updated=refreshedMs?new Intl.DateTimeFormat("en-US",{timeZone:city.tz,month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"}).format(new Date(refreshedMs)):"time unknown";
  const isStale=stale||partial||gate.reasons.includes("stale");
  const freshness=degraded?`Listings are refreshing right now — check the app for the latest.`
    :isStale?`Listings last refreshed ${updated} · some sources may be out of date`
    :`Updated ${updated}`;
  const thinNote=!gate.indexable&&!degraded&&kind==="city"
    ?`<p class="banner">Quiet week: ${count} distinct concert${count===1?"":"s"} listed in ${esc(city.name)} over the next 7 days. The guide below still holds; listings refresh as sources report new shows.</p>`:"";
  const quietTonight=kind==="tonight"&&count===0&&!degraded
    ?`<p class="banner">No concerts listed in ${esc(city.name)} tonight yet. Tomorrow's shows are below, and the full week is on the <a href="/${city.slug}">${esc(city.name)} guide</a>.</p>`:"";
  const schema={"@context":"https://schema.org","@graph":[
    {"@type":"WebSite",name:"Encore",url:"https://encoreroo.com/",publisher:{"@id":"https://encoreroo.com/#org"}},SOCIAL_ORG_JSONLD_WITH_ID,
    {"@type":"BreadcrumbList",itemListElement:[
      {"@type":"ListItem",position:1,name:"Encore",item:"https://encoreroo.com/"},
      ...(kind==="venue"
        ?[{"@type":"ListItem",position:2,name:`Concerts in ${city.name}`,item:`https://encoreroo.com/${city.slug}`},{"@type":"ListItem",position:3,name:venue.name,item:canonical}]
        :[{"@type":"ListItem",position:2,name:`Concerts in ${city.name}`,item:`https://encoreroo.com/${city.slug}`},
          ...(kind==="city"?[]:[{"@type":"ListItem",position:3,name:kind==="tonight"?"Tonight":"This Weekend",item:canonical}])]),
    ]},
    eventSchema(music,city,canonical),
    ...(kind==="city"&&g?[{"@type":"FAQPage",mainEntity:g.faq.map(f=>({"@type":"Question",name:f.q,acceptedAnswer:{"@type":"Answer",text:f.a}}))}]:[]),
  ]};
  const introHtml=kind==="city"&&g?g.intro.map(p=>`<p>${esc(p)}</p>`).join(""):`<p>${esc(intro)}</p>`;
  const inner=`<h1>${esc(h1)}</h1>${introHtml}`
    +(g&&kind!=="venue"?`<p class="muted">${esc(g.metro)}</p>`:"")
    +`<p class="muted">${esc(freshness)} · ${count} concert${count===1?"":"s"}${kind==="city"?" in the next 7 days":kind==="tonight"?" tonight":kind==="weekend"?" this weekend":" upcoming"} · ticket source labeled per show, price shown only when the source lists one</p>`
    +venueInfoHtml
    +thinNote+quietTonight+summary
    +`<p><a class="cta" href="/?city=${encodeURIComponent(city.name)}&amp;state=${city.state}&amp;when=${when}&amp;play=tonight">▶ Play ${kind==="tonight"?"Tonight Mix":`${esc(city.name)} Mix`}</a></p>`
    +(anyPaid?`<p class="muted">${esc(PAID_LINK_DISCLOSURE)}</p>`:"")
    +(body||`<p class="muted">${degraded?"Show listings are refreshing right now.":"No concerts listed in this window yet."} Open Encore to hear what's on.</p>`)
    +tomorrowHtml+alsoHtml
    +(kind==="venue"
      ?`<p><a href="/${city.slug}">Concerts in ${esc(city.name)}</a> · <a href="/${city.slug}/tonight">${esc(city.name)} tonight</a> · <a href="/${city.slug}/this-weekend">${esc(city.name)} this weekend</a></p>`
      :guideSections(city,kind))
    +alertsShareCta(city,{venue:kind==="venue"?venue.name:null,canonical,source:kind==="venue"?"venue":"seo"})
    +exploreLinks(city,kind);
  const html=head({title,desc,canonical,indexable:gate.indexable,jsonld:schema})+chrome(city,inner);
  return {html,list:music,alsoOn:also,canonical,degraded,stale:isStale,refreshedAtMs:refreshedMs,indexable:gate.indexable,gate};
}

// --- Artist / venue share pages ------------------------------------
// /artist/<city>/<slug> and /venue/<city>/<slug>: shareable URLs
// rendered from the same live pool, with per-artist/venue OG and
// Twitter cards (real listing photo when the source provides one,
// branded card otherwise), self canonical, and internal links.
// Fail-closed: a generic artist name, an unknown slug, or a venue
// with no live listings returns null (handler serves 404) rather
// than a fabricated page. Share pages are noindex by design — they
// exist to be shared, not to sprawl the index; the city guides and
// curated venue pages carry SEO.
// Fail-closed share-target resolution, shared by the share pages,
// the embed player (lib/embed-player.js) and the oEmbed endpoint:
// an unknown city, an unknown slug, a generic artist name, or a
// venue with no live listings resolves to null (callers 404) rather
// than a fabricated target. Pool = music-only, today..today+60 in
// the city's timezone, exactly the share-page window.
export function resolveShareTarget({kind,citySlug,slug,events=[],nowMs=Date.now(),degraded=false}={}){
  const city=CITIES[citySlug]; if(!city||!slug||degraded) return null;
  const today=cityToday(city.tz,nowMs);
  const pool=splitEvents(events).music.filter(e=>e.date>=today&&e.date<=addDays(today,60));
  let matches,displayName,path,blurb="";
  if(kind==="artist"){
    matches=pool.filter(e=>slugify(e.artist)===slug);
    if(!matches.length) return null;
    displayName=matches[0].artist;
    if(isGenericArtistName(displayName)) return null;
    path=`/artist/${city.slug}/${slug}`;
  } else if(kind==="venue"){
    matches=pool.filter(e=>slugify(e.venue||"")===slug||canonicalVenueKey(e.venue)===canonicalVenueKey(slug.replace(/-/g," ")));
    if(!matches.length) return null;
    displayName=matches[0].venue;
    const curated=Object.entries(VENUES).find(([,v])=>v.citySlug===city.slug&&canonicalVenueKey(v.name)===canonicalVenueKey(displayName));
    if(curated) blurb=curated[1].blurb;
    path=curated?`/venue/${curated[0]}`:`/venue/${city.slug}/${slug}`;
  } else return null;
  const photo=matches.find(e=>/^https:\/\//.test(e.image||""))?.image||null;
  return {city,matches,displayName,path,blurb,photo,canonical:`https://encoreroo.com${path}`};
}
export function renderSharePage({kind,citySlug,slug,events=[],nowMs=Date.now(),env={},degraded=false,refreshedAtMs=null,stale=false,partial=false,venueInfoOverlay=null}){
  const target=resolveShareTarget({kind,citySlug,slug,events,nowMs,degraded});
  if(!target) return null;
  const {city,matches,displayName,path,blurb,photo}=target;
  let title,desc;
  if(kind==="artist"){
    const next=matches[0];
    title=`${displayName} in ${city.name} — ${fmtShort(next.date)} at ${next.venue||city.name} | Encore`;
    desc=`Hear ${displayName} and the full bill before the ${fmtDay(next.date)} show at ${next.venue||city.name}. Playable lineup, ticket source labeled, on Encore.`;
  } else {
    title=`${displayName} Shows & Concerts — ${matches[0].city||city.name} | Encore`;
    desc=`${matches.length} upcoming concert${matches.length===1?"":"s"} at ${displayName}. Hear every band on the bill in Encore before you buy.`;
  }
  const canonical=target.canonical;
  const aff=affiliateConfigFromEnv(env);
  const {body,anyPaid}=rowsHtml(matches.slice(0,30),city,aff);
  const refreshedMs=Number.isFinite(refreshedAtMs)?refreshedAtMs:null;
  const updated=refreshedMs?new Intl.DateTimeFormat("en-US",{timeZone:city.tz,month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"}).format(new Date(refreshedMs)):"time unknown";
  const freshness=(stale||partial)?`Listings last refreshed ${updated} · some sources may be out of date`:`Updated ${updated}`;
  const schema={"@context":"https://schema.org","@graph":[
    {"@type":"WebSite",name:"Encore",url:"https://encoreroo.com/",publisher:{"@id":"https://encoreroo.com/#org"}},SOCIAL_ORG_JSONLD_WITH_ID,
    {"@type":"BreadcrumbList",itemListElement:[
      {"@type":"ListItem",position:1,name:"Encore",item:"https://encoreroo.com/"},
      {"@type":"ListItem",position:2,name:`Concerts in ${city.name}`,item:`https://encoreroo.com/${city.slug}`},
      {"@type":"ListItem",position:3,name:displayName,item:canonical}]},
    eventSchema(matches.slice(0,30),city,canonical),
  ]};
  // Verified venue info (registry; venue's own website only) on venue
  // share pages. Absent for venues without verified info — never guessed.
  const vInfo=kind==="venue"?resolvedInfoFor(displayName,venueInfoOverlay):null;
  const venueInfoHtml=vInfo?`<h2>Good to know</h2>`
    +(vInfo.agePolicy?`<p><strong>Age policy:</strong> ${esc(vInfo.agePolicy)} — as stated by the venue</p>`:"")
    +(vInfo.doorPolicy?`<p><strong>At the door:</strong> ${esc(vInfo.doorPolicy)}</p><p class="muted">That is the venue's stated policy — door enforcement can vary night to night.</p>`:"")
    +(vInfo.adaAccess?`<p><strong>Accessibility:</strong> ${esc(vInfo.adaAccess)}</p>`:"")
    :"";
  const inner=`<h1>${esc(kind==="artist"?`${displayName} in ${city.name}`:`Upcoming shows at ${displayName}`)}</h1>`
    +(photo?`<p><img class="hero" src="${esc(photo)}" alt="${esc(displayName)}"></p>`:"")
    +(blurb?`<p>${esc(blurb)}</p>`:"")
    +`<p>${kind==="artist"
      ?`Hear ${esc(displayName)} and everyone else on the bill before you buy: open a show's date in Encore and play its lineup, openers included.`
      :`Open a show's date in Encore to hear the bands on these ${esc(displayName)} bills before you buy, openers included.`}</p>`
    +`<p class="muted">${esc(freshness)} · ${matches.length} upcoming concert${matches.length===1?"":"s"} · ticket source labeled per show, price shown only when the source lists one</p>`
    +venueInfoHtml
    +`<p><a class="cta" href="/?${esc(new URLSearchParams({city:city.name,state:city.state,when:matches[0].date,play:"lineup",ev:matches[0].name||matches[0].artist,artist:matches[0].artist,...(matches[0].venue?{venue:matches[0].venue}:{})}).toString())}">▶ Hear this lineup in Encore</a></p>`
    +(anyPaid?`<p class="muted">${esc(PAID_LINK_DISCLOSURE)}</p>`:"")
    +body
    +alertsShareCta(city,{artist:kind==="artist"?displayName:null,venue:kind==="venue"?displayName:null,canonical,source:"share",shareText:`Hear ${displayName} in ${city.name} before you buy the ticket:`})
    +exploreLinks(city,kind);
  const html=head({title,desc,canonical,ogImage:photo,indexable:false,jsonld:schema,oembed:`https://encoreroo.com/api/oembed?url=${encodeURIComponent(canonical)}`})+chrome(city,inner);
  return {html,list:matches,canonical,indexable:false,displayName};
}

export function renderRobots(){return "User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: https://encoreroo.com/sitemap.xml\n";}
// Sitemap contains only pages that currently pass their gate.
// `passing` = Set of paths ("/phoenix", "/phoenix/tonight",
// "/venue/crescent-ballroom", ...) computed by the handler from
// live data; null = legacy all-pages behavior for tests/callers
// without data. lastmod is emitted only when `lastmodByPath`
// carries an actual listings-refresh date for that page (valid
// YYYY-MM-DD, not in the future); pages without a known refresh
// date omit it rather than claiming they changed today.
export function renderSitemap(nowMs=Date.now(),passing=null,lastmodByPath={}){
  const today=phoenixToday(nowMs);
  const lastmod=u=>{const v=lastmodByPath[u];return /^\d{4}-\d{2}-\d{2}$/.test(v||"")&&v<=today?`<lastmod>${v}</lastmod>`:"";};
  const all=[["/","daily"],...Object.keys(CITIES).flatMap(c=>[[`/${c}`,"daily"],[`/${c}/tonight`,"daily"],[`/${c}/this-weekend`,"daily"]]),["/submit","weekly"],
    ...Object.keys(VENUES).map(s=>[`/venue/${s}`,"weekly"])];
  const urls=all.filter(([u])=>u==="/"||u==="/submit"||!passing||passing.has(u));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(([u,f])=>`<url><loc>https://encoreroo.com${u}</loc>${lastmod(u)}<changefreq>${f}</changefreq></url>`).join("")}</urlset>\n`;
}
// --- CDN cache + gate observability -------------------------------
// A noindex render (thin/stale/partial week) must not sit at the
// edge for 15m + 1h SWR masking the moment the gate legitimately
// flips back: short s-maxage while noindex, normal once indexable.
// Same for the sitemap: an empty/thin sitemap (every city failing
// its gate at generation time) was CDN-cached for 6h, so even a
// same-hour recovery stayed invisible to crawlers. Gate thresholds
// are unchanged; this only stops the CDN from freezing a verdict.
export function seoCacheControl({indexable=false,tonight=false}={}){
  if(!indexable) return "public, max-age=0, s-maxage=300, stale-while-revalidate=600";
  return `public, max-age=0, s-maxage=${tonight?600:900}, stale-while-revalidate=3600`;
}
export function sitemapCacheControl(passingCount=0){
  return passingCount>0
    ? "public, max-age=0, s-maxage=900, stale-while-revalidate=3600"
    : "public, max-age=0, s-maxage=300, stale-while-revalidate=600";
}
// Why a page is (not) indexable, as a response header: enum reasons
// + counts only, no user data. Lets a curl verify the flip instead
// of guessing from the freshness label.
export function gateHeader(gate){
  if(!gate) return "unknown";
  if(gate.indexable){
    // Distinguish a clean pass from a tolerated minority of
    // stale/partial lanes so warming can tell them apart.
    const note=(gate.notes||[])[0];
    if(note==="stale-lane-tolerated"||note==="partial-lane-tolerated"){
      const l=gate.stats?.lanes;
      const bad=l?(l.stale||0)+(l.missing||0)+(l.partial||0):null;
      return `indexable-with-${note.startsWith("stale")?"stale":"partial"}-lane${l?` ${bad}/${l.total}`:""}`;
    }
    return "indexable";
  }
  const clean=(gate.reasons||[]).map(r=>String(r).replace(/[^a-z0-9<>= ._-]/gi,"")).filter(Boolean);
  return (clean.join(", ")||"noindex").slice(0,200);
}
export function render404(){
  const links=Object.values(CITIES).map(c=>`<a href="/${c.slug}">Concerts in ${esc(c.name)}</a>`).join(" · ");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found | Encore</title><meta name="robots" content="noindex, follow"><style>${CSS}</style></head><body><main><h1>Not found</h1><p>That page is not on the calendar. Try a city guide:</p><p>${links}</p><p><a href="/">Open Encore</a> · <a href="/submit">Submit a show</a></p></main></body></html>`;
}
