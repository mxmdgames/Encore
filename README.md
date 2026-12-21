# Encore

**Find a show tonight — and hear the lineup before you buy.**
Live at **[encoreroo.com](https://encoreroo.com)**.

Encore is a concert-discovery web app with a Spotify-style twist: every
listing can play. Browse upcoming shows in any city, tap play on a
festival bill, and hear a sampler of the actual artists on it — then
jump to tickets, directions, or share the playlist with a friend.

Everything is dynamic. There are no hardcoded event lists, artist
photos, or playlists to maintain: listings, artwork, genres, prices,
and audio are all resolved at runtime, in the app, per city.

## What it does

### Discovery
- **Any city** — geolocation (optional, tap-only, never stored),
  city/ZIP search, or a shared link. Suburb/metro edge cases are
  handled by coordinates and distance tiers, not city-name matching,
  so a festival filed under a neighboring town still shows up in the
  metro browse.
- **Six live event sources** merged and deduplicated at runtime:
  Songkick, JamBase, TicketWeb, Eventbrite, Dice, and StubHub
  (link-only), with Vivid Seats resale-price enrichment. A
  Ticketmaster Discovery API lane is built and ready, pending API
  approval (see Roadmap). A source that is down or slow is disclosed
  as degraded in the UI — never replaced with fake data.
- **Filters, all optional:** genre (multi-select with counts), price,
  and dates — tonight/weekend presets or **Pick dates** trip ranges
  that query sources months into the future for travel planning.
- **Global artist search** — exact-name resolution (tribute acts don't
  pose as the artist), full upcoming schedule across cities, and a
  one-tap jump to any show's city.
- **Real artist photos** via dynamic in-app lookup, not letter tiles.
- **Live sold-out/price verification** when you open an event
  (30-minute cache; sources that can't report availability say so
  instead of guessing).

### Playback
- **Every play button plays on-site**, Spotify-style: autoplay,
  next-track, no second tap inside an embed, no trip to YouTube.
- **Lineup Mix** plays a whole bill; **per-artist samplers** cover
  single acts; **Tonight Mix** builds a hero playlist from tonight's
  shows in your city.
- Full songs first (SoundCloud/Bandcamp), 30-second iTunes previews
  sprinkled between full tracks for artists with nothing else —
  never dropped, never clustered. Artists are matched exactly; a
  same-titled song by someone else never plays.
- Tracks that won't play are **auto-skipped** with a brief disclosure
  instead of stalling the queue.
- A **SoundCloud circuit breaker** caps daily stream resolutions and
  degrades gracefully to previews + Bandcamp fulls — never silence.
- **Share playlist** on any event (and shareable Tonight Mix links):
  the recipient lands in the event with the mix playing. Links carry
  city/date/filter intent only — no identifiers, no coordinates.
- Festival and repeated events include **vlogger videos** so you can
  see what the event is actually like. (YouTube is used for vlogs
  only, never track playback.)

### Your shows
- **Saved Shows** (heart any listing) live in your browser's
  localStorage — no account, per-device, nothing synced server-side.
- **Email updates**, opt-in only after you save a show: pick
  artist/venue/both, double opt-in with an immediate confirmation
  email, unsubscribe anytime. Subscription emails live only in
  private server records and are never returned by any API.
- **Directions** via Google/Apple Maps on every event, plus
  anti-scam-labeled Facebook Marketplace ticket-search deep links.

### Under the hood
- **Shared city cache** (Upstash Redis, hashed keys — no plaintext
  coordinates or user data) so repeat city browses are fast and
  sources aren't hammered; stale data is labeled, ended events are
  dropped at serve time. A daily job warms popular cities, checks
  email-update subscriptions, and sends the operator a plain-text
  aggregate usage report (no user data).
- **PWA**: installable, offline shell, network-first navigation.
- **Privacy/security boundary:** no personal info in code or on the
  site, no keys in the repo (environment variables only), location
  never stored or logged, no identifying analytics, strict CSP and
  security headers, SSRF/open-redirect allowlists, rate-limited
  subscribe/scrape routes. A full security audit was run and its
  findings fixed before the domain went live.

## Roadmap (not shipped)

- **Ticketmaster on** — lane built; waiting on Discovery API
  approval, then it's a key + flag flip.
- **Spotify playback** — would need a Spotify developer app and the
  Embed iframe API; no legitimate keyless route exists.
- **Design/SEO polish** — deeper visual pass and search
  discoverability beyond the current app shell.
- **Official audio APIs + attribution** — SoundCloud API
  registration and an attribution/buy-link layer as listening volume
  grows; Bandcamp partner access if/when available.
- **Scale triggers** — first revenue or free-tier caps binding means
  paid hosting, a formal entity, and licensed-preview fallbacks.
  Audio is never hosted by Encore.

## How it was built

Encore was built by AI agents (Muse) under human direction, in the
open, at production pace: idea to live site with on-site playback,
six sources, caching, email updates, and a security audit in about
two days, then iterated daily from real phone testing.

The workflow that produced it:

1. **One-line delegation, verified delivery.** Features start as a
   short human directive ("we need to skip songs that won't play");
   the agent implements, tests, ships, and reports evidence — not
   reassurance.
2. **Single-agent mode.** An early multi-agent swarm built the first
   version fast; it was deliberately replaced with one agent at a
   time, a QA gate before handoff, and progress reported on demand.
3. **Tests as the contract.** ~70 test files / 1,100+ tests across
   `src`, `lib`, and `scripts`, plus build-time check scripts
   (function-count cap, feature flags, observability, dead branches,
   served-analytics, dist headers). `npm run build` fails if any
   gate fails.
4. **Push-to-deploy.** Code lives on GitHub; pushing to `main`
   auto-deploys to Vercel (Hobby tier, 12-function cap — new
   features ride existing routes). Every fix is verified on the live
   site, not just locally.
5. **The phone is the acceptance test.** Server-side checks passing
   isn't "done" — playback autoplay, photos, hearts, and the mobile
   nav were all caught or confirmed on a real iPhone, and regressions
   get fixed or rolled back the same day.
6. **Honest degradation everywhere.** Sold-out unknown, source down,
   preview-only track, thin tonight pool — the UI says so plainly
   instead of faking it. The same rule applies to this README:
   Roadmap means not shipped.
7. **Domain/email chain, done properly.** Owned domain, DNS,
   receiving mail forwarding, and verified sending (DKIM/SPF/DMARC)
   so update emails and usage reports actually deliver.

### Stack

React 19 + TypeScript + Vite + Tailwind, same-origin serverless
functions (`api/` + `lib/` adapters) on Vercel, Upstash Redis for
cache/subscriptions/counters, Resend for transactional email.
~54,000 lines across ~200 files.

### Develop

```sh
npm install
npm run dev     # Vite dev server
npm test        # full test suite
npm run build   # typecheck + all check gates + production build
```

Copy `.env.example` for the environment variables the serverless
functions expect (cache, email, cron auth). No keys live in this
repo.

Rate-limit environment variables:

| Name | Purpose |
| --- | --- |
| `ENCORE_API_DEGRADED` | Degraded-mode switch for API rate limiting |
| `ENCORE_RATE_LIMIT_MODE` | Rate-limit mode selection |
| `ENCORE_RATE_LIMIT_SECRET` | Secret used to sign rate-limit tokens |
| `ENCORE_SC_NATIVE` / `ENCORE_BC_NATIVE` | Native-playback kill switches (`off` = embeds/previews only for that source) |
| `VITE_ENCORE_AFF_*` / `ENCORE_AFF_*` | Affiliate tracked-link templates containing `{url}` (browser/email); unset = plain ticket links, no commission disclosure shown |

## Contact

Encore — hello@encoreroo.com
