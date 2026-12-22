# Encore workflows

Operational truth as of December 21, 2026. Product description lives
in the README. This file is how work ships and how the running
system is operated. No secrets, addresses, or personal info belong
in this repo, ever. Environment variable names only.

## Deploy

- Push to `main` on GitHub auto-deploys to Vercel Production
  (project `encore`, Hobby tier). Live site: encoreroo.com.
- Vercel build command is `npm run build`: typecheck, function
  count (12 of 12 serverless functions used, zero headroom), flags,
  observability, dead branches, build id, icons, Vite build,
  dist headers, served analytics. A red gate fails the deploy.
- New features ride existing routes (for example admin and email
  ride `/api/saved`). Do not add a 13th function.
- After a deploy, verify the live build id and the changed surface
  on encoreroo.com, not just the build log. A stale mirror loads
  fine while serving the old version.
- Hard-refresh on the phone after deploys; the service worker can
  serve the previous bundle. The iPhone is the acceptance test:
  server checks passing is not done until playback, hearts,
  navigation, and signup work on a real phone.

## Change verification (standing rule)

Anything we change, verify we do not break anything.

- Run the suites covering the touched area plus the build before
  pushing. For multi-area changes, swarm it: parallel read-only QA
  lanes for live site, email, security, and tests/parity, and
  report the agent count every time it changes.
- QA lanes change nothing and send no email. Findings go back to
  the builder; medium-or-higher findings get fixed or explicitly
  deferred with a reason before the work is called done.
- Verify on the live site after deploy: health, browse, playback
  resolution, calendar, search, bottom email signup, tagline
  ("Music by the people for the people", no comma), legal pages,
  and the DJ sampler lane (`/api/sampler`) that Encore deploys can
  break. Tap-level behavior still needs the iPhone.

## Tests, honestly

- `npm test` runs the full suite. As of December 21, 2026 it is
  NOT green: 94 of 1,377 tests fail, clustered in source adapters,
  drift fixtures, photos, and sampler cache headers. Do not claim
  it green and do not weaken checks to make it look green.
- `npm run test:core` runs the suites that must stay green:
  email updates and checker, admin stats, calendar, artist
  schedule and identity, listen more, usage meter, rate limits,
  venue calendars, submit-a-show, venue verification, venue
  outreach. A failure here blocks shipping. (191/191 on
  December 21, 2026 after the verified-submit, SEO, and
  outreach batches;
  recount after adding suites, do not quote a stale number.)
- There are no GitHub Actions workflows in this repo. The Vercel
  build gates plus local test runs are the CI. If Actions are
  added later, scope them to the build and `test:core`, with the
  full-suite status stated honestly in the workflow, until the
  adapter and fixture failures are fixed.

## Email operations

- Double opt-in only, no login. Heart presses prompt unless the
  device is already subscribed to that artist or venue. The
  generic signup section sits at the bottom of the page; there is
  no header pill or top banner.
- Confirming sends an immediate welcome with current dates for the
  new favorites (or an honest no-dates note) and seeds those dates
  so they do not re-trigger. Welcome and weekly mail group dates
  under explicit "Artist:" / "Venue:" labels, artists first, cap
  8 per favorite and 24 total, with honest "showing 8 of N" text;
  new-date digests group the same way uncapped. The checker also
  queries the venue-calendar lane, so a DIY room's new date can
  trigger a digest. Weekly favorites reminder every
  7 days from confirmation. At most one email per person per run;
  weekly never stacks on a new-date digest.
- Daily checker: Vercel cron `0 16 * * *` UTC, 9 AM Phoenix,
  `GET /api/saved?updates=check`, bearer `CRON_SECRET` injected by
  Vercel. It sends due confirmations, welcomes, new-date digests,
  weekly reminders, and the daily usage report. Per-source silent
  seeding means a newly added source lane never blasts old dates
  as new. 20-second time budget with confirmations processed
  before lookups and daily record rotation, so nothing starves.
- Confirmation bounds: max 3 sends per pending set (failures
  count), pending sets expire after 30 days, confirmed
  subscriptions are never expired. Strict address validation at
  signup refuses reserved domains that cannot receive mail, and
  undeliverable stored addresses are suppressed instead of retried
  forever. One-click List-Unsubscribe (RFC 8058) on digest,
  welcome, and weekly mail; unsubscribe deletes the record.
