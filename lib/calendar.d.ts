// Types for calendar.js (Encore .ics export, calendar-spec.md).
// Input is the canonical merged event (datetime-spec.md §1.1) + display
// fields. Until the events payload carries venueTimezone/startLocal/etc.,
// calendarAvailability() honestly reports export unavailable — never
// guess a zone from the viewer's timezone or a display string.
export interface CalendarEventInput {
  id?: string | null;
  source?: string | null;
  name: string;
  venue?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  artists?: Array<string | { name: string }>;
  ageRestriction?: string | null;
  doorNote?: string | null;
  doorNoteSource?: string | null;
  url?: string | null;
  isResale?: boolean;
  cancelled?: boolean;
  postponed?: boolean;
  // true: start fields are the listed new date. false: postponed, no
  // new date (retained start fields are the old date; export refused).
  // null/absent: unstated — export only with originalDate ≠ start date.
  postponedNewDateListed?: boolean | null;
  soldOut?: boolean;
  originalDate?: string | null;
  localStartDate: string; // "2027-06-04" venue-local
  precision?: "minute" | "date";
  timeStatus?: "known" | "tbd" | "tba" | "unknown";
  startLocal?: string | null; // venue wall clock "2027-06-04T20:00"
  doorsLocal?: string | null;
  startUtc?: string | null;
  doorsUtc?: string | null;
  endUtc?: string | null;
  endLocal?: string | null;
  endLocalDate?: string | null; // INCLUSIVE last local date
  isMultiDay?: boolean;
  venueTimezone?: string | null; // IANA, e.g. "America/Phoenix"
  tzSource?: "source" | "venue_coords" | "city_map" | "state_map" | "search_metro" | "unknown";
  parseWarnings?: string[];
}

export interface CalendarOptions {
  now?: Date | string | number;
  generateVTimezone?: (tz: string, refUtcMsList: number[]) => string[];
  document?: Document;
  URL?: typeof URL;
}

export declare class CalendarExportError extends Error {
  code: "unavailable" | "invalid" | "vtimezone_failed";
}

export declare const CALENDAR_LIMITS_COPY: string;
export declare function buildIcs(
  event: CalendarEventInput, opts?: CalendarOptions,
): { ics: string; filename: string; uid: string; mimeType: string };
export declare function calendarAvailability(
  event: CalendarEventInput, opts?: CalendarOptions,
): {
  available: boolean; reason: string | null; label: string;
  ariaLabel: string; formatHint: string; helperText: string | null;
  limitsCopy: string;
};
export declare function downloadIcs(
  event: CalendarEventInput, opts?: CalendarOptions,
): { filename: string; uid: string; announce: string };
export declare function icsFilename(event: CalendarEventInput): string;
export declare function calendarUid(event: CalendarEventInput): string;
export declare function canonicalTimezone(tz: string): string | null;
export declare function generateVTimezone(tz: string, refUtcMsList?: number[]): string[];
export declare function escapeIcsText(s: string): string;
export declare function foldIcsLine(line: string): string;
