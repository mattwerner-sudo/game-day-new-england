import { db } from "../src/db/client";
import { sql } from "drizzle-orm";

/**
 * One-time cleanup for Section 70's audit finding: 60 upcoming "ghost" game rows still carry
 * the pre-gender dedupe-key format (3 segments: date|home|away). All were created Aug 5-11
 * 2026, before the gender-key fix deployed (Section 35/37) - that cleanup only deleted
 * old-format rows with a confirmed replacement at the time, and some replacements only appeared
 * in later ingests, leaving these as visible duplicates (e.g. the same UMass-at-Harvard game
 * rendered twice on the homepage). Nothing creates 3-segment keys anymore, so this is a bounded
 * backlog, not a recurring job.
 *
 * Deletes ONLY ghosts with a confirmed twin: a row whose 4-segment dedupe_key extends the
 * ghost's key exactly (old key + "|" + gender) - same datetime + home + away, so provably the
 * same real game. A ghost with no twin might be the only record of a real game and is left
 * alone. Rows referenced by real user follows/alerts are skipped, same guard as reconcile.
 *
 * Dry run by default - pass --apply to delete.
 */
async function main() {
  const apply = process.argv.includes("--apply");

  const ghosts: { id: string; dedupe_key: string; start_datetime: string; twin_id: string }[] =
    await db.execute(sql`
      select g.id, g.dedupe_key, g.start_datetime, t.id as twin_id
      from events g
      join events t
        on t.type = 'game'
       and t.id <> g.id
       and t.dedupe_key like g.dedupe_key || '|%'
      where g.type = 'game'
        and array_length(string_to_array(g.dedupe_key, '|'), 1) = 3
        and not exists (select 1 from game_follows gf where gf.event_id = g.id)
        and not exists (select 1 from fan_alert_log al where al.event_id = g.id)
    `);

  console.log(`${apply ? "Applying" : "Dry run"}: ${ghosts.length} ghost row(s) with a confirmed twin`);
  for (const g of ghosts) {
    console.log(`  delete ${g.id} (${g.dedupe_key}) -> kept twin ${g.twin_id}`);
  }

  if (apply && ghosts.length > 0) {
    await db.execute(sql`
      delete from events g
      where g.type = 'game'
        and array_length(string_to_array(g.dedupe_key, '|'), 1) = 3
        and exists (
          select 1 from events t
          where t.type = 'game' and t.id <> g.id and t.dedupe_key like g.dedupe_key || '|%'
        )
        and not exists (select 1 from game_follows gf where gf.event_id = g.id)
        and not exists (select 1 from fan_alert_log al where al.event_id = g.id)
    `);
    console.log("Deleted.");
  } else if (!apply && ghosts.length > 0) {
    console.log("\nRun again with --apply to delete these.");
  }

  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
