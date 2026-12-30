import { EventDetail, WeekendEvent } from "@/db/queries";
import { isTimeTba } from "../db/dateRange";

/**
 * Explicit allowlist of public fields, not a raw pass-through of WeekendEvent - the underlying
 * row objects carry extra internal-only columns (e.g. homeSchoolWebsiteUrl/homeSchoolCmsPlatform,
 * used internally to resolve logoUrl) that ride along silently because TS's structural typing
 * doesn't strip untyped extra fields. Confirmed this leak for real by hitting the endpoint
 * directly before shipping it, not assumed safe (CLAUDE.md Section 58). Shared by every public
 * surface (REST v1, the MCP server) so this discipline lives in exactly one place.
 */
export function toPublicEvent(e: WeekendEvent) {
  return {
    id: e.id,
    type: e.type,
    sport: e.sport,
    gender: e.gender,
    season: e.season,
    division: e.division,
    startDatetime: e.startDatetime,
    // True when the school has published a date but no time (startDatetime is then midnight ET).
    timeTba: isTimeTba(new Date(e.startDatetime)),
    status: e.status,
    isExhibition: e.isExhibition,
    homeSchoolName: e.homeSchoolName,
    awaySchoolName: e.awaySchoolName,
    homeSchoolLogoUrl: e.homeSchoolLogoUrl,
    awaySchoolLogoUrl: e.awaySchoolLogoUrl,
    eventName: e.eventName,
    participatingSchoolNames: e.participatingSchoolNames,
    venueName: e.venueName,
    venueCity: e.venueCity,
    venueState: e.venueState,
    ticketUrl: e.ticketUrl,
    sourceUrl: e.sourceUrl,
    tvNetwork: e.tvNetwork,
    streamingVideoUrl: e.streamingVideoUrl,
    radioNetwork: e.radioNetwork,
    streamingAudioUrl: e.streamingAudioUrl,
  };
}

export type PublicEvent = ReturnType<typeof toPublicEvent>;

/**
 * Detail-page fields (score/boxscore/recap/resolved league+special-venue name) on top of the
 * base allowlist - same "explicit allowlist, not spread" discipline, extended for the single-
 * event endpoint/tool rather than growing the shared list-page allowlist (mirrors EventDetail's
 * own reasoning for staying a separate interface from WeekendEvent, Section 42).
 */
export function toPublicEventDetail(e: EventDetail) {
  return {
    ...toPublicEvent(e),
    homeLeague: e.homeLeague,
    awayLeague: e.awayLeague,
    specialVenueName: e.specialVenueName,
    homeScore: e.homeScore,
    awayScore: e.awayScore,
    boxscoreUrl: e.boxscoreUrl,
    recapText: e.recapText,
  };
}

export type PublicEventDetail = ReturnType<typeof toPublicEventDetail>;
