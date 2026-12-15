#!/bin/sh
# Poison-proof gate entry. NODE_OPTIONS is applied by Node at
# process start, before scripts/run-tests.mjs can refuse it, and
# npm is itself a Node process — so the scrub must happen in a
# non-Node launcher invoked directly:
#   sh scripts/run-tests.sh [--list] [forwarded args...]
# Drops NODE_OPTIONS wholesale (inert options included — see
# zz-run-tests-wrapper-0221.md), NODE_TEST_CONTEXT (leaked, it
# silently skips the gate), and NODE_PATH (CJS resolution
# shadowing). Everything else passes through untouched.
exec env -u NODE_OPTIONS -u NODE_TEST_CONTEXT -u NODE_PATH \
  node "$(dirname "$0")/run-tests.mjs" "$@"
