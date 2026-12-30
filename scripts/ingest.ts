import { ilike, max } from "drizzle-orm";
import { db } from "../src/db/client";
import { feedHealth, schools } from "../src/db/schema";
import { School } from "../src/ingestion/sidearm/ingestSchool";
import { ingestOneSchool } from "../src/ingestion/ingestOneSchool";
import { runPool } from "../src/ingestion/concurrency";
import { CRON_PARALLEL_SCHOOLS, orderByStaleness } from "../src/ingestion/cronOrder";

async function loadSchool(nameFragment: string): Promise<School> {
  const rows = await db
    .select()
    .from(schools)
    .where(ilike(schools.name, `%${nameFragment}%`))
    .limit(1);
  if (!rows[0]) throw new Error(`No seeded school matches "${nameFragment}"`);
  return rows[0];
}

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === "--all") {
    // Stalest first, so an interrupted run picks up where it left off.
    const allSchools = await db.select().from(schools);
    const attempts = await db
      .select({ schoolId: feedHealth.schoolId, at: max(feedHealth.lastAttemptedAt) })
      .from(feedHealth)
      .groupBy(feedHealth.schoolId);
    const lastAttempted = new Map(attempts.flatMap((a) => (a.at ? [[a.schoolId, a.at] as const] : [])));
    await runPool(orderByStaleness(allSchools, lastAttempted), CRON_PARALLEL_SCHOOLS, () => true, async (school) => {
      try {
        await ingestOneSchool(school);
      } catch (err) {
        console.error(`  [error] ${school.name}: ${(err as Error).message}`);
      }
      console.log(`--- done: ${school.name}`);
    });
  } else {
    const [nameFragment, ...sportSlugs] = args;
    if (!nameFragment) {
      console.error("Usage: tsx scripts/ingest.ts <school-name-fragment> [sportSlug ...]");
      console.error("       tsx scripts/ingest.ts --all");
      process.exit(1);
    }
    const school = await loadSchool(nameFragment);
    await ingestOneSchool(school, sportSlugs);
  }

  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
