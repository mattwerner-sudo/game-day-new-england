/**
 * Marks upcoming rows that no school calendar lists any more as "delisted", which the site hides.
 * Nothing is deleted, and an import that sees the game again sets it back to "scheduled".
 *
 * A row is delisted only if the last full import didn't touch it AND either a row that import did
 * touch already fills that team's slot, or its feed entry isn't at that time in any calendar saved
 * by the audit:
 *
 *   python3 scripts/audit_feeds.py --refresh --refresh-api --work-dir /tmp/gdne-audit
 *   npx tsx scripts/mark-delisted.ts /tmp/gdne-audit <import-start ISO time>            # dry run
 *   npx tsx scripts/mark-delisted.ts /tmp/gdne-audit <import-start ISO time> --apply
 */
import { readdirSync, readFileSync } from "node:fs";
import { and, eq, gt, inArray } from "drizzle-orm";
import { db } from "../src/db/client";
import { NE_STATES } from "../src/db/dateRange";
import { events, teams, venues } from "../src/db/schema";
import { sportFamily } from "../src/ingestion/sportFamily";
import { parseIcsEvents } from "../src/ingestion/sidearm/parse";
import { parsePrestoIcsEvents } from "../src/ingestion/presto/parse";

async function main() {
  const [dir, since, flag] = process.argv.slice(2);
  if (!dir || !since || Number.isNaN(Date.parse(since))) {
    console.error("Usage: tsx scripts/mark-delisted.ts <audit-work-dir> <import-start> [--apply]");
    process.exit(1);
  }

  const listed = new Set<string>();
  const calendars = new Set<string>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ics"))) {
    const text = readFileSync(`${dir}/${file}`, "utf8");
    const entries = [...parseIcsEvents(text), ...parsePrestoIcsEvents(text)];
    if (entries.length) calendars.add(file.replace(/\.ics$/, ""));
    for (const e of entries) listed.add(`${e.uid}|${e.start.getTime()}`);
  }

  const upcoming = await db
    .select({
      id: events.id,
      uid: events.sourceEventId,
      start: events.startDatetime,
      sport: events.sport,
      gender: events.gender,
      home: events.homeTeamId,
      away: events.awayTeamId,
      updated: events.updatedAt,
      state: venues.state,
    })
    .from(events)
    .leftJoin(venues, eq(events.venueId, venues.id))
    .where(
      and(
        // Meets are one row shared by many schools, so no single calendar settles them.
        eq(events.type, "game"),
        inArray(events.source, ["sidearm", "presto"]),
        inArray(events.status, ["scheduled"]),
        gt(events.startDatetime, new Date())
      )
    );
  const schoolOf = new Map((await db.select({ id: teams.id, school: teams.schoolId }).from(teams)).map((t) => [t.id, t.school]));
  const slots = (r: (typeof upcoming)[number]) =>
    [r.home, r.away]
      .filter((t): t is string => t !== null)
      .map((t) => `${schoolOf.get(t)}|${sportFamily(r.sport)}|${r.gender}|${r.start.getTime()}`);

  const rows = upcoming.filter((r) => r.updated < new Date(since));
  // The replacement has to be one visitors can actually see.
  const visible = (state: string | null) => state !== null && (NE_STATES as readonly string[]).includes(state);
  const filled = new Set(upcoming.filter((r) => r.updated >= new Date(since) && visible(r.state)).flatMap(slots));
  const replaced = rows.filter((r) => slots(r).some((slot) => filled.has(slot)));
  const rest = rows.filter((r) => !replaced.includes(r));

  // SIDEARM ids end in the site's domain: without that site's calendar, we can't say it's gone.
  const unknown = rest.filter((r) => {
    const domain = r.uid.match(/^vcal_\d+-(.+)$/)?.[1];
    return domain !== undefined && !calendars.has(domain);
  });
  const skip = new Set(unknown.map((r) => r.id));
  const unlisted = rest.filter((r) => !skip.has(r.id) && !listed.has(`${r.uid}|${r.start.getTime()}`));
  const gone = [...replaced, ...unlisted];

  console.log(
    `${calendars.size} calendars read; ${rows.length} untouched rows: ${replaced.length} replaced by a fresher game, ` +
      `${unlisted.length} no longer listed, ${unknown.length} unverifiable, ${rows.length - gone.length - unknown.length} kept`
  );
  if (flag === "--list") {
    for (const r of gone) console.log(r.id);
  }
  if (flag === "--apply") {
    for (let i = 0; i < gone.length; i += 200) {
      await db
        .update(events)
        .set({ status: "delisted" })
        .where(inArray(events.id, gone.slice(i, i + 200).map((r) => r.id)));
    }
    console.log(`marked ${gone.length} row(s) delisted`);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
