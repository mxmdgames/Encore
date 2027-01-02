import { apiError, json } from "../lib/http.js";
import { adapt } from "../lib/vercel-adapter.js";
import { handleOut } from "../lib/out-click.js";
import { SEO_ROUTES, VENUES, CITIES, cityForRoute, cityToday, renderSeoPage, renderSharePage, renderRobots, renderSitemap, render404, filterEvents, seoCacheControl, sitemapCacheControl, gateHeader, resolveShareTarget } from "../lib/seo-pages.js";
import { renderEmbedPage, parseOembedTarget, buildOembed, embedResponseHeaders } from "../lib/embed-player.js";
import { onRequestGet as sourceGet } from "../functions/api/source/[name].js";
import { cacheStore, readCityCache, freshnessOf, PREWARM_SOURCES, refilterBody } from "../lib/city-cache.js";
import { loadVenueInfoOverlay } from "../lib/venue-info.js";
import { canonicalizeSourceQuery } from "../lib/source-canonical.js";
// /out/* and SEO/share routes rewrite here (12/12 function cap);
// other misses JSON 404.
const SEO_SOURCES=[...PREWARM_SOURCES,"venue"];
// Dynamic runtime data: shared city cache first; on a cold city, fan out
// live through the real source lanes (same gates/rate limits/cache writes
// as the app) so a first crawler/visitor still gets real shows and the
// cache is warm for everyone after. Never hardcoded events.
async function cityEvents(env,city,request,waitUntil){
  const place={city:city.name,state:city.state,lat:city.lat,lng:city.lng};
  try{
    const store=cacheStore(env); const all=[]; const missing=[]; const staleLanes=[];
    // Lane accounting for the SEO gate: one stale/missing lane
    // must not hide a whole city, so the gate needs counts, not
    // just booleans. refreshedAtMs stays the OLDEST lane (honest
    // banner); freshRefreshedAtMs is the oldest FRESH lane. A lane
    // whose (cached or live) body is degraded answered with real
    // events but incompletely: it counts as a partial lane, not
    // missing — degraded bodies cache with their flag intact
    // (lib/city-cache.js), so a partial lane can be current.
    let refreshedAtMs=null, freshRefreshedAtMs=null, stale=false, partial=false;
    let laneTotal=0; const downLanes=new Set(); const partialLanes=new Set();
    const noteFreshness=(ms,isStale)=>{
      if(Number.isFinite(ms)) refreshedAtMs=refreshedAtMs==null?ms:Math.min(refreshedAtMs,ms);
      if(isStale) stale=true;
      else if(Number.isFinite(ms)) freshRefreshedAtMs=freshRefreshedAtMs==null?ms:Math.min(freshRefreshedAtMs,ms);
    };
    if(store){
      await Promise.all(SEO_SOURCES.map(async source=>{
        const canon=canonicalizeSourceQuery(source,{...place});
        if(canon.error||canon.unknownSource) return;
        const hit=await readCityCache(store,canon.key,{}).catch(()=>null);
        if(hit?.body?.events){
          laneTotal++;
          all.push(...refilterBody(hit.body,{nowMs:Date.now()}).events);
          const fetchedMs=Date.parse(hit.body.fetchedAt??"");
          const isStale=hit.entry?!freshnessOf(hit.entry,Date.now()).fresh:false;
          if(isStale) staleLanes.push(source);
          else if(hit.body.degraded) partialLanes.add(source);
          if(hit.body.degraded) partial=true;
          noteFreshness(Number.isFinite(fetchedMs)?fetchedMs:hit.entry?.storedAt,isStale);
        }
        else missing.push(source);
      }));
    } else missing.push(...SEO_SOURCES);
    // Stale cache hits serve this render honestly labeled, but the
    // SEO path reads Redis directly and used to never trigger the
    // source handler's stale-while-revalidate refresh — a city
    // could stay stale/noindex until app traffic warmed it. Route
    // stale lanes through sourceGet in the background (its refresh
    // lock dedupes; waitUntil keeps the invocation alive for it).
    if(staleLanes.length){
      const origin=new URL(request.url).origin;
      for(const source of staleLanes){
        const qs=new URLSearchParams(place).toString();
        const revalidate=sourceGet({request:new Request(`${origin}/api/source/${source}?${qs}`,{headers:request.headers}),params:{name:source},env,waitUntil})
          .then(res=>res.text()).catch(()=>{});
        if(typeof waitUntil==="function") waitUntil(revalidate);
      }
    }
    if(missing.length){
      const origin=new URL(request.url).origin;
      await Promise.all(missing.map(async source=>{
        laneTotal++;
        try{
          const qs=new URLSearchParams(place).toString();
          const res=await sourceGet({request:new Request(`${origin}/api/source/${source}?${qs}`,{headers:request.headers}),params:{name:source},env,waitUntil});
          const body=await res.json().catch(()=>null);
          if(body?.events?.length) all.push(...body.events);
          if(!body||body.status==="down"||body.status==="timeout"){ partial=true; downLanes.add(source); }
          else if(body.stale){ if(!staleLanes.includes(source)) staleLanes.push(source); if(body.degraded) partial=true; }
          else if(body.degraded){ partial=true; partialLanes.add(source); /* answered with events, incompletely: partial, not missing */ }
          if(!downLanes.has(source)){
            const fetchedMs=Date.parse(body?.fetchedAt??"");
            noteFreshness(Number.isFinite(fetchedMs)?fetchedMs:Date.now(),Boolean(body?.stale));
          }
        }catch{ partial=true; downLanes.add(source); /* lane down: other lanes still render, labeled partial */ }
      }));
    }
    const lanes={total:laneTotal,stale:staleLanes.length,missing:downLanes.size,partial:partialLanes.size,
      fresh:Math.max(0,laneTotal-staleLanes.length-downLanes.size-partialLanes.size)};
    return all.length?{events:all,refreshedAtMs,freshRefreshedAtMs,stale,partial,lanes}:null;
  }catch{ return null; }
}
const htmlRes=(body,{status=200,cache="public, max-age=0, s-maxage=900, stale-while-revalidate=3600",extra={}}={})=>new Response(body,{status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":cache,"X-Content-Type-Options":"nosniff","Referrer-Policy":"strict-origin-when-cross-origin",...extra}});
const noindexIf=(indexable)=>indexable?{}:{"X-Robots-Tag":"noindex, follow"};
async function handleSeo({request,env,waitUntil}){
  const url=new URL(request.url); const seo=url.searchParams.get("seo");
  if(!SEO_ROUTES.includes(seo)) return htmlRes(render404(),{status:404,cache:"no-store"});
  if(seo==="robots") return new Response(renderRobots(),{headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"public, max-age=0, s-maxage=21600"}});
  if(seo==="sitemap"){
    // Only pages currently passing their indexability gate are
    // listed; thin/degraded/stale pages leave the sitemap the same
    // render they gain noindex. Cache-first per city, CDN-cached.
    const nowMs=Date.now(); const passing=new Set(); const lastmod={};
    // Sequential per city: 11 cities x 7 lanes in parallel bursts
    // the shared fan-out budget and can make the sitemap itself
    // the cause of partial/noindex verdicts. Cache hits stay fast.
    for(const city of Object.values(CITIES)){
      const data=await cityEvents(env,city,request,waitUntil);
      if(!data) continue;
      for(const route of [city.slug,`${city.slug}-tonight`,`${city.slug}-weekend`]){
        const r=renderSeoPage({route,events:data.events,env,nowMs,
          refreshedAtMs:data.refreshedAtMs,freshRefreshedAtMs:data.freshRefreshedAtMs,stale:data.stale,partial:data.partial,lanes:data.lanes});
        if(r.indexable){ passing.add(new URL(r.canonical).pathname);
          if(Number.isFinite(data.refreshedAtMs)) lastmod[new URL(r.canonical).pathname]=cityToday(city.tz,data.refreshedAtMs); }
      }
      for(const [slug,v] of Object.entries(VENUES).filter(([,v])=>v.citySlug===city.slug)){
        const r=renderSeoPage({route:"venue",slug,events:data.events,env,nowMs,
          refreshedAtMs:data.refreshedAtMs,freshRefreshedAtMs:data.freshRefreshedAtMs,stale:data.stale,partial:data.partial,lanes:data.lanes});
        if(r.indexable){ passing.add(`/venue/${slug}`);
          if(Number.isFinite(data.refreshedAtMs)) lastmod[`/venue/${slug}`]=cityToday(city.tz,data.refreshedAtMs); }
      }
    }
    return new Response(renderSitemap(nowMs,passing,lastmod),{headers:{"Content-Type":"application/xml; charset=utf-8","Cache-Control":sitemapCacheControl(passing.size),"X-Encore-Seo-Gate":`passing=${passing.size}`}});
  }
  const slug=url.searchParams.get("slug");
  // Approved venue-info overlay (layer 2): only venue renders need
  // it; load failures degrade to registry info, never an error page.
  const venueInfoOverlay=(seo==="venue"||seo==="venue-share")
    ? await loadVenueInfoOverlay(cacheStore(env)).catch(()=>null)
    : null;
  if(seo==="embed-artist"||seo==="embed-venue"){
    // Embeddable player pages: same fail-closed resolution as the
    // share pages, but the response carries the embed CSP
    // (frame-ancestors *) so any site may frame it. Only /embed/*
    // gets that policy — see lib/embed-player.js.
    const citySlug=url.searchParams.get("city");
    const city=CITIES[citySlug];
    if(!city||!slug) return htmlRes(render404(),{status:404,cache:"no-store",extra:embedResponseHeaders()});
    const data=await cityEvents(env,city,request,waitUntil);
    const page=data&&renderEmbedPage({kind:seo==="embed-artist"?"artist":"venue",citySlug,slug,
      events:data.events,refreshedAtMs:data.refreshedAtMs});
    if(!page) return htmlRes(render404(),{status:404,cache:"no-store",extra:embedResponseHeaders()});
    return htmlRes(page.html,{cache:seoCacheControl({indexable:false}),extra:embedResponseHeaders()});
  }
  if(seo==="artist-share"||seo==="venue-share"){
    const citySlug=url.searchParams.get("city");
    const city=CITIES[citySlug];
    if(!city||!slug) return htmlRes(render404(),{status:404,cache:"public, max-age=0, s-maxage=3600"});
    const data=await cityEvents(env,city,request,waitUntil);
    const page=data&&renderSharePage({kind:seo==="artist-share"?"artist":"venue",citySlug,slug,
      events:data.events,env,refreshedAtMs:data.refreshedAtMs,freshRefreshedAtMs:data.freshRefreshedAtMs,stale:data.stale,partial:data.partial,lanes:data.lanes,venueInfoOverlay});
    if(!page) return htmlRes(render404(),{status:404,cache:"public, max-age=0, s-maxage=600",extra:noindexIf(false)});
    return htmlRes(page.html,{cache:seoCacheControl({indexable:false}),extra:noindexIf(false)});
  }
  if(seo==="venue"&&!Object.hasOwn(VENUES,slug||"")) return htmlRes(render404(),{status:404,cache:"public, max-age=0, s-maxage=3600"});
  const city=seo==="venue"?CITIES[VENUES[slug].citySlug]:cityForRoute(seo)||CITIES.phoenix;
  const cityData=await cityEvents(env,city,request,waitUntil); const degraded=!cityData;
  const page=renderSeoPage({route:seo,slug,events:cityData?.events||[],env,degraded,
    refreshedAtMs:cityData?.refreshedAtMs??null,freshRefreshedAtMs:cityData?.freshRefreshedAtMs??null,
    stale:Boolean(cityData?.stale),partial:Boolean(cityData?.partial),lanes:cityData?.lanes??null,venueInfoOverlay});
  return htmlRes(page.html,{cache:seoCacheControl({indexable:page.indexable,tonight:String(seo).endsWith("-tonight")}),
    extra:{...noindexIf(page.indexable),"X-Encore-Seo-Gate":gateHeader(page.gate)}});
}
// oEmbed 1.0 provider endpoint (rewritten here from /api/oembed —
// the 12/12 function cap forbids a new api/ file). Only the share
// URL shapes the site itself mints validate, and the target must
// resolve against the live pool exactly like the share page;
// anything else is a JSON 404, never a guessed embed.
async function handleOembed({request,env,waitUntil}){
  const url=new URL(request.url);
  const target=parseOembedTarget(url.searchParams.get("url"));
  if(!target) return apiError(404,"not_found","No embeddable Encore page for that URL");
  const city=CITIES[target.citySlug];
  const data=city?await cityEvents(env,city,request,waitUntil):null;
  const resolved=data&&resolveShareTarget({kind:target.kind,citySlug:target.citySlug,slug:target.slug,events:data.events});
  if(!resolved) return apiError(404,"not_found","No embeddable Encore page for that URL");
  return json(buildOembed(target,resolved),{cache:"public, max-age=0, s-maxage=3600, stale-while-revalidate=86400"});
}
export default adapt({
  onRequest: (ctx) => {
    const p=new URL(ctx.request.url).searchParams;
    if(p.has("out_seller")) return handleOut(ctx);
    if(p.has("oembed")) return handleOembed(ctx);
    if(p.has("seo")) return handleSeo(ctx);
    return apiError(404, "not_found", "No such API route");
  },
});
