import { apiError } from "../lib/http.js";
import { adapt } from "../lib/vercel-adapter.js";
import { handleOut } from "../lib/out-click.js";
import { SEO_ROUTES, VENUES, CITIES, cityForRoute, cityToday, renderSeoPage, renderRobots, renderSitemap, render404, filterEvents, phoenixToday } from "../lib/seo-pages.js";
import { onRequestGet as sourceGet } from "../functions/api/source/[name].js";
import { cacheStore, readCityCache, freshnessOf, PREWARM_CITIES, PREWARM_SOURCES, refilterBody } from "../lib/city-cache.js";
import { canonicalizeSourceQuery } from "../lib/source-canonical.js";
// /out/* and SEO routes rewrite here (12/12 function cap); other misses JSON 404.
const SEO_SOURCES=[...PREWARM_SOURCES,"venue"];
// Dynamic runtime data: shared city cache first; on a cold city, fan out
// live through the real source lanes (same gates/rate limits/cache writes
// as the app) so a first crawler/visitor still gets real shows and the
// cache is warm for everyone after. Never hardcoded events.
async function cityEvents(env,city,request){
  const place={city:city.name,state:city.state,lat:city.lat,lng:city.lng};
  try{
    const store=cacheStore(env); const all=[]; const missing=[];
    let refreshedAtMs=null, stale=false, partial=false;
    const noteFreshness=(ms,isStale)=>{
      if(Number.isFinite(ms)) refreshedAtMs=refreshedAtMs==null?ms:Math.min(refreshedAtMs,ms);
      if(isStale) stale=true;
    };
    if(store){
      await Promise.all(SEO_SOURCES.map(async source=>{
        const canon=canonicalizeSourceQuery(source,{...place});
        if(canon.error||canon.unknownSource) return;
        const hit=await readCityCache(store,canon.key,{}).catch(()=>null);
        if(hit?.body?.events){
          all.push(...refilterBody(hit.body,{nowMs:Date.now()}).events);
          const fetchedMs=Date.parse(hit.body.fetchedAt??"");
          noteFreshness(Number.isFinite(fetchedMs)?fetchedMs:hit.entry?.storedAt,
            hit.entry?!freshnessOf(hit.entry,Date.now()).fresh:false);
        }
        else missing.push(source);
      }));
    } else missing.push(...SEO_SOURCES);
    if(missing.length){
      const origin=new URL(request.url).origin;
      await Promise.all(missing.map(async source=>{
        try{
          const qs=new URLSearchParams(place).toString();
          const res=await sourceGet({request:new Request(`${origin}/api/source/${source}?${qs}`,{headers:request.headers}),params:{name:source},env});
          const body=await res.json().catch(()=>null);
          if(body?.events?.length) all.push(...body.events);
          if(!body||body.status==="down"||body.status==="timeout"||body.degraded) partial=true;
          noteFreshness(Date.parse(body?.fetchedAt??""),Boolean(body?.stale));
        }catch{ partial=true; /* lane down: other lanes still render, labeled partial */ }
      }));
    }
    return all.length?{events:all,refreshedAtMs,stale,partial}:null;
  }catch{ return null; }
}
const htmlRes=(body,{status=200,cache="public, max-age=0, s-maxage=900, stale-while-revalidate=3600",extra={}}={})=>new Response(body,{status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":cache,"X-Content-Type-Options":"nosniff","Referrer-Policy":"strict-origin-when-cross-origin",...extra}});
async function handleSeo({request,env}){
  const url=new URL(request.url); const seo=url.searchParams.get("seo");
  if(!SEO_ROUTES.includes(seo)) return htmlRes(render404(),{status:404,cache:"no-store"});
  if(seo==="robots") return new Response(renderRobots(),{headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"public, max-age=0, s-maxage=21600"}});
  if(seo==="sitemap"){
    const cityData=await cityEvents(env,CITIES.phoenix,request); let slugs=null;
    if(cityData){ const today=phoenixToday(); slugs=Object.keys(VENUES).filter(s=>filterEvents(cityData.events,"venue",s,today).length>0); if(!slugs.length) slugs=Object.keys(VENUES); }
    return new Response(renderSitemap(Date.now(),slugs),{headers:{"Content-Type":"application/xml; charset=utf-8","Cache-Control":"public, max-age=0, s-maxage=21600, stale-while-revalidate=3600"}});
  }
  const slug=url.searchParams.get("slug");
  if(seo==="venue"&&!Object.hasOwn(VENUES,slug||"")) return htmlRes(render404(),{status:404,cache:"public, max-age=0, s-maxage=3600"});
  const city=cityForRoute(seo)||CITIES.phoenix; const cityData=await cityEvents(env,city,request); const degraded=!cityData;
  const {html}=renderSeoPage({route:seo,slug,events:cityData?.events||[],env,degraded,
    refreshedAtMs:cityData?.refreshedAtMs??null,
    stale:Boolean(cityData?.stale),partial:Boolean(cityData?.partial)});
  return htmlRes(html,{cache:String(seo).endsWith("-tonight")?"public, max-age=0, s-maxage=600, stale-while-revalidate=3600":"public, max-age=0, s-maxage=900, stale-while-revalidate=3600",extra:degraded?{"X-Robots-Tag":"noindex"}:{}});
}
export default adapt({
  onRequest: (ctx) => {
    const p=new URL(ctx.request.url).searchParams;
    if(p.has("out_seller")) return handleOut(ctx);
    if(p.has("seo")) return handleSeo(ctx);
    return apiError(404, "not_found", "No such API route");
  },
});
