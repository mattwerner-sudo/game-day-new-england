/**
 * Deletes event rows that scripts/audit_feeds.py found superseded: no school feed lists them, and
 * the same matchup on the same day has another row that a feed does confirm.
 *
 *   python3 scripts/audit_feeds.py --refresh --refresh-api --work-dir /tmp/gdne-audit
 *   npx tsx scripts/cleanup-superseded.ts /tmp/gdne-audit/superseded.json           # dry run
 *   npx tsx scripts/cleanup-superseded.ts /tmp/gdne-audit/superseded.json --apply
 *
 * Uses DATABASE_URL if set. Rows a fan has followed or been alerted about are left alone.
 */
import { readFileSync } from "fs";
import { eq } from "drizzle-orm";
import { db } from "../src/db/client";
import { events, fanAlertLog, gameFollows } from "../src/db/schema";

async function main() {
  const [file, flag] = process.argv.slice(2);
  if (!file) {
    console.error("Usage: tsx scripts/cleanup-superseded.ts <superseded.json> [--apply]");
    process.exit(1);
  }
  const apply = flag === "--apply";
  const rows: { id: string; remove: string; keep: string }[] = JSON.parse(readFileSync(file, "utf8"));

  let count = 0;
  for (const row of rows) {
    const [follows, alerts] = await Promise.all([
      db.select().from(gameFollows).where(eq(gameFollows.eventId, row.id)),
      db.select().from(fanAlertLog).where(eq(fanAlertLog.eventId, row.id)),
    ]);
    if (follows.length || alerts.length) {
      console.log(`SKIP (followed or alerted) ${row.id} ${row.remove}`);
      continue;
    }
    console.log(`${apply ? "DELETE" : "would delete"} ${row.remove}\n    keeping ${row.keep}`);
    if (apply) await db.delete(events).where(eq(events.id, row.id));
    count++;
  }
  console.log(`${count} row(s) ${apply ? "deleted" : "would be deleted - re-run with --apply"}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
