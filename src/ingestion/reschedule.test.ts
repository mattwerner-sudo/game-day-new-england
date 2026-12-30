import { describe, expect, it } from "vitest";
import { orderByStaleness } from "./cronOrder";
import { icsDate } from "./icsDate";
import { parseIcsEvents } from "./sidearm/parse";
import { absoluteUrl } from "./presto/normalize";
import { pickRowToReschedule, rescheduleAction, RescheduleCandidate } from "./reschedule";

const row = (over: Partial<RescheduleCandidate> = {}): RescheduleCandidate => ({
  startDatetime: new Date("2027-01-09T21:00:00Z"),
  source: "sidearm",
  sourceEventId: "uid-1",
  sourceUrl: null,
  homeTeamId: "home",
  awayTeamId: "away",
  opponentNameRaw: null,
  ...over,
});
const incoming = { ...row(), startDatetime: new Date("2027-01-09T18:00:00Z") };

describe("pickRowToReschedule", () => {
  it("moves the row when the feed no longer lists its old time", () => {
    const old = row();
    expect(pickRowToReschedule([old], incoming, { feedStarts: [incoming.startDatetime] })).toBe(old);
  });

  it("leaves a doubleheader alone", () => {
    const first = row({ sourceEventId: "uid-0" });
    const feedStarts = [first.startDatetime, incoming.startDatetime];
    expect(pickRowToReschedule([first], incoming, { feedStarts })).toBeNull();
  });

  it("follows the same feed entry to another day, but not a different matchup", () => {
    const moved = row({ startDatetime: new Date("2027-01-02T21:00:00Z") });
    expect(pickRowToReschedule([moved], incoming, { feedStarts: [] })).toBe(moved);
    const other = row({ sourceEventId: "uid-9", awayTeamId: "someone-else" });
    expect(pickRowToReschedule([other], incoming, { feedStarts: [] })).toBeNull();
  });

  it("updates the same feed entry in place when only the resolved opponent changed", () => {
    const wrongSchool = row({ startDatetime: incoming.startDatetime, awayTeamId: "wrong-school" });
    expect(pickRowToReschedule([wrongSchool], incoming, { feedStarts: [incoming.startDatetime] })).toBe(wrongSchool);
  });

  it("picks the nearest of two unlisted rows", () => {
    const early = row({ sourceEventId: "a", startDatetime: new Date("2027-01-09T17:00:00Z") });
    const late = row({ sourceEventId: "b", startDatetime: new Date("2027-01-09T23:00:00Z") });
    expect(pickRowToReschedule([late, early], incoming, { feedStarts: [] })).toBe(early);
  });
});

describe("rescheduleAction", () => {
  const other = { ...incoming, sourceEventId: "uid-2" };
  const tba = new Date("2027-01-09T05:00:00Z");

  it("never replaces a real time with another entry's TBA", () => {
    expect(rescheduleAction(row(), { ...other, startDatetime: tba }, true)).toBe("keep-time");
  });

  it("lets either side fill in a TBA, and the host change a time", () => {
    expect(rescheduleAction(row({ startDatetime: tba }), other, false)).toBe("move");
    expect(rescheduleAction(row(), other, true)).toBe("move");
  });

  it("does not let the visitor override a time it didn't write", () => {
    expect(rescheduleAction(row(), other, false)).toBe("ignore-time");
    expect(rescheduleAction(row(), incoming, false)).toBe("move");
  });
});

describe("date-only ICS entries", () => {
  it("lands on Eastern midnight of the listed date in any server time zone", () => {
    const [game] = parseIcsEvents(
      "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART;VALUE=DATE:20270116\r\nSUMMARY:A vs B\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    );
    expect(game.start.toISOString()).toBe("2027-01-16T05:00:00.000Z");
  });

  it("passes timed entries through", () => {
    expect(icsDate(new Date("2027-01-16T23:00:00Z")).toISOString()).toBe("2027-01-16T23:00:00.000Z");
  });
});

describe("Presto URLs", () => {
  it("never doubles the host", () => {
    expect(absoluteUrl("https://ccsu.prestosports.com/x?a=1", "ccsubluedevils.com")).toBe(
      "https://ccsu.prestosports.com/x?a=1"
    );
    expect(absoluteUrl("/links/abc", "curryathletics.com")).toBe("https://curryathletics.com/links/abc");
    expect(absoluteUrl(null, "curryathletics.com")).toBeNull();
  });
});

describe("orderByStaleness", () => {
  it("puts never-attempted first, then oldest", () => {
    const last = new Map([
      ["a", new Date("2026-12-30")],
      ["b", new Date("2026-08-01")],
    ]);
    const ids = orderByStaleness([{ id: "a" }, { id: "b" }, { id: "c" }], last).map((s) => s.id);
    expect(ids).toEqual(["c", "b", "a"]);
  });
});
