# Encore QA — minimal runner

Smallest runnable slice of the harness spec (`encore/swarm100/zz-qa-harness-state-1715.md` §4).
Lives outside build-ID hash inputs (`qa/` is not hashed; verified by
`node scripts/build-id.mjs --check` staying clean after adding it).
`package.json` has `test` (full suite, currently not green; see
README Known limits) and `test:core` (email, admin, calendar,
artist schedule/identity, listen more, usage, rate limits; must
stay green), but no `qa:*` scripts. That file IS a hash input, so
wiring `qa:*` scripts must ride a deliberate regenerate+rebuild.
See `docs/WORKFLOWS.md` for the verification workflow.

```sh
node qa/run.mjs        # L0 build-id --check + coverage, L1 unit, L2 stub/counters, verdict
node qa/coverage.mjs   # manifest vs ~/workspace/encore-qa definitions only
node --test qa/unit/pe34-grace.test.mjs  # PE-34 grace signal tests only
node --test qa/l2/source-failure.test.mjs  # L2 stub/counters signal tests only
node qa/l3/run.mjs             # L3 CDP slice: SF-00 both viewports + SF-01/SF-06 probe
QA_L3=1 node qa/run.mjs        # gate runner also executes the L3 slice
```

Every `qa/run.mjs` run persists the full L1 and L2 TAP output + JSON
summaries (counts, test files, `not ok` lines, build-id `--check`
result; L2 also `suiteMissing`) to
`qa/runs/<build-id>/l1-<timestamp>-<pid>.tap` / `.summary.json` and
`l2-<timestamp>-<pid>.tap` / `.summary.json` — per-run files, never
overwritten, written even when the layer fails (or, for L2, when the
suite is missing: empty `.tap`, `suiteMissing: true`). A persistence
write failure adds a BLOCKED reason to the verdict.

Exit codes: `0` SHIP-eligible / `1` FAIL / `2` BLOCKED. Today the honest
verdict is `NO-SHIP (BLOCKED)`: the full L3 Playwright gate (390×844 +
1440×900; a CDP fallback slice exists in `qa/l3/`) and L5 (real iPhone)
don't exist. Gate ticking exists but is narrow
(`zz-qa-ticking-wiring-0112.md`): SF-01/02/04/05/06 only, computed
per-build by `qa/ticks.mjs` via `qa/run.mjs` (dry run:
`node qa/run.mjs --ticks-only`) solely from persisted same-build,
non-mutate L3 evidence under `qa/runs/` (flat immediate-child or
nested `<build-id>/l3-<ts>-<pid>/` `results.json`, both viewports;
`zz-ticks-nested-evidence-0149.md`) with a fresh build-id. L1/L2 signal,
`/tmp`, and stale-build evidence tick nothing, manifest `status` stays
statically `BLOCKED`, and the other 408 gate fixtures have no runnable
definition yet.

- `manifest.json` — every defined fixture ID from `encore-qa/*.md`,
  namespaced by file (`past-event-leaks:PE-34`), all statically
  `BLOCKED` (ticks are per-build, computed as above; only
  SF-01/02/04/05/06 carry runnable L3 definitions, the rest are
  `runnable: null`).
  Over-inclusive vs the spec §4 gate subsets (safe direction); narrowing
  to exact gate sets is remaining transcription work.
- `coverage.mjs` — re-extracts defined IDs; deleting a manifest entry
  fails L0 (mutation check).
- `unit/pe34-grace.test.mjs` — locks the 2h grace (inclusive at exactly
  start+2:00) on the calendar-export seam. Signal only; the PE-34
  listing fixture and its late-night 06:00 clause have no seam yet.
- `l2/stub.mjs` — programmable stub upstream for the six fixture
  sources (Songkick/Ticketmaster/Eventbrite/StubHub/JamBase/Dice): per-source
  modes `healthy|empty|connect|http500|http403|malformed|slow|hang`,
  per-source hit counters with injected-clock timestamps, snapshot/delta,
  and `assertRefetched` (SF-06: retry must produce new upstream hits;
  counters disabled ⇒ throws BLOCKED). Unstubbed hosts throw — no
  network leak. Also `deriveState` (fixture §0 state vocabulary from
  envelope statuses; `ready-stale` is not derivable at this seam).
- `l2/source-failure.test.mjs` — drives shipped
  `getSourceEvents(name, query, {fetchImpl, now})` through the stub:
  SF-00/01/02/04/05/06 API-seam shapes + SF-03 slow/hang. Signal only;
  SF gate fixtures assert rendered UI copy and still need L3.
- `l3/SPEC.md` — Playwright slice spec + CDP mapping; Playwright is
  unavailable (installing edits the `package.json` hash input), so
  `l3/cdp.mjs` is a zero-dependency headless-Chromium driver (pinned
  `dist/` copy, `file://` + Fetch interception, no egress),
  `l3/fixtures.mjs` the per-source fault router + hit counters, and
  `l3/run.mjs` proves SF-00 both viewports and probes SF-01/SF-06.
  Evidence lands in `qa/runs/<build-id>/l3-<ts>-<pid>/` (screenshots +
  `results.json`, schema `encore-qa-l3-results/v1`: build pin +
  `pinConsistent`, harness sha256s, screenshot inventory; `results.json`
  is written last via tmp+rename as the commit marker — a dir without it
  is an incomplete run). Older flat `qa/runs/l3-<build>-<ts>/` dirs are
  pre-slice evidence. `l3/alloff.mjs` / `l3/reserve.mjs` use the same
  pattern under `qa/runs/<build-id>/l3-alloff-<ts>-<pid>/` /
  `l3-reserve-<ts>-<pid>/` (atomic commit-marker `results.json`, build
  pin + `pinConsistent`, harness sha256s, screenshot inventory) with
  distinct schemas `encore-qa-l3-alloff-results/v1` /
  `encore-qa-l3-reserve-results/v1` + `runner` field, so neither can be
  mistaken for `run.mjs` SF-scenario evidence. Older flat
  `qa/runs/l3-alloff-<build>-<ts>/` / `l3-reserve-<build>-<ts>/` dirs are
  pre-migration evidence. `l3/marketplace.mjs` / `l3/p03-toggle.mjs` /
  `l3/reverse-search.mjs` / `l3/reserve-announcer.mjs` use the same
  pattern under `qa/runs/<build-id>/l3-marketplace-<ts>-<pid>/` /
  `l3-p03toggle-<ts>-<pid>/` / `l3-reverse-<ts>-<pid>/` /
  `l3-reserve-announcer-<ts>-<pid>/` (atomic commit-marker
  `results.json`, build pin + `pinConsistent`, harness sha256s,
  screenshot inventory) with distinct schemas
  `encore-qa-l3-marketplace-results/v1` /
  `encore-qa-l3-p03-toggle-results/v1` /
  `encore-qa-l3-reverse-search-results/v1` /
  `encore-qa-l3-reserve-announcer-results/v1` + `runner` field, so none
  can be mistaken for `run.mjs` SF-scenario evidence. Older flat
  `qa/runs/l3-{marketplace,p03toggle,reverse,reserve-announcer}-<build>-<ts>/`
  dirs are pre-migration evidence.
