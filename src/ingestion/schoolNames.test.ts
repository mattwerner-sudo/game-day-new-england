import { describe, expect, it } from "vitest";
import { SCHOOLS_SEED } from "../db/seed/schools";
import { SCHOOL_NAME_ALIASES } from "./schoolAliases";
import { normalizeSchoolName, resolveSchool } from "./schoolNames";

const resolve = (raw: string) => resolveSchool(raw, SCHOOLS_SEED)?.name ?? null;

describe("resolveSchool", () => {
  // Every left-hand value is a real string from a school's feed.
  it.each([
    ["UMass", "University of Massachusetts Amherst"],
    ["UMass Dartmouth", "UMass Dartmouth"],
    ["Mass.-Boston", "University of Massachusetts Boston"],
    ["Maine", "University of Maine"],
    ["Maine Maritime", "Maine Maritime Academy"],
    ["New Hampshire", "University of New Hampshire"],
    ["Williams", "Williams College"],
    ["MIT", "Massachusetts Institute of Technology"],
    ["Providence", "Providence College"],
    ["Connecticut", "University of Connecticut"],
    ["Conn. College", "Connecticut College"],
    ["#9/#9 Quinnipiac", "Quinnipiac University"],
    ["Bridgewater St.", "Bridgewater State University"],
    ["Western New Eng.", "Western New England University"],
    ["Regis (Mass.)", "Regis College"],
    ["Saint Joseph (Conn.)", "University of Saint Joseph"],
    ["Saint Joseph's (Me.)", "Saint Joseph's College of Maine"],
    ["RIC", "Rhode Island College"],
    ["Trinity College (Conn.) (Game 1)", "Trinity College"],
    ["Wentworth", "Wentworth Institute of Technology"],
    ["Johnson & Wales (R.I.)", "Johnson & Wales University (Providence)"],
  ])("%s -> %s", (raw, expected) => {
    expect(resolve(raw)).toBe(expected);
  });

  it.each(["Iona", "RIT", "American", "Eastern University", "Saint Joseph's", "Boston", "Trinity (Texas)", "Wheaton College (Ill.)", "Ohio State", "TBD"])(
    "leaves %s unresolved",
    (raw) => {
      expect(resolve(raw)).toBeNull();
    }
  );

  it("has aliases that point at seeded schools and are already normalized", () => {
    const names = new Set<string>(SCHOOLS_SEED.map((s) => s.name));
    for (const [key, target] of Object.entries(SCHOOL_NAME_ALIASES)) {
      expect(names.has(target), target).toBe(true);
      expect(normalizeSchoolName(key)).toBe(key);
    }
  });
});
