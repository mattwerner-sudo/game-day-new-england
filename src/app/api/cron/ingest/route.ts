import { NextResponse } from "next/server";
import { max } from "drizzle-orm";
import { db } from "@/db/client";
import { feedHealth, schools } from "@/db/schema";
import { runPool } from "@/ingestion/concurrency";
import { CRON_PARALLEL_SCHOOLS, CRON_TIME_BUDGET_MS, orderByStaleness } from "@/ingestion/cronOrder";
import { ingestOneSchool } from "@/ingestion/ingestOneSchool";

// Highest duration Vercel allows on a Pro plan (Hobby caps lower and will just cut this off
// early - see the comment below on why that's an acceptable, self-healing failure mode, not a
// bug to design around here).
export const maxDuration = 300;

/**
 * Vercel Cron target (see vercel.json) - closes CLAUDE.md Section 0.3's standing gap that
 * nothing in this repo runs on its own; ingestion has been human-triggered via
 * `scripts/ingest.ts --all` this entire project. Reuses the exact same ingestOneSchool() the
 * CLI script calls - not a separate, drift-prone reimplementation.
 *
 * A full run doesn't fit in one invocation, so each run takes the stalest schools first and
 * stops before the time limit (see cronOrder.ts). Ingestion is idempotent, so what's left is
 * picked up next time.
 */
export async function GET(request: Request): Promise<Response> {
  const authHeader = request.headers.get("authorization");
  if (process.env.CRON_SECRET) {
    if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
      return new NextResponse("Unauthorized", { status: 401 });
    }
  } else {
    // No CRON_SECRET set (local dev only - always set it in Vercel's env vars) - an
    // unauthenticated version of this endpoint would let anyone trigger a full ingestion run
    // against every school's real site plus Neon, which is a real abuse/cost vector, not a
    // theoretical one.
    console.warn("[cron/ingest] CRON_SECRET not set - refusing to run outside local dev");
    if (process.env.NODE_ENV === "production") {
      return new NextResponse("CRON_SECRET not configured", { status: 500 });
    }
  }

  const allSchools = await db.select().from(schools);
  const attempts = await db
    .select({ schoolId: feedHealth.schoolId, at: max(feedHealth.lastAttemptedAt) })
    .from(feedHealth)
    .groupBy(feedHealth.schoolId);
  const lastAttempted = new Map(attempts.flatMap((a) => (a.at ? [[a.schoolId, a.at] as const] : [])));

  const startedAt = Date.now();
  // Each school is its own website, so reading several at once is no extra load on any of them.
  const results = await runPool(
    orderByStaleness(allSchools, lastAttempted),
    CRON_PARALLEL_SCHOOLS,
    () => Date.now() - startedAt < CRON_TIME_BUDGET_MS,
    (school) => ingestOneSchool(school)
  );

  const failed = results.filter((r) => !r.ok);
  const withPartialErrors = results.filter((r) => r.ok && r.errors.length > 0);

  return NextResponse.json({
    schoolsProcessed: results.length,
    totalSchools: allSchools.length,
    fullyFailed: failed.map((r) => r.schoolName),
    partialErrors: withPartialErrors.map((r) => ({ school: r.schoolName, errors: r.errors })),
  });
}
