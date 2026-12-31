import { and, eq, gte, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import { db } from "../db/client";
import { events, schools, teams, venues, feedHealth } from "../db/schema";
import { resolveSchool } from "./schoolNames";
import { etDayWindow, pickRowToReschedule, rescheduleAction } from "./reschedule";
import { sportFamily } from "./sportFamily";
import { keyedLock } from "./concurrency";
import { NE_STATES } from "../db/dateRange";

const eventLock = keyedLock();
const venueLock = keyedLock();

type SchoolRow = { id: string; name: string; city: string; state: string };

// ~100 rows, read once per process - every feed entry looks up an opponent.
let schoolRows: Promise<SchoolRow[]> | null = null;

/**
 * Resolves an opponent name parsed from one school's feed against our seeded schools. Returns the
 * canonical school too, not just the id - the two sides of the same game often name each other
 * differently ("Amherst" vs "Amherst College"), which would otherwise give two dedupe keys for
 * one game. Matching rules live in schoolNames.ts (strict: no substring matching).
 */
export async function findSchoolByName(name: string): Promise<SchoolRow | null> {
  schoolRows ??= Promise.resolve(
    db.select({ id: schools.id, name: schools.name, city: schools.city, state: schools.state }).from(schools)
  ).catch((err) => {
    schoolRows = null; // don't cache a failed read for the life of the process
    throw err;
  });
  return resolveSchool(name, await schoolRows);
}

export async function upsertTeam(
  schoolId: string,
  sport: string,
  gender: string,
  override?: { conference: string; division?: string } | null
): Promise<string> {
  const inserted = await db
    .insert(teams)
    .values({
      schoolId,
      sport,
      gender,
      conference: override?.conference ?? null,
      division: override?.division ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: teams.id });

  if (inserted[0]) return inserted[0].id;

  const existing = await db
    .select({ id: teams.id })
    .from(teams)
    .where(and(eq(teams.schoolId, schoolId), eq(teams.sport, sport), eq(teams.gender, gender)))
    .limit(1);

  // Backfill/correct the override on an already-existing team row too, so fixing or
  // adding an entry in conferenceOverrides.ts self-corrects on the next ingest run
  // rather than only applying to brand-new teams.
  if (override) {
    await db
      .update(teams)
      .set({ conference: override.conference, division: override.division ?? null })
      .where(eq(teams.id, existing[0].id));
  }

  return existing[0].id;
}

export async function upsertVenue(
  ...args: Parameters<typeof writeVenue>
): Promise<string> {
  return venueLock(`${args[1]}|${args[0]}`, () => writeVenue(...args));
}

async function writeVenue(
  name: string,
  schoolId: string | null,
  city: string | null,
  state: string | null
): Promise<string> {
  const whereClause = schoolId
    ? and(eq(venues.name, name), eq(venues.schoolId, schoolId))
    : and(eq(venues.name, name), isNull(venues.schoolId));

  const existing = await db.select({ id: venues.id }).from(venues).where(whereClause).limit(1);
  if (existing[0]) {
    // Backfill city/state, but never blank them: feeds sharing a venue name don't all give both.
    if (city || state) {
      await db.update(venues).set({ ...(city && { city }), ...(state && { state }) }).where(eq(venues.id, existing[0].id));
    }
    return existing[0].id;
  }

  const inserted = await db
    .insert(venues)
    .values({ name, schoolId: schoolId ?? undefined, city, state })
    .returning({ id: venues.id });

  return inserted[0].id;
}

export interface EventUpsertInput {
  type: string;
  sport: string;
  gender: string;
  season: string;
  division: string | null;
  homeTeamId: string | null;
  awayTeamId: string | null;
  venueId: string;
  startDatetime: Date;
  endDatetime: Date | null;
  status: string;
  source: string;
  sourceEventId: string;
  dedupeKey: string;
  ticketUrl?: string | null;
  sourceUrl?: string | null;
  tvNetwork?: string | null;
  streamingVideoUrl?: string | null;
  radioNetwork?: string | null;
  streamingAudioUrl?: string | null;
  opponentNameRaw?: string | null;
  isExhibition?: boolean;
  homeScore?: number | null;
  awayScore?: number | null;
  boxscoreUrl?: string | null;
}

/**
 * Records one ingest attempt for a (school, sport) pair - success resets the failure
 * streak, failure increments it. Called for every sport on every ingest run (not just
 * failures), since a feed that's fine needs its lastSuccessAt refreshed too, otherwise a
 * long-untouched-but-healthy feed would look identical to a truly stale one in a report.
 */
export async function recordFeedHealth(
  schoolId: string,
  sportSlug: string,
  result: { success: true } | { success: false; error: string }
): Promise<void> {
  const now = new Date();
  if (result.success) {
    await db
      .insert(feedHealth)
      .values({
        schoolId,
        sportSlug,
        lastAttemptedAt: now,
        lastSuccessAt: now,
        lastError: null,
        consecutiveFailures: 0,
      })
      .onConflictDoUpdate({
        target: [feedHealth.schoolId, feedHealth.sportSlug],
        set: { lastAttemptedAt: now, lastSuccessAt: now, lastError: null, consecutiveFailures: 0 },
      });
  } else {
    await db
      .insert(feedHealth)
      .values({
        schoolId,
        sportSlug,
        lastAttemptedAt: now,
        lastError: result.error,
        consecutiveFailures: 1,
      })
      .onConflictDoUpdate({
        target: [feedHealth.schoolId, feedHealth.sportSlug],
        set: {
          lastAttemptedAt: now,
          lastError: result.error,
          consecutiveFailures: sql`${feedHealth.consecutiveFailures} + 1`,
        },
      });
  }
}

/**
 * `feedContext` lets a changed start time update the existing row instead of leaving it behind:
 * dedupeKey contains the start time, so every reschedule (or a "TBA" getting a real time) used to
 * insert a second row and keep showing the old one. See reschedule.ts for the matching rules.
 */
export async function upsertEvent(
  ...args: Parameters<typeof writeEvent>
): Promise<"inserted" | "updated"> {
  const [data] = args;
  // Schools are read in parallel, and both sides of a game must not look it up and insert at once.
  const key = `${sportFamily(data.sport)}|${data.gender}|${etDayWindow(data.startDatetime).start.getTime()}`;
  return eventLock(key, () => writeEvent(...args));
}

async function writeEvent(
  data: EventUpsertInput,
  feedContext?: { isHomeFeed: boolean; feedStarts: Date[] }
): Promise<"inserted" | "updated"> {
  const byKey = (key: string) =>
    db
      .select({ id: events.id, sport: events.sport, homeTeamId: events.homeTeamId, awayTeamId: events.awayTeamId })
      .from(events).where(eq(events.dedupeKey, key)).limit(1);
  let existing = await byKey(data.dedupeKey);
  // The key carries no sport, so e.g. men's hockey and men's basketball between the same two
  // schools at the same minute overwrote each other. Only the second one gets a suffixed key, so
  // keys already in the database keep their format.
  if (existing[0] && sportFamily(existing[0].sport) !== sportFamily(data.sport)) {
    data = { ...data, dedupeKey: `${data.dedupeKey}|${data.sport.replace(/\s+/g, "-")}` };
    existing = await byKey(data.dedupeKey);
  }

  if (existing[0]) {
    // Keep the first writer's name for the sport, or the two schools would flip it every run.
    const sameName = existing[0].sport === data.sport;
    const update = sameName
      ? data
      : {
          ...data,
          sport: existing[0].sport,
          homeTeamId: existing[0].homeTeamId ?? data.homeTeamId,
          awayTeamId: existing[0].awayTeamId ?? data.awayTeamId,
        };
    await db
      .update(events)
      .set({ ...update, updatedAt: new Date() })
      .where(eq(events.dedupeKey, data.dedupeKey));
    return "updated";
  }

  if (feedContext) {
    const columns = {
      id: events.id,
      startDatetime: events.startDatetime,
      source: events.source,
      sourceEventId: events.sourceEventId,
      sourceUrl: events.sourceUrl,
      homeTeamId: events.homeTeamId,
      awayTeamId: events.awayTeamId,
      opponentNameRaw: events.opponentNameRaw,
    };
    const sameKind = [eq(events.type, "game"), eq(events.sport, data.sport), inArray(events.gender, [data.gender, "coed"])];

    // The same feed entry (same UID) at a new time or date, else the same matchup that day.
    let candidates = await db
      .select(columns)
      .from(events)
      .where(and(...sameKind, eq(events.source, data.source), eq(events.sourceEventId, data.sourceEventId)));
    if (candidates.length === 0) {
      const day = etDayWindow(data.startDatetime);
      candidates = await db
        .select(columns)
        .from(events)
        .where(
          and(
            ...sameKind,
            gte(events.startDatetime, day.start),
            lt(events.startDatetime, day.end),
            notInArray(events.status, ["final", "delisted"])
          )
        );
    }

    const match = pickRowToReschedule(candidates, data, feedContext);
    if (match) {
      const action = rescheduleAction(match, data, feedContext.isHomeFeed);
      // Keeping the row's time means keeping its identity too: overwriting sourceEventId would
      // let this entry "move" the row to TBA by UID on the next run.
      const identity = ["startDatetime", "endDatetime", "dedupeKey", "source", "sourceEventId"];
      const update =
        action === "move"
          ? data
          : (Object.fromEntries(
              Object.entries(data).filter(([key]) => !identity.includes(key))
            ) as Partial<EventUpsertInput>);
      // A visitor that loses the time argument still reports results.
      if (action !== "ignore-time" || data.status === "final") {
        await db
          .update(events)
          .set({ ...update, updatedAt: new Date() })
          .where(eq(events.id, match.id));
      }
      return "updated";
    }
  }

  await db.insert(events).values(data);
  return "inserted";
}

export interface SpecialEventUpsertInput {
  sport: string;
  gender: string;
  season: string;
  division: string | null;
  eventName: string;
  venueId: string | null;
  // Null for events with no seeded participating school at all (e.g. a manually-entered
  // neutral-site game between two out-of-region schools, like Notre Dame vs. Navy at
  // Gillette Stadium - neither is a New England school this app tracks as a team).
  participatingSchoolId: string | null;
  startDatetime: Date;
  endDatetime: Date | null;
  status: string;
  source: string;
  sourceEventId: string;
  dedupeKey: string;
}

/**
 * Multi-team meets (cross country, track & field, invitationals, tournaments) show up once
 * per participating school's own feed, each pass only knowing about itself - unlike a 2-team
 * game's dedupeKey (home+away), a meet's dedupeKey can't include the school list (see
 * computeSpecialEventDedupeKey), so participatingSchoolIds has to be *merged* across passes
 * rather than overwritten like upsertEvent()'s other fields. Whichever pass runs first "wins"
 * for the shared fields (venue, division, etc.) - acceptable since those should be the same
 * real meet regardless of which participating school's feed is read first.
 */
function isNewEngland(state: string | null | undefined): boolean {
  return (NE_STATES as readonly string[]).includes(state ?? "");
}

export async function upsertSpecialEvent(data: SpecialEventUpsertInput): Promise<"inserted" | "updated"> {
  return eventLock(data.dedupeKey, () => writeSpecialEvent(data));
}

async function writeSpecialEvent(data: SpecialEventUpsertInput): Promise<"inserted" | "updated"> {
  const existing = await db
    .select({
      id: events.id,
      participatingSchoolIds: events.participatingSchoolIds,
      venueId: events.venueId,
      venueState: venues.state,
    })
    .from(events)
    .leftJoin(venues, eq(events.venueId, venues.id))
    .where(eq(events.dedupeKey, data.dedupeKey))
    .limit(1);

  if (existing[0]) {
    const merged = Array.from(
      new Set([
        ...(existing[0].participatingSchoolIds ?? []),
        ...(data.participatingSchoolId ? [data.participatingSchoolId] : []),
      ])
    );
    // One row serves every school at the meet, and some list no usable location. Keep the one
    // that puts the meet in New England, or the site would hide it from all of them.
    const [incoming] = data.venueId
      ? await db.select({ state: venues.state }).from(venues).where(eq(venues.id, data.venueId)).limit(1)
      : [];
    const keepVenue = isNewEngland(existing[0].venueState) && !isNewEngland(incoming?.state);
    await db
      .update(events)
      .set({
        type: "special_event",
        sport: data.sport,
        gender: data.gender,
        season: data.season,
        division: data.division,
        eventName: data.eventName,
        venueId: keepVenue ? existing[0].venueId : data.venueId,
        participatingSchoolIds: merged,
        startDatetime: data.startDatetime,
        endDatetime: data.endDatetime,
        status: data.status,
        source: data.source,
        sourceEventId: data.sourceEventId,
        updatedAt: new Date(),
      })
      .where(eq(events.dedupeKey, data.dedupeKey));
    return "updated";
  }

  await db.insert(events).values({
    type: "special_event",
    sport: data.sport,
    gender: data.gender,
    season: data.season,
    division: data.division,
    eventName: data.eventName,
    homeTeamId: null,
    awayTeamId: null,
    participatingSchoolIds: data.participatingSchoolId ? [data.participatingSchoolId] : null,
    venueId: data.venueId,
    startDatetime: data.startDatetime,
    endDatetime: data.endDatetime,
    status: data.status,
    source: data.source,
    sourceEventId: data.sourceEventId,
    dedupeKey: data.dedupeKey,
  });
  return "inserted";
}
