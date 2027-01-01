// Embeddable player pages (/embed/artist/<city>/<slug>,
// /embed/venue/<city>/<slug>) + the oEmbed endpoint payload.
// The embed page is a minimal standalone player built to live in
// an iframe on third-party sites (venue pages, band pages, blogs):
// name, next show, a big play button and a track list, with
// playback IN the page. Resolution is the share pages' own
// fail-closed target resolution (resolveShareTarget in
// lib/seo-pages.js): unknown city/artist/venue returns null and
// the handler 404s — an embed is never minted for a guess.
//
// Playback reuses the sampler machinery end to end: the page's
// script (public/embed.js) fetches /api/sampler per artist — the
// same endpoint and track payload the app and the share pages'
// Hear-it flow use (SoundCloud/Bandcamp native streams first via
// the /api/sampler?stream=1 redirect, iTunes previews labeled
// kind:"preview", official embed URLs as fallback) — so provider
// flags, the SoundCloud daily breaker and rate limits are all
// enforced server-side exactly as for first-party playback, and
// track ordering mirrors src/encore-track-order.js (native fulls
// first, previews sprinkled, embed-only fulls last).
import { CITIES, VENUES, resolveShareTarget } from "./seo-pages.js";

const esc = s => String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmtDay=iso=>new Intl.DateTimeFormat("en-US",{timeZone:"UTC",weekday:"short",month:"short",day:"numeric"}).format(new Date(iso+"T12:00:00Z"));
function fmtTime(t){ if(!t||!/^\d{2}:\d{2}/.test(t)) return ""; let [h,m]=t.split(":").map(Number); const ap=h>=12?"PM":"AM"; h=h%12||12; return `${h}:${String(m).padStart(2,"0")} ${ap}`; }

// CSP for embed responses: identical to the site policy except
// frame-ancestors * (any site may frame /embed/* — that is the
// feature) and no X-Frame-Options. Mirrored in vercel.json and
// public/_headers for /embed/*; lib/embed-player.test.mjs pins
// the three copies together. Everything outside /embed/* keeps
// frame-ancestors 'none' + X-Frame-Options DENY.
export const EMBED_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; frame-src https://w.soundcloud.com https://bandcamp.com; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors *; upgrade-insecure-requests";
export const embedResponseHeaders = () => ({
  "Content-Security-Policy": EMBED_CSP,
  "X-Robots-Tag": "noindex, follow",
});

// The snippet the app copies and the oEmbed endpoint returns.
// One format, one place: tests pin it byte-for-byte.
export function embedIframeHtml(embedPath){
  return `<iframe src="https://encoreroo.com${embedPath}" width="100%" height="166" frameborder="0" allow="autoplay; encrypted-media" title="Encore player"></iframe>`;
}

// Artists whose sampler feeds the player. Artist embed: the artist
// themself. Venue embed: the next show's bill (the share page's
// Hear-it cues that bill's lineup), capped and deduped.
function playerArtists(kind,target){
  if(kind==="artist") return [target.displayName];
  const next=target.matches[0];
  const bill=Array.isArray(next?.artists)&&next.artists.length?next.artists:[next?.artist];
  const seen=new Set(), out=[];
  for(const a of bill){
    const name=String(a??"").trim(); const key=name.toLowerCase();
    if(!name||seen.has(key)) continue;
    seen.add(key); out.push(name);
    if(out.length>=6) break;
  }
  return out.length?out:[target.displayName];
}

const CSS=`*{box-sizing:border-box}body{margin:0;background:#000;color:#fff;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.45}main{max-width:560px;margin:0 auto;padding:14px 16px 16px}a{color:#1ed760}header{display:flex;align-items:center;justify-content:space-between;gap:12px}.brand{font-size:20px;font-weight:800;color:#fff;text-decoration:none}.open{font-size:13px;font-weight:700;text-decoration:none;white-space:nowrap}h1{font-size:24px;line-height:1.15;margin:10px 0 2px}.next{color:#aaa;font-size:14px;margin:2px 0 12px}.next strong{color:#fff}.card{background:#141414;border-radius:14px;padding:14px 16px}.controls{display:flex;align-items:center;gap:14px}.play{flex:none;width:56px;height:56px;border-radius:50%;border:0;background:#1ed760;color:#000;font-size:22px;cursor:pointer;display:flex;align-items:center;justify-content:center}.play:disabled{opacity:.45;cursor:default}.skip{flex:none;width:38px;height:38px;border-radius:50%;border:1px solid #444;background:transparent;color:#fff;font-size:15px;cursor:pointer}.meta{min-width:0;flex:1}.status{font-weight:700;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.now{color:#aaa;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}ol.tracks{list-style:none;margin:12px 0 0;padding:0}ol.tracks li{display:flex;align-items:baseline;gap:8px;padding:7px 8px;border-radius:8px;cursor:pointer}ol.tracks li:hover{background:#1d1d1d}ol.tracks li.playing{background:#1d1d1d}ol.tracks li.failed{opacity:.45;cursor:default}.t{font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.src{color:#aaa;font-size:12px;white-space:nowrap}.badge{color:#ffb020;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;white-space:nowrap}footer{margin-top:12px;font-size:13px;color:#aaa}footer a{font-weight:700;text-decoration:none}.shows{margin:10px 0 0;padding:0;list-style:none;font-size:13px;color:#aaa}.shows li{padding:2px 0}.framewrap{margin-top:12px}.framewrap iframe{width:100%;height:120px;border:0;border-radius:10px}`;

