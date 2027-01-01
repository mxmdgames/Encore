import test from "node:test"; import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  renderEmbedPage, parseOembedTarget, buildOembed, embedIframeHtml,
  EMBED_CSP, embedResponseHeaders,
} from "./embed-player.js";
import { resolveShareTarget } from "./seo-pages.js";
import { embedSnippetFor } from "../src/encore-share-url.js";

const NOW = Date.parse("2026-12-21T20:00:00Z"); // Mon Dec 21, 1 PM Phoenix
const ev = (artist, venue, date = "2026-12-21", extra = {}) => ({
  artist, venue, city: "Phoenix", state: "AZ", date, time: "19:00",
  price: null, url: "https://www.songkick.com/concerts/1",
  source: "Songkick", ticketSource: "Songkick", ...extra,
});
const EVENTS = [
  ev("Gateway", "The Rebel Lounge", "2026-12-21", { image: "https://images.example.com/gateway.jpg" }),
  ev("Gateway", "Valley Bar", "2026-12-23", { time: "20:00" }),
];
const configOf = (html) => {
  const m = html.match(/data-config="([^"]*)"/);
  assert.ok(m, "data-config present");
  const unescaped = m[1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  return JSON.parse(decodeURIComponent(unescaped));
};

test("embed artist page: resolves like the share page, carries the player wiring", () => {
  const page = renderEmbedPage({ kind: "artist", citySlug: "phoenix", slug: "gateway", events: EVENTS, nowMs: NOW, refreshedAtMs: NOW });
  assert.ok(page);
  assert.equal(page.canonical, "https://encoreroo.com/artist/phoenix/gateway");
  assert.equal(page.embedPath, "/embed/artist/phoenix/gateway");
  assert.ok(page.html.includes("Gateway"));
  assert.ok(page.html.includes("Next show:"));
  assert.ok(page.html.includes("The Rebel Lounge"));
  assert.ok(page.html.includes('src="/embed.js"'));
  assert.ok(page.html.includes('content="noindex, follow"'));
  assert.ok(page.html.includes('href="https://encoreroo.com/artist/phoenix/gateway"'), "click-through to the share page");
  const cfg = configOf(page.html);
  assert.equal(cfg.kind, "artist");
  assert.equal(cfg.name, "Gateway");
  assert.deepEqual(cfg.artists, ["Gateway"]);
  assert.equal(cfg.shareUrl, "https://encoreroo.com/artist/phoenix/gateway");
});

test("embed pages fail closed exactly like share pages", () => {
  assert.equal(renderEmbedPage({ kind: "artist", citySlug: "phoenix", slug: "nobody", events: EVENTS, nowMs: NOW }), null);
  assert.equal(renderEmbedPage({ kind: "artist", citySlug: "phoenix", slug: "gateway", events: [], nowMs: NOW }), null);
  assert.equal(renderEmbedPage({ kind: "artist", citySlug: "austin", slug: "gateway", events: EVENTS, nowMs: NOW }), null);
  assert.equal(renderEmbedPage({ kind: "artist", citySlug: "phoenix", slug: "gateway", events: EVENTS, nowMs: NOW, degraded: true }), null);
  // Generic artist names never resolve (same gate as share pages).
  assert.equal(renderEmbedPage({ kind: "artist", citySlug: "phoenix", slug: "phoenix",
    events: [ev("Phoenix", "Rialto Theatre", "2026-12-21", { city: "Tucson", state: "AZ" })], nowMs: NOW }), null);
  // Past shows fall out of the today..+60 pool.
  assert.equal(renderEmbedPage({ kind: "artist", citySlug: "phoenix", slug: "gateway",
    events: [ev("Gateway", "The Rebel Lounge", "2026-12-20")], nowMs: NOW }), null);
  assert.equal(resolveShareTarget({ kind: "bogus", citySlug: "phoenix", slug: "gateway", events: EVENTS, nowMs: NOW }), null);
});

