import { NextResponse } from "next/server";
import { reconcileOrphanedOpponents } from "@/ingestion/reconcile";

export const maxDuration = 300;

/**
 * Vercel Cron target (see vercel.json) - runs daily an hour after the ingest cron, closing the
 * drift CLAUDE.md Section 69's audit quantified: 293 duplicate pairs re-accumulated in the days
 * after Section 53's one-time reconciliation converged to 0, because daily cron ingests keep
 * creating name-variant orphans and nothing ran scripts/reconcile.ts automatically. Deliberately
 * a SEPARATE route rather than a step appended to /api/cron/ingest: that route's own documented
 * failure mode is being cut off by maxDuration partway through the ~100-school loop, so any code
 * after that loop might never execute - a second scheduled route always fires.
 *
 * Auto-applying (not dry-run) is safe by the same guarantees Section 53 established: an orphan
 * is only deleted when a confirmed resolved duplicate of the same real game exists (opponent
 * raw-text must name the other side, the check that killed the multi-team-meet false-positive
 * class), rows referenced by real user follows/alerts are skipped and reported instead of
 * deleted, and any non-null fields the kept row lacks are merged over first.
 *
 * `?dryRun=1` computes and returns the plan without writes - used for verification.
 */
export async function GET(request: Request): Promise<Response> {
  const authHeader = request.headers.get("authorization");
  if (process.env.CRON_SECRET) {
    if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
      return new NextResponse("Unauthorized", { status: 401 });
    }
  } else {
    // Same fail-closed posture as /api/cron/ingest - an unauthenticated version would let
    // anyone trigger production-data deletes on demand.
    console.warn("[cron/reconcile] CRON_SECRET not set - refusing to run outside local dev");
    if (process.env.NODE_ENV === "production") {
      return new NextResponse("CRON_SECRET not configured", { status: 500 });
    }
  }

  const dryRun = new URL(request.url).searchParams.get("dryRun") === "1";
  const result = await reconcileOrphanedOpponents({ dryRun });

  return NextResponse.json({
    dryRun,
    mergedPairs: result.merged.length,
    merged: result.merged,
    skippedFollowed: result.skippedFollowed,
    skippedConcurrent: result.skippedConcurrent,
  });
}