- Manual resend path: Vercel dashboard, project `encore`, Cron
  Jobs, Run the `/api/saved?updates=check` job. That executes the
  real checker with Vercel's own secret injection. The cron secret
  is write-only in Vercel and cannot be read back, so do not try
  to trigger the checker with a copied secret, and do not rotate
  it to work around that. A manual run emails everyone who is
  legitimately due, so check who is due before running it.
- Known deferred item: the double-send crash window. If the
  process dies after a send but before saving, a duplicate
  confirmation can go on the next run. Bounded by the attempt cap
  and daily cadence; fix needs an idempotency pass.

## Usage report and admin dashboard

- First-party aggregate counters only, no Vercel Analytics, no
  trackers. Daily counters in Redis (America/Phoenix calendar
  day, rolls over at Phoenix midnight): browses, detail views,
  ticket clicks by seller and
  surface, saves, signups, email sent and failed, stream lanes,
  city cache hits and misses. Stream counters are resolved or
  attempted streams, never summed into a fake play count.
- The 9 AM checker emails the daily usage report for yesterday
  Phoenix to the operator address in `USAGE_REPORT_TO`.
- Transition (2026-12-21): counters previously used UTC buckets
  (rolling 5 PM Phoenix). Existing date-named hashes were kept,
  not reset, and writers switched to the Phoenix date in the same
  keys. Earlier buckets are legacy UTC days; 2026-12-21 and
  2026-12-22 each include some prior-evening transition counts;
  2026-12-23 onward are pure Phoenix days. The admin payload
  labels this per day (`basis`) with a `transitionNote`.
- Private admin dashboard (Muse artifact `encore-admin`,
  owner-only, not shared): today at a glance (Phoenix day, see
  transition above), 7-day charts, funnel, email health,
  SoundCloud gauge against the 1,400 per day breaker, cache hit
  rate, venue coverage data, and the verified-submit review queue
  (press-to-reveal, tier badges, signals, proof links, contact,
  Approve/Reject with confirm, claims and audit below, Hide
  clears, never cached). Subscriber emails are hidden by default
  behind a press-to-reveal button, fetched only on press, cleared
  on Hide. Test records in the queue are not public and publish
  nothing unless approved; reject them from the dashboard.
- Provisioning: `ENCORE_ADMIN_TOKEN` (at least 32 characters) lives
  in Vercel Production env and server-side in the artifact. It is
  never in this repo, chat, or reports, and the operator never
  types or copies it. Admin endpoints return a uniform 401
  without the token, send no CORS headers, and are never cached.
  The default payload is aggregate counts only.

## Secrets and access

- Keys live in Vercel Production env (sensitive, write-only) or
  the secure vault. The operator does not type or copy keys;
  access is obtained through connect flows and stored securely.
- Resend sending uses a full-access key in Vercel Production with
  verified DKIM, SPF, and DMARC on the sending domain. A
  sending-only or invalid key fails silently in Resend logs, so
  check the app status endpoint's last-attempt diagnostic first
  when mail stops.
- Kill switches: `ENCORE_SC_NATIVE=off` and `ENCORE_BC_NATIVE=off`
  disable native streaming per source; the JamBase artist lane
  has its own switch. Venue lane: `ENCORE_VENUE_CALENDARS=off`,
  `ENCORE_VENUE_CAL_<SLUG>=off`. Verified submit:
  `ENCORE_VENUE_SUBMIT=off`. Venue outreach:
  `ENCORE_OUTREACH=off`. Defaults leave behavior unchanged.

## Standing product rules that affect workflow

- Everything dynamic at runtime; nothing hardcoded, no manual
  refresh lists. Exact artist matching; a missing link beats a
  wrong artist. Full tracks first, previews sprinkled, never
  clumped, never dropped. YouTube never for track playback.
- Metro edge cases are fixed systematically by coordinates and
  distance tiers in every city, never by city-name equality.
- The hosted site must match or beat the companion artifact, or
  the gap is stated plainly. Known gap: the artifact lacks the
  JamBase artist schedule section the live site has.
- No personal info in code, commits, or the site. Location is
  never stored. Saved Shows are localStorage only.

## Guardrails checklist (from STARTUP-LESSONS.md)

Before any public post, new lane, partnership, or monetization step,
run the full checklist in `docs/STARTUP-LESSONS.md`. The short form:
rights clean (public streams only, kill switch, labeled fallback),
exact artist identity and honest freshness, no spam or cross-posting
blasts, no single-platform dependence without an owned-email
conversion path, no minimum guarantees or per-stream obligations,
venue claims verified, no personal info or keys in code/commits/chat,
quality gate cleared, success metric and kill criterion written down
before launch, tests pass and live site verified before any public
claim. All boxes or it does not ship. Review the early-warning
metrics table in that document weekly against the admin dashboard.

