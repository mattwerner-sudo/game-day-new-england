import { reconcileOrphanedOpponents } from "../src/ingestion/reconcile";

/**
 * Manual entry point for the same reconciliation the daily cron now runs automatically
 * (src/app/api/cron/reconcile/route.ts, added after Section 69's audit found 293 pairs of
 * cron-ingest drift) - still useful for an immediate pass right after onboarding a new school
 * rather than waiting for the nightly run. See src/ingestion/reconcile.ts and CLAUDE.md
 * Section 53 for the full root cause.
 *
 * Defaults to a dry run (prints the plan, no writes) - pass --apply to actually merge/delete.
 */
async function main() {
  const apply = process.argv.includes("--apply");
  const result = await reconcileOrphanedOpponents({ dryRun: !apply });

  console.log(`${apply ? "Applied" : "Dry run"}: ${result.merged.length} duplicate pair(s) found`);
  for (const m of result.merged) {
    const fields = m.mergedFields.length > 0 ? ` (merged: ${m.mergedFields.join(", ")})` : "";
    console.log(`  keep ${m.keptId}, delete ${m.deletedId}${fields}`);
  }

  if (result.skippedFollowed.length > 0) {
    console.log(`\n${result.skippedFollowed.length} skipped (real user data references the orphan row):`);
    for (const s of result.skippedFollowed) {
      console.log(`  ${s.orphanId}: ${s.reason}`);
    }
  }

  if (result.skippedConcurrent.length > 0) {
    console.log(
      `\n${result.skippedConcurrent.length} skipped (row deleted by a concurrent process mid-run - safe, next run picks up anything real)`
    );
  }

  if (!apply && result.merged.length > 0) {
    console.log("\nRun again with --apply to actually merge and delete these.");
  }

  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
