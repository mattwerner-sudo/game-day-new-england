// Pure date/range logic, deliberately kept dependency-free (no drizzle, no ./client, no
// ./schema) so it can be unit-tested without importing the DB client - queries.ts's `db` export
// instantiates a real connection (Postgres, or a local PGlite file on disk) as a side effect of
// module import, which is exactly what CLAUDE.md's documented PGlite concurrency corruption
// history warns against triggering incidentally (e.g. from a test run). Re-exported from
// queries.ts so existing call sites (`@/db/queries`) don't need to change.

// The whole product is scoped to New England (Section 1/2/3 of CLAUDE.md) - a game an
// NE school plays away in Pennsylvania or Florida isn't "a college sporting event near
// me" for this product's users. Applied unconditionally, not just as an optional filter
// value, and doubles as the canonical clean list for the State dropdown.
export const NE_STATES = ["CT", "ME", "MA", "NH", "RI", "VT"] as const;

// Every date boundary and displayed time in this product is anchored to Eastern time, the one
// time zone all six NE states share - NOT the server's local zone. Vercel's servers run in UTC,
// which shipped a real bug: a 6:00 PM ET kickoff (stored correctly as 22:00 UTC) rendered as
// "10:00 PM" in production, evening games grouped under the next day's heading, and the "Today"
// view rolled over at 8 PM ET. Local dev never caught it because dev machines here run in ET,
// where server-local happens to equal Eastern.
export const NE_TIME_ZONE = "America/New_York";

export const DATE_RANGES = ["today", "weekend", "week", "month", "season"] as const;
export type DateRange = (typeof DATE_RANGES)[number];

export function isDateRange(value: string): value is DateRange {
  return (DATE_RANGES as readonly string[]).includes(value);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const ET_PARTS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: NE_TIME_ZONE,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  weekday: "short",
});

/** The Eastern-time calendar date (and weekday, 0=Sun) that a given instant falls on. */
function etParts(at: Date): { year: number; month: number; day: number; weekday: number } {
  const parts = ET_PARTS_FMT.formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: WEEKDAYS.indexOf(get("weekday")),
  };
}

const ET_OFFSET_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: NE_TIME_ZONE,
  timeZoneName: "longOffset",
});

/**
 * The UTC instant of Eastern-time midnight on the given calendar date (04:00 or 05:00 UTC
 * depending on DST). Out-of-range month/day values normalize the way Date.UTC does, so callers
 * can say (year, month, day + 7) freely. The offset is probed at 05:00 UTC - always between
 * midnight and 1 AM ET on the target date, so it reads the offset midnight itself uses. DST
 * transitions happen at 2 AM ET, AFTER midnight: on fall-back day (first Sunday of November)
 * midnight is still EDT, which a later probe (e.g. noon) would get wrong - caught by the
 * existing October month-window test, not hypothesized.
 */
function etMidnight(year: number, month: number, day: number): Date {
  const probe = new Date(Date.UTC(year, month - 1, day, 5));
  const tzName =
    ET_OFFSET_FMT.formatToParts(probe).find((p) => p.type === "timeZoneName")?.value ?? "GMT-05:00";
  const match = tzName.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const offsetMinutes = match
    ? (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0))
    : -300;
  return new Date(Date.UTC(year, month - 1, day) - offsetMinutes * 60_000);
}

/** Upcoming Friday 00:00 through Monday 00:00 (Fri/Sat/Sun inclusive), in Eastern time. */
function getWeekendWindow(now: Date): { start: Date; end: Date } {
  const { year, month, day, weekday } = etParts(now);
  const daysUntilFriday = (5 - weekday + 7) % 7;
  const isWeekendNow = weekday === 5 || weekday === 6 || weekday === 0;

  // Sunday: the weekend started this past Friday; Saturday: yesterday; Friday: today.
  const startDelta = !isWeekendNow ? daysUntilFriday : weekday === 0 ? -2 : weekday === 6 ? -1 : 0;

  return {
    start: etMidnight(year, month, day + startDelta),
    end: etMidnight(year, month, day + startDelta + 3), // Fri+3 = Monday 00:00
  };
}

export function getRangeWindow(range: DateRange, now = new Date()): { start: Date; end: Date } {
  if (range === "weekend") return getWeekendWindow(now);

  const { year, month, day } = etParts(now);

  if (range === "month") {
    return { start: etMidnight(year, month, 1), end: etMidnight(year, month + 1, 1) };
  }

  // Not a homepage-toggleable range (no button for it) - used by the school/league SEO pages
  // (Section 55), which want "the upcoming schedule" rather than a narrow window a search
  // visitor would need to already know to widen. 150 days comfortably covers one varsity season
  // (fall: Aug-Nov, ~120 days) without reaching all the way into the next one.
  if (range === "season") {
    return { start: etMidnight(year, month, day), end: etMidnight(year, month, day + 150) };
  }

  return {
    start: etMidnight(year, month, day),
    end: etMidnight(year, month, day + (range === "today" ? 1 : 7)),
  };
}

/**
 * The Eastern-time-midnight instant of the first of the month `deltaMonths` away from the
 * ET month that `at` falls in - backs the homepage month view's prev/next navigation, which
 * previously did this math in server-local time (off by one month for a few hours around
 * month boundaries on a UTC server).
 */
export function monthStartEt(at: Date, deltaMonths = 0): Date {
  const { year, month } = etParts(at);
  return etMidnight(year, month + deltaMonths, 1);
}

/** Parse a "YYYY-MM-DD" search-param value into the ET-midnight instant of that calendar date,
 * or undefined if invalid (including real-calendar validity - "2026-02-30" round-trip fails). */
export function parseDateParam(value: string | undefined): Date | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const [y, m, d] = value.split("-").map(Number);
  const instant = etMidnight(y, m, d);
  const roundTrip = etParts(instant);
  if (roundTrip.year !== y || roundTrip.month !== m || roundTrip.day !== d) return undefined;
  return instant;
}

/** "YYYY-MM-DD" of the Eastern-time calendar date the instant falls on - for use in
 * <input type="date"> values and query params. */
export function toDateParam(date: Date): string {
  const { year, month, day } = etParts(date);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const ET_TIME_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: NE_TIME_ZONE,
  hour12: false,
  hour: "2-digit",
  minute: "2-digit",
});

/**
 * A start time of exactly Eastern-time midnight means the feed published the game with no
 * announced kickoff time, not a real 12:00 AM start - confirmed against live data (496 upcoming
 * games sat at exact ET midnight in one 30-day window, including a "Merrimack at Boston
 * University 12:00 AM" whose real duplicate row showed the actual 4:00 PM time). Callers show
 * "Time TBA" instead of fabricating a midnight kickoff. Some ICU versions render midnight as
 * "24:00" under hour12:false, so both spellings are checked.
 */
export function isTimeTba(at: Date): boolean {
  const hhmm = ET_TIME_FMT.format(at);
  return hhmm === "00:00" || hhmm === "24:00";
}
