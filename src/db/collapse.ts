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
const canonicalNames = new Set<string>(SCHOOLS_SEED.map((s) => s.name));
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

/** "Saint Joseph's" beside "Saint Joseph's College of Maine": a short form we couldn't pin down. */
function shortFor(a: string, b: string): boolean {
  return !canonicalNames.has(a) && normalizeSchoolName(b).startsWith(`${normalizeSchoolName(a)} `);
}

/** Two listings on one day that start together and name the same two sides. */
function sameGame(a: Listed, b: Listed): boolean {
  if (Math.abs(a.startDatetime.getTime() - b.startDatetime.getTime()) > 15 * 60_000) return false;
  const sides = (e: Listed) => [e.homeSchoolName!, e.awaySchoolName!].map(schoolKey);
  const [x, y] = sides(a);
  const theirs = sides(b);
  return theirs.some((shared, i) => {
    const other = theirs[1 - i];
    const match = shared === x ? y : shared === y ? x : null;
    return match !== null && (match === other || shortFor(match, other) || shortFor(other, match));
  });
}

export function collapseDuplicates<T extends Listed>(events: T[]): T[] {
  const matchup = (e: T) =>
    e.type === "game" && e.homeSchoolName && e.awaySchoolName
      ? [sportFamily(e.sport), e.gender, ...[e.homeSchoolName, e.awaySchoolName].map(schoolKey).sort()].join("|")
      : null;

  const timedDays = new Set<string>();
  const byDay = new Map<string, T[]>();
  for (const e of events) {
    const game = matchup(e);
    if (!game) continue;
    const day = toDateParam(e.startDatetime);
    if (!isTimeTba(e.startDatetime)) timedDays.add(`${game}|${day}`);
    const slot = `${sportFamily(e.sport)}|${e.gender}|${day}`;
    byDay.set(slot, [...(byDay.get(slot) ?? []), e]);
  }

  // Best rows first, so a weaker copy is dropped in favour of one already kept.
  const copies = new Set<T>();
  for (const rows of byDay.values()) {
    const kept: T[] = [];
    for (const e of [...rows].sort((a, b) => score(b) - score(a))) {
      if (kept.some((k) => sameGame(k, e))) copies.add(e);
      else kept.push(e);
    }
  }

  return events.filter((e) => {
    const game = matchup(e);
    if (!game) return true;
    if (copies.has(e)) return false;
    // A "TBA" left beside the same game with a real time is stale. Not for baseball/softball,
    // where the second half of a doubleheader is often listed as TBA.
    const doubleheaders = e.sport === "baseball" || e.sport === "softball";
    return doubleheaders || !isTimeTba(e.startDatetime) || !timedDays.has(`${game}|${toDateParam(e.startDatetime)}`);
  });
}