## Venue calendars and submit-a-show

- Registry is data only: `lib/venue-registry-data.js` (canonical
  name, aliases, coordinates, metro cities, calendar URL, feed
  type). Adding a venue is adding a row, no new code. Events are
  fetched, parsed, and cached at runtime per browse/checker;
  only venues in the requested metro are fetched, bounded
  concurrency, 10-second timeouts, edge cache, stale fallback.
  New shows appear without a deploy.
- As of December 21, 2026: 57 venues registered, 46 live feeds
  verified fetching future events, 11 honest no-feed. Ledger and
  per-batch status: `docs/VENUE-COVERAGE.md`. The discovery loop
  is research cluster -> probe feed/robots directly -> integrate
  data row -> live verify count -> next cluster. Candidate seeds
  for 100+ additional metros await verification; search-provider
  rate limits are worked around by direct feed probing, and any
  domain needing a per-site approval is skipped and logged, never
  allowed to stall a cluster.
- Structured feeds only: Squarespace event-list HTML, iCal (UTC
  to venue-local conversion, RRULE expansion, cancellations),
  schema.org JSON-LD (listing plus bounded detail crawl), RSS
  with explicit dates only (never pubDate), WordPress Tribe
  iCal, wlcr JSON. Robots.txt is checked before every fetch and
  disallowed formats are never requested. Never scrape
  Facebook/Instagram/HappeningNext.
- Venue-lane shows dedupe below the ticketed lanes. The canonical
  alias registry (with same-name collision guard) applies to
  ingestion and subscription matching, so name variants do not
  split a venue.
- Kill switches: `ENCORE_VENUE_CALENDARS=off` (whole lane),
  `ENCORE_VENUE_CAL_<SLUG>=off` (one venue).
- A venue with no structured calendar stays in the registry with
  no feed (honest no-feed status in the admin coverage watchlist);
  its shows arrive via verified submit (below) or outreach.
- Adding a venue: registry row + parser coverage in
  `lib/venue-calendars.test.mjs`, then verify live browse/calendar
  counts against the venue's own calendar and check dedupe
  against the ticketed lanes. Note empty-cache edge TTL can serve
  a pre-deploy empty result for up to an hour; it self-refreshes.

## Verified venue submit

- `/submit` takes show plus proof (official website, calendar
  page, ticket link, contact email). Scoring tiers: Verified
  (show found on the venue's own calendar, or domain email plus
  calendar on that domain), Strong (domain email or known
  ticketing-domain link), Review/Weak (partial or no proof;
  free-mail, shorteners, duplicates, and not-on-calendar subtract).
  Signals are recorded per record and shown in the admin queue.
- Nothing auto-publishes. Approve in the admin dashboard is the
  only publish path, and approved shows carry a "Verified venue"
  badge. Reject drops the record. Decisions are audit-logged.
- Guards: rate limit 5/hour/IP, honeypot, SSRF guards on proof
  URLs, contact server-side only, `ENCORE_VENUE_SUBMIT=off` stops
  intake and approved publishing.
- Honest gaps: an approved claim does not auto-wire a calendar
  into the registry, and there is no confirmation-email loop to
  the venue yet. Backend approve/reject is unit-verified; the
  dashboard tap-through still needs the owner's iPhone pass.

## SEO city pages

- Phoenix, Louisville, Denver, each with `/tonight` and
  `/this-weekend` (9 city pages), plus Phoenix venue pages.
  Server-rendered at request time from live runtime lanes
  including venue calendars; shared city cache first, live fan-out
  on a cold city, honest degrade with `noindex`. Code holds only
  routing metadata. Sitemap and robots point at the pages;
  homepage footer and city pages cross-link. Rewrites ride an
  existing function; no new function.

## Venue outreach

- Secure server-side send endpoint riding `/api/saved`
  (`admin-outreach` action): admin token only, allowlisted ledger
  recipients with verified public contacts (never guessed
  addresses), server-composed copy, max 5 sends per day, opt-out
  honored permanently, audit log, `ENCORE_OUTREACH=off` kill
  switch. The sending key stays in Vercel env and is never
  exposed to agents, chat, or this repo.
