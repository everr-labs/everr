export function parseTimestampAsUTC(timestamp: string): Date | null {
  const normalized = timestamp.trim();
  if (!normalized) return null;
  // ClickHouse DateTime is space-separated (`YYYY-MM-DD HH:MM:SS`, UTC, no
  // timezone): canonicalize the date/time separator to `T` (the space, or a
  // lowercase `t` — RFC 3339 permits it, and missing it would parse the value
  // as local time), then pin `Z` — but only when a time component is present
  // without an explicit timezone. A date-only value is already parsed as UTC
  // per the spec, and appending `Z` to it is out-of-spec (engines disagree);
  // doubling up an existing timezone (`...ZZ`) fails to parse everywhere.
  const isoish = normalized.replace(/[ t]/i, "T");
  const hasTime = isoish.includes("T");
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoish);
  const candidate = hasTime && !hasTimezone ? `${isoish}Z` : isoish;
  const parsed = new Date(candidate);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

type Instant = Date | number | string;
export type ClockPrecision = "minute" | "second" | "millisecond";
/** "auto" shows the year only when it is not the current one. */
type YearDisplay = "auto" | "always" | "never";

// Built by hand rather than with Intl: a locale still picks the separators,
// digits and layout ("04.05.06", "04 h 05 min 06 s") even with a 24h cycle.
// Times line up in fixed-width columns and read in an English UI, so they are
// always "HH:MM:SS" and "Nov 10", in the viewer's time zone.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number, width = 2) => String(n).padStart(width, "0");

function toDate(at: Instant): Date | null {
  // A plain date ("2026-08-10", from ClickHouse `toDate`) is a calendar day,
  // not UTC midnight, which is the day before anywhere west of UTC.
  const day = typeof at === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(at.trim()) : null;
  if (day) {
    const [year, month, date] = day.slice(1).map(Number);
    const local = new Date(year, month - 1, date);
    // The constructor rolls "2026-13-10" over into January 2027.
    return local.getMonth() === month - 1 && local.getDate() === date ? local : null;
  }
  const date = typeof at === "string" ? parseTimestampAsUTC(at) : new Date(at);
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function clock(date: Date, precision: ClockPrecision): string {
  const minutes = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (precision === "minute") return minutes;
  const seconds = `${minutes}:${pad(date.getSeconds())}`;
  return precision === "second" ? seconds : `${seconds}.${pad(date.getMilliseconds(), 3)}`;
}

function day(date: Date, year: YearDisplay): string {
  const withYear =
    year === "always" || (year === "auto" && date.getFullYear() !== new Date().getFullYear());
  const text = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return withYear ? `${text}, ${date.getFullYear()}` : text;
}

const dateTime = (date: Date, precision: ClockPrecision, year: YearDisplay) =>
  `${day(date, year)}, ${clock(date, precision)}`;

/** "14:54", "14:54:11" or "14:54:11.078". */
export function formatClock(at: Instant, precision: ClockPrecision = "second"): string {
  const date = toDate(at);
  return date ? clock(date, precision) : "—";
}

/** "Nov 10", or "Nov 10, 2025" with the year. */
export function formatDay(at: Instant, year: YearDisplay = "auto"): string {
  const date = toDate(at);
  return date ? day(date, year) : "—";
}

/** "Nov 10, 14:54:11". */
export function formatDateTime(
  at: Instant,
  precision: ClockPrecision = "second",
  year: YearDisplay = "auto",
): string {
  const date = toDate(at);
  return date ? dateTime(date, precision, year) : "—";
}

/** Both ends of a window, the end's date only when it is not the start's:
 *  ["Nov 10, 14:00", "16:30"]. */
export function formatWindowBounds(
  from: Instant,
  to: Instant,
  precision: ClockPrecision = "second",
): [string, string] {
  const start = toDate(from);
  const end = toDate(to);
  if (!start || !end) return ["—", "—"];
  const sameDay = start.toDateString() === end.toDateString();
  return [
    dateTime(start, precision, "auto"),
    sameDay ? clock(end, precision) : dateTime(end, precision, "auto"),
  ];
}

/** A row's time: "14:54:11", or "Nov 10, 14:54:11" when the list spans days.
 *  No year: the column is sized for this. */
export function formatRowTimestamp(timestamp: string, withDay: boolean): string {
  return withDay ? formatDateTime(timestamp, "second", "never") : formatClock(timestamp);
}

export function formatRelativeTime(at: Instant): string {
  const date = toDate(at);
  if (!date) return "—";
  const diffMins = Math.floor((Date.now() - date.getTime()) / 60000);
  if (diffMins < 1) return "just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${Math.floor(diffHours / 24)}d ago`;
}