test("embed venue page: next show's bill feeds the player, curated canonical", () => {
  const events = [
    ev("Headliner", "The Rebel Lounge", "2026-12-22", { artists: ["Headliner", "Opener Act"] }),
    ev("Other Band", "The Rebel Lounge", "2026-12-24"),
  ];
  const page = renderEmbedPage({ kind: "venue", citySlug: "phoenix", slug: "the-rebel-lounge", events, nowMs: NOW });
  assert.ok(page);
  assert.equal(page.canonical, "https://encoreroo.com/venue/the-rebel-lounge");
  assert.equal(page.embedPath, "/embed/venue/phoenix/the-rebel-lounge");
  assert.ok(page.html.includes("Next show:"));
  assert.ok(page.html.includes("Headliner"));
  assert.deepEqual(configOf(page.html).artists, ["Headliner", "Opener Act"]);
  // Dynamic (non-curated) venue keeps its city/slug canonical.
  const dyn = renderEmbedPage({ kind: "venue", citySlug: "phoenix", slug: "valley-bar", events: EVENTS, nowMs: NOW });
  assert.equal(dyn.canonical, "https://encoreroo.com/venue/valley-bar");
  assert.deepEqual(configOf(dyn.html).artists, ["Gateway"]);
});

test("embed page escapes listing data", () => {
  const page = renderEmbedPage({ kind: "artist", citySlug: "phoenix", slug: "script-x-script",
    events: [ev("<script>x</script>", "Some Room")], nowMs: NOW });
  assert.ok(page);
  assert.ok(!page.html.includes("<script>x"));
  assert.ok(page.html.includes("&lt;script&gt;"));
});

test("parseOembedTarget accepts only minted share URL shapes", () => {
  assert.deepEqual(parseOembedTarget("https://encoreroo.com/artist/phoenix/gateway"),
    { kind: "artist", citySlug: "phoenix", slug: "gateway" });
  assert.deepEqual(parseOembedTarget("https://encoreroo.com/venue/phoenix/thunderbird-lounge"),
    { kind: "venue", citySlug: "phoenix", slug: "thunderbird-lounge" });
  // Curated bare venue page maps to its pool city.
  assert.deepEqual(parseOembedTarget("https://encoreroo.com/venue/crescent-ballroom"),
    { kind: "venue", citySlug: "phoenix", slug: "crescent-ballroom" });
  for (const bad of [
    "http://encoreroo.com/artist/phoenix/gateway",
    "https://www.encoreroo.com/artist/phoenix/gateway",
    "https://example.com/artist/phoenix/gateway",
    "https://encoreroo.com/phoenix",
    "https://encoreroo.com/artist/austin/gateway",
    "https://encoreroo.com/artist/phoenix/gateway/extra",
    "https://encoreroo.com/venue/not-a-real-room",
    "https://encoreroo.com/artist/phoenix/Gateway",
    "https://encoreroo.com:8443/artist/phoenix/gateway",
    "not a url", "", null, undefined,
  ]) assert.equal(parseOembedTarget(bad), null, String(bad));
});

test("buildOembed: oEmbed 1.0 rich payload, snippet matches the app copy format", () => {
  const target = parseOembedTarget("https://encoreroo.com/artist/phoenix/gateway");
  const resolved = resolveShareTarget({ kind: "artist", citySlug: "phoenix", slug: "gateway", events: EVENTS, nowMs: NOW });
  const body = buildOembed(target, resolved);
  assert.equal(body.version, "1.0");
  assert.equal(body.type, "rich");
  assert.equal(body.provider_name, "Encore");
  assert.equal(body.provider_url, "https://encoreroo.com/");
  assert.equal(body.title, "Gateway in Phoenix — Encore");
  assert.equal(body.width, 500);
  assert.equal(body.height, 166);
  assert.equal(body.html,
    '<iframe src="https://encoreroo.com/embed/artist/phoenix/gateway" width="100%" height="166" frameborder="0" allow="autoplay; encrypted-media" title="Encore player"></iframe>');
  // The app's copy-embed snippet and the oEmbed html are one format.
  const snippet = embedSnippetFor(
    { date: "2026-12-23", artist: "Gateway", venue: "The Rebel Lounge", city: "Phoenix", state: "AZ" },
    { city: "Phoenix", state: "AZ" }, undefined, "2026-12-21");
  assert.equal(snippet, body.html);
  assert.equal(embedIframeHtml("/embed/venue/phoenix/x"),
    '<iframe src="https://encoreroo.com/embed/venue/phoenix/x" width="100%" height="166" frameborder="0" allow="autoplay; encrypted-media" title="Encore player"></iframe>');
});

