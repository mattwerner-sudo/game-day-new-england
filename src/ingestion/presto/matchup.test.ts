import { describe, expect, it } from "vitest";
import { parsePrestoLocation, parsePrestoMatchup } from "./normalize";

describe("parsePrestoMatchup", () => {
  it("keeps both names of a vs title, so a school is never listed against itself", () => {
    const m = parsePrestoMatchup("(Men's Basketball) Framingham St. vs. Fitchburg St.", true)!;
    expect([m.opponentName, m.otherName]).toEqual(["Fitchburg St.", "Framingham St."]);
  });
});

describe("parsePrestoLocation", () => {
  it("takes city and state from the end of a street address", () => {
    expect(parsePrestoLocation("Canton Ice House, 65 North Street, Canton, MA")).toMatchObject({ city: "Canton", state: "MA" });
  });
});
