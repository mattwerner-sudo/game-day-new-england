import { NextResponse } from "next/server";
import { getFilterOptions } from "@/db/queries";

/**
 * Public, unauthenticated - the deduped league/conference name list, same source the homepage's
 * League filter and /leagues (Section 55) already read. Trivial wrapper: getFilterOptions() is
 * already unstable_cache-wrapped at 300s.
 */
export async function GET(): Promise<Response> {
  const { leagues } = await getFilterOptions();

  return NextResponse.json(leagues, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300",
    },
  });
}
