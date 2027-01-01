# Encore embed player — changed files

Feature: shareable iframe embed player for artist/venue pages
(`/embed/artist/<city>/<slug>`, `/embed/venue/<city>/<slug>`), an
oEmbed endpoint (`/api/oembed`) with discovery tags on the share
pages, and an "Embed this player" copy action in the app.

Suggested commit message:
`Embed player: frameable /embed artist+venue pages, /api/oembed, app copy-embed action`

## New files

- `lib/embed-player.js` — Embed page renderer, the embed-only CSP
  (frame-ancestors *), iframe snippet builder, oEmbed URL parser and
  oEmbed 1.0 payload builder. Resolution reuses the share pages'
  resolver so embeds fail closed exactly like share pages.
- `public/embed.js` — Standalone player script for the embed page
  (no app bundle): resolves tracks through `/api/sampler` per artist
  and plays them with the app's chain — native SoundCloud/Bandcamp
  streams first (breaker + provider flags enforced server-side),
  iTunes preview twins second, official provider embed fallback,
  dead tracks skipped automatically.
- `lib/embed-player.test.mjs` — Tests for embed resolution parity,
  page rendering/escaping, oEmbed parsing/payload, snippet format,
  and the framing config across vercel.json, _redirects, _headers.
- `changed-files-embed-player.md` — This manifest.

## Modified files

- `lib/seo-pages.js` — Extracted `resolveShareTarget` from
  `renderSharePage` (single source of truth for share + embed +
  oEmbed resolution); share pages now emit the oEmbed discovery
  `<link rel="alternate" type="application/json+oembed">`; embed
  routes registered in `SEO_ROUTES`.
- `api/not-found.js` — Dispatches the embed routes (embed headers on
  every embed response) and `/api/oembed` (validated against the
  live city pool; 404 JSON envelope for anything else). No new
  function file — the 12/12 Vercel function cap is respected.
- `vercel.json` — Rewrites for `/embed/artist/:city/:slug`,
  `/embed/venue/:city/:slug`, and `/api/oembed` (before the
  catch-all); a `/embed/(.*)` header rule carrying the embed CSP
  with no X-Frame-Options. The site-wide `/(.*)` security rule is
  unchanged and still denies framing everywhere else.
- `public/_redirects` — Cloudflare-side equivalents of the three
  new rewrites.
- `public/_headers` — `/embed/*` header block mirroring the
  vercel.json embed rule (keeps scripts/check-flags parity green);
  the site-wide `/*` block is unchanged.
- `src/encore-share-url.js` — `embedSnippetFor(event, place,
  isPlaceholderVenue, todayIso)`: mints the pinned iframe snippet
  from `eventSharePath`, fail-closed (null when no share page).
- `src/encore-share-url.d.ts` — Type declaration for
  `embedSnippetFor`.
- `src/App.tsx` — "Embed this player" button in the event detail
  view beside "Share playlist" (shown only when a valid share
  target exists); copies the snippet and shows the standard toast.
- `src/encore-share-url.test.mjs` — `embedSnippetFor` snippet/null
  cases.
- `lib/seo-pages.test.mjs` — oEmbed discovery link present on
  artist/venue share pages, absent on city guides.
- `package.json` — `lib/embed-player.test.mjs` added to the
  `test:core` file list.

## Verification (local)

- `npm run test:core`: 422 pass / 1 fail of 423. The one failure is
  the pre-existing venue-discovery fixture time-bomb (unchanged
  from the 411/412 baseline; 11 net new tests, all passing).
- `npx tsc --noEmit`: clean. `vite build`: clean (embed.js lands
  in dist). `scripts/check-flags.mjs`, `check-observability`,
  `check-dead-branches`, `check-function-count` (still 12/12): ok.
- Handler smoke test: oEmbed rejects foreign/missing URLs with the
  404 envelope; the embed route fails closed when lanes are down
  and still serves the embed CSP with no X-Frame-Options.

## Needs live verification after publish

- Response headers on a real `/embed/...` URL (frame-ancestors *,
  no X-Frame-Options) and an actual third-party page framing it.
- Real sampler playback inside the iframe (native stream chain,
  preview twins, provider-embed fallback).
- oEmbed discovery from a consumer (e.g. WordPress embed block).
