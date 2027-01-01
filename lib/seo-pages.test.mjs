import test from "node:test"; import assert from "node:assert/strict";
import { windowFor, renderSeoPage, renderSitemap, renderRobots, filterEvents } from "./seo-pages.js";
test("weekend windows",()=>{ assert.deepEqual(windowFor("phoenix-weekend","2026-12-21"),{start:"2026-12-25",end:"2026-12-27",fri:"2026-12-25",sun:"2026-12-27"}); // Mon
 assert.equal(windowFor("phoenix-weekend","2026-12-26").start,"2026-12-26"); });
test("render escapes, schema, no fake offers",()=>{
 const ev=[{artist:"<script>x</script>",venue:"Crescent Ballroom",city:"Phoenix",state:"AZ",date:"2026-12-21",time:"20:00",price:null,url:"https://www.songkick.com/concerts/1",source:"Songkick",ticketSource:"Songkick"}];
 const {html,list}=renderSeoPage({route:"venue",slug:"crescent-ballroom",events:ev,nowMs:Date.parse("2026-12-21T20:00:00Z")});
 assert.equal(list.length,1); assert.ok(!html.includes("<script>x")); assert.ok(html.includes("MusicEvent")); assert.ok(!html.includes('"offers"'));
 assert.ok(html.includes('rel="canonical"')||html.includes("canonical"));
});
test("sitemap robots",()=>{ assert.ok(renderRobots().includes("Sitemap:")); assert.ok(renderSitemap(Date.parse("2026-12-21T20:00:00Z")).includes("/phoenix/tonight")); });
test("filter venue alias",()=>{ assert.equal(filterEvents([{artist:"A",venue:"Rebel Lounge",date:"2026-12-22",url:"https://dice.fm/event/x"}],"venue","the-rebel-lounge","2026-12-21").length,1); });
import { CITIES, SEO_ROUTES, cityToday, tzOffset } from "./seo-pages.js";
test("three cities, routes, sitemap, internal links",()=>{
  for(const c of ["phoenix","louisville","denver"]){
    assert.ok(SEO_ROUTES.includes(c)&&SEO_ROUTES.includes(`${c}-tonight`)&&SEO_ROUTES.includes(`${c}-weekend`));
    const sm=renderSitemap(Date.parse("2026-12-21T20:00:00Z"));
    assert.ok(sm.includes(`https://encoreroo.com/${c}/tonight`));
    const today=cityToday(CITIES[c].tz,Date.parse("2026-12-21T20:00:00Z"));
    const {html,canonical}=renderSeoPage({route:c,events:[{artist:"Test Act",venue:"Some Room",city:CITIES[c].name,state:CITIES[c].state,date:today,time:"20:00",price:20,url:"https://www.songkick.com/concerts/1"}],nowMs:Date.parse("2026-12-21T20:00:00Z")});
    assert.equal(canonical,`https://encoreroo.com/${c}`);
    assert.ok(html.includes(`Concerts in ${CITIES[c].name}`));
    assert.ok(html.includes("/submit"));
    assert.ok(html.includes("MusicEvent"));
    for(const o of CITIES[c].near) assert.ok(html.includes(`href="/${o}"`),`${c} links near ${o}`);
  }
});
test("city timezones and schema offsets",()=>{
  assert.equal(tzOffset("America/Phoenix","2026-12-21"),"-07:00");
  assert.equal(tzOffset("America/Denver","2026-12-21"),"-07:00");
  assert.equal(tzOffset("America/Kentucky/Louisville","2026-12-21"),"-05:00");
  assert.equal(tzOffset("America/Denver","2026-07-01"),"-06:00");
  // 04:30Z Dec 22 is still Dec 21 in Phoenix, already Dec 22 in Louisville
  assert.equal(cityToday("America/Phoenix",Date.parse("2026-12-22T04:30:00Z")),"2026-12-21");
  assert.equal(cityToday("America/Kentucky/Louisville",Date.parse("2026-12-22T04:30:00Z")),"2026-12-21");
  assert.equal(cityToday("America/Kentucky/Louisville",Date.parse("2026-12-22T06:30:00Z")),"2026-12-22");
});
test("stale/partial SEO data is labeled with real refresh time, not render time",()=>{
  const nowMs=Date.parse("2026-12-21T20:00:00Z");
  const ev=[{artist:"Test Act",venue:"Some Room",city:"Phoenix",state:"AZ",date:"2026-12-21",time:"20:00",price:20,url:"https://www.songkick.com/concerts/1"}];
  const stale=renderSeoPage({route:"phoenix",events:ev,nowMs,
    refreshedAtMs:nowMs-8*3600_000,stale:true});
  assert.ok(stale.html.includes("Listings last refreshed"));
  assert.ok(stale.html.includes("some sources may be out of date"));
  assert.ok(!stale.html.includes("Updated Dec 21, 1:00 PM"));
  const fresh=renderSeoPage({route:"phoenix",events:ev,nowMs,refreshedAtMs:nowMs});
  assert.ok(fresh.html.includes("Updated Dec 21"));
  assert.ok(!fresh.html.includes("out of date"));
});

