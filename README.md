# Encore

**Music by the people for the people**

Live at **[encoreroo.com](https://encoreroo.com)**.

Encore is a Spotify-style concert discovery app. Browse upcoming
shows in any city, tap play on a listing, and hear the actual artists
on the bill before you buy a ticket.

Everything is dynamic. There are no hardcoded event lists, artist
photos, or playlists to maintain. Listings, artwork, genres, prices,
and audio are resolved at runtime, in the app, per city.

## Discovery

- **Any city.** Geolocation (optional, tap-only, never stored),
  city or ZIP search, or a shared link. Suburb and metro edge cases
  are handled by coordinates and distance tiers, not city-name
  matching, so a festival filed under a neighboring town still shows
  up in the metro browse.
- **Seven live event sources** merged and deduplicated at runtime:
  Songkick, JamBase, TicketWeb, Eventbrite, Dice, StubHub
  (link-only), and venue calendars, with Vivid Seats resale-price
  enrichment. Venue calendars are a curated registry of local rooms
  whose public structured calendars Encore reads directly at
  runtime (robots.txt checked before every fetch), because
  door-cover and donation shows often never reach the listing
  sites. As of December 21, 2026 the registry holds 57 venues:
  46 with live feeds verified fetching future events, 11 honest
  no-feed rooms tracked in the admin coverage watchlist. The
  registry is data only (name, aliases, coordinates, calendar URL,
  feed type in `lib/venue-registry-data.js`); events are fetched,
  parsed, and cached per metro at browse and checker time, so a
  new show on a venue calendar appears with no deploy. Generic
  parsers cover Squarespace event-list HTML, iCal (including
  recurring expansion), schema.org JSON-LD, RSS with explicit
  dates, WordPress Tribe iCal, and wlcr JSON. Venue-lane shows
  dedupe below the ticketed lanes, and a canonical alias registry
  keeps name variants (for example "Yucca" vs "Yucca Tap Room")
  from splitting a venue in ingestion, subscriptions, or search.
  Per-venue and whole-lane kill switches exist
  (`ENCORE_VENUE_CAL_<SLUG>=off`, `ENCORE_VENUE_CALENDARS=off`).
  Coverage ledger: `docs/VENUE-COVERAGE.md`. No
  Facebook/Instagram/HappeningNext scraping, ever. A source that
  is down or slow is disclosed as degraded in the UI, never
  replaced with fake data.
- **Filters, all optional:** date (tonight, weekend, or Pick dates
  trip ranges months out), price, genre with counts, and artist.
  Nothing is required to browse.
- **Artist search and full schedules.** Exact-name resolution so
  tribute acts do not pose as the artist. The artist schedule and
  the email checker union Songkick and JamBase dates, deduplicated,
  so a date listed on only one source still shows. Artist identity
  falls back to MusicBrainz and Wikidata with exact matching only:
  ambiguous or conflicting identity fails closed, because a missing
  link beats a wrong artist.
- **Calendar views.** A date-ordered list with sticky day headers,
  plus a rolling 30-day grid with per-day counts and festival dots.
  Filters apply in both.
- **Real artist photos** via dynamic lookup, not letter tiles.
- **Sold-out and price verification** when you open an event, with a
  30-minute cache. Sources that cannot report availability say so
  instead of guessing.
- **SEO city pages** for Phoenix, Louisville, and Denver (each
  with tonight and this-weekend variants, 9 city pages) plus
  Phoenix venue pages, server-rendered from the same live runtime
  data, including the venue-calendar lane. No hardcoded events;
  code holds only routing metadata. Degraded renders are
  `noindex` rather than thin or fake.

## Playback

- **Every play button plays on-site**, Spotify-style: autoplay,
  next track, no second tap inside an embed.
- **Tonight Mix** builds a playlist from tonight's shows in your
  city. **Lineup Mix** plays a whole bill. **Artist samplers** cover
  single acts. **Share playlist** sends a link that lands the
  recipient in the event with the mix playing.
- **Full tracks first.** SoundCloud and Bandcamp full songs lead,
  with 30-second iTunes previews sprinkled between them for artists
  with nothing else. Previews are never dropped and never clumped at
  the bottom. Artists are matched exactly; a same-titled song by
  someone else never plays.
- **Dead tracks auto-skip** with a brief disclosure instead of
  stalling the queue.
- **SoundCloud circuit breaker:** native SoundCloud streaming is
  capped at 1,400 streams per day. Past the cap, playback degrades
  to labeled iTunes previews plus Bandcamp fulls, never silence.
  Kill switches (`ENCORE_SC_NATIVE`, `ENCORE_BC_NATIVE`) can turn
  native streaming off per source.
- **Listen more** links to the actual artist on Spotify and Apple
  Music when identity is certain, and a clearly labeled search
  otherwise. Never a homepage, never a guess.
- YouTube is never used for track playback. Festival and repeated
  events include vlogger videos so you can see what the event is
  actually like.

## Your shows

- **Saved Shows:** heart any listing. Saves live in your browser's
  localStorage. No account, no login, per-device, nothing synced
  server-side.
- **Directions** via Google or Apple Maps on every event, plus
  anti-scam-labeled Facebook Marketplace ticket-search deep links.
- **PWA:** installable, offline shell, network-first navigation.

## Verified venue submit

Venues and promoters can submit shows at
[encoreroo.com/submit](https://encoreroo.com/submit) with proof:
official website, calendar page, ticket link, contact email.
Nothing publishes on the submitter's word.

- The site cross-checks signals that are hard to fake: the
  submitted show actually found on the venue's own calendar (live
  fetch, robots respected, artist and date match), contact email
  on the venue's domain, calendar on that domain, and known
  ticketing-domain links. Free-mail contacts, link shorteners,
  duplicates, and "show not on their calendar" subtract points.
- Each record is scored Verified, Strong, Review, or Weak with its
  signals recorded, and lands in the owner-only admin review
  queue. Only an explicit Approve publishes the show, with a
  "Verified venue" badge. Reject drops it. Every decision is
  audit-logged.
- Rate limited (5 per hour per IP), honeypot, SSRF guards on
  proof URLs, contact info server-side only, kill switch
  `ENCORE_VENUE_SUBMIT=off`.
- Honest limits: an approved claim marks the venue verified for
  submitted shows but does not auto-wire its calendar into the
  registry (that is the registry path above), and there is no
  confirmation-email loop to the venue yet.

## Email updates

No login, email signup only, double opt-in.

- Pressing a heart prompts for email updates unless you are already
  subscribed to that artist or that venue on that device. There is
  also a signup section at the bottom of the page.
- Subscribing sends a confirmation email first. Nothing is active
  until you click confirm.
- Confirming immediately sends a welcome email with the current
  upcoming dates for your favorites, or an honest note if there are
  none yet. Welcome and weekly mail group dates under explicit
  "Artist:" and "Venue:" labels (artists first), cap each favorite
  at 8 dates and 24 total, and say "showing 8 of N" when capped,
  so a venue's calendar never crowds out the artist you hearted.
  The signup UI states the exact artist or venue being followed.
- After that: a daily checker (9 AM Phoenix) emails you when a new
  date is announced near you, plus a weekly reminder of your
  favorites. At most one email per person per run, and the weekly
  reminder never stacks on a new-date email.
- Strict address validation at signup, including refusing reserved
  domains that cannot receive mail. Undeliverable addresses are
  suppressed instead of retried forever. Confirmation emails are
  capped at 3 sends, and unconfirmed signups expire after 30 days.
- Every update email carries a one-click List-Unsubscribe header
  and a footer unsubscribe link. Unsubscribing deletes the whole
  subscription record.
- Subscription emails live only in private server records. They are
  never in this repo and never returned by any public API.

## Privacy

- No personal info in code, commits, or the site. No keys in the
  repo; environment variables only.
- Location is rounded, used for the request, and never stored or
  logged.
- No third-party trackers and no Vercel Analytics. Usage counting is
  first-party aggregate counters in Redis (browses, detail views,
  ticket clicks, saves, signups, stream lanes), with a daily
  aggregate usage report to the operator. No user data in it.
- Legal pages live at `/privacy`, `/terms`, and `/disclosure`.

## Admin

A private owner-only dashboard shows today-at-a-glance counters
on an America/Phoenix calendar day (see the transition note in
`docs/WORKFLOWS.md`), 7-day charts, the browses to show opens to
ticket clicks to confirmed signups funnel, email health, the
SoundCloud gauge against its daily cap, cache hit rate, venue
coverage, and the verified-submit review queue (press-to-reveal,
tier badges and signals, Approve/Reject). Subscriber emails are
hidden by default and only appear behind an explicit
press-to-reveal button, fetched on press, owner-only. The admin
endpoint requires a bearer token, returns a uniform 401 without
one, sends no CORS headers, and is never cached. The default
payload is aggregate counts only.

## Architecture

- React 19, TypeScript, Vite, Tailwind on Vercel (Hobby tier).
- Same-origin serverless functions, 12 of 12 used, so new features
  ride existing routes instead of adding functions.
- Upstash Redis for the shared city cache, subscriptions, and
  counters. The shared cache means repeat city browses are fast and
  sources are not hammered. Stale data is labeled, ended events are
  dropped at serve time.
- Resend for transactional email, with verified DKIM, SPF, and
  DMARC on the sending domain.
- Push to `main` auto-deploys. Every fix is verified on the live
  site, and the phone is the acceptance test: server checks passing
  is not done until playback, hearts, and navigation work on a real
  iPhone.

## Distribution

- **Social:** Instagram @encoreroo, Facebook (Encoreroo Page, ID URL until vanity), YouTube @encoreroo; single source `lib/encore-social.js`, linked in site/SEO/email footers with rel=me + Organization sameAs. TikTok not linked until signup verified. Source buckets split instagram/tiktok/facebook (UTM + referrer), share kept for user shares.
- **YouTube:** the Encoreroo channel
  ([youtube.com/@encoreroo](https://www.youtube.com/@encoreroo))
  exists with launch videos uploaded. As of December 21, 2026
  they are not yet public; going public, custom thumbnails, and
  pinned comments are pending a channel sign-in fix. Reaction and
  roadmap Shorts are produced and queued behind the launch cuts.
  Promo video is marketing only; YouTube is never used for track
  playback in the app.
- **Venue outreach:** a secure server-side outreach endpoint
  (admin-token only, allowlisted recipients, max 5 sends per day,
  opt-out, audit log, kill switch `ENCORE_OUTREACH=off`) is built
  for contacting no-calendar venues about calendar wiring and
  verified submit. Deployed December 21, 2026 (unauthenticated
  requests return 401); first sends are pending batch
  verification, so no outreach results are claimed yet.

## Money, honestly

No revenue yet, and no tracked affiliate links are live. Affiliate
programs were applied to in December 2026 and were declined or shut
down, so that route is closed for now. The affiliate link
infrastructure exists but is dark: with no template configured,
ticket links are plain and no commission disclosure renders. If a
template is ever configured, the disclosure page flips on in the
same deploy. The current pivot is featured venues, premium alerts,
and direct venue and artist partnerships, none of which are live
yet. Search, playback, and saves will not be paywalled.

## Lessons from other startups' failures

`docs/STARTUP-LESSONS.md` is the guardrail playbook: why Grooveshark,
imeem, Turntable.fm, Rdio, and Last.fm's radio died, what Songkick's
ticketing fight and Bandsintown's plumbing model teach, Encore's own
early mistakes, early-warning metrics, kill switches, and the
pre-launch guardrails checklist. When a growth idea conflicts with
that document, the document wins until it is deliberately rewritten.

## Known limits

- **Native streaming terms risk.** Full-track playback streams
  public SoundCloud and Bandcamp audio outside their official
  players, which sits outside their terms. The circuit breaker and
  kill switches bound the exposure. The standing rule: at $100 in
  revenue, move to the SoundCloud official API with a partnership
  ask, because the API alone does not legalize lineup mixes.
  Bandcamp has no streaming API; opt-in or embeds only.
- **Ticketmaster lane is built but off.** Developer registration
  was submitted once; approval is unverified. It flips on with a
  key if and when approval lands. This is separate from the
  declined affiliate application.
- **Full test suite is not green.** As of December 21, 2026, 94 of
  1,377 tests fail, clustered in source adapters, drift fixtures,
  photos, and sampler cache headers. The suites covering email,
  calendar, artist schedule and identity, listen more, admin, and
  usage all pass, and the build gates (typecheck, function count,
  flags, observability, headers) are green.
- **Artifact parity gap.** The companion Muse artifact does not yet
  have the JamBase artist schedule section that the live site has.
  Email behavior is shared through the live endpoint, so that part
  matches automatically.
- **Venue coverage is a loop, not a finish line.** 57 venues /
  46 live feeds is batch 1-2; candidate seeds for 100+ more metros
  await per-cluster feed and robots verification. Some feeds are
  partial (for example one iCal lists fewer shows than the venue
  page) and detail-crawl venues cap detail pages per fetch.
- **Pending, not live:** YouTube videos public (above), first
  venue outreach sends and replies (above), a real new-date digest email proven end
  to end, and tap-level iPhone verification of the newest
  surfaces (venue lane, welcome grouping, admin queue).
- **Inbox placement.** Sending is authenticated and proven, but a
  young domain means some mail still lands in junk until reputation
  builds. Marking it not junk helps.

## Develop

```sh
npm install
npm run dev     # Vite dev server
npm test        # full suite (see Known limits)
npm run test:core  # must-stay-green suites: email, admin, calendar,
                # artist schedule/identity, listen more, usage,
                # rate limits, venue calendars, verified submit,
                # venue outreach
npm run build   # typecheck + check gates + production build
```

Copy `.env.example` for the environment variables the serverless
functions expect (cache, email, cron and admin auth, kill
switches). No keys live in this repo.

Environment variables the build checks for documentation on:

| Name | Purpose |
| --- | --- |
| `ENCORE_API_DEGRADED` | Degraded-mode switch for API rate limiting |
| `ENCORE_RATE_LIMIT_MODE` | Rate-limit mode selection |
| `ENCORE_RATE_LIMIT_SECRET` | Secret used to sign rate-limit tokens |
| `ENCORE_SC_NATIVE` / `ENCORE_BC_NATIVE` | Native-playback kill switches (`off` = previews and embeds only for that source) |
| `ENCORE_VENUE_CALENDARS` / `ENCORE_VENUE_CAL_<SLUG>` | Venue-calendar lane kill switches (`off` disables the lane or one venue) |
| `ENCORE_VENUE_SUBMIT` | Verified-submit intake and approved publishing kill switch |
| `ENCORE_VENUE_DISCOVERY` | Venue auto-discovery mode: unset = `audit` (probe + audit log, publishes nothing), `on` serves accepted discovered venues in canary cities, `off` stops probing and serving, invalid = `off` |
| `ENCORE_VENUE_DISCOVERY_CITIES` | Discovery canary allowlist of SEO city slugs; unset = the five thin cities, explicitly empty = no cities |
| `ENCORE_OUTREACH` | Venue outreach send kill switch |
| `VITE_ENCORE_AFF_*` / `ENCORE_AFF_*` | Affiliate tracked-link templates containing `{url}`; unset = plain ticket links, no commission disclosure shown |

## Contact

Encore, hello@encoreroo.com
