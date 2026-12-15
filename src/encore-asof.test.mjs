// Footer as-of age formatting tests (zz-footer-asof-age-0113.md).
// Run: node --test src/encore-asof.test.mjs
// All instants are constructed in local time, so expectations hold
// in any viewer timezone (the helper's date rule is viewer-local).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtAsOf } from "./encore-asof.js";

// Dec 14, 2026, 1:11 AM local — the SF-07 audit's viewing instant.
const NOW = new Date(2026, 11, 14, 1, 11);

test("same-day <= 1 h: bare clock, byte-identical to the old splice", () => {
  assert.equal(fmtAsOf(new Date(2026, 11, 14, 0, 59), NOW), "12:59 AM");
  assert.equal(fmtAsOf(new Date(2026, 11, 14, 0, 0), new Date(2026, 11, 14, 0, 30)), "12:00 AM");
});

test("exactly 1 h old: still no relative age (rule is > 1 h)", () => {
  assert.equal(fmtAsOf(new Date(2026, 11, 14, 0, 11), NOW), "12:11 AM");
});

test("just over 1 h: floored whole hours appear", () => {
  assert.equal(fmtAsOf(NOW.getTime() - 3_601_000, NOW), "12:10 AM (1 h ago)");
});

test("same-day > 1 h: relative age, no date", () => {
  const afternoon = new Date(2026, 11, 14, 13, 11);
  assert.equal(fmtAsOf(new Date(2026, 11, 14, 10, 11), afternoon), "10:11 AM (3 h ago)");
  // 3 h 59 m floors to 3, the clock carries the minutes.
  assert.equal(fmtAsOf(new Date(2026, 11, 14, 9, 12), afternoon), "9:12 AM (3 h ago)");
});

test("yesterday <= 1 h: date appears, no relative age", () => {
  const justAfterMidnight = new Date(2026, 11, 14, 0, 30);
  assert.equal(
    fmtAsOf(new Date(2026, 11, 13, 23, 50), justAfterMidnight),
    "Dec 13, 11:50 PM",
  );
});

test("yesterday > 1 h: date and relative age compose", () => {
  assert.equal(
    fmtAsOf(new Date(2026, 11, 13, 23, 4), NOW),
    "Dec 13, 11:04 PM (2 h ago)",
  );
  // The SF-07 stale-3h phase viewed at 1:11 AM: fetched 10:11 PM the
  // previous calendar day, so the date rule fires alongside (3 h ago).
  assert.equal(
    fmtAsOf(new Date(2026, 11, 13, 22, 11), NOW),
    "Dec 13, 10:11 PM (3 h ago)",
  );
});

test("24 h old: date plus (24 h ago)", () => {
  assert.equal(
    fmtAsOf(new Date(2026, 11, 13, 1, 11), NOW),
    "Dec 13, 1:11 AM (24 h ago)",
  );
});

test("47 h 59 m stays in hours; exactly 48 h switches to days", () => {
  assert.equal(
    fmtAsOf(new Date(2026, 11, 12, 1, 12), NOW),
    "Dec 12, 1:12 AM (47 h ago)",
  );
  assert.equal(
    fmtAsOf(new Date(2026, 11, 12, 1, 11), NOW),
    "Dec 12, 1:11 AM (2 d ago)",
  );
});

test("older: floored days", () => {
  assert.equal(
    fmtAsOf(new Date(2026, 11, 10, 1, 11), NOW),
    "Dec 10, 1:11 AM (4 d ago)",
  );
});

test("prior year: year appended after the date", () => {
  const now = new Date(2026, 11, 15, 1, 11);
  assert.equal(
    fmtAsOf(new Date(2025, 11, 30, 1, 11), now),
    "Dec 30, 2025, 1:11 AM (350 d ago)",
  );
  // Year boundary, <= 1 h: date + year, no relative age.
  assert.equal(
    fmtAsOf(new Date(2026, 11, 31, 23, 50), new Date(2027, 0, 1, 0, 30)),
    "Dec 31, 2026, 11:50 PM",
  );
});

test("future instant (clock skew) clamps to the bare-clock tier", () => {
  assert.equal(fmtAsOf(new Date(2026, 11, 14, 3, 11), NOW), "3:11 AM");
  assert.equal(
    fmtAsOf(new Date(2026, 11, 15, 0, 30), new Date(2026, 11, 14, 23, 30)),
    "12:30 AM",
  );
});

test("invalid input returns null", () => {
  for (const bad of [null, undefined, "", "  ", "garbage", NaN, {}, []]) {
    assert.equal(fmtAsOf(bad, NOW), null, `instant=${String(bad)}`);
  }
  assert.equal(fmtAsOf(NOW, "garbage"), null);
});

test("ISO string, epoch ms, and Date inputs agree", () => {
  const t = new Date(2026, 11, 13, 1, 11);
  const expected = "Dec 13, 1:11 AM (24 h ago)";
  assert.equal(fmtAsOf(t.toISOString(), NOW), expected);
  assert.equal(fmtAsOf(t.getTime(), NOW), expected);
  assert.equal(fmtAsOf(t, NOW.getTime()), expected);
});
