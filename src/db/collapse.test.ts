import { describe, expect, it } from "vitest";
import { collapseDuplicates } from "./collapse";

const game = (over: Record<string, unknown>) => ({
  type: "game",
  sport: "basketball",
  gender: "mens",
  startDatetime: new Date("2027-01-14T00:00:00Z"),
  homeSchoolName: "Plymouth State University",
  awaySchoolName: "University of Massachusetts Boston",
  venueName: "Foley Gymnasium",
  ticketUrl: null,
  streamingVideoUrl: null,
  sourceUrl: null,
  ...over,
});

describe("collapseDuplicates", () => {
  it("merges other spellings and swapped home/away, keeping the properly named row", () => {
    const proper = game({});
    const rows = [
      game({ awaySchoolName: "UMass-Boston" }),
      proper,
      game({ homeSchoolName: "University of Massachusetts Boston", awaySchoolName: "Plymouth State University", venueName: "TBD" }),
    ];
    expect(collapseDuplicates(rows)).toEqual([proper]);
  });

  it("drops a TBA copy of a timed game, but not in softball", () => {
    const tba = { startDatetime: new Date("2027-01-13T05:00:00Z") };
    expect(collapseDuplicates([game(tba), game({})])).toHaveLength(1);
    expect(collapseDuplicates([game({ ...tba, sport: "softball" }), game({ sport: "softball" })])).toHaveLength(2);
  });

  it("keeps different games and meets", () => {
    const rows = [game({}), game({ gender: "womens" }), game({ awaySchoolName: "Keene State College" }), game({ type: "special_event" })];
    expect(collapseDuplicates(rows)).toHaveLength(4);
  });
});
