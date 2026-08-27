import { NextResponse } from "next/server";
import { getFilteredEvents, isDateRange, parseDateParam, DateRange, EventFilters } from "@/db/queries";
import { toPublicEvent } from "@/lib/publicEvent";

/**
 * Public, unauthenticated, read-only - v1 of the small JSON API scoped in CLAUDE.md Section
 * 0.12, built now as the data source the Chrome extension (Section 0.10) needs (a popup can't
 * run this app's own server-rendering, it needs structured data to fetch). Mirrors the
 * homepage's own filter surface exactly (same EventFilters/DateRange this app already uses
 * internally) rather than inventing a second filter vocabulary. CORS is wide open (`*`) since
 * this is the same data already publicly rendered on every event/school/league page - nothing
 * here is sensitive, and an extension's `chrome-extension://` origin has no fixed value to
 * allowlist anyway.
 */
export async function GET(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);

  const rangeParam = searchParams.get("range") ?? "weekend";
  const range: DateRange = isDateRange(rangeParam) ? rangeParam : "weekend";
  const anchorDate = parseDateParam(searchParams.get("date") ?? undefined);

  const filters: EventFilters = {
    division: searchParams.get("division") ?? undefined,
    state: searchParams.get("state") ?? undefined,
    schoolId: searchParams.get("school") ?? undefined,
    sport: searchParams.get("sport") ?? undefined,
    league: searchParams.get("league") ?? undefined,
  };

  const events = await getFilteredEvents(range, filters, anchorDate);

  return NextResponse.json(events.map(toPublicEvent), {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=60",
    },
  });
}
