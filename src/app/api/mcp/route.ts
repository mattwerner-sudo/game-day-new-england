import { z } from "zod";
import { createMcpHandler } from "mcp-handler";
import {
  getFilteredEvents,
  getEventById,
  DATE_RANGES,
  DateRange,
  EventFilters,
  NE_STATES,
  NE_TIME_ZONE,
  isTimeTba,
  parseDateParam,
} from "@/db/queries";
import { toPublicEvent, toPublicEventDetail, PublicEvent } from "@/lib/publicEvent";
import { findSchoolByName } from "@/ingestion/upsert";
import { trackEvent } from "@/lib/vemetric";

const GENDERS = ["mens", "womens", "coed"] as const;

/**
 * All three tools are pure lookups against our own database - no writes, nothing that reaches
 * outside this app. Set on every tool per both Anthropic's Connectors Directory requirement
 * (readOnlyHint/destructiveHint) and OpenAI's app-directory requirement (readOnlyHint/
 * openWorldHint/destructiveHint) - one shared object satisfies both, confirmed against the
 * installed SDK's own ToolAnnotationsSchema shape rather than guessed.
 */
const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

function summarizeEvents(events: PublicEvent[]): string {
  if (events.length === 0) return "No matching games found.";
  const lines = events.slice(0, 20).map((e) => {
    const start = new Date(e.startDatetime);
    const when = start.toLocaleString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      // Exactly-ET-midnight = no published kickoff time (isTimeTba) - date alone, not "12:00 AM".
      ...(isTimeTba(start) ? {} : { hour: "numeric" as const, minute: "2-digit" as const }),
      timeZone: NE_TIME_ZONE,
    });
    const title =
      e.type === "special_event"
        ? `${e.eventName} (${e.participatingSchoolNames.join(", ")})`
        : `${e.awaySchoolName ?? "TBD"} at ${e.homeSchoolName ?? "TBD"}`;
    const sport = `${e.gender === "womens" ? "Women's " : e.gender === "mens" ? "Men's " : ""}${e.sport}`;
    const where = e.venueName ? ` — ${e.venueName}${e.venueCity ? `, ${e.venueCity}` : ""}` : "";
    return `- ${when}: ${title} (${sport})${where} [id: ${e.id}]`;
  });
  const more = events.length > 20 ? `\n(+${events.length - 20} more)` : "";
  return lines.join("\n") + more;
}

/**
 * Public MCP server - Section 0.14/68's third discovery surface, a thin protocol adapter over
 * the exact same query layer the REST v1 API (../v1/*) and every page already use. No auth, no
 * API keys - matches the REST API's deliberate "stay free and open" posture. Unlike REST, an
 * LLM client can call a tool many times in one turn with no UI throttling it, so real volume is
 * tracked (McpToolCalled below) to inform rate-limiting decisions later rather than guessing.
 */
