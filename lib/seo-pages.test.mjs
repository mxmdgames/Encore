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
test("all seven cities pass the editorial swap-test gate",()=>{
  for(const c of ["phoenix","louisville","denver","tucson","cincinnati","colorado-springs","albuquerque"]){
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
});