test("embed framing: only /embed/* is frameable, in all three config copies", () => {
  assert.ok(EMBED_CSP.includes("frame-ancestors *"));
  assert.ok(!EMBED_CSP.includes("frame-ancestors 'none'"));
  const headers = embedResponseHeaders();
  assert.equal(headers["Content-Security-Policy"], EMBED_CSP);
  assert.ok(!("X-Frame-Options" in headers));

  const cfg = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  // Rewrites land before the catch-all, which stays last.
  const dests = cfg.rewrites.map((r) => r.destination);
  assert.ok(dests.includes("/api/not-found?seo=embed-artist&city=:city&slug=:slug"));
  assert.ok(dests.includes("/api/not-found?seo=embed-venue&city=:city&slug=:slug"));
  assert.ok(dests.includes("/api/not-found?oembed=1"));
  assert.equal(cfg.rewrites[cfg.rewrites.length - 1].destination, "/api/not-found?seo=not-found");
  // The global security rule still denies framing everywhere ...
  const global = cfg.headers.find((h) => h.headers.some((x) => x.key === "X-Frame-Options"));
  assert.ok(global, "site still denies framing by default");
  assert.equal(global.source, "/(.*)");
  assert.ok(global.headers.find((x) => x.key === "Content-Security-Policy").value.includes("frame-ancestors 'none'"));
  // ... and the later /embed/* rule overrides it for embed paths
  // only, carrying the embed CSP and no XFO.
  const embedRule = cfg.headers.find((h) => h.source === "/embed/(.*)");
  assert.ok(embedRule);
  assert.equal(embedRule.headers.find((x) => x.key === "Content-Security-Policy").value, EMBED_CSP);
  assert.ok(!embedRule.headers.some((x) => x.key === "X-Frame-Options"));

  const redirects = readFileSync(new URL("../public/_redirects", import.meta.url), "utf8");
  assert.ok(redirects.includes("/embed/artist/:city/:slug /api/not-found?seo=embed-artist&city=:city&slug=:slug 200"));
  assert.ok(redirects.includes("/embed/venue/:city/:slug /api/not-found?seo=embed-venue&city=:city&slug=:slug 200"));
  assert.ok(redirects.includes("/api/oembed /api/not-found?oembed=1 200"));

  const cfHeaders = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  const embedBlock = cfHeaders.slice(cfHeaders.indexOf("/embed/*"));
  assert.ok(embedBlock.includes(`Content-Security-Policy: ${EMBED_CSP}`));
  assert.ok(!embedBlock.includes("X-Frame-Options"));
  // The site-wide block still denies framing everywhere else.
  assert.ok(cfHeaders.includes("frame-ancestors 'none'"));
  assert.ok(cfHeaders.includes("X-Frame-Options: DENY"));
});

test("handler dispatches embed routes + oembed from api/not-found.js", () => {
  const handler = readFileSync(new URL("../api/not-found.js", import.meta.url), "utf8");
  assert.ok(handler.includes('seo==="embed-artist"||seo==="embed-venue"'));
  assert.ok(handler.includes("renderEmbedPage"));
  assert.ok(handler.includes('p.has("oembed")'));
  assert.ok(handler.includes("parseOembedTarget"));
  assert.ok(handler.includes("buildOembed"));
  assert.ok(handler.includes("embedResponseHeaders()"));
});

test("embed player script + app UI are wired", () => {
  const script = readFileSync(new URL("../public/embed.js", import.meta.url), "utf8");
  assert.ok(script.includes("/api/sampler?artist="), "player resolves through the sampler endpoint");
  assert.ok(script.includes("altAudioUrl"), "preview-twin fallback in the chain");
  assert.ok(script.includes("embedUrl"), "official embed fallback in the chain");
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.ok(app.includes("Embed this player"));
  assert.ok(app.includes("embedSnippetFor(openEvent, place, isPlaceholderVenue)"));
  assert.ok(app.includes("Embed code copied"));
});
