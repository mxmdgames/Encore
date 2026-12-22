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
    for(const o of Object.keys(CITIES).filter(x=>x!==c)) assert.ok(html.includes(`href="/${o}"`),`${c} links ${o}`);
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
