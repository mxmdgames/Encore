# Contributing to Encore

Read `README.md` for what Encore is and `docs/WORKFLOWS.md` for
how work ships and how the running system is operated.

Short version:

- Push to `main` auto-deploys to Vercel. Verify the live build and
  the changed surface after deploying; hard-refresh on a phone,
  and treat the iPhone as the acceptance test.
- Anything you change, verify you did not break anything: run the
  touched suites, `npm run test:core`, and `npm run build` before
  pushing. The full `npm test` suite is currently not green (see
  Known limits in the README); do not weaken checks to hide that.
- 12 of 12 serverless functions are used. New features ride
  existing routes.
- No secrets, email addresses, or personal info in code, commits,
  tests, or docs. Environment variable names only; values live in
  Vercel Production env or the secure vault.
- Everything dynamic at runtime, exact artist matching, full
  tracks first with previews sprinkled. A broken feature gets
  fixed or removed, not explained away.