// Render the embed page for a resolved target, or null when the
// target does not resolve (unknown city/slug, generic artist,
// degraded pool) — the handler serves a real 404, never a
// fabricated player.
export function renderEmbedPage({kind,citySlug,slug,events=[],nowMs=Date.now(),degraded=false,refreshedAtMs=null}={}){
  const target=resolveShareTarget({kind,citySlug,slug,events,nowMs,degraded});
  if(!target) return null;
  const {city,matches,displayName,photo,canonical}=target;
  const next=matches[0];
  const embedPath=`/embed/${kind}/${city.slug}/${slug}`;
  const artists=playerArtists(kind,target);
  const config={kind,name:displayName,artists,shareUrl:canonical};
  const nextLine=kind==="artist"
    ?`Next show: <strong>${esc(fmtDay(next.date))}</strong>${next.time?` · ${esc(fmtTime(next.time))}`:""} · ${esc(next.venue||city.name)}${next.city?`, ${esc(next.city)}`:""}`
    :`Next show: <strong>${esc(next.artist)}</strong> · ${esc(fmtDay(next.date))}${next.time?` · ${esc(fmtTime(next.time))}`:""}`;
  const more=matches.slice(1,4).map(e=>kind==="artist"
    ?`<li>${esc(fmtDay(e.date))} · ${esc(e.venue||city.name)}</li>`
    :`<li>${esc(fmtDay(e.date))} · ${esc(e.artist)}</li>`).join("");
  const updated=Number.isFinite(refreshedAtMs)
    ?new Intl.DateTimeFormat("en-US",{timeZone:city.tz,month:"short",day:"numeric"}).format(new Date(refreshedAtMs)):null;
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(displayName)} — Encore player</title><meta name="description" content="Hear ${esc(displayName)} before the show — playable lineup on Encore."><meta name="robots" content="noindex, follow"><meta name="theme-color" content="#000000"><link rel="icon" href="/favicon.ico" sizes="48x48 32x32 16x16"><link rel="icon" type="image/svg+xml" href="/favicon.svg"><style>${CSS}</style></head>`
    +`<body><main>`
    +`<header><a class="brand" href="${esc(canonical)}" target="_blank" rel="noopener">Encore</a><a class="open" href="${esc(canonical)}" target="_blank" rel="noopener">Open in Encore ↗</a></header>`
    +`<h1>${esc(displayName)}</h1><p class="next">${nextLine}</p>`
    +(photo?`<p><img src="${esc(photo)}" alt="${esc(displayName)}" style="max-width:100%;border-radius:12px"></p>`:"")
    +`<section class="card" id="embed-player" data-config="${esc(encodeURIComponent(JSON.stringify(config)))}">`
    +`<div class="controls"><button class="play" id="ep-toggle" aria-label="Play" disabled>▶</button><div class="meta"><div class="status" id="ep-status">Loading tracks…</div><div class="now" id="ep-now">Full songs first, previews labeled</div></div><button class="skip" id="ep-next" aria-label="Next track">⏭</button></div>`
    +`<div class="framewrap" id="ep-frame" hidden></div>`
    +`<ol class="tracks" id="ep-tracks"></ol></section>`
    +(more?`<ul class="shows">${more}</ul>`:"")
    +`<footer>Hear the full lineup, get tickets and free alerts on <a href="${esc(canonical)}" target="_blank" rel="noopener">Encore</a>${updated?` · Listings updated ${esc(updated)}`:""}</footer>`
    +`</main><noscript><p style="padding:0 16px">Hear this lineup on <a href="${esc(canonical)}">Encore</a>.</p></noscript>`
    +`<script src="/embed.js" defer></script></body></html>`;
  return {html,displayName,canonical,embedPath,list:matches};
}

// --- oEmbed ---------------------------------------------------------
// Validate an oEmbed `url` param: only encoreroo.com share URLs in
// the shapes the site itself mints — /artist/<city>/<slug>,
// /venue/<city>/<slug>, and the curated bare /venue/<slug> (mapped
// to its pool city). Anything else is null (endpoint 404s).
export function parseOembedTarget(rawUrl){
  let u;
  try{ u=new URL(String(rawUrl??"")); }catch{ return null; }
  if(u.protocol!=="https:"||u.hostname!=="encoreroo.com"||u.port||u.username||u.password) return null;
  const parts=u.pathname.split("/").filter(Boolean);
  const slugOk=s=>/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s||"");
  if(parts.length===3&&(parts[0]==="artist"||parts[0]==="venue")){
    const [,citySlug,slug]=parts;
    if(!CITIES[citySlug]||!slugOk(slug)) return null;
    return {kind:parts[0],citySlug,slug};
  }
  if(parts.length===2&&parts[0]==="venue"){
    const v=VENUES[parts[1]];
    if(!v) return null;
    return {kind:"venue",citySlug:v.citySlug,slug:parts[1]};
  }
  return null;
}

// oEmbed 1.0 rich response for a resolved target. html is the same
// snippet the app copies; width/height are the snippet's maximum
// dimensions per the oEmbed spec.
export function buildOembed(target,resolved){
  const embedPath=`/embed/${target.kind}/${target.citySlug}/${target.slug}`;
  return {
    version:"1.0",
    type:"rich",
    provider_name:"Encore",
    provider_url:"https://encoreroo.com/",
    title:target.kind==="artist"
      ?`${resolved.displayName} in ${resolved.city.name} — Encore`
      :`${resolved.displayName} shows — Encore`,
    html:embedIframeHtml(embedPath),
    width:500,
    height:166,
    cache_age:3600,
  };
}
