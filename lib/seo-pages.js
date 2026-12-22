// SEO city pages: server-rendered at request time from live source lanes
// (shared city cache first, live fan-out on miss in api/not-found.js).
// No hardcoded events, no personal data. City directory below is routing
// metadata only (name/state/centroid/timezone), never event content.
export const CITIES = {
  phoenix: { slug:"phoenix", name:"Phoenix", state:"AZ", lat:"33.45", lng:"-112.07", tz:"America/Phoenix" },
  louisville: { slug:"louisville", name:"Louisville", state:"KY", lat:"38.25", lng:"-85.76", tz:"America/Kentucky/Louisville" },
  denver: { slug:"denver", name:"Denver", state:"CO", lat:"39.74", lng:"-104.99", tz:"America/Denver" },
};
export const cityForRoute = route => CITIES[String(route||"").replace(/-(tonight|weekend)$/,"")] || null;
import { affiliateHref, affiliateConfigFromEnv, PAID_LINK_DISCLOSURE } from "./affiliate.js";
import { parseHttpsUrl, OFFER_HOSTS } from "./zz-source-adapters.js";

export const VENUES = {
  "crescent-ballroom": { name:"Crescent Ballroom", city:"Phoenix", aliases:["Crescent Ballroom"], blurb:"Downtown Phoenix's beloved mid-size room on 2nd Avenue — indie, punk, and touring acts in an intimate hall with a great patio." },
  "valley-bar": { name:"Valley Bar", city:"Phoenix", aliases:["Valley Bar"], blurb:"A basement hideaway in downtown Phoenix for intimate indie, folk, and local bills — arrive early, capacity is cozy." },
  "the-rebel-lounge": { name:"The Rebel Lounge", city:"Phoenix", aliases:["The Rebel Lounge","Rebel Lounge"], blurb:"Phoenix's punk and indie clubhouse on Indian School Road, hosting all-ages energy and touring underground acts." },
  "the-van-buren": { name:"The Van Buren", city:"Phoenix", aliases:["The Van Buren","Van Buren"], blurb:"A historic downtown Phoenix theater turned modern concert hall — bigger touring names with room to move." },
  "marquee-theatre": { name:"Marquee Theatre", city:"Tempe", aliases:["Marquee Theatre","Marquee Theater"], blurb:"Tempe's long-running theater for rock, metal, hip-hop, and EDM bills just off Mill Avenue." },
  "yucca-tap-room": { name:"Yucca Tap Room", city:"Tempe", aliases:["Yucca Tap Room"], blurb:"Tempe's dive-bar institution: cheap, loud, local-first shows and touring punk in a room with real history." },
};
export const SEO_ROUTES = [...Object.keys(CITIES).flatMap(c=>[c,`${c}-tonight`,`${c}-weekend`]),"venue","robots","sitemap"];
const esc = s => String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const norm = s => String(s??"").toLowerCase().replace(/^the\s+/,"").replace(/[^a-z0-9]+/g," ").trim();
export function cityToday(tz="America/Phoenix",nowMs=Date.now()){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(nowMs));
  const o=Object.fromEntries(parts.map(p=>[p.type,p.value])); return `${o.year}-${o.month}-${o.day}`;
}
export const phoenixToday=(nowMs=Date.now())=>cityToday("America/Phoenix",nowMs);
// UTC offset label for a city-local date, for schema.org startDate.
export function tzOffset(tz,isoDate){
  const noon=new Date(`${isoDate}T12:00:00Z`);
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:tz,timeZoneName:"longOffset"}).formatToParts(noon);
  const raw=parts.find(p=>p.type==="timeZoneName")?.value||"GMT";
  const m=raw.match(/GMT([+-]\d{1,2})(?::(\d{2}))?/); if(!m) return "Z";
  return `${m[1][0]}${m[1].slice(1).padStart(2,"0")}:${m[2]||"00"}`;
}
const addDays=(iso,n)=>{const d=new Date(iso+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
const dow=iso=>new Date(iso+"T12:00:00Z").getUTCDay(); // 0 Sun
export function windowFor(route, today){
  if(String(route).endsWith("-tonight")) return {start:today,end:today};
  if(CITIES[route]) return {start:today,end:addDays(today,6)};
  if(route==="venue") return {start:today,end:addDays(today,30)};
  if(String(route).endsWith("-weekend")){
    const d=dow(today); // Fri=5
    let fri; if(d===5) fri=today; else if(d===6) fri=addDays(today,-1); else if(d===0) fri=addDays(today,-2);
    else fri=addDays(today,5-d);
    return {start:fri<today?today:fri, end:addDays(fri,2), fri, sun:addDays(fri,2)};
  }
  return {start:today,end:addDays(today,6)};
}
const fmtDay=iso=>new Intl.DateTimeFormat("en-US",{timeZone:"UTC",weekday:"long",month:"short",day:"numeric"}).format(new Date(iso+"T12:00:00Z"));
const fmtShort=iso=>new Intl.DateTimeFormat("en-US",{timeZone:"UTC",month:"short",day:"numeric"}).format(new Date(iso+"T12:00:00Z"));
function fmtTime(t){ if(!t||!/^\d{2}:\d{2}/.test(t)) return ""; let [h,m]=t.split(":").map(Number); const ap=h>=12?"PM":"AM"; h=h%12||12; return `${h}:${String(m).padStart(2,"0")} ${ap}`; }
export function dedupeEvents(events){
  const map=new Map();
  for(const e of events||[]){
    if(!e?.date||!e?.artist) continue;
    const url=parseHttpsUrl(e.priceUrl||e.url,OFFER_HOSTS,{stripQuery:true})||parseHttpsUrl(e.url,OFFER_HOSTS,{stripQuery:true});
    const clean={...e,url:url||null};
    const k=`${e.date}|${norm(e.artist)}|${norm(e.venue)}`;
    const prev=map.get(k);
    const score=x=>(x.price!=null?2:0)+(x.time?1:0)+(x.url?1:0);
    if(!prev||score(clean)>score(prev)) map.set(k,clean);
  }
  return [...map.values()].sort((a,b)=>a.date.localeCompare(b.date)||String(a.time||"99").localeCompare(String(b.time||"99"))||String(a.artist).localeCompare(String(b.artist)));
}
export function filterEvents(events,route,slug,today){
  const w=windowFor(route,today); let list=dedupeEvents(events).filter(e=>e.date>=w.start&&e.date<=w.end);
  if(route==="venue"){ const v=VENUES[slug]; if(!v) return []; const aliases=v.aliases.map(norm); list=list.filter(e=>aliases.includes(norm(e.venue))); }
  return list.slice(0,50);
}
function metaFor(route,slug,count,today,win){
  const c=cityForRoute(route)||CITIES.phoenix;
  if(String(route).endsWith("-tonight")) return {city:c,path:`/${c.slug}/tonight`,title:`Concerts Tonight in ${c.name} (${fmtShort(today)}) | Encore`,h1:`Concerts tonight in ${c.name} — ${fmtDay(today)}`,desc:`${count} shows in ${c.name} tonight. Press play on tonight's lineup, compare venues and prices, grab tickets on Encore.`,intro:"Hear the lineup before you pick. Every show below is playable in the Encore app — press play, compare the bills, then grab tickets.",og:"/og-image.png"};
  if(String(route).endsWith("-weekend")) return {city:c,path:`/${c.slug}/this-weekend`,title:`Concerts This Weekend in ${c.name} (${fmtShort(win.fri)}–${fmtShort(win.sun)}) | Encore`,h1:`${c.name} concerts this weekend — ${fmtDay(win.fri)} to ${fmtDay(win.sun)}`,desc:`Plan the weekend by ear: ${count} ${c.name} shows Fri–Sun with playable lineups, prices, and ticket links on Encore.`,intro:`Plan the weekend by ear. Hear every band on these ${c.name} bills in Encore before you commit to a night out.`,og:"/og-image.png"};
  if(route==="venue"){const v=VENUES[slug];return {city:CITIES.phoenix,path:`/venue/${slug}`,title:`${v.name} Shows & Concerts — ${v.city} | Encore`,h1:`Upcoming shows at ${v.name}`,desc:`${count} upcoming shows at ${v.name}, ${v.city}. Hear every band on the bill on Encore, check prices and sold-out status, get tickets.`,intro:v.blurb+" Hear every band on the bill in Encore before you buy.",og:"/og-image.png"};}
  return {city:c,path:`/${c.slug}`,title:`Concerts in ${c.name} — Hear Tonight's Lineup | Encore`,h1:`Concerts in ${c.name}`,desc:`Every ${c.name} show this week, playable. Hear each band on Encore before you buy tickets — dates, venues, prices, sold-out checks.`,intro:`Hear the lineup before you pick. ${c.name} shows this week, playable in Encore — compare bands, venues, and prices by ear.`,og:"/og-image.png"};
}
const CSS=`body{margin:0;background:#000;color:#fff;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.5}main{max-width:760px;margin:0 auto;padding:20px 16px 48px}a{color:#1ed760}header,footer{max-width:760px;margin:0 auto;padding:16px}nav a{margin-right:14px;color:#ccc;text-decoration:none}.logo{font-size:28px;font-weight:800;color:#fff;text-decoration:none}h1{font-size:34px;line-height:1.1}h2{margin-top:32px;color:#1ed760}.card{background:#141414;border-radius:14px;padding:14px 16px;margin:10px 0}.artist{font-size:19px;font-weight:700}.muted{color:#aaa}.cta{display:inline-block;background:#1ed760;color:#000;font-weight:700;padding:12px 18px;border-radius:999px;text-decoration:none;margin:8px 8px 0 0}.tickets{display:inline-block;border:1px solid #444;color:#fff;padding:11px 16px;border-radius:999px;text-decoration:none;margin-top:8px}.badge{color:#ff6b6b;font-weight:700}footer{color:#888;font-size:14px}footer a{color:#aaa;margin-right:12px}`;
export function renderSeoPage({route,slug=null,events=[],nowMs=Date.now(),env={},degraded=false,refreshedAtMs=null,stale=false,partial=false}){
  const city=cityForRoute(route)||CITIES.phoenix; const when=String(route).endsWith("-weekend")?"weekend":String(route).endsWith("-tonight")?"tonight":"week"; const today=cityToday(city.tz,nowMs), win=windowFor(route,today);
  let list=degraded?[]:filterEvents(events,route,slug,today);
  // Tonight late rollover handled simply: if empty, show tomorrow
  let extraNote="";
  if(String(route).endsWith("-tonight")&&!degraded&&list.length<3){
    const tom=addDays(today,1); const more=dedupeEvents(events).filter(e=>e.date===tom).slice(0,10);
    if(more.length){list=[...list,...more];extraNote=" Plus tomorrow's first shows.";}
  }
  const m=metaFor(route,slug,list.length,today,win);
  const canonical=`https://encoreroo.com${m.path}`;
  const aff=affiliateConfigFromEnv(env); let anyPaid=false;
  const rowsByDay=new Map(); for(const e of list){ if(!rowsByDay.has(e.date))rowsByDay.set(e.date,[]); rowsByDay.get(e.date).push(e); }
  let body="";
  for(const [date,rows] of rowsByDay){
    body+=`<h2>${esc(fmtDay(date))}</h2>`;
    for(const e of rows){
      const seller=e.ticketSource||e.source||null;
      const link=e.url?affiliateHref(e.url,seller,aff):{href:null,paid:false}; if(link.paid)anyPaid=true;
      const price=e.price!=null?(Number(e.price)===0?"Free":`from $${Number(e.price).toFixed(Number(e.price)%1?2:0)}`):"";
      body+=`<article class="card"><div class="artist">${esc(e.artist)}</div><div class="muted">${esc(e.venue||"Venue TBA")}${e.city?` · ${esc(e.city)}`:""}${e.time?` · ${esc(fmtTime(e.time))}`:""}${price?` · ${esc(price)}`:""}${e.soldOut?' · <span class="badge">Sold out</span>':""}</div><a class="cta" href="/?city=${encodeURIComponent(city.name)}&amp;state=${city.state}&amp;when=${when}&amp;play=tonight">▶ Hear it</a>${link.href&&!e.soldOut?` <a class="tickets" href="${esc(link.href)}" rel="${link.paid?"sponsored nofollow noopener":"nofollow noopener"}">Tickets${seller?` · ${esc(seller)}`:""}${link.paid?" · Paid link":""}</a>`:""}</article>`;
    }
  }
  if(!list.length) body=`<p class="muted">${degraded?"Show listings are refreshing right now.":"No shows listed in this window yet."} Open Encore to hear what's on.</p>`;
  const schema={"@context":"https://schema.org","@graph":[
    {"@type":"WebSite",name:"Encore",url:"https://encoreroo.com/"},
    {"@type":"BreadcrumbList",itemListElement:[{"@type":"ListItem",position:1,name:"Encore",item:"https://encoreroo.com/"},{"@type":"ListItem",position:2,name:m.h1,item:canonical}]},
    {"@type":"ItemList",itemListElement:list.map((e,i)=>{
      const item={"@type":"MusicEvent",name:`${e.artist} at ${e.venue||city.name}`,startDate:e.time?`${e.date}T${e.time.slice(0,5)}:00${tzOffset(city.tz,e.date)}`:e.date,eventStatus:"https://schema.org/EventScheduled",eventAttendanceMode:"https://schema.org/OfflineEventAttendanceMode",location:{"@type":"MusicVenue",name:e.venue||city.name,address:{"@type":"PostalAddress",addressLocality:e.city||city.name,addressRegion:e.state||city.state,addressCountry:"US"}},performer:[{"@type":"MusicGroup",name:e.artist}],url:canonical};
      if(e.price!=null&&e.url) item.offers={"@type":"Offer",url:e.url,price:Number(e.price).toFixed(2),priceCurrency:"USD",availability:e.soldOut?"https://schema.org/SoldOut":"https://schema.org/InStock"};
      return {"@type":"ListItem",position:i+1,item};
    })}
  ]};
  const jsonld=JSON.stringify(schema).replace(/</g,"\\u003c");
  // Honest freshness: label the oldest contributing lane's real
  // refresh time, never render time, and say so when stale/partial.
  const refreshedMs=Number.isFinite(refreshedAtMs)?refreshedAtMs:nowMs;
  const updated=new Intl.DateTimeFormat("en-US",{timeZone:city.tz,month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"}).format(new Date(refreshedMs));
  const freshness=(stale||partial)
    ? `Listings last refreshed ${updated} · some sources may be out of date`
    : `Updated ${updated}`;
  const venueLinks=Object.entries(VENUES).map(([s,v])=>`<a href="/venue/${s}">${esc(v.name)}</a>`).join(" · ");
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(m.title)}</title><meta name="description" content="${esc(m.desc)}"><link rel="canonical" href="${canonical}"><meta property="og:title" content="${esc(m.title)}"><meta property="og:description" content="${esc(m.desc)}"><meta property="og:url" content="${canonical}"><meta property="og:type" content="website"><meta property="og:site_name" content="Encore"><meta property="og:image" content="https://encoreroo.com${m.og}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Encore — Music by the people for the people. Live music near you, playable tonight."><meta name="theme-color" content="#000000"><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(m.title)}"><meta name="twitter:description" content="${esc(m.desc)}"><meta name="twitter:image" content="https://encoreroo.com${m.og}"><style>${CSS}</style><script type="application/ld+json">${jsonld}</script></head><body><header><a class="logo" href="/">Encore</a><nav><a href="/${city.slug}/tonight">Tonight</a><a href="/${city.slug}/this-weekend">This Weekend</a><a href="/${city.slug}">${city.name}</a></nav></header><main><h1>${esc(m.h1)}</h1><p>${esc(m.intro)}${esc(extraNote)}</p><p class="muted">${esc(freshness)} · ${list.length} shows · Prices and sold-out checked in app</p><p><a class="cta" href="/?city=${encodeURIComponent(city.name)}&amp;state=${city.state}&amp;when=${when}&amp;play=tonight">▶ Play Tonight Mix</a></p>${anyPaid?`<p class="muted">${esc(PAID_LINK_DISCLOSURE)}</p>`:""}${body}<nav>${city.slug==="phoenix"?`<p>Venues: ${venueLinks}</p>`:""}<p>More cities: ${Object.values(CITIES).filter(x=>x.slug!==city.slug).map(x=>`<a href="/${x.slug}">Concerts in ${x.name}</a> · <a href="/${x.slug}/tonight">${x.name} tonight</a>`).join(" · ")}</p><p>Run a room or put on shows in ${city.name}? <a href="/submit">Submit a show</a> — verified before anything publishes.</p></nav></main><footer><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/disclosure">Disclosure</a><span>hello@encoreroo.com</span></footer></body></html>`;
  return {html,list,canonical,degraded,stale:stale||partial,refreshedAtMs:refreshedMs};
}
export function renderRobots(){return "User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: https://encoreroo.com/sitemap.xml\n";}
export function renderSitemap(nowMs=Date.now(),venueSlugsWithShows=null){
  const today=phoenixToday(nowMs);
  const urls=[["/","daily"],...Object.keys(CITIES).flatMap(c=>[[`/${c}`,"daily"],[`/${c}/tonight`,"daily"],[`/${c}/this-weekend`,"daily"]]),["/submit","weekly"],
    ...Object.keys(VENUES).filter(s=>!venueSlugsWithShows||venueSlugsWithShows.includes(s)).map(s=>[`/venue/${s}`,"weekly"])];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(([u,f])=>`<url><loc>https://encoreroo.com${u}</loc><lastmod>${today}</lastmod><changefreq>${f}</changefreq></url>`).join("")}</urlset>\n`;
}
export function render404(){
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found | Encore</title><style>${CSS}</style></head><body><main><h1>Not found</h1><p>${Object.values(CITIES).map(c=>`<a href="/${c.slug}">Concerts in ${c.name}</a>`).join(" · ")}</p></main></body></html>`;
}
