/**
 * The ingest cron can't finish every school inside one function invocation. It used to start at
 * the same school each night, so the same few were refreshed daily and the rest never were.
 * Stalest first, stopping before the platform kills the function, rotates through all of them.
 */
export function orderByStaleness<T extends { id: string }>(
  schools: T[],
  lastAttemptedAt: Map<string, Date>
): T[] {
  const at = (s: T) => lastAttemptedAt.get(s.id)?.getTime() ?? 0; // never attempted goes first
  return [...schools].sort((a, b) => at(a) - at(b));
}

/** Stop starting new schools after this; leaves a margin under the route's 300s maxDuration. */
export const CRON_TIME_BUDGET_MS = 240_000;

/** Stays under the database client's default pool of 10 connections. */
export const CRON_PARALLEL_SCHOOLS = 6;
