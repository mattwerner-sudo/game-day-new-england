import { describe, expect, it } from "vitest";
import { parsePrestoMatchup } from "./normalize";

describe("parsePrestoMatchup", () => {
  it("keeps both names of a vs title, so a school is never listed against itself", () => {
    const m = parsePrestoMatchup("(Men's Basketball) Framingham St. vs. Fitchburg St.", true)!;
    expect([m.opponentName, m.otherName]).toEqual(["Fitchburg St.", "Framingham St."]);
  });
});
