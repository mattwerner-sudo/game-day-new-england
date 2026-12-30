/**
 * Two schools often name one sport differently ("swimming" / "swimming and diving", "indoor
 * track and field" / "track and field", "crew" / "rowing"). Compare by family so the same meet
 * stays one row, while genuinely different sports (hockey / basketball) still stay apart.
 */
export function sportFamily(sport: string): string {
  const s = sport
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/\b(indoor|outdoor)\b/g, "")
    .replace(/\band diving\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return s === "crew" ? "rowing" : s;
}
