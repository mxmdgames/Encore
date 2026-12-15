// Footer / checked-time "as of" age-truthful formatting
// (zz-footer-asof-age-0113.md). Pure: no DOM, no fetch, no storage.
//
// Two independent rules compose:
// - Date appears iff the instant's calendar day (viewer timezone —
//   the runtime local zone, matching the viewer-local clock it
//   disambiguates) differs from today's.
// - Relative age appears iff elapsed age > 1 h: whole hours floored
//   below 48 h ("(3 h ago)"), whole days floored at >= 48 h
//   ("(4 d ago)"). The exact clock beside it carries minute truth.
// Clock and date are pinned to "en-US" (matching fmtDate and the L3
// oracle); the year is appended when it is not the current year.
// Same-day and <= 1 h old renders the bare clock, byte-identical to
// the previous toLocaleTimeString splice for an en-US viewer.
// A future instant (clock skew) clamps to that same bare-clock tier:
// no date, no relative age. Invalid input returns null so callers
// can suppress the label instead of printing a fabricated time.

const HOUR_MS = 3_600_000;

function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") {
    return Date.parse(value);
  }
  return NaN;
}

// fmtAsOf(instant, now?) -> string | null
// instant/now: ISO string | epoch ms | Date. now defaults to the
// current time; tests pass it explicitly for determinism.
export function fmtAsOf(instant, now = Date.now()) {
  const tMs = toMs(instant);
  const nowMs = toMs(now);
  if (!Number.isFinite(tMs) || !Number.isFinite(nowMs)) return null;

  const t = new Date(tMs);
  const clock = t.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  if (tMs > nowMs) return clock;

  const nowDate = new Date(nowMs);
  const sameDay =
    t.getFullYear() === nowDate.getFullYear() &&
    t.getMonth() === nowDate.getMonth() &&
    t.getDate() === nowDate.getDate();
  const date = sameDay
    ? ""
    : `${t.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        ...(t.getFullYear() !== nowDate.getFullYear()
          ? { year: "numeric" }
          : {}),
      })}, `;

  const ageMs = nowMs - tMs;
  let relative = "";
  if (ageMs > HOUR_MS) {
    relative =
      ageMs >= 48 * HOUR_MS
        ? ` (${Math.floor(ageMs / (24 * HOUR_MS))} d ago)`
        : ` (${Math.floor(ageMs / HOUR_MS)} h ago)`;
  }

  return `${date}${clock}${relative}`;
}
