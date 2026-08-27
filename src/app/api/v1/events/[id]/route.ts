import { NextResponse } from "next/server";
import { getEventById } from "@/db/queries";
import { toPublicEventDetail } from "@/lib/publicEvent";

/**
 * Single-event detail - v1's list endpoint (../route.ts) intentionally omits score/boxscore/
 * recap/resolved-league fields (Section 42's list-payload discipline), so a caller that already
 * has an id from search_games/list needs this to get ticket/streaming/score detail. Also what
 * the MCP server's get_event_details tool wraps.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const event = await getEventById(id);

  if (!event) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  return NextResponse.json(toPublicEventDetail(event), {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=60",
    },
  });
}
