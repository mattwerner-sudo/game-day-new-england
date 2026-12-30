import { parseDateParam } from "../db/dateRange";

/**
 * A date-only entry (DTSTART;VALUE=DATE - no announced time) comes out of node-ical as midnight
 * in the *server's* zone. On Vercel (UTC) that is 7 or 8 PM Eastern the previous day, so TBA
 * games showed up on the wrong date with an invented start time. Pin them to Eastern midnight,
 * which isTimeTba() already renders as "Time TBA".
 */
export function icsDate(value: unknown): Date {
  const date = new Date(value as string | number | Date);
  if (!(value as { dateOnly?: boolean }).dateOnly) return date;
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return parseDateParam(day) ?? date;
}
