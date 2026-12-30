import ical, { VEvent } from "node-ical";
import { icsDate } from "../icsDate";

export interface RawIcsGame {
  uid: string;
  summary: string;
  start: Date;
  end: Date | null;
  location: string | null;
  description: string | null;
  url: string | null;
}

function isVEvent(entry: unknown): entry is VEvent {
  return !!entry && typeof entry === "object" && (entry as { type?: string }).type === "VEVENT";
}

/** Parse raw iCalendar text into the VEVENT entries, skipping timezone/other components. */
export function parseIcsEvents(icsText: string): RawIcsGame[] {
  const parsed = ical.sync.parseICS(icsText);
  const games: RawIcsGame[] = [];

  for (const entry of Object.values(parsed)) {
    if (!isVEvent(entry)) continue;
    if (!entry.start || !entry.summary) continue;

    games.push({
      uid: entry.uid,
      summary: String(entry.summary),
      start: icsDate(entry.start),
      end: entry.end ? icsDate(entry.end) : null,
      location: entry.location ? String(entry.location) : null,
      description: entry.description ? String(entry.description) : null,
      // SIDEARM HTML-entity-escapes the "&" in game_id=...&sport_id=... query strings.
      url: entry.url ? String(entry.url).replace(/&amp;/g, "&") : null,
    });
  }

  return games;
}
