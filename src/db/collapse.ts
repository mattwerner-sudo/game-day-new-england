import { SCHOOLS_SEED } from "./seed/schools";
import { cleanOpponentName, normalizeSchoolName, resolveSchool } from "../ingestion/schoolNames";
import { sportFamily } from "../ingestion/sportFamily";
import { isTimeTba, toDateParam } from "./dateRange";

/**
 * Two schools' feeds can describe one game differently (home/away swapped at a neutral site,
 * "UMass-Boston" for "University of Massachusetts Boston"), leaving two rows. This merges them
 * for display only: nothing is deleted, and a wrong merge is undone by changing this file.
 */
interface Listed {
  type: string;
  sport: string;
  gender: string;
  startDatetime: Date;
  homeSchoolName: string | null;
  awaySchoolName: string | null;
  venueName: string | null;
  ticketUrl: string | null;
  streamingVideoUrl: string | null;
  sourceUrl: string | null;
}

const canonical = new Map<string, string>();
function schoolKey(name: string): string {
  let key = canonical.get(name);
  if (key === undefined) {
    key = resolveSchool(name, SCHOOLS_SEED)?.name ?? normalizeSchoolName(cleanOpponentName(name));
    canonical.set(name, key);
  }
  return key;
}

/** Which of two rows for one game to show: proper school names first, then the richer links. */
function score(e: Listed): number {
  const named = [e.homeSchoolName, e.awaySchoolName].filter((n) => n && schoolKey(n) === n).length;
  return (
    named * 10 +
    (e.ticketUrl ? 4 : 0) +
    (e.streamingVideoUrl ? 2 : 0) +
    (e.sourceUrl ? 1 : 0) +
    (e.venueName && e.venueName !== "TBD" ? 3 : 0)
  );
}

export function collapseDuplicates<T extends Listed>(events: T[]): T[] {
  const matchup = (e: T) =>
    e.type === "game" && e.homeSchoolName && e.awaySchoolName
      ? [sportFamily(e.sport), e.gender, ...[e.homeSchoolName, e.awaySchoolName].map(schoolKey).sort()].join("|")
      : null;

  const best = new Map<string, T>();
  const timedDays = new Set<string>();
  for (const e of events) {
    const game = matchup(e);
    if (!game) continue;
    if (!isTimeTba(e.startDatetime)) timedDays.add(`${game}|${toDateParam(e.startDatetime)}`);
    const key = `${game}|${e.startDatetime.getTime()}`;
    const current = best.get(key);
    if (!current || score(e) > score(current)) best.set(key, e);
  }

  return events.filter((e) => {
    const game = matchup(e);
    if (!game) return true;
    if (best.get(`${game}|${e.startDatetime.getTime()}`) !== e) return false;
    // A "TBA" left beside the same game with a real time is stale. Not for baseball/softball,
    // where the second half of a doubleheader is often listed as TBA.
    const doubleheaders = e.sport === "baseball" || e.sport === "softball";
    return doubleheaders || !isTimeTba(e.startDatetime) || !timedDays.has(`${game}|${toDateParam(e.startDatetime)}`);
  });
}
