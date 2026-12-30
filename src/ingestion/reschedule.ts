import { isTimeTba, parseDateParam, toDateParam } from "../db/dateRange";

/** Eastern-time calendar day containing the instant. */
export function etDayWindow(at: Date): { start: Date; end: Date } {
  const start = parseDateParam(toDateParam(at))!;
  // 36h past midnight is always inside the next day, whatever DST does.
  const end = parseDateParam(toDateParam(new Date(start.getTime() + 36 * 60 * 60 * 1000)))!;
  return { start, end };
}

export interface RescheduleCandidate {
  startDatetime: Date;
  source: string;
  sourceEventId: string;
  sourceUrl: string | null;
  homeTeamId: string | null;
  awayTeamId: string | null;
  opponentNameRaw: string | null;
}

export interface IncomingGame {
  startDatetime: Date;
  source: string;
  sourceEventId: string;
  homeTeamId: string | null;
  awayTeamId: string | null;
  opponentNameRaw?: string | null;
}

/**
 * Which existing row (if any) is this feed entry at a new time? Callers only ask after the
 * dedupeKey lookup misses. A row is left alone when the feed still lists a game at that row's
 * time - that is a doubleheader, not a reschedule. A UID match may move across days; a matchup
 * match must be the same two sides on the same Eastern day, and the nearest in time wins.
 */
export function pickRowToReschedule<T extends RescheduleCandidate>(
  candidates: T[],
  incoming: IncomingGame,
  feed: { feedStarts: Date[] }
): T | null {
  const sameEntry = candidates.find(
    (c) => c.source === incoming.source && c.sourceEventId === incoming.sourceEventId
  );
  // Same UID is the same feed entry, even at the same time (e.g. the opponent now resolves to
  // a different school than when the row was written).
  if (sameEntry) return sameEntry;

  const stillListed = new Set(feed.feedStarts.map((d) => d.getTime()));
  const gap = (c: T) => Math.abs(c.startDatetime.getTime() - incoming.startDatetime.getTime());
  return (
    candidates
      .filter(
        (c) =>
          !stillListed.has(c.startDatetime.getTime()) &&
          toDateParam(c.startDatetime) === toDateParam(incoming.startDatetime) &&
          c.homeTeamId === incoming.homeTeamId &&
          c.awayTeamId === incoming.awayTeamId &&
          (c.opponentNameRaw ?? "").toLowerCase() === (incoming.opponentNameRaw ?? "").toLowerCase()
      )
      .sort((a, b) => gap(a) - gap(b))[0] ?? null
  );
}

/**
 * What this feed may change on the row it matched. In every case the caller must not insert a
 * second row - it is the same game.
 *  - "move": take this entry's time.
 *  - "keep-time": this entry says TBA and the row has a real time from another entry.
 *  - "ignore-time": the visitor disagrees with a time it didn't write; the host's feed decides.
 *    This also stops two schools that disagree from flipping the row on every run.
 */
export function rescheduleAction(
  match: RescheduleCandidate,
  incoming: IncomingGame,
  isHomeFeed: boolean
): "move" | "keep-time" | "ignore-time" {
  if (match.source === incoming.source && match.sourceEventId === incoming.sourceEventId) return "move";
  if (isTimeTba(incoming.startDatetime) && !isTimeTba(match.startDatetime)) return "keep-time";
  if (isTimeTba(match.startDatetime) || isHomeFeed) return "move";
  return "ignore-time";
}
