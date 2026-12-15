// Lineup Mix timeout/unknown UI (zz-lineup-timeout-fix-spec.md Hunks 1-6
// + zz-lineup-unknown-hunks-0140.md R1/R2): timeout and unavailable-leg
// empty are unknown, never mislabeled absent; every unknown state has
// a working retry. Source-assertion harness (no App.tsx UI runner).
// Run: node --test src/lineup-timeout-ui.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
const has = (s) => assert.ok(app.includes(s), `missing: ${s}`);

test("Hunk 1: card toast branches on unknown, settled copy unchanged", () => {
  has("else if (res.results.some(isUnknownResult))");
  has("Couldn't load ${event.name} previews in time — tap to retry.");
  has("Couldn't load ${event.name} previews just now — tap to retry.");
  has("No playable previews for ${event.name} yet.");
});

test("Hunk 2: unknown cache immediately stale; heal merges, never overwrites settled", () => {
  has("const queryClient = useQueryClient();");
  has("query.state.data?.results.some(isUnknownResult) ? 0 : 5 * 60_000");
  has("const unknownArtists = results");
  has("const healTimeoutArtist = (");
  has("!old.results.some((r) => r.artist === artist && isUnknownResult(r))");
  // unavailable-empty standalone result must not merge as settled-empty
  has("if (data.tracks.length === 0 && (data.sourcesUnavailable?.length ?? 0) > 0) return;");
});

test("Hunk 3: partial-unknown header line, role=status, retry wired", () => {
  has("{unknownArtists.length > 0 && mix.length > 0 && !lineupQuery.isPending && (");
  has('"1 artist didn\'t load in time for this mix"');
  has('"1 artist didn\'t load for this mix"');
  has("artists didn't load in time for this mix");
  has("artists didn't load for this mix");
  has("— their samplers below retry on their own, or");
  has('"retrying…" : "try the mix again"');
});

test("Hunk 4: empty panel unknown/error branch with Try again; settled branch kept", () => {
  has("unknownArtists.length > 0 || lineupQuery.isError ? (");
  has('"Couldn\'t load previews in time"');
  has('"Couldn\'t load previews just now"');
  has("The mix timed out — that doesn't mean there are no previews. Individual samplers below retry on their own.");
  has("Some previews couldn't be checked — that doesn't mean there are none. Individual samplers below retry on their own.");
  has('{lineupQuery.isFetching ? "Retrying…" : "Try again"}');
  has("{copy.emptyFor(event.artist, lineupEmptyInfo)}");
  assert.equal(app.split("void lineupQuery.refetch()").length - 1, 2);
});

test("Hunk 5: fan-out gate, section stale honesty, chip, role=status, section retry", () => {
  has("lineupPending?: boolean;");
  has("enabled: expanded && needsFetch && !lineupPending,");
  has("const needsFetch = !prefetched || isUnknownResult(prefetched);");
  has("d && d.tracks.length === 0 && (d.sourcesUnavailable?.length ?? 0) > 0");
  has("onTimeoutRecovered?.(artist, query.data);");
  has("{!expanded && prefetched && isUnknownResult(prefetched) && (");
  has("didn't load — tap to retry");
  has('<p role="status" className="flex items-center gap-2 px-2 py-2 text-sm text-[#b3b3b3]">');
  has("{((prefetched && isUnknownResult(prefetched)) ||");
  has('{query.isFetching ? "Retrying…" : "Try again"}');
});

test("Hunk 6: call site passes in-flight discriminator + heal callback", () => {
  has("lineupPending={lineupQuery.isFetching && mixArtists.includes(a)}");
  assert.ok(!app.includes("lineupPending={lineupQuery.isPending"));
  has("onTimeoutRecovered={healTimeoutArtist}");
});

test("R1: unknown predicate definition and remaining sites", () => {
  has("const isUnknownResult = (r: LineupResult) =>");
  has('r.status === "timeout" ||');
  has("(r.tracks.length === 0 && (r.sourcesUnavailable?.length ?? 0) > 0);");
  has("!isUnknownResult(r) &&");
  has('const anyTimeout = results.some((r) => r.status === "timeout");');
  has("if (!prefetched || !isUnknownResult(prefetched) || !query.data) return;");
  has("prefetched && !isUnknownResult(prefetched) ? prefetched.tracks");
  assert.ok(!app.includes("timeoutArtists"));
  // bill-check timeout is a different status domain: untouched
  has('billQuery.data?.status === "timeout" ||');
});
