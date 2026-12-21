import { apiError } from "../lib/http.js";
import { adapt } from "../lib/vercel-adapter.js";
import { handleOut } from "../lib/out-click.js";
import { SEO_ROUTES, VENUES, renderSeoPage, renderRobots, renderSitemap, render404, filterEvents, phoenixToday } from "../lib/seo-pages.js";
import { cacheStore, readCityCache, PREWARM_CITIES, PREWARM_SOURCES, refilterBody } from "../lib/city-cache.js";
import { canonicalizeSourceQuery } from "../lib/source-canonical.js";
// /out/* and SEO routes rewrite here (12/12 function cap); other misses JSON 404.
async function phoenixEvents(env){
  try{
    const store=cacheStore(env); if(!store) return null;
    const place=PREWARM_CITIES[0]; const all=[]; let any=false;
    await Promise.all(PREWARM_SOURCES.map(async source=>{
      const canon=canonicalizeSourceQuery(source,{...place});
      if(canon.error||canon.unknownSource) return;
      const hit=await readCityCache(store,canon.key,{}).catch(()=>null);
      if(hit?.body?.events){any=true; all.push(...refilterBody(hit.body,{nowMs:Date.now()}).events);}
    }));
    return any?all:null;
  }catch{ return null; }
}
const htmlRes=(body,{status=200,cache="public, max-age=0, s-maxage=900, stale-while-revalidate=3600",extra={}}={})=>new Response(body,{status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":cache,"X-Content-Type-Options":"nosniff","Referrer-Policy":"strict-origin-when-cross-origin",...extra}});
async function handleSeo({request,env}){
  const url=new URL(request.url); const seo=url.searchParams.get("seo");
  if(!SEO_ROUTES.includes(seo)) return htmlRes(render404(),{status:404,cache:"no-store"});
  if(seo==="robots") return new Response(renderRobots(),{headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"public, max-age=0, s-maxage=21600"}});
  if(seo==="sitemap"){
    const events=await phoenixEvents(env); let slugs=null;
    if(events){ const today=phoenixToday(); slugs=Object.keys(VENUES).filter(s=>filterEvents(events,"venue",s,today).length>0); if(!slugs.length) slugs=Object.keys(VENUES); }
    return new Response(renderSitemap(Date.now(),slugs),{headers:{"Content-Type":"application/xml; charset=utf-8","Cache-Control":"public, max-age=0, s-maxage=21600, stale-while-revalidate=3600"}});
  }
  const slug=url.searchParams.get("slug");
  if(seo==="venue"&&!Object.hasOwn(VENUES,slug||"")) return htmlRes(render404(),{status:404,cache:"public, max-age=0, s-maxage=3600"});
  const events=await phoenixEvents(env); const degraded=!events;
  const {html}=renderSeoPage({route:seo,slug,events:events||[],env,degraded});
  return htmlRes(html,{cache:seo==="phoenix-tonight"?"public, max-age=0, s-maxage=600, stale-while-revalidate=3600":"public, max-age=0, s-maxage=900, stale-while-revalidate=3600",extra:degraded?{"X-Robots-Tag":"noindex"}:{}});
}
export default adapt({
  onRequest: (ctx) => {
    const p=new URL(ctx.request.url).searchParams;
    if(p.has("out_seller")) return handleOut(ctx);
    if(p.has("seo")) return handleSeo(ctx);
    return apiError(404, "not_found", "No such API route");
  },
});
