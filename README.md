# Encore

Find concerts in any city — dates, venues, prices, and ticket links.

Encore pulls upcoming shows for a city at runtime and merges listings from
multiple ticket sources. Events, search, maps links, and saved shows work
today; save shows to your list and saves live in your browser (no account,
per-device). In-app audio samplers and a Lineup Mix are built but **off by
default**: all four music providers stay disabled pending recorded
D-decisions (see "Stage A provider flags" below), so the default config
plays no sampler audio.

> **Status: pre-launch.** The client and the server-side `/api` adapters —
> including the per-source event adapters (`/api/source/*`: Songkick,
> Ticketmaster, Eventbrite, StubHub, JamBase, Dice) — are in the tree for
> both hosts. Do not treat a deploy of this tree as the finished public
> site until it has been smoke-tested on the chosen host — see
> [Hosting](#hosting). A source that is down or times out is disclosed as
> failed/degraded in the UI, never replaced with fake data.

## Hosting

One GitHub repo, two supported hosts. GitHub holds the code; it does not
host the app (GitHub Pages is static-only and Encore needs same-origin
serverless functions — the browser cannot fetch the event sources directly).

| | Primary: Vercel Hobby | Step-up: Cloudflare Pages + Workers Paid |
|---|---|---|
| Cost | $0 | $5/mo (Workers Paid) |
| Use | **Personal / non-commercial only** — no ads, affiliate ticket links, or payments | Commercial use allowed |
| Shape | Vite static build + Node serverless functions under `/api/*`, same origin | Vite static build (`dist/`) + Pages Functions in `functions/` |
| Why / when | Least porting, real CPU budget for parsing source pages; launch here | Move here if Encore monetizes, outgrows Hobby caps, or upstream sites block Vercel's IPs |
| Watch out | Hobby caps (Active CPU, CDN requests, functions per deployment); over a cap the feature pauses rather than billing | **Cloudflare Free is not enough**: 10 ms CPU and 50 subrequests per function invocation will fail cold event searches. The $5 Workers Paid plan is what makes this path work — it is a deliberate step-up, never an auto-upgrade |

No API keys are required on either host — every upstream source is
keyless today, and the one optional key below degrades gracefully when
absent. The environment surface is larger than the four Stage A
provider flags, though: rate limiting adds three names and festival
vlogs add one optional name (see "Environment variables" below — names
only, never values, in this repo). Anything secret goes in the host
dashboard's server-side environment settings (Vercel) or
`wrangler pages secret put` (Cloudflare), never in this repo and never
behind a `VITE_` prefix (that ships it to browsers).

### Stage A provider flags (all off in prod)

Music providers are gated server-side by `lib/provider-flags.js` and
**all four default off**: `ENCORE_ENABLE_ITUNES_PREVIEWS`,
`ENCORE_ENABLE_DEEZER_PREVIEWS`, `ENCORE_ENABLE_SOUNDCLOUD_SCRAPE`,
`ENCORE_ENABLE_BANDCAMP_SCRAPE`. Only the exact string `true` enables a
provider; unset/typo means off. Cloudflare values live in
`wrangler.toml` `[vars]` (all `"false"`); on Vercel set the same four
vars to `false` in the dashboard env. `scripts/check-flags.mjs` runs in
`npm run build` and fails on any prod `"true"` — enabling a provider is
a recorded decision (D1–D5), and the enabling change must update that
check and cite the decision in the same commit (iTunes additionally
needs its badge module first; it is not built yet).

Visible consequence, intended: with all-off defaults the hosted site
has **no sampler audio, no album strip, and no provider
artwork/genre** until a provider is deliberately enabled. Events,
Wikipedia photos, festival vlogs, and saved shows are unaffected.
Provider-derived responses carry a flags fingerprint
(`i0d0s0b0` when all off) that keys their cache bucket, so a later flip
orphans stale edge entries instead of serving them; an already-loaded
page is bounded by browser `max-age=60` + the client's 5-minute query
stale time, and stops playback if a fresh response disables the playing
track's provider.

Post-deploy verification (both hosts — Vercel env is dashboard-set and
cannot be build-checked): `GET /api/health` shows `providers` all-false
and `flagsFingerprint:"i0d0s0b0"`, and
`GET /api/sampler?artist=<any>&fp=i0d0s0b0` returns `tracks:[]` with
`sourcesChecked:[]` (no upstream provider request is made).

### Environment variables (names only)

The complete server-side env surface, by name. Non-secret settings are
declared for Cloudflare in `wrangler.toml` `[vars]`; the names in the
first table below are listed for local dev in `.dev.vars.example`
(Cloudflare) and `.env.example` (Vercel), and
`scripts/check-flags.mjs` fails the build if a rate-limit name in code
is missing from this section or either example file, or if an example
file lists a name no code reads. Every name in the first table must also be
entered in the Vercel dashboard by the owner (Production **and**
Preview) to match, except `YOUTUBE_API_KEY`, which is optional
(provision it or accept degraded vlogs — see the owner checklist).
The conditional sink names in the second table are the exception:
they are listed commented-out in both example files and as a
comment in `wrangler.toml` for parity only — do not provision or
uncomment them yet, and when wired they are production-only
as that table states. Secret/key values are generated or obtained by the
owner and entered only in the dashboard / secret store — never
committed, never pasted into docs or chat.

| Name | Purpose | Cloudflare | Vercel |
|---|---|---|---|
| `ENCORE_ENABLE_ITUNES_PREVIEWS` | Stage A provider flag (above) | `wrangler.toml` `[vars]` | dashboard env |
| `ENCORE_ENABLE_DEEZER_PREVIEWS` | Stage A provider flag (above) | `wrangler.toml` `[vars]` | dashboard env |
| `ENCORE_ENABLE_SOUNDCLOUD_SCRAPE` | Stage A provider flag (above) | `wrangler.toml` `[vars]` | dashboard env |
| `ENCORE_ENABLE_BANDCAMP_SCRAPE` | Stage A provider flag (above) | `wrangler.toml` `[vars]` | dashboard env |
| `ENCORE_RATE_LIMIT_MODE` | Rate-limiter mode (`lib/rate-limit.js`); match the setting declared in `wrangler.toml` | `wrangler.toml` `[vars]` | dashboard env |
| `ENCORE_API_DEGRADED` | API kill switch (`lib/rate-limit.js`); match the setting declared in `wrangler.toml`, flip only during an incident | `wrangler.toml` `[vars]` | dashboard env |
| `ENCORE_RATE_LIMIT_SECRET` | Secret keying rate-limit buckets; without it buckets use a per-isolate random secret and don't match across isolates (weaker limiting) | `wrangler pages secret put` | dashboard env, marked sensitive |
| `YOUTUBE_API_KEY` | Optional: festival vlogs (`functions/api/vlogs.js`). Absent → degraded empty vlogs + search link, never fabricated videos | `wrangler pages secret put` (optional) | dashboard env, marked sensitive (optional) |
| `KV_REST_API_URL` / `UPSTASH_REDIS_REST_URL` | Email-updates store (Upstash Redis REST, `lib/updates.js`). Absent → signup API 503s and the heart prompt never shows. Provision via Vercel Marketplace → Upstash (free) or upstash.com; the integration injects the `KV_REST_API_*` names | secret (optional) | dashboard env (optional) |
| `KV_REST_API_TOKEN` / `UPSTASH_REDIS_REST_TOKEN` | Secret token for the email-updates store | secret (optional) | dashboard env, marked sensitive (optional) |
| `CRON_SECRET` | Secret bearer token for the daily email-updates checker + cache warming (`/api/saved?updates=check`); absent → checker refuses | secret (optional) | dashboard env, marked sensitive (optional) |
| `RESEND_API_KEY` | Secret: enables confirmation/digest email sending via Resend; absent → dry-run, no email sent | secret (optional) | dashboard env, marked sensitive (optional) |
| `UPDATES_FROM` | Optional sender identity override for update emails | dashboard env (optional) | dashboard env (optional) |
| `UPDATES_BASE_URL` | Optional link-base override for confirm/unsubscribe URLs in update emails | dashboard env (optional) | dashboard env (optional) |
| `ENCORE_SC_DAILY_CAP` | Optional SoundCloud daily stream self-cap for the usage circuit breaker (`lib/usage-meter.js`); default 1400 (under the API's 1500/day). At the cap, resolutions go iTunes-preview-first, Bandcamp fulls still allowed | dashboard env (optional) | dashboard env (optional) |
| `USAGE_REPORT_TO` | Daily aggregate usage-report recipient (owner inbox; never commit a value). Report rides the 9 AM checker cron; sending also needs `RESEND_API_KEY` + `UPDATES_FROM`, absent any → dry-run Redis log | dashboard env (optional) | dashboard env (optional) |
| `TICKETMASTER_API_KEY` | Secret: Ticketmaster Discovery API key; absent → lane stays off/keyless-safe | secret (optional) | dashboard env, marked sensitive (optional) |

Conditional sink names — **module landed dark, not yet wired, do not
provision yet.** `lib/sink-https.js` now reads the names below, but no
host adapter calls it (the `waitUntil` wiring is the remaining step),
so it sends nothing and provisioning them now would create dead
dashboard state. The names are listed commented-out in both example
files and as a comment in `wrangler.toml` for parity only. When that
wiring lands, provision exactly these names (names only here, never
values), production scope only — never in preview/local, never
behind a `VITE_` prefix — pre-arming `ENCORE_SINK=off` first, before
the token/dataset and before the wiring deploy:

| Name | Purpose | Cloudflare | Vercel |
|---|---|---|---|
| `ENCORE_SINK` | Sink kill switch (`lib/sink-https.js`, per sink spec) | `wrangler.toml` `[vars]` / dashboard | dashboard env, production only |
| `ENCORE_SINK_ENV` | Production marker for the sink on Cloudflare (Vercel uses its platform-provided `VERCEL_ENV`; do not create that one by hand) | production deployment only | not set |
| `ENCORE_HOST` | Host stamp on sink events; unset means the current (Vercel) host per sink spec | set at Cloudflare migration | not set |
| `AXIOM_INGEST_TOKEN` | Write-only, dataset-scoped sink ingest token (secret) | Workers secret, production only | dashboard env, marked sensitive, production only |
| `AXIOM_DATASET` | Sink dataset name (non-secret identifier, still entered only in the dashboard) | production only | dashboard env, production only |

Notes:

- `SOUNDCLOUD_CLIENT_ID` is read by no code in `api/`, `functions/`,
  `lib/`, or `src/` and has been removed from `.dev.vars.example` —
  do not provision it on either dashboard until something reads it
  (the build gate now rejects dead example-file names).
- `ENCORE_CACHE` is a Cloudflare KV **binding**, not an environment
  variable; it stays commented out in `wrangler.toml` and is stripped
  by the Vercel adapter. Do not create a dashboard env var for it.
- `VITE_API_BASE` is the only frontend (build-time, browser-visible)
  env var (`src/encore-api-shim.js`); it defaults to `/api` and must
  stay unset on both hosts unless a split-origin deployment is
  deliberately recorded. Never put a secret behind any `VITE_` name.
- Unset rate-limit names fall back to code defaults (limiting on,
  kill switch off), so a missing dashboard entry degrades operability
  — no documented way to flip the kill switch mid-incident — rather
  than breaking the site. Set them anyway; parity is the point.

### 1. Create the GitHub repo (repo owner only)

`<owner>` below is a placeholder for the GitHub account that owns the
repo; substitute the actual account name wherever it appears. The repo
is created by that account's owner — automation connected to the
account can push code but cannot create repositories.

1. Go to <https://github.com/new>, signed in as `<owner>`.
2. Repository name: `encore` (fallbacks if taken: `encore-concerts`,
   `encore-app` — update the clone/deploy URLs below to match).
3. Visibility: **Private** for v1 is recommended. Both hosts deploy private
   personal repos on the plans above, and private → public later is one
   setting; the reverse does not un-publish history.
4. Do **not** tick "Add a README file", "Add .gitignore", or "Choose a
   license" — this tree ships all of those decisions itself, and a starter
   file causes a conflict on the first push.
5. Click **Create repository**, then push this tree to `main`.

### 2. Deploy on Vercel Hobby (primary)

Use **Import**, not a Deploy button — Import connects this existing repo;
a Deploy button would clone a duplicate into the account.

1. Sign up / sign in at <https://vercel.com> with GitHub (`<owner>`),
   choosing the **Hobby** (personal) plan. Hobby needs no credit card; if
   one is requested, stop and check the plan selection.
2. **Add New… → Project**, then **Import** `<owner>/encore`. If the repo
   isn't listed, adjust the Vercel GitHub App permissions to include it
   (scope it to this repo only).
3. Confirm the project settings:
   - Framework preset: **Vite**
   - Root directory: `./`
   - Build command: `npm run build`
   - Output directory: `dist`
   - Environment variables (Production **and** Preview; names only
     here — see "Environment variables" above): the four Stage A
     provider flags, all `false` — `ENCORE_ENABLE_ITUNES_PREVIEWS`,
     `ENCORE_ENABLE_DEEZER_PREVIEWS`, `ENCORE_ENABLE_SOUNDCLOUD_SCRAPE`,
     `ENCORE_ENABLE_BANDCAMP_SCRAPE` — plus `ENCORE_RATE_LIMIT_MODE`
     and `ENCORE_API_DEGRADED` matching the settings declared in
     `wrangler.toml`, `ENCORE_RATE_LIMIT_SECRET` (owner-generated,
     marked sensitive), and optionally `YOUTUBE_API_KEY` (marked
     sensitive; skip it and vlogs degrade to empty + search link).
     Do not add `SOUNDCLOUD_CLIENT_ID` (read by no code) or
     `ENCORE_CACHE` (a Cloudflare binding, not an env var).
   - Node.js version: **24.x**. The repo pins Node 24 in
     `package.json` `engines` and `.nvmrc`, but `vercel.json` carries
     no Node pin, so the dashboard setting wins and can silently
     drift. Confirm it under **Settings → Build and Deployment →
     Node.js Version** (set 24.x, then redeploy if you changed it);
     `/api/health` does not report the Node version, so this check is
     manual.
4. Click **Deploy**. Every later push to `main` redeploys automatically;
   other branches / pull requests get preview URLs.
5. Smoke-test the production URL on a phone: search a city, confirm events
   load, confirm `/api/health` reports all provider flags false with
   fingerprint `i0d0s0b0` (sampler audio is intentionally off in
   Stage A), save a show, reload, confirm the save persisted.
   Note any source shown as failed/degraded — upstream sites sometimes
   treat datacenter IPs differently, and that is diagnostic information.

> Pre-launch gate (updated): the Vercel `/api` adapter is in the tree
> (`api/*.js` thin wrappers over the shared `functions/api/*` handlers via
> `lib/vercel-adapter.js`, plus `vercel.json`), so step 4 does not produce
> a static-only deploy, and the per-source event adapters
> (`/api/source/*` — Songkick, Ticketmaster, Eventbrite, StubHub, JamBase,
> Dice, in `lib/zz-source-adapters.js`) are wired on both hosts: they
> return 200 envelopes with `status: ok|empty|down|timeout` (partial
> failure adds `degraded:true`; `down`/`timeout` carry a 60s CDN
> negative cache and the shim marks the lane failed from body status),
> never a stub
> `501`. What still gates a *finished* site is the step-5 smoke test on
> the real deploy (including `/api/health` reporting
> `"runtime":"vercel-functions"`, an unknown `/api/...` path returning
> JSON 404 not the SPA shell, and a city search returning real events) —
> upstream sites can still treat datacenter IPs differently, so a source
> shown failed/degraded there is diagnostic information, not a wiring
> gap. Expected degraded states during that smoke test, not failures:
> `/api/saved` returns `501` (Saved Shows are `localStorage`-only),
> `/api/prices` returns 200 with price `null`/`unconfigured` (Vivid Seats
> enrichment not wired). `/api/lineup` is built on both hosts; a
> down/timeout source there returns 502 and the detail page shows
> "couldn't check the full lineup" (distinct from genuinely
> headliner-only), which is diagnostic information, not a wiring gap.

### 3. Step up to Cloudflare Pages + Workers Paid

Only when a trigger above fires — and only as the owner's explicit
decision, since it is the one paid step ($5/mo).

1. In the Cloudflare dashboard: **Workers & Pages → Create → Pages →
   Connect to Git**, authorize GitHub as `<owner>`, scoped to this repo.
2. Select `<owner>/encore` and set:
   - Production branch: `main`
   - Framework preset: **Vite** (or **None**)
   - Build command: `npm run build`
   - Build output directory: `dist`
   - Root directory: blank / `/`
   - Environment variables: none typed into the dashboard — the four
     Stage A provider flags, `ENCORE_RATE_LIMIT_MODE`, and
     `ENCORE_API_DEGRADED` come from `wrangler.toml` `[vars]`. The
     two secret names are set separately, only if provisioned:
     `ENCORE_RATE_LIMIT_SECRET` and optionally `YOUTUBE_API_KEY`,
     each via `wrangler pages secret put <NAME>` (see "Environment
     variables" above; names only, values never in the repo)
3. Upgrade the account to **Workers Paid** before expecting cold event
   searches to work (see the Free-tier warning in the table), then
   redeploy and re-run the smoke test.
4. `wrangler.toml` in this repo carries the Pages configuration
   (`pages_build_output_dir = "dist"`). Runtime secrets, if any ever
   exist, are set with `wrangler pages secret put` — never committed.

Cloudflare implementation notes: SPA fallback is `public/_redirects`
(`/* /index.html 200`, copied to `dist/` by Vite); cache/security
headers are in `public/_headers`; `public/_routes.json` limits Pages
Functions to `/api/*` so static assets stay unmetered, and there is
deliberately no `_middleware` (per-request CPU/quota cost). Routes are
per-source/per-artist only — no aggregate `/api/events` — so the client
fans out and merges. All four Stage A provider flags in
`wrangler.toml` stay `"false"` pending recorded decisions, and the optional
KV cache binding stays commented out until real namespace IDs exist
(placeholder IDs break deploy).

### Owner dashboard checklist (env + Node parity)

Repo files cannot set Vercel dashboard state, so the owner verifies
these by hand after first deploy and after any host change. Names
only — values live in the dashboards / secret stores, never here.

- [ ] Vercel → Project → Settings → Environment Variables: the four
      Stage A flags (`ENCORE_ENABLE_ITUNES_PREVIEWS`,
      `ENCORE_ENABLE_DEEZER_PREVIEWS`,
      `ENCORE_ENABLE_SOUNDCLOUD_SCRAPE`,
      `ENCORE_ENABLE_BANDCAMP_SCRAPE`) exist in Production **and**
      Preview, matching `wrangler.toml`.
- [ ] Same screen: `ENCORE_RATE_LIMIT_MODE` and `ENCORE_API_DEGRADED`
      exist in Production and Preview, matching `wrangler.toml`
      (kill switch left in its normal, non-incident state).
- [ ] Same screen: `ENCORE_RATE_LIMIT_SECRET` exists, marked
      sensitive. If Cloudflare is also provisioned, the same name is
      set there via `wrangler pages secret put` (values need not
      match; buckets don't cross hosts).
- [ ] Decide `YOUTUBE_API_KEY`: provision it (sensitive) on each host
      in use, or accept degraded vlogs on both. Don't leave it set on
      one host only without noting why.
- [ ] Confirm no `SOUNDCLOUD_CLIENT_ID` or `ENCORE_CACHE` env var was
      created on either dashboard (dead name / binding, see above).
- [ ] Vercel → Settings → Build and Deployment → Node.js Version is
      24.x (repo pin: `engines` + `.nvmrc`; `vercel.json` has no Node
      pin, so the dashboard is the only enforcement). Redeploy after
      any change, then re-run the step-5 smoke test including
      `/api/health`.

### Analytics OFF — launch gate (cannot be skipped)

Repo grep cannot prove platform analytics are off: Vercel Web
Analytics, Vercel Speed Insights, and Cloudflare Web Analytics are
dashboard toggles that inject scripts at the edge, so absence from
this tree proves nothing about the deployed site. Encore's bar is
zero personal info and no visitor-identifying analytics, so all
three stay **OFF**. This gate is verified in the **served HTML on
both hosts** — the dashboard toggle alone is not evidence, and the
CSP is not evidence either: `script-src 'self'; connect-src 'self'`
would block the Cloudflare beacon (third-party origin), but Vercel
serves its analytics script same-origin, so CSP does not stop it.
The served-HTML check below is the real gate.

For each host (Vercel production origin, Cloudflare production
origin), fetch the served page and grep for exactly these strings:

```bash
BASE="https://<host-origin>"   # no trailing slash; repeat per host
curl -fsS "$BASE/" -o served.html
grep -inE 'cf-beacon|cloudflareinsights|_vercel/insights|speed-insights' served.html
# PASS = no matches (grep exits 1, prints nothing).
```

Record one verdict per toggle per host in the deploy smoke record
(`PASS` / `FAIL` / `NOT OBSERVED` — see the smoke-record format;
never upgrade `NOT OBSERVED` to `PASS`, and redact any beacon token
if a match is ever found — record the matched string name and host,
not the token):

- [ ] Vercel Web Analytics **OFF** in the Vercel dashboard, and the
      served Vercel HTML contains no `_vercel/insights` (nor any of
      the other three grep strings): PASS / FAIL / NOT OBSERVED.
- [ ] Vercel Speed Insights **OFF** in the Vercel dashboard, and the
      served Vercel HTML contains no `speed-insights` (nor any of
      the other three grep strings): PASS / FAIL / NOT OBSERVED.
- [ ] Cloudflare Web Analytics **OFF** (no beacon token provisioned)
      in the Cloudflare dashboard, and the served Cloudflare HTML
      contains no `cf-beacon` and no `cloudflareinsights` (nor any
      of the other grep strings): PASS / FAIL / NOT OBSERVED.
- [ ] Cross-host rows filled too: the Cloudflare grep strings were
      checked in the Vercel HTML and the Vercel grep strings in the
      Cloudflare HTML (the single grep above covers all four strings
      on each host — both host records must show it ran).

**Launch is barred while any row above, on either host, is `FAIL`
or `NOT OBSERVED`.** A host that has not been deployed and fetched
is `NOT OBSERVED`, not exempt. Re-run this gate after any host,
project, domain, or dashboard-settings change, and on every deploy
smoke record — toggles can be flipped without a code change, so a
past PASS does not carry forward.

Related owner decisions, same checklist discipline:

- [ ] Cloudflare Workers observability (`wrangler.toml`
      `[observability]`) and Vercel runtime-log retention: owner
      decision recorded before public launch (decision brief:
      `zz-analytics-deploy-gate.md` in the swarm reports). Platform
      invocation logs can retain `/api/*` URLs, which can carry
      searched city / coordinates / artist — decide explicitly
      against the zero-personal-info bar; do not leave the shipped
      default unexamined. Any config change is the owner's recorded
      decision, applied and re-verified after deploy. Geo-route
      specifics (retention, query-string capture, POST bodies) are
      the step-1 row of "Geo purge + closure" below — one recorded
      answer serves both.
- [ ] Sink env names (`ENCORE_SINK`, `ENCORE_SINK_ENV`,
      `ENCORE_HOST`, `AXIOM_INGEST_TOKEN`, `AXIOM_DATASET`) are
      **not** provisioned on either dashboard until the sink-wiring
      change lands (see "Environment variables"); when it lands,
      pre-arm `ENCORE_SINK=off` first, then production scope only,
      token marked sensitive / stored as a secret, never
      `VITE_`-prefixed. Do not create `VERCEL_ENV` by hand.

### Generic-gate edge purge — launch gate (cannot be skipped)

A sampler / artist-info / photo response cached **before** the
generic-artist gate deployed bypasses the gate until TTL or purge:
pre-gate positives carry `s-maxage=86400` (+ stale-while-revalidate;
photos `2592000` + 1d SWR if any entry predates the 86400 cap).
Source spec: `zz-generic-purge-spec.md` in the swarm reports. This
gate, the Analytics OFF gate above, and the Geo purge + closure
gate below are independent launch gates — no PASS substitutes for
another, and traffic opens only when all three pass (analytics:
R21 on both hosts; purge: R22 below **per declared production
host**, on that host's production hostname class; geo: R23 in the
smoke record). Declare in the smoke record, before scoring, every
host that will serve production traffic (origin + hostname class
each); if both hosts serve production, R22 and the R23 hosting
rows must pass on each — one host's pass leaves the other's edge
unpurged — and no declaration recorded means R22/R23 are
`NOT OBSERVED`. Record everything in the deploy smoke record
(R22/R23 formats there); a preview-URL run certifies nothing about
production. For every checkbox in this gate and the geo gate,
record executor role, date-time + timezone, and verdict
(`PASS` / `FAIL` / `NOT OBSERVED`) in the smoke record — an
unticked or undated box is `NOT OBSERVED`, never PASS by silence;
roles, not names, and never secret values.

**Order is fixed: gate → purge → traffic held until probes pass.**
Never purge-then-gate (refill re-poisons from the pre-gate origin),
never open traffic between gate and purge (first visitors re-warm /
keep reading pre-gate entries).

- [ ] Traffic held before the gate deploy, by at least one of: domain
      not yet pointed, deployment protection on, provider flags still
      off, maintenance page. If the site is already live with iTunes
      on, the order cannot be honored literally: flip iTunes off (or
      accept and record the exposure window), then run deploy →
      origin check → purge → probes back-to-back in one sitting.
- [ ] Gate deployed with **no provider flag enabled in the same
      deploy** (flag flips are separate recorded decisions). Optional
      belt-and-braces: `PHOTO_EPOCH` (`pv`) bump in the gate deploy —
      fresh photo keys for updated bundles only; old bundles keep
      sending the old `pv`, sampler/info have no epoch lever, and an
      epoch bump **never substitutes for the host purge**.

Forbidden purge shapes — none of these counts as the purge, however
clean the probes look afterwards:

- [ ] **No purge-by-URL / URL list.** Cache keys are raw URLs and
      fragment on artist spelling/case/encoding, parameter order,
      `city`, `country`, `limit`, `fp` bucket, and `pv`; "all generic
      URLs ever cached" cannot be enumerated, so a URL list is a spot
      fix, never the guarantee.
- [ ] **No purge-by-tag.** Pre-gate entries are untagged (the routes
      emit no `Vercel-Cache-Tag` / `Cache-Tag`); tags added in the
      gate deploy cannot reach them retroactively.
- [ ] **No invalidate / serve-stale verb** (Vercel `cache invalidate`,
      Cloudflare `invalidate_cache`): it may keep serving the pre-gate
      positive. Hard-delete / purge verb only.
- [ ] **No redeploy-as-purge** on Vercel or a Cloudflare custom
      domain: a new deployment does not evict CDN entries keyed by
      URL. (Plain `*.pages.dev` is the one honest exception — below.)

The only sufficient purge, by host:

- [ ] **Vercel — project-wide CDN purge.** Confirm the linked project
      is the Encore production project first (`vercel project ls` /
      `.vercel/project.json`), then
      `vercel cache purge --type cdn --yes` (bare
      `vercel cache purge --yes` only if runtime/data cache use is
      ever introduced). Dashboard equivalent: Project → CDN → Caches
      → purge **All content** (not Cache Tag, not Source Image —
      neither can match untagged API JSON). If the CLI lacks the
      subcommand, upgrade the CLI; do not improvise a substitute.
      Blast radius is the whole project's CDN cache (static assets
      refill on demand) — schedule in a quiet window if live.
- [ ] **Cloudflare plain `*.pages.dev` — deploy-is-purge, stated
      honestly.** Nothing in front of Functions honors `s-maxage`
      there, so there is no zone cache to purge and the new
      deployment is the purge. Still run the probes; expect no
      `cf-cache-status: HIT` on API routes. **Do not claim a purge
      happened** — record "no edge cache on this hostname class".
      A drill passed on plain `*.pages.dev` proves **no purge at
      all** (there was no edge cache to purge), so it can never
      lift the photo cap below, even if `*.pages.dev` is the
      declared production hostname class at drill time.
- [ ] **Cloudflare custom domain proxied through Cloudflare** (the
      only Cloudflare case with a real edge cache, and only if a
      Cache Rule caches `/api/*`): establish dedicated vs shared zone
      before deploy day. Dedicated zone/hostname: **Purge
      Everything** (dashboard: zone → Caching → Configuration →
      Purge Cache → Purge Everything), or the API with a scoped
      token (permission `Zone → Cache Purge → Purge`, this zone
      only, never a global key, never committed):
      `POST https://api.cloudflare.com/client/v4/zones/$ZONE_ID/purge_cache`
      with `Authorization: Bearer $CF_PURGE_TOKEN` and body
      `{"purge_everything": true}` — require `"success": true`,
      record the result id, never the token. Shared zone:
      hostname purge `{"hosts": ["$HOST"]}` or prefix purge over
      `$HOST/api/photos`, `$HOST/api/sampler`,
      `$HOST/api/artist-info` — both plan-gated (Enterprise for
      host/tag/prefix on current plans); if the plan rejects them,
      the fallback is a dedicated hostname or a scheduled zone-wide
      purge, **never** purge-by-URL. Upstream subrequest cache
      (`cf.cacheTtl` on raw provider JSON) is not cleared by zone
      purge and need not be: the gate runs before any fetch for
      generics.

Origin verification **before** purging (purging against a stale
origin just re-poisons). `$ORIGIN` = production origin, `$FP` =
`flagsFingerprint` from health, `$BUILD` = expected gate build,
`$PV` = current photo epoch:

- [ ] `GET $ORIGIN/api/health` is `no-store` and shows the expected
      provider flags, `$FP` (Stage A all-off: `i0d0s0b0`), and
      `X-Encore-Build: $BUILD`.
- [ ] Wrong-`fp` probe — a fresh cache key the origin must answer
      `no-store`: `GET $ORIGIN/api/sampler?artist=CeCe&fp=probe0`
      returns `tracks: []`, `Cache-Control: no-store`, and
      `X-Encore-Build: $BUILD`. With iTunes **on** it must also carry
      `warnings: ["artist_generic_uncorroborated"]`; in Stage A
      (iTunes off) `warnings: []` + `sourcesChecked: []` is the
      flag-off shape and proves only that the new origin is aliased,
      not the gate. If build/flags/body are wrong, stop — the wrong
      deployment is aliased; fix that first, do not purge yet.

Then purge (above), then probe the **real production hostname**
with the real `$FP` and current `$PV`, each URL **twice** — first
request is the refill (`x-vercel-cache: MISS`/`REVALIDATED`, or no
`cf-cache-status: HIT`; on `*.pages.dev` no HIT is ever expected),
second is the cached gated answer (`HIT`, photo `fetchedAt` frozen
between the two). Capture status, `cache-control`,
`x-vercel-cache`/`cf-cache-status`, `age`, `x-encore-build`, and
body for every probe:

```bash
for A in CeCe DONK "Chris%20Lake"; do
  curl -sS -D - "$ORIGIN/api/sampler?artist=$A&fp=$FP"
  curl -sS -D - "$ORIGIN/api/artist-info?artist=$A&fp=$FP"
  curl -sS -D - "$ORIGIN/api/photos?artist=$A&fp=$FP&pv=$PV"
done
```

Pass table (both requests, every cell):

| Probe | Sampler | Artist-info | Photo | Cache-Control |
|---|---|---|---|---|
| CeCe | `tracks: []`, `coverage: "none"`, `sourcesUsed: []`, `sourcesChecked: []`, `warnings` contains `artist_generic_uncorroborated` (iTunes on) | `info: null` | `image: null`, `source: null`, `status: "empty"` | `s-maxage=3600` on all three |
| DONK | identical to CeCe | `info: null` | `image: null`, `status: "empty"` | `s-maxage=3600` |
| Chris Lake, iTunes **on** | `tracks` non-empty, `sourcesUsed: ["iTunes"]`, no generic warning | `info` non-null (genre/artwork present) | `image` non-null, `status: "ok"` | `s-maxage=86400` sampler/info; photo `s-maxage=82800` + SWR 3600 (86400 total cap) |

- [ ] **Old-bucket probes — what old bundles still request.**
      Current-`$FP`/`$PV` probes alone do not prove the buckets
      old bundles / stale sessions request were purged, so probe
      them too, each URL twice, same per-request capture:
      (a) **Old `pv`** — if `pv` was bumped in the gate deploy
      (or any earlier `pv` was ever served): CeCe and DONK
      `GET $ORIGIN/api/photos?artist=<name>&fp=$FP&pv=<old pv>`.
      The route ignores `pv`, so a purged bucket refills with
      the gated empty (`image: null`, `status: "empty"`,
      `s-maxage=3600`, MISS/refill → HIT where the class has an
      edge cache, `fetchedAt` frozen). A generic image, or a
      first-request HIT carrying one, is a generic positive
      (failure path below). (b) **Old `fp`** — if provider
      flags ever flipped (any previously served fingerprint
      differs from `$FP`): CeCe sampler, artist-info, and
      photos with `fp=<old fp>` (photos also `pv=$PV`). The
      origin answers a mismatched `fp` `no-store` with the
      gated empty on all three legs, so both requests must be
      `no-store` empties and never a HIT; a HIT or any generic
      positive means the pre-flip bucket survived the purge —
      same failure path. If `pv` / `fp` never changed, record
      that explicitly (`pv` before = after, `fp` before =
      after, no earlier bucket served) instead of leaving the
      rows blank — a blank old-bucket row is `NOT OBSERVED`.
- [ ] **Stage A caveat recorded, not "fixed":** with iTunes off,
      Chris Lake sampler/info empty is the expected flag-off shape
      and proves nothing about the gate (photo may still hit via
      Wikipedia) — mark the audio leg **inconclusive**, do not fail
      the purge for it, and **never enable iTunes (or any provider)
      just to probe**. Likewise CeCe/DONK sampler empties under
      flag-off carry no generic warning; the photo leg
      (`image: null` despite Wikipedia) is the live generic proof in
      Stage A. Audio gate proof comes from the local zero-fetch
      verification, plus the provider-enable re-run: a Stage A
      R22 PASS is **conditional on the recorded all-off flag
      state**, and legitimately enabling any provider (each
      enable that changes `$FP`) **re-opens R22**. Before
      provider-enabled traffic is relied on, re-run this probe
      table per declared production host with the provider on
      (Chris Lake positives now expected on the enabled
      provider's legs, CeCe/DONK still empty, old-`fp` rows
      above now mandatory for the pre-enable fingerprint) and
      record a re-run verdict (`PASS` / `FAIL` /
      `NOT OBSERVED`) with executor role + date-time in the
      smoke record. Re-run `FAIL` or `NOT OBSERVED` bars
      provider-enabled traffic (and launch, if still
      pre-launch): the provider goes/stays back off until a
      re-run PASSes; a generic positive in the re-run takes
      the same re-purge-once / second-failure-stops path.
- [ ] Optional extra generic spellings if time permits: `CECE`,
      `Equip`, `Lazy%20Summer` — same expectations as CeCe.
- [ ] **Any generic positive** (tracks, info, or image for
      CeCe/DONK) = purge failure or wrong origin: traffic stays
      held, re-check `x-encore-build`/`$FP`/`$PV`, re-purge **once**,
      re-probe. A **second failure stops the launch** — investigate
      before any traffic; do not loop purges. A MISS→HIT sequence
      that never materializes (where the hostname class has an edge
      cache) is likewise not a PASS: record it, keep traffic held
      until explained.
- [ ] If the tree never served public traffic with iTunes on
      (pre-launch, Stage A all-off), there is likely nothing
      poisoned — run the purge anyway as the **drill** and record it
      as a drill, not a decontamination. **Only a passed drill
      that proved an actual purge — hard-delete executed and
      MISS/refill → HIT probes observed — on every declared
      production host, on an edge-cached production hostname
      class, lifts the photo cap from 86400
      total incl. SWR (`s-maxage=82800` + SWR 3600) to 2592000 total
      incl. SWR (`s-maxage=2556000` if SWR stays 3600 — never
      `s-maxage=2592000` + SWR), non-generic positives only;
      generic positives stay under the 604800-total ceiling and
      their constant is not lifted** (see the purge runbook below);
      a preview, wrong-hostname-class, other-host, or plain
      `*.pages.dev` pass does not (a `*.pages.dev` drill proves
      no purge — see above — so if production is plain
      `*.pages.dev` the cap simply stays at 86400 total), and
      the cap lift is its own recorded change after the drill,
      with authorizer role + date and the hostname class it was
      proved on recorded. **Hostname-class change re-drills:**
      moving production to a different class (e.g. plain
      `*.pages.dev` → custom domain / Cache Rule, or Vercel ↔
      Cloudflare custom domain) voids the cap proof for the new
      class — re-run the R22 drill on the new production
      hostname class and record a fresh verdict before the
      lifted cap serves there; until that re-drill PASSes the
      cap on the new class is 86400 total incl. SWR (revert
      the lifted constant first if it is already in the tree).
- [ ] Traffic opened only after every probe passes on every
      declared production host, the Analytics OFF gate above
      passes on both hosts, and the Geo purge + closure gate below
      passes; traffic-open authorizer (role) + time recorded;
      first-hour logs watched for
      `artist_generic_uncorroborated` decisions and any generic
      positive.

Rollback (reintroduces the pre-gate origin — an identity-safety
regression; prefer **hold traffic / providers off + fix forward**,
roll back only if the gate breaks distinctive artists broadly):

- [ ] Promote/redeploy the previous production deployment (Vercel:
      Deployments → ⋯ → Promote to Production, or `vercel rollback`;
      Cloudflare Pages: Deployments → previous deployment →
      Rollback), then **purge again** by the same project-wide /
      zone-or-host hard-delete rule — gate-era negatives
      (`s-maxage=3600`) and any bumped-`pv` photo entries must not
      mask the rolled-back origin, and the rollback deploy itself
      evicts nothing (except the honest `*.pages.dev` case).
- [ ] iTunes kept **off** while rolled back if it was on: a pre-gate
      origin with iTunes on re-mints generic positives at
      `s-maxage=86400`.
- [ ] Probes re-run with **inverted expectations recorded as "known
      regression, providers off"** — never recorded as a pass.
      Re-deploying the fixed gate later repeats this whole gate from
      the top, including a fresh purge: a rollback/refill cycle
      re-poisons.

Deploy-log fields (all of them, in the smoke record):
production-host declaration (every production host + origin +
hostname class); host + hostname class + origin for this record;
executor role + date-time/timezone + verdict per checklist item;
drill vs decontamination; gate build id + deploy/commit id;
expected `$FP` + observed `$FP`, `$FP` before/after, and all
four Stage A provider flags (Production + Preview dashboard
values); `pv` before/after; old-`pv` / old-`fp` probe rows
(per-request results, or the explicit never-changed record);
traffic-held method and
held/open times (plus exposure window if it was live with iTunes
on); purge method + timestamp + tool output verbatim (tokens
redacted, never recorded); origin-check results; full probe table
with per-request cache status/`age`/`fetchedAt`, including
inconclusive Stage A legs; re-purge count and any generic-positive
failure; verdict; traffic-open time; first-hour watch result;
rollback fields if invoked; photo-cap decision + lift authorizer
(role/date) + hostname class proved on (or not lifted, incl.
plain-`*.pages.dev` drills, which cannot lift it) and any
hostname-class-change re-drill verdict; provider-enable re-run
verdict + executor role/date-time for each provider enable that
changed `$FP` (or "no provider enabled since Stage A PASS");
optional-generic results; re-purge
timestamp and second-failure outcome; sign-off (executor
role/date, traffic-open authorizer role/date). Residuals no purge
reaches, stated in the record: browser caches (`max-age=60`
sampler/info, `3600` photo) and old bundles sending the old `pv`
survive any edge purge, bounded by those TTLs and bundle update.

### Geo purge + closure — launch gate (cannot be skipped)

Geo-privacy closure (source specs: `zz-geo-privacy-closure-1735.md`
steps 1–5 and the purge half of `zz-jbcoords-privacy-1735.md` §5, in
the swarm reports) is its own launch gate, independent of Analytics
OFF (R21) and the generic-gate purge (R22) above — no PASS
substitutes for another. Record every row below in the deploy smoke
record (R23 there; hosting rows per declared production host, the
artifact row once) as `PASS` / `FAIL` / `NOT OBSERVED`, each with
executor role and date-time + timezone (never upgrade
`NOT OBSERVED`); **public hosting launch is barred while any
hosting row is `FAIL` or `NOT OBSERVED`, and geo closure must not be
claimed while the artifact row (step 4) is open.** Probes use
synthetic / public-centroid fixtures only — never a real user
coordinate, typed query, token, or secret value in the record.
Steps land in this order; do not reorder step 3 after a public
launch, and do not enable centroid forwarding as part of step 2.

**Step 1 — reverse POST + CDN purge / 25h wait-out (hosting).**
Reverse geocode is POST-only with `Cache-Control: private,
no-store` exactly; there is no GET alias (a GET alias keeps the user
cell in URLs, logs, and CDN keys).

- [ ] At the deploy that ships reverse POST, either purge the CDN
      for the deployment/zone or wait out **≥25h from the last
      pre-change response** before claiming "never stored"
      end-to-end; record which, with timestamps. The purge is the
      project-wide / zone-or-host hard-delete shape from the
      generic-gate gate above (Vercel project CDN purge; Cloudflare
      Purge Everything / hostname purge on a custom domain; plain
      `*.pages.dev` recorded honestly as "no edge cache on this
      hostname class", never as a purge that happened).
      **Never purge by enumerating real user URLs** — purge-by-URL,
      purge-by-tag, invalidate/serve-stale verbs, and
      redeploy-as-purge (outside `*.pages.dev`) do not count.
- [ ] Dashboard cache rules checked: no Cloudflare rule makes
      `/api/geocode/reverse` cache-eligible (a typed-geocode rule,
      if any, is exact-path `/api/geocode`, never a prefix); no
      Vercel header rule overrides `/api/*` `Cache-Control`. No
      config-file edits substitute for this check (`public/_headers`,
      `vercel.json`, `wrangler.toml` stay untouched for geo; the
      function header is the single source).
- [ ] **Log retention recorded** next to the step-3 acceptance:
      live host, log-retention period, whether query strings are
      captured for `/api/geocode*`, and confirmation that POST
      bodies do **not** appear in logs. If the platform logs POST
      bodies, that is a launch blocker, not a copy edit. Platform
      rate limiting for the reverse route confirmed on the live
      host and recorded (one upstream call per explicit tap; there
      is deliberately no internal cell→place cache).

**Step 2 — radius copy gate (hosting + artifact).** Gate only; this
step adds no forwarding.

- [ ] Three copy states verified (screenshot/DOM check with stubbed
      payloads, recorded in the release notes): applied →
      `{n} shows near {city} · within ~{r} mi of central {city},
      festivals up to {fr} mi`; partial → distance filter applied
      to some sources only, no single mileage claim; not applied →
      `{n} shows in the {city} area` with no mileage anywhere
      (count line, empty state, aria-live). Missing/stale radius
      fields render not-applied, never a default claim; no
      `mi away` / `from you` anywhere; distance badge reads
      `≈{mi} mi`, aria-label `about {mi} miles from central {city}`.

**Step 3 — typed geocode acceptance record (precondition, hosting).**
Record first, then ship the header — acceptance is a precondition,
not a follow-up.

- [ ] **Before** the typed route ships with public caching, the
      owner records the bounded-retention acceptance verbatim in
      the owner's release record (kept outside this repo), signed and dated,
      together with the live host, the step-1 log-retention /
      query-string answer, and the purge / wait-out evidence. An
      unsigned placeholder does not satisfy the gate. Reverse user
      coordinates are explicitly **not** covered by the acceptance,
      and privacy gate G7 wording is amended to match the bounded
      retention.
- [ ] If the owner will not record it, the fallback ships instead:
      typed geocode stays `private, no-store` for every status —
      never silent retention. Record which branch was taken.
- [ ] Acceptance expiry recorded: public launch or the hashed
      server geo cache landing, whichever first; shipping past
      either without re-recording is a gate failure.
- [ ] Header contract, only under a signed acceptance: resolved
      typed result → `public, max-age=0, s-maxage=86400,
      stale-while-revalidate=3600` exactly; no-match / upstream
      failure (`place: null`) → `private, no-store`; validation
      400 → `no-store`. State the retention bound honestly —
      fresh ≤24h, stale ≤1h more, keyed by the full URL including
      the typed text, per-variant copies — never claim physical
      deletion at 25h.

**Step 4 — artifact `geo3:` HMAC + purge (one artifact deploy).**

- [ ] **Secret preflight (blocker, before code):** the artifact
      runtime offers a server secret store for
      `GEO_CACHE_HMAC_KEY` (≥32 random bytes; never in repo, code,
      payload, this README, or the smoke record — name and
      existence only). If it does not: **stop and escalate.**
      Bare SHA-256 is permitted only with the recorded
      "pseudonymised, dictionary-reversible; prevents plaintext
      retention only" fallback wording **and** G7 amended to say
      exactly that — it must not ship under an HMAC claim. Default
      is HMAC or blocked. (Artifact-only secret: do not provision
      it in the hosting dashboards.)
- [ ] One deploy through the artifact builder (no hand-run SQL
      against `app.db`, no hand-build): `geo3:<64-hex HMAC>` keys,
      **no dual-read** of `geo2:`; JamBase coords capped at 3dp
      before storage and before the finder URL, under
      `jbcoords3:` (key-format decision — plaintext label vs HMAC
      with its own domain separation — recorded before the bump;
      a version is never reused for a different format/precision).
      Cold geo cache on deploy is accepted (one re-resolve per
      distinct query).
- [ ] **Purge in the same release**, via the builder / approved
      operator path, after the new code is live. Purge scope is
      exactly these three prefixes — all three statements, because
      `jbcoords:%` does not match `jbcoords2:%` (the `2` precedes
      the colon), and a bare `jbcoords%` wildcard must never run
      once `jbcoords3:` rows can exist. Do not rewrite rows in
      place to 3dp; TTL expiry does not delete rows, so the bump
      without the purge does not close the item:

      ```sql
      DELETE FROM cache WHERE key LIKE 'geo2:%';
      DELETE FROM cache WHERE key LIKE 'jbcoords2:%';
      DELETE FROM cache WHERE key LIKE 'jbcoords:%';
      ```

- [ ] **Verification recorded in the release notes / smoke
      record — every count exactly 0**, plus a `jbcoords3:`
      payload spot-check (lat/lng ≤3dp) and finder-URL coords
      ≤3dp:

      ```sql
      SELECT count(*) FROM cache WHERE key LIKE 'geo2:%';       -- = 0
      SELECT count(*) FROM cache WHERE key LIKE 'jbcoords2:%';  -- = 0
      SELECT count(*) FROM cache WHERE key LIKE 'jbcoords:%';   -- = 0
      ```

      Any non-zero count = step 4 open: closure not claimed,
      re-purge and re-verify in the same release window.
- [ ] **Rotation procedure documented beside the secret** (not in
      code): rotate = bump to `geo4:` with the `encore:geo:v4`
      domain separator, deploy, purge `geo3:%`, verify
      `geo3:%` count = 0. A rotated/wrong key is a cache miss,
      never a plaintext fallback.

**Step 5 — >2dp rejection probes (hosting + artifact).** Precise
coordinates are refused, never truncated or rounded into
acceptance. Run against the real production hostname, each probe
twice, capturing status, `cache-control`, cache status
(`x-vercel-cache` / `cf-cache-status`), `age`, and body; no
`Set-Cookie` or second-directive cache headers on any probe:

| Probe (synthetic fixtures) | Expected |
|---|---|
| `POST /api/geocode/reverse` body `{"lat":33.41,"lng":-111.82}` | 200 (or degraded `{place:null,message}`), `Cache-Control: private, no-store` exactly, never HIT; returned place centroid exactly 2dp, never the submitted cell echoed back |
| `POST /api/geocode/reverse` body `{"lat":33.448376,"lng":-112.074036}` (>2dp) | 400 `validation`, `no-store` — rejected, not rounded |
| `GET /api/geocode/reverse` (no coords in URL) | 405, `Allow: POST`, `Cache-Control: no-store` |
| `POST /api/geocode/reverse?lat=33.41&lng=-111.82` with valid body | 400 — query-string coords refused even with a valid body |
| Typed resolved, `GET /api/geocode?query=Phoenix%2C%20AZ` | Under signed acceptance: exact public string above, second response HIT with `Age > 0` on Vercel (Cloudflare DYNAMIC is a privacy pass + load flag — record which). Under the `no-store` fallback: `private, no-store`, never HIT |
| Typed no-match (synthetic unresolvable query) | `private, no-store`, never HIT/STALE |
| Source >2dp: `GET /api/source/<name>?city=Phoenix&state=AZ&start=<d>&end=<d>&lat=33.448376&lng=-112.074036` | 400 `validation` before any upstream fetch |
| Source trailing-zero / exponent: `lat=33.450&lng=-112.07`, then `lat=3.345e1&lng=-112.07` (same other params) | 400 both — canonical 2dp strings only |
| Source valid pair: `lat=33.45&lng=-112.07` (same other params) | Normal 200 envelope path; envelope `query` echo contains no `lat`/`lng` keys |
| Artifact `reverseGeocode` with `33.448376` (builder test/probe) | Validation error before the handler/upstream runs; `33.45` accepted |

**Copy audit (all steps).**

- [ ] "Never stored" appears only for the user-coordinate path and
      only after the step-1 purge / wait-out; public centroids
      being cached is not contradicted by the copy. No mileage
      claim renders without measured `radiusApplied`; "of central
      {city}" on every applied claim.

**Rollback (re-opens the gate — record as known regression, never
as a pass).**

- [ ] Hosting rollback to a GET reverse route or a cacheable typed
      route re-opens steps 1/3: "never stored" copy is false
      again, and re-deploy repeats the CDN purge / ≥25h wait-out,
      log-retention check, and step-5 probes in full.
- [ ] Artifact rollback re-creates `geo2:` plaintext rows and
      `jbcoords2:` full-precision rows; re-deploy must re-purge
      `geo2:%` / `jbcoords2:%` / `jbcoords:%` and re-verify all
      three counts = 0 before closure is claimed again.

Deploy-log fields (all of them, in the smoke record): host +
hostname class + origin; build/deploy ids (hosting and artifact);
step-1 purge method + timestamp + tool output (tokens redacted) or
wait-out start/end; log-retention / query-string / POST-body
answers; rate-limit confirmation; step-2 three-state copy check;
step-3 branch taken (signed acceptance date + expiry, or `no-store`
fallback); step-4 secret-store preflight verdict (name/existence
only, never the value), key-format decision, purge timestamp, and
the three verification counts; full step-5 probe table with
per-request cache status/`age`; copy-audit verdict; rollback fields
if invoked; per-row executor role + date-time/timezone + verdict;
sign-off (executor role/date, geo-closure approver role/date).

**Explicitly still open after this closure** (not silently
absorbed, and not to be enabled under cover of these steps):
centroid forwarding bundle (incl. `coordSource:"centroid"`,
canonical `toFixed(2)`, and the `eventsKey` centroid addition —
its own later bundle, gated on step 5); hashed server geo cache
for hosting (retires the step-3 acceptance when it lands; until
then the acceptance expiry rule above applies); precise "near me"
radius (not approved — no precise-coordinate radius claim or
forwarding ships under this runbook).

## Cache TTL ladder + photo purge runbook

Negative-cache ladder (`zz-negative-cache-fix-1645.md`): failure
`s-maxage=60` < genuine empty `3600` <= positive; no
`stale-while-revalidate` on negatives. Source `down`/`timeout` is a
200 envelope at 60s (shim marks the lane failed from body `status` —
uptime checks must assert on body status, or use `/api/health`).
Photos: provider failure 60s, genuine miss / degraded hit 3600s, clean
hit capped at a total window of 86400s (`s-maxage=82800` +
`stale-while-revalidate=3600`; the cap is s-maxage+SWR, not s-maxage
alone) until the purge drill below passes — purge actually
proved, MISS/refill → HIT — on every declared production host
on an edge-cached production hostname class (a plain
`*.pages.dev` drill proves no purge and never lifts the cap;
a hostname-class change voids the proof for the new class
until re-drilled there, cap back at 86400 total meanwhile) —
only then restore 2592000 (30d total incl. SWR —
`s-maxage=2556000` if SWR stays 3600, never `s-maxage=2592000` +
SWR — non-generic only; generic positives stay under the rule-6
604800-total ceiling via
`CACHE_PHOTO_GENERIC_HIT`), and only then consider a Cloudflare
Cache Rule. Reverse geocode stays
`private, no-store` for every status, and typed geocode does too
unless/until the signed step-3 acceptance in "Geo purge + closure"
above ships its exact public header for resolved results only
(no-match/failure stay `private, no-store`; geo-privacy supersedes
the public ladder there, failure TTL effectively 0). Note: on plain
`*.pages.dev` nothing in front of Functions reads `s-maxage`, so the
ladder is inert there; Vercel's CDN honors it.

Photo purge, in order (the generic-gate launch gate above is the
full procedure; this is the photo-specific summary and must not be
read as a weaker alternative):

1. **Host purge — project-wide / zone-or-host hard-delete only,
   UNVERIFIED until drilled.** Not yet drilled on either host; do
   not assume it works. Vercel: `vercel cache purge --type cdn --yes`
   (or dashboard purge **All content**) after confirming the linked
   production project. Cloudflare custom domain: Purge Everything
   on a dedicated zone, or hostname/prefix purge on a shared zone
   (plan-gated; scoped purge-only token, never a broad key, never
   in the repo). Plain `*.pages.dev`: no edge cache exists, the
   deploy is the purge — record it that way, never as a purge that
   happened. **Purge-by-URL and purge-by-tag are forbidden** as the
   purge of record (keys fragment on spelling/order/`city`/`fp`/`pv`
   and pre-gate entries are untagged), as are invalidate/serve-stale
   verbs and redeploy-as-purge outside `*.pages.dev`. Record the
   verified steps here after the drill.
2. **Epoch bump (belt-and-braces, needs a deploy).** Bump
   `PHOTO_EPOCH` in `src/encore-api-shim.js` and deploy. The shim sends
   `pv=<epoch>` on `/api/photos`; the route ignores the value, so the
   bump mints fresh CDN and browser keys for updated bundles on any
   host. Old bundles keep requesting the old epoch until clients
   update, and sampler/info have no epoch lever — an epoch bump never
   substitutes for the host purge in step 1.
3. **Wrong-person emergency.** Host purge (step 1) + epoch bump clear
   the route entries, but a refill can re-derive the wrong image from
   upstream summaries still `cf`-cached (<=1d). Add a dated entry to
   `PHOTO_OVERRIDES` in `lib/photos.js` (normalized name -> `null` or a
   corrected URL) and remove it once the upstream entry expires and a
   refill verifies clean. The map is empty in steady state.

Purge drill (gates lifting the 86400 cap): run the full generic-gate
checklist above — traffic held, gate deployed, origin verified
(no-store health + wrong-`fp` probe), project-wide / zone-or-host
hard-delete purge, then CeCe/DONK/Chris Lake × sampler/info/photos
twice each on the production hostname (MISS/refill → HIT, photo
`fetchedAt` frozen on the repeat; Stage A audio leg inconclusive,
never enable a provider to probe), plus the old-`pv` / old-`fp`
rows in the checklist above. **Only a passed drill that proved
an actual purge on every declared production host, on an
edge-cached production hostname class, lifts the photo cap
from 86400 total
incl. SWR (`s-maxage=82800` + SWR 3600) to 2592000 total incl. SWR
(`s-maxage=2556000` if SWR stays 3600 — never `s-maxage=2592000` +
SWR), non-generic positives only; generic positives stay under
the 604800-total ceiling and their constant is not lifted** — not
a preview URL, not a different hostname class than production
will serve, not another host's pass, and not a plain
`*.pages.dev` drill (no edge cache, no purge proved — cap
stays 86400 total while production is plain `*.pages.dev`),
and the lift is its own recorded change after the drill, with
authorizer role + date + proved hostname class recorded. A
later hostname-class change (custom domain / Cache Rule added,
host switch) requires a fresh R22 re-drill PASS on the new
class before the lifted cap serves there; until then the cap
is 86400 total incl. SWR on that class. Record host, hostname class, method, timestamps,
and the probe table in the deploy smoke record (R22).

## Run locally

Prerequisites: Node.js 24 (see `.nvmrc`) and npm. Node 20 is not enough:
the locked Wrangler requires Node >=22.19, and Vercel disabled Node 20
on 2026-10-01.

```bash
npm install
npm run dev          # Vite dev server (client) on :5173
npm run build        # production build -> dist/
npm run preview      # preview the production build
npm run typecheck    # tsc --noEmit
npm run pages:dev    # serve dist/ + functions/ via Wrangler (Cloudflare emulation)
npm run pages:deploy # build + wrangler pages deploy dist (needs `wrangler login`)
```

Note: `npm run dev` serves the client only; `/api` calls need a host
emulator (`pages:dev` for the Cloudflare shape) to answer.

## How it works

- React + Vite client; same-origin `/api/*` serverless functions. No CORS
  surface — the API serves this site only.
- Listings are merged at request time from public concert sources
  (Songkick, Ticketmaster, Eventbrite, StubHub, JamBase, Dice) with
  coordinates + radius matching, so suburban venues filed under a
  neighboring city still show up for the metro. Results are cached and
  degrade per-source: a failed source is disclosed in the UI, never
  silently invented around. Vivid Seats is not a listing source here;
  its price enrichment (`/api/prices`) is not wired yet, so a price no
  source provides stays unlisted rather than estimated.
- Audio samplers are built but off by default: all four music providers
  stay disabled pending recorded D-decisions (see "Stage A provider flags"
  above), so no sampler audio plays in the default config. When a provider
  is deliberately enabled, samplers stream its previews directly in the
  app's own player; Encore hosts no audio. Festival views add vlogger
  videos.
- Saved Shows are stored in `localStorage` on your device only. There are
  no accounts and no server-side saved list.
- Geolocation, if granted, is used in the browser to pick a city; it is
  not stored server-side.

## Attribution & notes

- Geocoding © OpenStreetMap contributors (Nominatim).
- Event listings, artist artwork, and preview audio belong to their
  respective owners/providers and are fetched at runtime with link-back
  and attribution in the UI. Ticket links go to the listing source;
  Encore sells nothing.

## License

No license has been chosen yet. Until a `LICENSE` file is added by the
repo owner, this code is **all rights reserved** — no permission to use,
copy, modify, or distribute it is granted, whether the repository is
private or public. A license, if added, would cover Encore's code only;
third-party listings, artwork, and audio remain their owners' property.
