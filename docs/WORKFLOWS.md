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
  schedule and identity, listen more, usage meter, rate limits.
  These pass. A failure here blocks shipping.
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
  so they do not re-trigger. Weekly favorites reminder every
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
  owner-only, not shared): today at a glance, 7-day charts,
  funnel, email health, SoundCloud gauge against the 1,400 per
  day breaker, cache hit rate. Subscriber emails are hidden by
  default behind a press-to-reveal button, fetched only on press,
  cleared on Hide.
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
  has its own switch. Defaults leave playback unchanged.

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

## Venue calendars and submit-a-show

- Registry: `lib/venue-calendars.js` (canonical name, aliases,
  coordinates, metro cities, feed type). Structured feeds only
  (Squarespace event-list HTML, iCal, schema.org JSON-LD);
  robots.txt is checked before every fetch and disallowed formats
  are never requested. Never scrape Facebook/Instagram/HappeningNext.
- Kill switches: `ENCORE_VENUE_CALENDARS=off` (whole lane),
  `ENCORE_VENUE_CAL_<SLUG>=off` (one venue).
- A venue with no structured calendar stays in the registry with
  `feed: null` (honest no-feed status in the admin watchlist);
  its shows arrive via `/submit` (stored pending-review in Redis,
  contact info server-side only, nothing auto-publishes).
- Adding a venue: registry entry + feed parser coverage in
  `lib/venue-calendars.test.mjs`, then verify live browse/calendar
  counts against the venue's own calendar and check dedupe against
  the ticketed lanes.