- Status December 21, 2026: deployed live the same evening
  (unauthenticated requests return a uniform 401, verified).
  First batch sends and any replies are pending verification;
  do not claim sent or replied until the audit log shows it. First batch
  when live: one promoter email covering shared-operator rooms,
  a thank-you to rooms whose calendars are already wired, then
  no-feed venues city by city. Replies are answered
  professionally, calendar URLs from replies get wired into the
  registry, declines are permanent. Low volume, personalized,
  no mass blast.

## YouTube (channel exists, launch pending)

- Channel: youtube.com/@encoreroo. Launch landscape and Short
  are uploaded unlisted; reaction and roadmap Shorts are produced
  and queued. As of December 21, 2026 nothing is public yet:
  public flip, custom thumbnails, and pinned comments wait on a
  channel sign-in fix. The operator granted full control of the
  channel; no per-video approval wait once sign-in works.
- Rules: original music and footage only, no copyrighted clips,
  no AI mention, no personal info, no em dashes in added text,
  tagline exact, comment prompt on every video, verify any date
  or lineup claim the same day it renders. Cadence and queue live
  outside this repo with the channel manager files.
- YouTube is marketing only. It is never used for track playback
  in the app.

## Venue auto-discovery (site-side self-expansion, 2026-12-22)

The site learns venue calendars itself; no agent hand-adds feeds.
`lib/venue-discovery.js`, run budgeted inside the existing daily
9 AM checker (`/api/saved?updates=check`, skipped when the checker
times out; max 5 probes / 40 fetches / 8s per run, 2 canary cities
mined per run rotating). No new serverless function (12/12 cap).

- Seeds: listing adapters retain the official venue URL upstream
  already carries (Songkick `location.sameAs`, JamBase
  non-ticketing offer hosts) as optional `venueUrl`. Ticketing /
  aggregator / social / shortener / SSRF-shaped hosts reject at
  capture. Domains are never guessed; frequent venues with no
  seed are audit-only `needs_site` entries.
- Mining: Songkick+JamBase pools for canary cities, grouped by
  venue; candidates need >=2 listings and a seed, and must not
  already have a curated registry feed.
- Probe: robots.txt first, known calendar paths on the seed host
  only, existing structured parsers (JSON-LD, Squarespace event
  list, iCal, RSS, JSON-LD detail enumeration), every fetch via
  the SSRF-guarded manual-redirect fetcher. No social scraping.
- Verify: accept only with >=3 future titled events inside an
  18-month horizon, identity proof (page/rows name the venue or
  city, or a row matches a known listing), and the final host on
  the seed's own domain. Hijacked/parked seeds and off-domain
  redirects reject with a named reason.
- Store: runtime rows + audit log in Upstash
  (`encore:venue-discovery:rows|audit|last-run`). Accepted rows
  re-validate weekly, expire after 3 consecutive failed
  re-probes, stop serving at expiry (14 days from last success);
  rejected candidates negative-cache 30 days. Admin surface:
  `venueCoverage.discovery` in admin-stats (mode, canary, counts,
  accepted/rejected venues with reasons, recent audit, last run).
- Serve: only `ENCORE_VENUE_DISCOVERY=on`, only canary cities,
  merged into the existing venue lane beside curated rows through
  the hardened fetch path; existing dedupe keeps ticketed
  sources authoritative. `ENCORE_VENUE_CALENDARS=off` and
  per-venue `ENCORE_VENUE_CAL_DISC_<CITY>_<VENUE>=off` still win.
- Flag: `ENCORE_VENUE_DISCOVERY` unset = `audit` (probes and
  writes audit rows, publishes nothing; the venue lane is
  byte-identical to off). Invalid non-empty value = `off`
  (fail-closed). `ENCORE_VENUE_DISCOVERY_CITIES` unset = the five
  thin cities (tucson, cincinnati, louisville, colorado-springs,
  albuquerque); explicitly empty = no cities.
- Rollback (instant): set `ENCORE_VENUE_DISCOVERY=off` in Vercel
  env and redeploy. Probing and serving stop on the next
  checker run / request; KV rows under
  `encore:venue-discovery:*` go inert and may be deleted, no
  migration. Caveat: venue-lane bodies already in city/CDN cache
  that contain discovered events can serve until the fresh
  window expires (<=6h fresh, 24h TTL), because the cache key
  does not include the flag. Code rollback = revert the commit;
  no schema, cron, or function-count change to undo.
- Ship sequence: land in audit (default), review
  `venueCoverage.discovery` precision, then flip `on` for the
  canary, then widen cities one at a time. If audit precision is
  not proven, stay in audit.
