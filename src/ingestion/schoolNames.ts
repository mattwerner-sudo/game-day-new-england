import { SCHOOL_NAME_ALIASES } from "./schoolAliases";

/**
 * Strict opponent-name resolution. Replaces the old `ILIKE '%name%'` substring match, which put
 * the wrong school on real games: "UMass" -> UMass Dartmouth, "Maine" -> Maine Maritime,
 * "Williams" -> Roger Williams, "MIT" -> Mitchell, "Iona" -> American International (it is a
 * substring of "Internat-iona-l"), "RIT" -> Maine Maritime.
 *
 * A feed name now resolves only by (1) the school's full name, (2) an explicit alias, or (3) the
 * name minus "University"/"College"/"Academy" when exactly one seeded school has that short form. Anything
 * else stays unresolved and is shown as the feed wrote it - a raw name is better than a wrong one.
 */
export interface NamedSchool {
  name: string;
  state: string;
}

// Short forms that could mean a school we don't have (or two we do).
const AMBIGUOUS = new Set(["boston", "saint joseph", "saint josephs", "new england", "american"]);

const STATE_QUALIFIERS: Record<string, string> = {
  ma: "MA", mass: "MA", massachusetts: "MA", me: "ME", maine: "ME", ct: "CT", conn: "CT",
  connecticut: "CT", nh: "NH", ri: "RI", vt: "VT", vermont: "VT", ny: "NY", pa: "PA",
  ill: "IL", tex: "TX", texas: "TX", tx: "TX", va: "VA", md: "MD", nj: "NJ", li: "NY",
};

/** Lowercase, expand the abbreviations feeds use, drop punctuation. */
export function normalizeSchoolName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/\beng\./g, "england")
    .replace(/\bconn\./g, "connecticut")
    .replace(/\bmass\./g, "massachusetts")
    .replace(/\bu\.s\./g, "us")
    .replace(/\bst\.?$/, "state")
    .replace(/^st\.?\s/, "saint ")
    .replace(/[^a-z0-9&]+/g, " ")
    .trim();
}

/** Strip rankings, bracketed notes, exhibition and game-number tags that feeds bolt on. */
export function cleanOpponentName(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/^\s*(?:(?:#|no\.\s*)\d+(?:\/#?\d+)?|\((?:rv|\d+)\)|rv)\s+/i, "")
    .replace(/\s*\((?:exh\.?|exhibition|exbh\.?|scrimmage|game \d+|dh|rv)\)/gi, "")
    .replace(/\s+/g, " ")
    .replace(/[\s*^+%]+$/, "")
    .trim();
}

function shortForm(fullName: string): string {
  return normalizeSchoolName(
    fullName.replace(/^University of /i, "").replace(/\s+(University|College|Academy)$/i, "")
  );
}

export function resolveSchool<T extends NamedSchool>(raw: string, schools: readonly T[]): T | null {
  const cleaned = cleanOpponentName(raw);
  const key = normalizeSchoolName(cleaned);
  if (!key) return null;

  const byName = (name: string) => schools.find((s) => s.name === name) ?? null;

  const full = schools.find((s) => normalizeSchoolName(s.name) === key);
  if (full) return full;

  const alias = SCHOOL_NAME_ALIASES[key];
  if (alias) return byName(alias);

  if (!AMBIGUOUS.has(key)) {
    const short = schools.filter((s) => shortForm(s.name) === key);
    if (short.length === 1) return short[0];
  }

  // "Regis (Mass.)", "Thomas (ME)": the state picks the school - and "Wheaton (Ill.)" must not
  // resolve to Wheaton College in Massachusetts.
  const qualified = cleaned.match(/^(.+?)\s*\(([^()]+)\)$/);
  if (qualified) {
    const state = STATE_QUALIFIERS[qualified[2].toLowerCase().replace(/[^a-z]/g, "")];
    if (!state) return null;
    const base = normalizeSchoolName(qualified[1]);
    const aliased = SCHOOL_NAME_ALIASES[base];
    const matches = schools.filter(
      (s) =>
        s.state === state &&
        (normalizeSchoolName(s.name) === base ||
          s.name === aliased ||
          shortForm(s.name) === base ||
          // "Saint Joseph (Conn.)" / "Saint Joseph's (Me.)" - one per state
          (/^saint josephs?$/.test(base) && /saint joseph/i.test(s.name)))
    );
    return matches.length === 1 ? matches[0] : null;
  }

  return null;
}
