import {
  discoverSportSlugs,
  ingestSchoolCombinedFeed,
  ingestSchoolSport,
  School,
} from "./sidearm/ingestSchool";
import { ingestSchoolPresto } from "./presto/ingestSchool";
import { recordFeedHealth } from "./upsert";

export interface SchoolIngestSummary {
  schoolName: string;
  ok: boolean; // false only if the whole school failed outright (e.g. discovery/composite fetch)
  errors: string[]; // per-sport errors that didn't abort the whole school
}

/**
 * Shared by scripts/ingest.ts (human-triggered) and src/app/api/cron/ingest/route.ts
 * (Vercel Cron) - extracted so the two callers can't silently drift into different ingestion
 * behavior. Still logs to console (useful in both a CLI run and Vercel's function logs) and
 * now also returns a summary so the cron route can report something back in its response body
 * instead of just relying on log output nobody's watching in real time.
 */
export async function ingestOneSchool(school: School, sportSlugs?: string[]): Promise<SchoolIngestSummary> {
  const hostname = new URL(school.websiteUrl).hostname;
  const errors: string[] = [];

  if (school.cmsPlatform === "presto") {
    // One combined feed covers every sport (see src/ingestion/presto/feed.ts) - tracked as
    // a single "composite" unit in feed_health rather than per-sport, since there's no
    // per-sport fetch to distinguish.
    console.log(`\n=== ${school.name} (${hostname}) — Presto composite feed ===`);
    try {
      const result = await ingestSchoolPresto(school);
      console.log(
        `  composite                    fetched ${result.fetched}, inserted ${result.inserted}, ` +
          `updated ${result.updated}, skipped ${result.skipped} (${result.sportsSeen} sports seen)` +
          (result.meets > 0 ? `, meets ${result.meets}` : "") +
          (result.tooOld > 0 ? `, ${result.tooOld} too old (skipped)` : "")
      );
      await recordFeedHealth(school.id, "composite", { success: true });
      return { schoolName: school.name, ok: true, errors: [] };
    } catch (err) {
      const message = (err as Error).message;
      console.error(`  [error] composite: ${message}`);
      await recordFeedHealth(school.id, "composite", { success: false, error: message });
      return { schoolName: school.name, ok: false, errors: [message] };
    }
  }

  let slugs: string[] = sportSlugs ?? [];
  let discoveryError: string | null = null;
  if (slugs.length === 0) {
    try {
      slugs = await discoverSportSlugs(hostname);
    } catch (err) {
      discoveryError = (err as Error).message;
    }
  }

  console.log(`\n=== ${school.name} (${hostname}) — ${slugs.length} sport(s) ===`);

  if (slugs.length === 0) {
    // No sport list is not "no games": read the school's whole calendar instead.
    try {
      for (const result of await ingestSchoolCombinedFeed(school)) {
        console.log(
          `  combined                     "${result.sportTitle}" — fetched ${result.fetched}, ` +
            `inserted ${result.inserted}, updated ${result.updated}, skipped ${result.skipped}`
        );
      }
      await recordFeedHealth(school.id, "discovery", { success: true });
      await recordFeedHealth(school.id, "composite", { success: true });
      return { schoolName: school.name, ok: true, errors: [] };
    } catch (err) {
      const message = [discoveryError, (err as Error).message].filter(Boolean).join("; ");
      console.error(`  [error] sport discovery failed for ${hostname}: ${message}`);
      // Recorded so the cron's stalest-first order doesn't retry a dead site first forever.
      await recordFeedHealth(school.id, "discovery", { success: false, error: message });
      return { schoolName: school.name, ok: false, errors: [`discovery: ${message}`] };
    }
  }
  await recordFeedHealth(school.id, "discovery", { success: true });

  const alreadyRead = new Set<string>();
  for (const slug of slugs) {
    try {
      const result = await ingestSchoolSport(school, slug);
      console.log(
        `  ${slug.padEnd(28)} "${result.sportTitle}" — fetched ${result.fetched}, ` +
          `inserted ${result.inserted}, updated ${result.updated}, skipped ${result.skipped}` +
          (result.meets > 0 ? `, meets ${result.meets}` : "")
      );
      result.uids?.forEach((uid) => alreadyRead.add(uid));
      await recordFeedHealth(school.id, slug, { success: true });
    } catch (err) {
      const message = (err as Error).message;
      console.error(`  [error] ${slug}: ${message}`);
      await recordFeedHealth(school.id, slug, { success: false, error: message });
      errors.push(`${slug}: ${message}`);
    }
  }

  // Some sites list only part of their sports (Bentley leaves out hockey), so top up from the
  // school's whole calendar. Skipped when specific sports were asked for.
  if (!sportSlugs?.length) {
    try {
      for (const result of await ingestSchoolCombinedFeed(school, alreadyRead)) {
        if (result.inserted + result.updated === 0) continue;
        console.log(
          `  combined top-up              "${result.sportTitle}" — inserted ${result.inserted}, updated ${result.updated}`
        );
      }
    } catch (err) {
      console.warn(`  [info] no combined calendar for ${hostname}: ${(err as Error).message}`);
    }
  }

  return { schoolName: school.name, ok: true, errors };
}
