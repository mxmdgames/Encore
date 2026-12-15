// Types for encore-asof.js (footer / checked-time "as of"
// age-truthful formatting, zz-footer-asof-age-0113.md).
// Pure: no DOM, no fetch, no storage. Returns null for invalid
// input so callers suppress the label rather than fabricate a time.
export type AsOfInstant = string | number | Date;

export function fmtAsOf(
  instant: AsOfInstant | null | undefined,
  now?: AsOfInstant,
): string | null;