const handler = createMcpHandler(
  (server) => {
    server.registerTool(
      "search_games",
      {
        title: "Search New England college games",
        description:
          "Search New England college sporting events (games and multi-school meets) by date range, sport, school, league, division, state, or gender. Use for questions like 'what hockey games are on this weekend' or 'what's happening in Vermont next week'. Every varsity sport is covered, not just marquee ones - and both men's and women's programs.",
        inputSchema: z.object({
          range: z.enum(DATE_RANGES).default("weekend").describe("Date window to search within."),
          date: z.string().optional().describe("YYYY-MM-DD anchor date for the range, defaults to today."),
          sport: z.string().optional().describe("e.g. 'ice hockey', 'soccer', 'basketball'."),
          school: z.string().optional().describe("A school name, e.g. 'Amherst' or 'UMass Lowell' - partial names are matched."),
          league: z.string().optional().describe("Conference/league name, e.g. 'NESCAC', 'Hockey East'."),
          division: z.string().optional().describe("'D1', 'D2', or 'D3'."),
          state: z.enum(NE_STATES).optional(),
          gender: z.enum(GENDERS).optional(),
        }),
        outputSchema: z.object({ events: z.array(z.record(z.string(), z.unknown())) }),
        annotations: READ_ONLY_ANNOTATIONS,
      },
      async ({ range, date, sport, school, league, division, state, gender }) => {
        trackEvent("McpToolCalled", "anonymous", { tool: "search_games" });

        const filters: EventFilters = { sport, league, division, state, gender };
        if (school) {
          const match = await findSchoolByName(school);
          if (!match) {
            return {
              content: [{ type: "text", text: `No school matching "${school}" found.` }],
              isError: true,
            };
          }
          filters.schoolId = match.id;
        }

        const events = await getFilteredEvents(range as DateRange, filters, parseDateParam(date));
        const publicEvents = events.map(toPublicEvent);

        return {
          content: [{ type: "text", text: summarizeEvents(publicEvents) }],
          structuredContent: { events: publicEvents },
        };
      }
    );

    server.registerTool(
      "get_school_schedule",
      {
        title: "Get a school's upcoming schedule",
        description:
          "Get the full upcoming schedule (all sports, next ~5 months) for one New England college. Use when the question is about a specific school, e.g. 'when does Amherst play next' or 'what's on Bowdoin's schedule'.",
        inputSchema: z.object({
          school: z.string().describe("A school name, e.g. 'Amherst' or 'UMass Lowell' - partial names are matched."),
        }),
        outputSchema: z.object({ events: z.array(z.record(z.string(), z.unknown())) }),
        annotations: READ_ONLY_ANNOTATIONS,
      },
      async ({ school }) => {
        trackEvent("McpToolCalled", "anonymous", { tool: "get_school_schedule" });

        const match = await findSchoolByName(school);
        if (!match) {
          return {
            content: [{ type: "text", text: `No school matching "${school}" found.` }],
            isError: true,
          };
        }

        const events = await getFilteredEvents("season", { schoolId: match.id });
        const publicEvents = events.map(toPublicEvent);

        return {
          content: [{ type: "text", text: `${match.name}:\n${summarizeEvents(publicEvents)}` }],
          structuredContent: { events: publicEvents },
        };
      }
    );

    server.registerTool(
      "get_event_details",
      {
        title: "Get details for one game",
        description:
          "Get full details for a single game or event by id, including ticket link, streaming/TV info, final score and recap if the game is over. Use after search_games or get_school_schedule to answer a follow-up question like 'can I watch it' or 'is there a link to buy tickets' - pass the [id: ...] value from that tool's result.",
        inputSchema: z.object({
          eventId: z.string().describe("The event id, from a prior search_games or get_school_schedule result."),
        }),
        outputSchema: z.object({ event: z.record(z.string(), z.unknown()) }),
        annotations: READ_ONLY_ANNOTATIONS,
      },
      async ({ eventId }) => {
        trackEvent("McpToolCalled", "anonymous", { tool: "get_event_details" });

        const event = await getEventById(eventId);
        if (!event) {
          return {
            content: [{ type: "text", text: `No event found with id "${eventId}".` }],
            isError: true,
          };
        }

        const publicEvent = toPublicEventDetail(event);
        const parts = [
          publicEvent.type === "special_event"
            ? `${publicEvent.eventName} (${publicEvent.participatingSchoolNames.join(", ")})`
            : `${publicEvent.awaySchoolName ?? "TBD"} at ${publicEvent.homeSchoolName ?? "TBD"}`,
          publicEvent.status === "final" && publicEvent.homeScore !== null && publicEvent.awayScore !== null
            ? `Final: ${publicEvent.awayScore}-${publicEvent.homeScore}${publicEvent.recapText ? `. ${publicEvent.recapText}` : ""}`
            : null,
          publicEvent.ticketUrl ? `Tickets: ${publicEvent.ticketUrl}` : null,
          publicEvent.streamingVideoUrl ? `Watch: ${publicEvent.streamingVideoUrl}` : null,
          publicEvent.tvNetwork ? `TV: ${publicEvent.tvNetwork}` : null,
        ].filter(Boolean);

        return {
          content: [{ type: "text", text: parts.join("\n") }],
          structuredContent: { event: publicEvent },
        };
      }
    );
  },
  { serverInfo: { name: "game-day-new-england", version: "1.0.0" } }
);

export { handler as GET, handler as POST };
