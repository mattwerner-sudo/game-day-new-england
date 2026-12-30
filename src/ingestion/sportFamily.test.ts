import { describe, expect, it } from "vitest";
import { sportFamily } from "./sportFamily";

describe("sportFamily", () => {
  it("treats naming variants as one sport", () => {
    expect(sportFamily("Swimming & Diving")).toBe(sportFamily("swimming"));
    expect(sportFamily("indoor track and field")).toBe(sportFamily("track and field"));
    expect(sportFamily("crew")).toBe(sportFamily("rowing"));
  });
  it("keeps different sports apart", () => {
    expect(sportFamily("ice hockey")).not.toBe(sportFamily("field hockey"));
    expect(sportFamily("basketball")).not.toBe(sportFamily("ice hockey"));
    expect(sportFamily("track and field")).not.toBe(sportFamily("cross country"));
  });
});
