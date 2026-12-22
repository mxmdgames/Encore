import { apiError } from "../lib/http.js";
import { adapt } from "../lib/vercel-adapter.js";
import { handleOut } from "../lib/out-click.js";
import { SEO_ROUTES, VENUES, CITIES, cityForRoute, cityToday, renderSeoPage, renderRobots, renderSitemap, render404, filterEvents, phoenixToday } from "../lib/seo-pages.js";
import { onRequestGet as sourceGet } from "../functions/api/source/[name].js";
import { cacheStore, readCityCache, PREWARM_CITIES, PREWARM_SOURCES, refilterBody } from "../lib/city-cache.js";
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
    if(store){
      await Promise.all(SEO_SOURCES.map(async source=>{
        const canon=canonicalizeSourceQuery(source,{...place});
        if(canon.error||canon.unknownSource) return;
        const hit=await readCityCache(store,canon.key,{}).catch(()=>null);
        if(hit?.body?.events) all.push(...refilterBody(hit.body,{nowMs:Date.now()}).events);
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
        }catch{ /* lane down: other lanes still render */ }
      }));
    }
    return all.length?all:null;
  }catch{ return null; }
}
const htmlRes=(body,{status=200,cache="public, max-age=0, s-maxage=900, stale-while-revalidate=3600",extra={}}={})=>new Response(body,{status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":cache,"X-Content-Type-Options":"nosniff","Referrer-Policy":"strict-origin-when-cross-origin",...extra}});
async function handleSeo({request,env}){
  const url=new URL(request.url); const seo=url.searchParams.get("seo");
  if(!SEO_ROUTES.includes(seo)) return htmlRes(render404(),{status:404,cache:"no-store"});
  if(seo==="robots") return new Response(renderRobots(),{headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"public, max-age=0, s-maxage=21600"}});
  if(seo==="sitemap"){
    const events=await cityEvents(env,CITIES.phoenix,request); let slugs=null;
    if(events){ const today=phoenixToday(); slugs=Object.keys(VENUES).filter(s=>filterEvents(events,"venue",s,today).length>0); if(!slugs.length) slugs=Object.keys(VENUES); }
    return new Response(renderSitemap(Date.now(),slugs),{headers:{"Content-Type":"application/xml; charset=utf-8","Cache-Control":"public, max-age=0, s-maxage=21600, stale-while-revalidate=3600"}});
  }
  const slug=url.searchParams.get("slug");
  if(seo==="venue"&&!Object.hasOwn(VENUES,slug||"")) return htmlRes(render404(),{status:404,cache:"public, max-age=0, s-maxage=3600"});
  const city=cityForRoute(seo)||CITIES.phoenix; const events=await cityEvents(env,city,request); const degraded=!events;
  const {html}=renderSeoPage({route:seo,slug,events:events||[],env,degraded});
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