import { dedupeEvents, isNonConcert, splitEvents, gateFor, editorialPasses, renderSharePage, slugify } from "./seo-pages.js";
const NOW=Date.parse("2026-12-21T20:00:00Z"); // Mon Dec 21, 1 PM Phoenix
const ev=(artist,venue,date="2026-12-21",extra={})=>({artist,venue,city:"Denver",state:"CO",date,time:"19:00",price:null,url:"https://www.songkick.com/concerts/1",source:"Songkick",ticketSource:"Songkick",...extra});
test("dedupe merges source variants of the same show",()=>{
  const list=dedupeEvents([
    ev("Colorado Symphony","Boettcher Concert Hall","2026-12-22"),
    ev("Colorado Symphony Orchestra","Boettcher Concert Hall","2026-12-22"),
    ev("Disney","Boettcher Concert Hall","2026-12-22"),
    ev("Dillon Francis","The Church","2026-12-26",{time:"22:00"}),
    ev("Decadence Pre-Party: Dillon Francis","The Church Nightclub","2026-12-26",{time:"22:00"}),
    ev("Wes Watkins","HQ Denver","2026-12-26"),
    ev("Wes Watkins Ensemble","HQ","2026-12-26"),
    ev("Some Band","Larimer Lounge","2026-12-26"),
    ev("Some Band","The Larimer Lounge","2026-12-26",{time:"20:00"}),
    ev("Other Band","Ogden Theatre","2026-12-26"),
  ]);
  assert.equal(list.length,5);
  assert.ok(list.some(e=>e.artist==="Colorado Symphony Orchestra"));
});
test("dedupe merges a truncated venue name into the full one (Will Clarke, Roosevelt)",()=>{
  // Live 2027-01-01: Songkick's "Roosevelt Row Marketplace" and
  // JamBase's "Roosevelt" listed the same 4 PM show twice. Token
  // containment makes them one room; the fuller name wins and both
  // ticket links survive with their source labels.
  const sk={artist:"Will Clarke",venue:"Roosevelt Row Marketplace",city:"Phoenix",state:"AZ",date:"2027-01-01",time:"16:00",price:null,url:"https://www.songkick.com/concerts/43553353-will-clarke-at-roosevelt-row-marketplace",source:"Songkick",ticketSource:"Songkick"};
  const jb={artist:"Will Clarke",venue:"Roosevelt",city:"Phoenix",state:"AZ",date:"2027-01-01",time:"16:00",price:null,url:"https://www.jambase.com/show/will-clarke-roosevelt-20270101",source:"JamBase",ticketSource:"JamBase"};
  for(const order of [[sk,jb],[jb,sk]]){
    const list=dedupeEvents(order.map(e=>({...e})));
    assert.equal(list.length,1);
    assert.equal(list[0].venue,"Roosevelt Row Marketplace");
    const labels=[list[0].ticketSource||list[0].source,list[0].altTicketSource].sort();
    assert.deepEqual(labels,["JamBase","Songkick"]);
    const urls=[list[0].url,list[0].altUrl].sort();
    assert.deepEqual(urls,[jb.url,sk.url].sort());
  }
  // Same artist + same start time at a genuinely different room is a
  // different show and stays separate.
  const elsewhere={...jb,venue:"Valley Bar",url:"https://www.jambase.com/show/will-clarke-valley-bar-20270101"};
  assert.equal(dedupeEvents([sk,elsewhere]).length,2);
  // A different artist at the short-name room on another date is
  // untouched (JamBase's Michael Hooker at "Roosevelt", Jan 2).
  const hooker={artist:"Michael Hooker",venue:"Roosevelt",city:"Phoenix",state:"AZ",date:"2027-01-02",time:"21:00",price:null,url:"https://www.jambase.com/show/michael-hooker-roosevelt-20270102",source:"JamBase",ticketSource:"JamBase"};
  assert.equal(dedupeEvents([jb,hooker]).length,2);
});
test("tonight page renders both ticket links on a containment merge",()=>{
  const events=[
    {artist:"Will Clarke",venue:"Roosevelt Row Marketplace",city:"Phoenix",state:"AZ",date:"2026-12-21",time:"16:00",price:null,url:"https://www.songkick.com/concerts/43553353-will-clarke-at-roosevelt-row-marketplace",source:"Songkick",ticketSource:"Songkick"},
    {artist:"Will Clarke",venue:"Roosevelt",city:"Phoenix",state:"AZ",date:"2026-12-21",time:"16:00",price:null,url:"https://www.jambase.com/show/will-clarke-roosevelt-20270101",source:"JamBase",ticketSource:"JamBase"},
    {artist:"Other Act",venue:"Valley Bar",city:"Phoenix",state:"AZ",date:"2026-12-21",time:"20:00",price:null,url:"https://www.songkick.com/concerts/9",source:"Songkick",ticketSource:"Songkick"},
    {artist:"Third Act",venue:"Crescent Ballroom",city:"Phoenix",state:"AZ",date:"2026-12-21",time:"21:00",price:null,url:"https://www.songkick.com/concerts/10",source:"Songkick",ticketSource:"Songkick"},
  ];
  const {html,list}=renderSeoPage({route:"phoenix-tonight",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.equal(list.length,3);
  assert.equal((html.match(/Will Clarke/g)||[]).length>=1,true);
  assert.ok(html.includes("Tickets · Songkick"));
  assert.ok(html.includes("Tickets · JamBase"));
  assert.ok(html.includes("https://www.jambase.com/show/will-clarke-roosevelt-20270101"));
});
test("non-concerts are classified out of music, counts and schema",()=>{
  for(const t of ["Lights Under Louisville","Trivia Night","Karaoke Tuesdays","Gingerbread House Making Party","Melrose Wonderland Holiday Pop-Up Bar","Stand-Up Comedy","Harry Potter Trivia","Ladies Night 2026"])
    assert.ok(isNonConcert({artist:t}),t);
  for(const t of ["Narco","Dillon Francis","Colorado Symphony Orchestra","DJ Shadow"])
    assert.ok(!isNonConcert({artist:t}),t);
  const events=[ev("Narco","The Whirling Tiger"),...[22,23,24,25,26,27].map(d=>ev("Lights Under Louisville","Louisville Mega Cavern",`2026-12-${d}`))];
  const {music,alsoOn}=splitEvents(events);
  assert.equal(music.length,1); assert.equal(alsoOn.length,6);
  const {html,list,indexable}=renderSeoPage({route:"louisville",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.equal(list.length,1); assert.equal(indexable,false);
  assert.ok(html.includes("Also on in Louisville (not concerts)"));
  assert.ok(html.includes('content="noindex, follow"'));
  assert.equal((html.match(/"@type":"MusicEvent"/g)||[]).length,1);
  assert.ok(!html.includes("compare bands, venues, and prices"));
  assert.ok(html.includes("price shown only when the source lists one"));
});
test("indexability gates: counts, venues, days, editorial, degraded, stale",()=>{
  const mk=(n,venues=6,days=5)=>Array.from({length:n},(_,i)=>ev(`Band ${i}`,`Room ${i%venues}`,`2026-12-${21+(i%days)}`,{time:`${18+(i%4)}:00`}));
  const pass=renderSeoPage({route:"phoenix",events:mk(20),nowMs:NOW,refreshedAtMs:NOW});
  assert.equal(pass.indexable,true); assert.ok(!pass.html.includes("noindex"));
  assert.ok(pass.html.includes("Where shows happen in Phoenix"));
  assert.ok(pass.html.includes("Venues worth knowing"));
  assert.ok(pass.html.includes('"@type":"FAQPage"'));
  assert.ok(pass.html.includes('href="/tucson"')&&pass.html.includes('href="/phoenix/tonight"')&&pass.html.includes('href="/venue/crescent-ballroom"'));
  const thin=renderSeoPage({route:"albuquerque",events:mk(3),nowMs:NOW,refreshedAtMs:NOW});
  assert.equal(thin.indexable,false); assert.ok(thin.html.includes("Quiet week"));
  const degraded=renderSeoPage({route:"phoenix",events:mk(20),nowMs:NOW,degraded:true});
  assert.equal(degraded.indexable,false);
  const staleTonight=renderSeoPage({route:"phoenix-tonight",events:mk(5,5,1),nowMs:NOW,refreshedAtMs:NOW-7*3600_000});
  assert.equal(staleTonight.indexable,false); assert.ok(staleTonight.gate.reasons.includes("stale"));
  const quietTonight=renderSeoPage({route:"cincinnati-tonight",events:[ev("Tomorrow Band","Bogart's","2026-12-22")],nowMs:NOW,refreshedAtMs:NOW});
  assert.equal(quietTonight.list.length,0); assert.equal(quietTonight.indexable,false);
  assert.ok(quietTonight.html.includes("Tomorrow in Cincinnati"));
  assert.ok(quietTonight.html.includes("0 concerts tonight"));
});
test("all eleven cities pass the editorial swap-test gate",()=>{
  for(const c of ["phoenix","louisville","denver","tucson","cincinnati","colorado-springs","albuquerque","portland","atlanta","philadelphia","washington-dc"]){
    assert.ok(editorialPasses(c),c);
    assert.ok(SEO_ROUTES.includes(c)&&SEO_ROUTES.includes(`${c}-tonight`)&&SEO_ROUTES.includes(`${c}-weekend`),c);
  }
});
test("sitemap lists only gate-passing pages",()=>{
  const sm=renderSitemap(NOW,new Set(["/phoenix","/phoenix/tonight","/venue/crescent-ballroom"]),{"/phoenix":"2026-12-20"});
  assert.ok(sm.includes("https://encoreroo.com/phoenix<"));
  assert.ok(sm.includes("<lastmod>2026-12-20</lastmod>"));
  assert.ok(!sm.includes("/louisville")); assert.ok(!sm.includes("/albuquerque"));
  assert.ok(sm.includes("https://encoreroo.com/submit"));
});
test("artist and venue share pages: OG cards, canonical, fail-closed",()=>{
  const events=[ev("Gateway","The Rebel Lounge","2026-12-21",{city:"Phoenix",state:"AZ",image:"https://images.example.com/gateway.jpg"}),
                ev("Gateway","Valley Bar","2026-12-23",{city:"Phoenix",state:"AZ"})];
  const artist=renderSharePage({kind:"artist",citySlug:"phoenix",slug:"gateway",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(artist); assert.equal(artist.canonical,"https://encoreroo.com/artist/phoenix/gateway");
  assert.ok(artist.html.includes('property="og:image" content="https://images.example.com/gateway.jpg"'));
  assert.ok(artist.html.includes('name="twitter:card"'));
  assert.ok(artist.html.includes("Gateway in Phoenix"));
  assert.ok(artist.html.includes('href="/phoenix/tonight"'));
  assert.equal(renderSharePage({kind:"artist",citySlug:"phoenix",slug:"nobody",events,nowMs:NOW}),null);
  assert.equal(renderSharePage({kind:"artist",citySlug:"phoenix",slug:"gateway",events:[],nowMs:NOW}),null);
  const venue=renderSharePage({kind:"venue",citySlug:"phoenix",slug:"the-rebel-lounge",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(venue); assert.equal(venue.canonical,"https://encoreroo.com/venue/the-rebel-lounge");
  const dynamic=renderSharePage({kind:"venue",citySlug:"phoenix",slug:"valley-bar",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.equal(dynamic.canonical,"https://encoreroo.com/venue/valley-bar");
  assert.equal(slugify("Cervantes' Masterpiece Ballroom"),"cervantes-masterpiece-ballroom");
});

test("share pages carry oEmbed discovery for their own URL; guides do not",()=>{
  const events=[ev("Gateway","The Rebel Lounge","2026-12-21",{city:"Phoenix",state:"AZ"})];
  const share=renderSharePage({kind:"artist",citySlug:"phoenix",slug:"gateway",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(share.html.includes('<link rel="alternate" type="application/json+oembed"'));
  assert.ok(share.html.includes(`href="https://encoreroo.com/api/oembed?url=${encodeURIComponent("https://encoreroo.com/artist/phoenix/gateway")}"`));
  const venueShare=renderSharePage({kind:"venue",citySlug:"phoenix",slug:"the-rebel-lounge",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(venueShare.html.includes("api/oembed?url="));
  assert.ok(venueShare.html.includes(encodeURIComponent("https://encoreroo.com/venue/the-rebel-lounge")));
  const guide=renderSeoPage({route:"phoenix",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(!guide.html.includes("api/oembed"),"city guides carry no oEmbed discovery");
});

test("venue info block: verified registry info renders, unverified venues get none",()=>{
  const tb=renderSharePage({kind:"venue",citySlug:"phoenix",slug:"thunderbird-lounge",events:[ev("Door Band","Thunderbird Lounge","2026-12-23",{city:"Phoenix",state:"AZ"})],nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(tb);
  assert.ok(tb.html.includes("Good to know"));
  assert.ok(tb.html.includes("Age policy:"));
  assert.ok(tb.html.includes("21+"));
  assert.ok(tb.html.includes("At the door:"));
  assert.ok(tb.html.includes("No backpacks or oversized bags"));
  assert.ok(tb.html.includes("door enforcement can vary night to night"));
  assert.ok(tb.html.includes("Accessibility:"));
  assert.ok(tb.html.includes("handicap accessible"));
  const vb=renderSharePage({kind:"venue",citySlug:"phoenix",slug:"valley-bar",events:[ev("Quiet Band","Valley Bar","2026-12-23",{city:"Phoenix",state:"AZ"})],nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(vb); assert.ok(!vb.html.includes("Good to know"));
  const seo=renderSeoPage({route:"venue",slug:"the-van-buren",events:[ev("Big Band","The Van Buren","2026-12-23",{city:"Phoenix",state:"AZ"})],nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(seo.html.includes("Good to know"));
  assert.ok(seo.html.includes("factory-sealed water bottles"));
  assert.ok(seo.html.includes("Accessible seating area"));
  assert.ok(!seo.html.includes("Age policy:"));
});

test("SEO + share pages carry prefilled email-alerts and share CTAs",()=>{
  const today=cityToday(CITIES.phoenix.tz,NOW);
  const {html}=renderSeoPage({route:"phoenix",events:[{artist:"Test Act",venue:"Some Room",city:"Phoenix",state:"AZ",date:today,time:"20:00",price:null,url:"https://www.songkick.com/concerts/1"}],nowMs:NOW});
  assert.ok(html.includes("Get free email alerts"));
  assert.ok(html.includes("alerts=1"));
  assert.ok(html.includes("no spam, unsubscribe anytime"));
  assert.ok(html.includes("Text this to a friend"));
  const share=renderSharePage({kind:"artist",citySlug:"phoenix",slug:"test-act",events:[{artist:"Test Act",venue:"Some Room",city:"Phoenix",state:"AZ",date:today,time:"20:00",price:null,url:"https://www.songkick.com/concerts/1"}],nowMs:NOW});
  assert.ok(share.html.includes("artist=Test+Act"));
  assert.ok(share.html.includes("Never miss a show"));
  // Attribution preservation: city guide alerts = seo/organic,
  // share-page alerts + friend links = share/social bucket only.
  assert.ok(html.includes("utm_source=seo"));
  assert.ok(share.html.includes("utm_source=share"));
  assert.ok(share.html.includes(encodeURIComponent("?utm_source=share&utm_medium=social")));
  assert.ok(!share.html.includes('rel="canonical" href="https://encoreroo.com/artist/phoenix/test-act?'));
});

import { readFileSync } from "node:fs";
test("row play links cue that bill's lineup deep link",()=>{
  const events=[
    ev("Band A","Room A","2026-12-23",{city:"Phoenix",state:"AZ"}),
    ev("Band B","Room B","2026-12-25",{city:"Phoenix",state:"AZ",time:"21:00"}),
  ];
  const {html}=renderSeoPage({route:"phoenix",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(html.includes("when=2026-12-23&amp;play=lineup&amp;ev=Band+A"));
  assert.ok(html.includes("when=2026-12-25&amp;play=lineup&amp;ev=Band+B"));
  assert.ok(html.includes("▶ Hear this lineup"));
  const share=renderSharePage({kind:"artist",citySlug:"phoenix",slug:"band-a",events,nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(share.html.includes("when=2026-12-23&amp;play=lineup"));
  assert.ok(share.html.includes("Hear this lineup in Encore"));
});
test("sitemap lastmod is never fabricated",()=>{
  const bare=renderSitemap(NOW,new Set(["/phoenix","/venue/crescent-ballroom"]),{});
  assert.ok(!bare.includes("<lastmod>"),"no refresh date known -> no lastmod");
  const dated=renderSitemap(NOW,new Set(["/phoenix"]),{"/phoenix":"2026-12-20","/submit":"not-a-date","/":"2027-01-01"});
  assert.ok(dated.includes("<loc>https://encoreroo.com/phoenix</loc><lastmod>2026-12-20</lastmod>"));
  assert.ok(!dated.includes("not-a-date"));
  assert.ok(!dated.includes("2027-01-01"),"future lastmod dropped");
  assert.equal((dated.match(/<lastmod>/g)||[]).length,1);
});
test("unknown paths get a real 404, not the SPA shell (no soft-404)",()=>{
  const cfg=JSON.parse(readFileSync(new URL("../vercel.json",import.meta.url),"utf8"));
  const last=cfg.rewrites[cfg.rewrites.length-1];
  assert.equal(last.destination,"/api/not-found?seo=not-found");
  assert.ok(!cfg.rewrites.some(r=>r.destination==="/index.html"));
  const re=new RegExp(`^${last.source}$`);
  assert.ok(re.test("/definitely-not-a-page"));
  assert.ok(re.test("/phoenix/typo"));
  assert.ok(!re.test("/"),"home is never rewritten to the 404 handler");
  assert.ok(!re.test("/api/source/songkick"));
});
test("legal copy: no live affiliate links, email signup not save-gated",()=>{
  const read=p=>readFileSync(new URL(`../public/${p}`,import.meta.url),"utf8");
  for(const p of ["privacy.html","terms.html","disclosure.html"]){
    const t=read(p);
    assert.ok(t.includes("No ")&&t.toLowerCase().includes("currently"),p);
    assert.ok(!/Some ticket links may/.test(t),p);
  }
  const privacy=read("privacy.html");
  assert.ok(!privacy.includes("only if you opt in to email updates after saving a show"));
  assert.ok(privacy.includes("saving is never required to sign up"));
  assert.ok(!privacy.includes("apply affiliate codes"));
});
test("app footer lists all eleven guide cities and never prints Invalid Date",()=>{
  const app=readFileSync(new URL("../src/App.tsx",import.meta.url),"utf8");
  for(const slug of ["phoenix","louisville","denver","tucson","cincinnati","colorado-springs","albuquerque","portland","atlanta","philadelphia","washington-dc"])
    assert.ok(app.includes(`href="/${slug}"`),slug);
  assert.ok(!app.includes('"Invalid Date"'));
});
test("Tucson + Cincinnati curated venues and per-bill Hear-it",()=>{
  const nowMs=Date.parse("2026-12-21T20:00:00Z");
  const ev=(artist,venue,city,state,date="2026-12-23")=>({artist,venue,city,state,date,time:"20:00",price:null,url:"https://www.songkick.com/concerts/1"});
  // Cincinnati guide links curated venue pages, not dynamic share URLs.
  const cin=renderSeoPage({route:"cincinnati",events:[ev("Test Act","Bogart's","Cincinnati","OH")],nowMs,refreshedAtMs:nowMs});
  for(const s of ["bogarts","taft-theatre","southgate-house-revival","ludlow-garage","megacorp-pavilion","memorial-hall-cincinnati"])
    assert.ok(cin.html.includes(`href="/venue/${s}"`),s);
  // Per-bill Hear-it: lineup deep link naming the show, not tonight mix.
  assert.ok(cin.html.includes("play=lineup")&&cin.html.includes("ev=Test+Act"));
  assert.ok(cin.html.includes("Hear this lineup"));
  // Curated venue page filters its own room (Southgate sub-room folds in).
  const sg=renderSeoPage({route:"venue",slug:"southgate-house-revival",
    events:[ev("A Band","Southgate House Revival","Newport","KY"),ev("B Band","Bogart's","Cincinnati","OH")],nowMs,refreshedAtMs:nowMs});
  assert.equal(sg.list.length,1); assert.equal(sg.canonical,"https://encoreroo.com/venue/southgate-house-revival");
  // Tucson guide links Fox + La Rosa curated pages.
  const tuc=renderSeoPage({route:"tucson",events:[ev("Test Act","Fox Tucson Theatre","Tucson","AZ")],nowMs,refreshedAtMs:nowMs});
  assert.ok(tuc.html.includes('href="/venue/fox-tucson-theatre"'));
  assert.ok(tuc.html.includes('href="/venue/la-rosa"'));
});

test("tier-2 cities: routes, curated venues, vercel rewrites, share map",()=>{
  const cfg=JSON.parse(readFileSync(new URL("../vercel.json",import.meta.url),"utf8"));
  const sources=new Set(cfg.rewrites.map(r=>r.source));
  for(const c of ["portland","atlanta","philadelphia","washington-dc"]){
    for(const suffix of ["","/tonight","/this-weekend"]) assert.ok(sources.has(`/${c}${suffix}`),`${c}${suffix}`);
    const {html,canonical}=renderSeoPage({route:c,events:[],nowMs:NOW,refreshedAtMs:NOW});
    assert.equal(canonical,`https://encoreroo.com/${c}`);
    assert.ok(html.includes(`Concerts in ${CITIES[c].name}`));
    assert.ok(html.includes("Venues worth knowing"));
    for(const o of CITIES[c].near) assert.ok(html.includes(`href="/${o}"`),`${c} links near ${o}`);
  }
  // Curated venue pages exist and filter their own room.
  const ev2=(artist,venue,city,state)=>({artist,venue,city,state,date:"2026-12-23",time:"20:00",price:null,url:"https://www.songkick.com/concerts/1"});
  const ms=renderSeoPage({route:"venue",slug:"mississippi-studios",
    events:[ev2("A Band","Mississippi Studios","Portland","OR"),ev2("B Band","Wonder Ballroom","Portland","OR")],nowMs:NOW,refreshedAtMs:NOW});
  assert.equal(ms.list.length,1); assert.equal(ms.canonical,"https://encoreroo.com/venue/mississippi-studios");
  const dc=renderSeoPage({route:"washington-dc",events:[ev2("Test Act","9:30 Club","Washington","DC")],nowMs:NOW,refreshedAtMs:NOW});
  assert.ok(dc.html.includes('href="/venue/930-club"'));
  assert.ok(dc.html.includes("play=lineup"));
  // Share-URL minting knows the new metros and suburbs, state-checked.
  const share=readFileSync(new URL("../src/encore-share-url.js",import.meta.url),"utf8");
  for(const k of ['"portland|OR"','"vancouver|WA"','"atlanta|GA"','"camden|NJ"','"washington|DC"','"silver spring|MD"'])
    assert.ok(share.includes(k),k);
  assert.ok(!share.includes('"portland|ME"'),"Portland ME must not mint Portland OR share pages");
});

import { seoCacheControl, sitemapCacheControl, gateHeader } from "./seo-pages.js";
test("CDN cache never freezes a noindex verdict or an empty sitemap",()=>{
  // Noindex renders re-check at the edge within minutes so a
  // legitimate gate flip is visible; indexable keeps normal terms.
  assert.ok(seoCacheControl({indexable:false}).includes("s-maxage=300"));
  assert.ok(seoCacheControl({indexable:true}).includes("s-maxage=900"));
  assert.ok(seoCacheControl({indexable:true,tonight:true}).includes("s-maxage=600"));
  assert.ok(sitemapCacheControl(0).includes("s-maxage=300"));
  assert.ok(sitemapCacheControl(12).includes("s-maxage=900"));
  assert.ok(!sitemapCacheControl(0).includes("21600"));
});
test("gate header names the noindex reasons, counts only",()=>{
  assert.equal(gateHeader({indexable:true,reasons:[]}),"indexable");
  assert.equal(gateHeader({indexable:false,reasons:["partial","events 9<15"]}),"partial, events 9<15");
  assert.equal(gateHeader(null),"unknown");
  assert.ok(!gateHeader({indexable:false,reasons:["x\r\nSet-Cookie: evil"]}).includes("\r"));
});
test("SEO handler revalidates stale lanes and threads waitUntil",()=>{
  const handler=readFileSync(new URL("../api/not-found.js",import.meta.url),"utf8");
  assert.ok(handler.includes("staleLanes"),"stale cache hits trigger revalidation");
  assert.ok(handler.includes("env,waitUntil"),"waitUntil reaches the source handler");
  assert.ok(handler.includes("sitemapCacheControl(passing.size)"));
  assert.ok(handler.includes("for(const city of Object.values(CITIES))"),"sitemap cities sequential, no fan-out burst");
  assert.ok(handler.includes('"X-Encore-Seo-Gate":gateHeader(page.gate)'));
});

test("minority stale/partial lane cannot hide a city (2026-12-22)",()=>{
  const mk=(n,venues=6,days=5)=>Array.from({length:n},(_,i)=>ev(`Band ${i}`,`Room ${i%venues}`,`2026-12-${21+(i%days)}`,{time:`${18+(i%4)}:00`}));
  const H=3600_000;
  // 1 of 7 lanes stale, fresh lanes 1h old, oldest lane 20h:
  // indexable, banner still honest, header distinguishes it.
  const one=renderSeoPage({route:"phoenix",events:mk(20),nowMs:NOW,
    refreshedAtMs:NOW-20*H,freshRefreshedAtMs:NOW-H,stale:true,
    lanes:{total:7,stale:1,missing:0,fresh:6}});
  assert.equal(one.indexable,true);
  assert.ok(!one.html.includes("noindex"));
  assert.ok(one.html.includes("some sources may be out of date"),"banner stays honest");
  assert.equal(gateHeader(one.gate),"indexable-with-stale-lane 1/7");
  // 2 of 7 bad (1 stale + 1 missing) is still a minority.
  const two=renderSeoPage({route:"phoenix",events:mk(20),nowMs:NOW,
    refreshedAtMs:NOW-20*H,freshRefreshedAtMs:NOW-H,stale:true,partial:true,
    lanes:{total:7,stale:1,missing:1,fresh:5}});
  assert.equal(two.indexable,true);
  assert.equal(gateHeader(two.gate),"indexable-with-stale-lane 2/7");
  // Partial-only minority.
  const part=renderSeoPage({route:"phoenix",events:mk(20),nowMs:NOW,
    refreshedAtMs:NOW-H,freshRefreshedAtMs:NOW-H,partial:true,
    lanes:{total:7,stale:0,missing:2,fresh:5}});
  assert.equal(part.indexable,true);
  assert.equal(gateHeader(part.gate),"indexable-with-partial-lane 2/7");
  // Majority bad (3/7 and 4/7) still noindexes.
  for(const bad of [3,4]){
    const maj=renderSeoPage({route:"phoenix",events:mk(20),nowMs:NOW,
      refreshedAtMs:NOW-H,freshRefreshedAtMs:NOW-H,stale:true,
      lanes:{total:7,stale:bad,missing:0,fresh:7-bad}});
    assert.equal(maj.indexable,false,`bad=${bad}`);
    assert.ok(maj.gate.reasons.includes("stale"));
  }
  // Old fresh lanes: minority stale cannot save stale data.
  const oldCity=renderSeoPage({route:"phoenix",events:mk(20),nowMs:NOW,
    refreshedAtMs:NOW-30*H,freshRefreshedAtMs:NOW-25*H,stale:true,
    lanes:{total:7,stale:1,missing:0,fresh:6}});
  assert.equal(oldCity.indexable,false);
  assert.ok(oldCity.gate.reasons.includes("stale"));
  // Tonight 6h limit applies to the fresh lanes.
  const tonightOk=renderSeoPage({route:"phoenix-tonight",events:mk(5,5,1),nowMs:NOW,
    refreshedAtMs:NOW-20*H,freshRefreshedAtMs:NOW-5*H,stale:true,
    lanes:{total:7,stale:1,missing:0,fresh:6}});
  assert.equal(tonightOk.indexable,true);
  const tonightOld=renderSeoPage({route:"phoenix-tonight",events:mk(5,5,1),nowMs:NOW,
    refreshedAtMs:NOW-20*H,freshRefreshedAtMs:NOW-7*H,stale:true,
    lanes:{total:7,stale:1,missing:0,fresh:6}});
  assert.equal(tonightOld.indexable,false);
  // Thin counts and degraded still noindex despite minority lanes.
  const thin=renderSeoPage({route:"phoenix",events:mk(5),nowMs:NOW,
    refreshedAtMs:NOW-H,freshRefreshedAtMs:NOW-H,stale:true,
    lanes:{total:7,stale:1,missing:0,fresh:6}});
  assert.equal(thin.indexable,false);
  const deg=gateFor({route:"phoenix",music:mk(20),today:"2026-12-21",nowMs:NOW,
    degraded:true,refreshedAtMs:NOW-H,freshRefreshedAtMs:NOW-H,stale:true,
    lanes:{total:7,stale:1,missing:0,fresh:6}});
  assert.equal(deg.indexable,false);
  // Fewer than 2 fresh lanes: no tolerance.
  const fewFresh=gateFor({route:"phoenix",music:mk(20),today:"2026-12-21",nowMs:NOW,
    refreshedAtMs:NOW-H,freshRefreshedAtMs:NOW-H,stale:true,
    lanes:{total:7,stale:2,missing:0,fresh:1}});
  assert.equal(fewFresh.indexable,false);
  // No lane counts: legacy fail-closed behavior unchanged.
  const legacy=renderSeoPage({route:"phoenix",events:mk(20),nowMs:NOW,
    refreshedAtMs:NOW-H,stale:true});
  assert.equal(legacy.indexable,false);
  // Freshness unknown still noindexes.
  const unknown=renderSeoPage({route:"phoenix",events:mk(20),nowMs:NOW,
    stale:true,lanes:{total:7,stale:1,missing:0,fresh:6}});
  assert.equal(unknown.indexable,false);
  assert.ok(unknown.gate.reasons.includes("freshness-unknown"));
  // Handler threads lane counts into sitemap + page renders.
  const handler=readFileSync(new URL("../api/not-found.js",import.meta.url),"utf8");
  assert.ok(handler.includes("lanes:data.lanes"),"sitemap uses same gate with lanes");
  assert.ok(handler.includes("lanes:cityData?.lanes"),"page render gets lanes");
  assert.ok(handler.includes("freshRefreshedAtMs"),"fresh-lane timestamp tracked");
});
