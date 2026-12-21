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
