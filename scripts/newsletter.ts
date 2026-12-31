/**
 * Weekly newsletter generator. Writes one paste-into-beehiiv HTML file for a Fri-Sun weekend.
 *
 *   npx tsx scripts/newsletter.ts 2027-01-08     (the Friday)
 *
 * The game list comes straight from every school's own full calendar feed, NOT from our
 * database. An earlier version filtered database rows and capped each state, and a review found
 * it was missing about half the weekend, every Sunday game included. The public API is only used
 * to fill in per-game ticket links we captured from schedule pages.
 *
 * Writes only facts. No records, rankings or player names, and no "free admission" claims,
 * since we don't capture prices.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { getRangeWindow, isTimeTba, NE_STATES, NE_TIME_ZONE, parseDateParam } from "../src/db/dateRange";
import { SCHOOLS_SEED } from "../src/db/seed/schools";
import { parseIcsEvents, RawIcsGame } from "../src/ingestion/sidearm/parse";
import { parseLocation, parseMatchup, parseStreamingInfo, parseTicketUrl, looksLikeMeetName } from "../src/ingestion/sidearm/normalize";
import { getTeamOverride } from "../src/ingestion/sidearm/conferenceOverrides";
import { parsePrestoMatchup } from "../src/ingestion/presto/normalize";
import { fetchPrestoIcsFeed } from "../src/ingestion/presto/feed";
import { withTicketAffiliateTag } from "../src/lib/affiliate";
import { getSchoolLogoUrl } from "../src/lib/schoolLogo";

const SITE = "https://game-day-new-england.vercel.app";
const UA = "Mozilla/5.0 (compatible; gdne-newsletter/1.0)";
const STATES = [["MA", "Massachusetts"], ["CT", "Connecticut"], ["RI", "Rhode Island"], ["NH", "New Hampshire"], ["VT", "Vermont"], ["ME", "Maine"]] as const;
// Division II and III games shown per state, inside the overall per-state cap.
const SMALL_PER_STATE = 2;
/** Gmail clips mail around 102 KB, hiding the unsubscribe footer; long state lists get us there. */
const MAX_PER_STATE = 10;
const WOMENS_COLLEGES = new Set(["Smith College", "Wellesley College", "Mount Holyoke College", "Simmons University"]);
// Hockey leagues the site's conference overrides don't carry. NEWHA is Division I-level women's
// hockey (2026-27 members per newhaonline.com), even though most members are D2 schools.
const HOCKEY: Record<string, { conference: string; division: string }> = {};
for (const s of ["Assumption University", "Franklin Pierce University", "Post University", "Sacred Heart University", "Saint Anselm College", "Saint Michael's College", "Stonehill College"])
  HOCKEY[`${s}|womens`] = { conference: "NEWHA", division: "D1" };
for (const s of ["Brown University", "Dartmouth College", "Harvard University", "Yale University", "Quinnipiac University"])
  for (const g of ["mens", "womens"]) HOCKEY[`${s}|${g}`] = { conference: "ECAC Hockey", division: "D1" };
HOCKEY["College of the Holy Cross|womens"] = { conference: "Hockey East", division: "D1" };
HOCKEY["College of the Holy Cross|mens"] = { conference: "Atlantic Hockey America", division: "D1" };
// Editorial: the biggest Hockey East draws, used only to rank the featured picks.
const BIG_HOCKEY = new Set(["Boston University", "Boston College", "University of Massachusetts Amherst", "University of Maine", "Providence College", "University of Connecticut"]);
const RIVALRIES: [string, string, string][] = [
  ["Amherst", "Williams", "Little Three"],
  ["Amherst", "Wesleyan", "Little Three"],
  ["Williams", "Wesleyan", "Little Three"],
  ["Bowdoin", "Colby", "Colby-Bates-Bowdoin"],
  ["Bowdoin", "Bates", "Colby-Bates-Bowdoin"],
  ["Colby", "Bates", "Colby-Bates-Bowdoin"],
  ["Middlebury", "Norwich", "Vermont rivals"],
  ["New Hampshire", "Maine", "New Hampshire-Maine"],
  ["Boston College", "Boston University", "Battle of Comm Ave"],
  ["Harvard", "Yale", "Harvard-Yale"],
];
// Feed short forms that stripping "University of"/"College" can't resolve.
const SHORT_NAMES: Record<string, string> = { umass: "University of Massachusetts Amherst", uconn: "University of Connecticut" };
// Out-of-region opponents we don't cover, by their official athletics site (logos only).
const VISITORS: Record<string, string> = { Colgate: "https://colgateathletics.com", Princeton: "https://goprincetontigers.com", Cornell: "https://cornellbigred.com" };

/** Hand-checked copy for one issue: newsletter/editorial/<send date>.json. Every blurb carries its sources. */
interface Editorial {
  intro?: string;
  subjects?: string[];
  picks?: Record<string, { blurb: string; sources: string[]; ticket?: string }>;
}
const loadEditorial = (date: string): Editorial => {
  const file = `newsletter/editorial/${date}.json`;
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
};

interface School { name: string; websiteUrl: string; cmsPlatform?: string; division?: string; conference?: string; state?: string }

export interface Game {
  host: string; opponent: string; opponentSchool: School | null; sport: string; gender: "mens" | "womens";
  division: string; conference: string; start: Date; venue: string | null; city: string | null; state: string;
  ticket: string | null; stream: string | null; info: string; exhibition: boolean;
  rivalry: string | null; series: boolean; score: number; timeDisputed?: boolean; logos?: { src: string; name: string }[];
}

const leagueOf = (school: string, sport: string, gender: string) =>
  (sport === "ice hockey" ? HOCKEY[`${school}|${gender}`] : undefined) ?? getTeamOverride(school, sport, gender);

const normalize = (name: string) => name.toLowerCase().replace(/\s*\(.*\)$/, "").replace(/-/g, " ").trim();

/** Strict on purpose: an unsure match gets no logo rather than another school's. */
export function findSchool(name: string, schools: readonly School[]): School | null {
  if (VISITORS[name]) return { name, websiteUrl: VISITORS[name], cmsPlatform: "sidearm" };
  const wanted = normalize(SHORT_NAMES[normalize(name)] ?? name);
  const exact = schools.find((s) => normalize(s.name) === wanted);
  if (exact) return exact;
  const short = schools.filter((s) => normalize(s.name).replace(/^university of /, "").replace(/ (college|university)$/, "") === wanted);
  return short.length === 1 ? short[0] : null;
}

/** Strips poll rankings in the shapes feeds use: "#5", "No. 5", "(20)", "(RV)", "#5/6". */
const clean = (name: string) =>
  name
    .replace(/^(\((#|No\.\s*)?(\d+|RV)(\/(#|No\.\s*)?(\d+|RV))?\)|(#|No\.\s*)(\d+|RV)(\/(#|No\.\s*)?(\d+|RV))?)\s+/i, "")
    .replace(/\s*\*+$/, "")
    .trim();

/** Handles "Women's Ice Hockey", "M-Basketball", and bare "Hockey" / "#13 Basketball". */
function sportOf(summary: string, school: string): { sport: string; gender: "mens" | "womens" } | null {
  const before = summary.split(/\s+(?:vs\.?|at)\s+/i)[0];
  if (/\b(JV|junior varsity|club|field hockey)\b/i.test(before)) return null;
  if (/\bFootball$/i.test(before.trim())) return { sport: "football", gender: "mens" };
  const m = before.match(/\b(Men's |Women's |M-|W-)?(?:#\d+ )?(Ice Hockey|Hockey|Basketball|Soccer|Lacrosse)\b/i);
  if (!m) return null;
  const sport = m[2].toLowerCase() === "hockey" ? "ice hockey" : m[2].toLowerCase();
  const prefix = (m[1] ?? "").toLowerCase();
  if (prefix) return { sport, gender: prefix.startsWith("w") ? "womens" : "mens" };
  if (WOMENS_COLLEGES.has(school)) return { sport, gender: "womens" };
  // UMass Amherst's only ice hockey team is the men's, and its feed just says "Hockey".
  if (school === "University of Massachusetts Amherst" && sport === "ice hockey") return { sport, gender: "mens" };
  return null;
}

/** Drops links that aren't this game: ESPN's front/search pages and season-ticket sales pages. */
const gameStream = (url: string | null) =>
  url && url.startsWith("http") && !/espn\.com\/(where|search|watch\/schedule|watch\/?(\?[^/]*)?$)/i.test(url) ? url : null;
function gameTicket(url: string | null): string | null {
  if (!url || !url.startsWith("http") || /season(?!_code)|\/combo\/|SEA(\?|$)/.test(url)) return null;
  const clean = new URL(url);
  // Some feeds paste links that still carry the copier's Google Analytics ids.
  for (const key of [...clean.searchParams.keys()]) if (/^_g/.test(key)) clean.searchParams.delete(key);
  return clean.toString();
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.text();
}

const CACHE = "newsletter/.cache";
const CACHE_HOURS = 6;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
// PrestoSports sites share one host and start challenging rapid requests, so fetch them one at a time.
let prestoQueue: Promise<unknown> = Promise.resolve();

async function download(school: School): Promise<string> {
  const host = new URL(school.websiteUrl).hostname;
  if (school.cmsPlatform === "presto") {
    const next = prestoQueue.then(() => sleep(2000)).then(() => fetchPrestoIcsFeed(host));
    prestoQueue = next.catch(() => {});
    return next;
  }
  const url = `https://${host}/calendar.ashx/calendar.ics`;
  const text = await fetchText(url).catch(async () => {
    await sleep(5000);
    return fetchText(url);
  });
  if (!text.includes("BEGIN:VCALENDAR")) throw new Error("not a calendar");
  return text;
}

/** Saved for a few hours so re-running the generator doesn't hit ~100 school sites again. */
async function schoolFeed(school: School): Promise<RawIcsGame[]> {
  const file = `${CACHE}/${new URL(school.websiteUrl).hostname}.ics`;
  try {
    if (Date.now() - statSync(file).mtimeMs < CACHE_HOURS * 3_600_000) return parseIcsEvents(readFileSync(file, "utf8"));
  } catch {
    // not cached yet
  }
  const text = await download(school);
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(file, text);
  return parseIcsEvents(text);
}

/** Per-game ticket links we captured from schedule pages, keyed by the school's own game id. */
async function storedTickets(day: string): Promise<Map<string, string>> {
  const rows: { sourceUrl: string | null; ticketUrl: string | null }[] = JSON.parse(
    await fetchText(`${SITE}/api/v1/events?range=weekend&date=${day}`)
  );
  const map = new Map<string, string>();
  for (const r of rows) {
    const id = r.sourceUrl?.match(/game_id=(\d+)/)?.[1];
    if (id && r.ticketUrl) map.set(id, r.ticketUrl);
  }
  return map;
}

// "University of Maine at Farmington Women's ... vs X" must not split at the "at" in the name.
const shield = (text: string) => text.replace(/Maine at (Farmington|Presque Isle|Fort Kent|Augusta)/g, "Maine@$1");
const unshield = (text: string) => text.replace(/Maine@/g, "Maine at ");

/** A game as one school lists it. `isHome` false means a visitor's listing, used to check times. */
function toGame(school: School, raw: RawIcsGame, tickets: Map<string, string>): (Game & { isHome: boolean }) | null {
  const summary = shield(raw.summary);
  const kind = sportOf(summary, school.name);
  if (!kind || /cancel|postpone|\bppd\b/i.test(raw.summary)) return null;
  const presto = school.cmsPlatform === "presto";
  let matchup = presto ? parsePrestoMatchup(summary, Boolean(raw.location)) : parseMatchup(summary);
  if (!matchup) return null;
  // Some schools write home games "Them vs. Us" with a location (see presto/ingestSchool.ts).
  if ("otherName" in matchup && matchup.otherName) {
    if (findSchool(unshield(clean(matchup.opponentName)), SCHOOLS_SEED)?.name === school.name) {
      matchup = { isHome: true, opponentName: matchup.otherName, isNeutralSite: false };
    }
  }
  const opponent = unshield(clean(matchup.opponentName));
  if (looksLikeMeetName(opponent) || /^(tbd|tba)\b/i.test(opponent)) return null;

  const loc = parseLocation(raw.location);
  const state = raw.location ? loc.state ?? school.state! : school.state!;
  if (matchup.isHome && !(NE_STATES as readonly string[]).includes(state)) return null;

  // A visitor's listing only counts with an explicit New England location.
  if (!matchup.isHome && !(loc.state && (NE_STATES as readonly string[]).includes(loc.state))) return null;
  const override = leagueOf(school.name, kind.sport, kind.gender);
  const gameId = raw.url?.match(/game_id=(\d+)/)?.[1];
  const info = raw.url ? new URL(raw.url, school.websiteUrl).toString().replace("//admin.", "//") : school.websiteUrl;
  const venue = raw.location && loc.venueName !== "TBD" && loc.venueName !== loc.city ? loc.venueName : null;
  return {
    host: school.name, opponent, opponentSchool: findSchool(opponent, SCHOOLS_SEED), ...kind,
    division: override?.division ?? school.division!, conference: override?.conference ?? school.conference!,
    start: raw.start, venue, city: loc.city, state,
    ticket: gameTicket(parseTicketUrl(raw.description) ?? (gameId ? tickets.get(gameId) ?? null : null)),
    stream: gameStream(parseStreamingInfo(raw.description).streamingVideoUrl),
    info, exhibition: "isExhibition" in matchup ? Boolean(matchup.isExhibition) : false,
    rivalry: null, series: false, score: 0, isHome: matchup.isHome,
  };
}

const has = (name: string, key: string) =>
  new RegExp(`^(University of )?${key}( College| University)?( \\(.*\\))?$`, "i").test(name);
const sameConference = (g: Game) => {
  if (!g.opponentSchool?.conference) return false;
  const theirs = leagueOf(g.opponentSchool.name, g.sport, g.gender)?.conference ?? g.opponentSchool.conference;
  return theirs === g.conference;
};
const isLocalMatchup = (g: Game) => Boolean(g.opponentSchool?.state);
const pairKey = (g: Game) => [g.sport, g.gender, ...[g.host, g.opponentSchool?.name ?? g.opponent].sort()].join("|");
const dayKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: NE_TIME_ZONE }).format(d);

function annotate(games: Game[]): Game[] {
  const meetings = new Map<string, number>();
  for (const g of games) meetings.set(pairKey(g), (meetings.get(pairKey(g)) ?? 0) + 1);
  for (const g of games) {
    const hit = RIVALRIES.find(([x, y]) => (has(g.host, x) && has(g.opponent, y)) || (has(g.host, y) && has(g.opponent, x)));
    g.rivalry = hit ? hit[2] : null;
    g.series = (meetings.get(pairKey(g)) ?? 0) > 1;
    g.score =
      (g.rivalry ? 8 : 0) +
      (g.series ? 4 : 0) +
      (isLocalMatchup(g) ? 4 : 0) +
      (sameConference(g) ? 3 : 0) +
      (g.division === "D1" && /Hockey East|ECAC|Big East|Ivy/.test(g.conference) ? 3 : 0) +
      (g.sport === "ice hockey" && BIG_HOCKEY.has(g.host) && BIG_HOCKEY.has(g.opponentSchool?.name ?? "") ? 3 : 0) +
      (g.gender === "mens" && g.sport === "basketball" && g.conference === "Big East" ? 4 : 0) +
      // Few readers can make a Friday afternoon start.
      (fmt(g.start, { weekday: "short" }) === "Fri" && Number(fmt(g.start, { hour: "numeric", hourCycle: "h23" })) < 16 ? -5 : 0) +
      (g.sport === "ice hockey" || g.sport === "basketball" ? 2 : 0) +
      (isTimeTba(g.start) ? -6 : 0) +
      (g.stream ? 1 : 0) +
      (g.exhibition ? -10 : 0);
  }
  return games;
}

async function collect(friday: Date): Promise<{ games: Game[]; failed: string[] }> {
  const { start, end } = getRangeWindow("weekend", friday);
  const tickets = await storedTickets(dayKey(friday));
  const byKey = new Map<string, Game>();
  const visitorTimes = new Map<string, number>();
  const visitorListings = new Map<string, { visitor: School; game: Game }>();
  const read = new Set<string>();
  const failed: string[] = [];
  const queue: School[] = [...SCHOOLS_SEED];
  async function worker() {
    for (let school = queue.shift(); school; school = queue.shift()) {
      let entries: RawIcsGame[];
      try {
        entries = await schoolFeed(school);
      } catch {
        failed.push(school.name);
        continue;
      }
      read.add(school.name);
      for (const raw of entries) {
        if (raw.start < start || raw.start >= end) continue;
        const game = toGame(school, raw, tickets);
        if (!game) continue;
        // Both schools can list a neutral-site game as "vs", so match on the pair, not the host.
        const key = `${pairKey(game)}|${dayKey(game.start)}`;
        if (!game.isHome) {
          if (!isTimeTba(game.start)) visitorTimes.set(key, game.start.getTime());
          visitorListings.set(key, { visitor: school, game });
          continue;
        }
        const existing = byKey.get(key);
        if (!existing || (isTimeTba(existing.start) && !isTimeTba(game.start))) byKey.set(key, game);
      }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  // Home games at schools whose own calendar we couldn't read, taken from the visitor's calendar.
  // Where we did read the host's calendar, it is the authority and visitor listings are ignored.
  for (const [key, { visitor, game }] of visitorListings) {
    const host = game.opponentSchool;
    if (byKey.has(key) || (host && read.has(host.name))) continue;
    const alreadyListed = [...byKey.values()].some(
      (g) => g.sport === game.sport && g.gender === game.gender && dayKey(g.start) === dayKey(game.start) && g.opponentSchool?.name === visitor.name
    );
    if (alreadyListed) continue;
    byKey.set(key, {
      ...game,
      host: host?.name ?? game.opponent,
      opponent: visitor.name,
      opponentSchool: visitor,
      division: host?.division ?? game.division,
      ticket: null,
    });
  }
  for (const [key, game] of byKey) {
    const theirs = visitorTimes.get(key);
    game.timeDisputed = theirs !== undefined && !isTimeTba(game.start) && theirs !== game.start.getTime();
  }
  const games = annotate([...byKey.values()].sort((a, b) => a.start.getTime() - b.start.getTime() || a.host.localeCompare(b.host)));
  return { games, failed: failed.sort() };
}

/** A PNG logo URL (some email apps can't show the webp SIDEARM serves by default), or null. */
async function logoUrl(school: School): Promise<string | null> {
  const url = getSchoolLogoUrl(school.name, school.websiteUrl, school.cmsPlatform ?? "sidearm");
  if (!url) return null;
  try {
    // gocrimson.com returns an HTML page unless the request says it wants an image.
    const headers = { "User-Agent": UA, Accept: "image/*" };
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) return null;
    if (!res.url.includes("type=webp")) return res.url;
    const png = res.url.replace("type=webp", "type=png");
    const check = await fetch(png, { signal: AbortSignal.timeout(20_000) });
    return check.ok && check.headers.get("content-type") === "image/png" ? png : null;
  } catch {
    return null;
  }
}

async function addLogos(games: Game[]): Promise<void> {
  for (const g of games) {
    const found = await Promise.all(
      [g.opponent, g.host].map(async (name) => {
        const school = findSchool(name, SCHOOLS_SEED);
        const src = school ? await logoUrl(school) : null;
        if (!src) console.log(`  no logo: ${name}`);
        return src ? { src, name } : null;
      })
    );
    g.logos = found.filter((l): l is { src: string; name: string } => l !== null);
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleString("en-US", { timeZone: NE_TIME_ZONE, ...o });
const dayName = (d: Date) => `${fmt(d, { weekday: "short" })} ${fmt(d, { month: "short", day: "numeric" })}`;
const clock = (d: Date) => (isTimeTba(d) ? "time TBA" : fmt(d, { hour: "numeric", minute: "2-digit" }));
const when = (g: Game) => `${dayName(g.start)}, ${clock(g.start)}`;
const label = (g: Game) => `${g.gender === "womens" ? "Women's" : "Men's"} ${g.sport}`.replace("Men's football", "Football");
const matchup = (g: Game) => `${esc(g.opponent)} at ${esc(g.host)}`;
const link = (url: string, text: string) => `<a href="${esc(url)}">${text}</a>`;
const streamLabel = (url: string) => (/espn\.com/.test(url) ? "Stream (ESPN+)" : /peacocktv/.test(url) ? "Stream (Peacock, paid)" : /flosports|flocollege/.test(url) ? "Stream (paid)" : "Stream");
const links = (g: Game) =>
  [g.ticket ? link(withTicketAffiliateTag(g.ticket), "Tickets") : null, g.stream && !/\/hockeyeast\/?$/.test(g.stream) ? link(g.stream, streamLabel(g.stream)) : null, link(g.info, "Game info")]
    .filter(Boolean)
    .join(" · ");

/** One line saying why this game is worth the trip, built only from the schedule itself. */
function why(g: Game, games: Game[]): string {
  const parts: string[] = [];
  if (g.rivalry) parts.push(`${g.rivalry} matchup.`);
  const other = games.find((x) => x !== g && pairKey(x) === pairKey(g));
  if (other) parts.push(other.start > g.start ? `They play again ${dayName(other.start)}${isTimeTba(other.start) ? "" : `, ${clock(other.start)},`} at ${other.host}.` : `Second meeting of the weekend.`);
  if (sameConference(g)) parts.push(`Two ${g.conference} teams.`);
  else if (isLocalMatchup(g) && !g.rivalry) parts.push("Two New England schools.");
  if (g.exhibition) parts.push("Exhibition game.");
  return parts.join(" ");
}

const blurbKey = (g: Game) => `${g.opponent} at ${g.host} (${label(g)})`;

function card(g: Game, games: Game[], editorial: Editorial): string {
  const where = [g.venue, g.city, g.state].filter(Boolean).join(", ");
  const logos = (g.logos ?? []).map((l) => `<img src="${esc(l.src)}" alt="${esc(l.name)}" width="48" height="48">`).join(" &nbsp; ");
  // A written blurb replaces the automatic line, but keep the rematch date if the blurb doesn't cover it.
  const blurb = editorial.picks?.[blurbKey(g)]?.blurb;
  const rematch = why(g, games).match(/They play again .+?(?<! [ap])\./)?.[0];
  const note = blurb ? [blurb, /rematch|Saturday|both|two chances/i.test(blurb) ? null : rematch].filter(Boolean).join(" ") : why(g, games);
  return `${logos ? `<p class="logos">${logos}</p>\n` : ""}<h3>${matchup(g)}</h3>
<p><strong>${label(g)} · ${g.division}</strong> · ${when(g)} · ${esc(where)}${note ? `<br>${esc(note)}` : ""}<br>${links(g)}</p>`;
}

// One link per game (plus tickets): beehiiv rewrites every link for click tracking, and with
// streams and a separate "Game info" link the email passed Gmail's ~102 KB clipping limit.
const line = (g: Game) =>
  `<li>${when(g)}: ${link(g.info, matchup(g))} (${label(g)})${g.ticket ? ` · ${link(withTicketAffiliateTag(g.ticket), "Tickets")}` : ""}</li>`;
const byScore = (a: Game, b: Game) => b.score - a.score || a.start.getTime() - b.start.getTime();

/** Best first, with each school once, no sport more than `perSport` times, and required kinds first. */
function pick(pool: Game[], n: number, required: ((g: Game) => boolean)[], perSport: number): Game[] {
  const out: Game[] = [];
  const schools = new Set<string>();
  const counts = new Map<string, number>();
  const ranked = pool.filter((g) => !isTimeTba(g.start) && !g.exhibition && !g.timeDisputed).sort(byScore);
  const take = (g: Game) => {
    const kind = `${g.gender} ${g.sport}`;
    const names = [g.host, g.opponentSchool?.name ?? g.opponent];
    if (out.length >= n || names.some((x) => schools.has(x)) || (counts.get(kind) ?? 0) >= perSport) return false;
    names.forEach((x) => schools.add(x));
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    out.push(g);
    return true;
  };
  for (const test of required) ranked.filter(test).some(take);
  ranked.forEach(take);
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** The campus day with the most start times at least two hours apart, so you can see them all. */
function spotlight(games: Game[]): { host: string; day: Date; list: Game[] } | null {
  const slots = new Map<string, Game[]>();
  for (const g of games.filter((x) => !isTimeTba(x.start))) {
    if (!g.venue) continue; // "a day of it" only if we know the games share a building
    const key = `${g.host}|${g.venue}|${dayKey(g.start)}`;
    slots.set(key, [...(slots.get(key) ?? []), g]);
  }
  const spread = (list: Game[]) => {
    let count = 0;
    let last = -Infinity;
    for (const g of list) if (g.start.getTime() - last >= 2 * 3_600_000) { count++; last = g.start.getTime(); }
    return count;
  };
  const best = [...slots.values()]
    .filter((l) => spread(l) > 1)
    .sort((a, b) => spread(b) - spread(a) || new Set(b.map((g) => g.sport)).size - new Set(a.map((g) => g.sport)).size || b.length - a.length)[0];
  return best ? { host: best[0].host, day: best[0].start, list: best } : null;
}

/** Takes turns between the days so Sunday isn't squeezed out by a full Saturday. */
function acrossDays(list: Game[], n: number): Game[] {
  const days = new Map<string, Game[]>();
  for (const g of [...list].sort(byScore)) days.set(dayKey(g.start), [...(days.get(dayKey(g.start)) ?? []), g]);
  const queues = [...days.values()];
  const out: Game[] = [];
  while (out.length < n && queues.some((q) => q.length)) for (const q of queues) if (out.length < n && q.length) out.push(q.shift()!);
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

async function render(friday: Date, games: Game[], failed: string[], editorial: Editorial): Promise<{ html: string; subject: string }> {
  const sunday = new Date(friday.getTime() + 2 * 86_400_000);
  const range = `${fmt(friday, { month: "short", day: "numeric" })}-${fmt(sunday, { day: "numeric" })}`;
  const d1 = games.filter((g) => g.division === "D1");
  const small = games.filter((g) => g.division !== "D1");
  const marquee = pick(d1.filter((g) => g.conference !== "NEWHA"), 5, [(g) => g.sport === "ice hockey" && g.gender === "mens", (g) => g.sport === "basketball" && g.gender === "mens", (g) => g.gender === "womens"], 2);
  const gems = pick(small, 6, [(g) => g.division === "D2", (g) => g.sport === "basketball", (g) => g.gender === "womens"], 2);
  await addLogos([...marquee, ...gems]);
  for (const g of games) g.ticket = editorial.picks?.[blurbKey(g)]?.ticket ?? g.ticket;
  for (const g of games.filter((x) => x.timeDisputed)) console.log(`  schools disagree on time: ${blurbKey(g)} ${when(g)}`);

  const featured = new Set([...marquee, ...gems]);
  const byState = STATES.map(([code, name]) => {
    const rest = games.filter((g) => g.state === code && !featured.has(g));
    const smaller = acrossDays(rest.filter((g) => g.division !== "D1"), SMALL_PER_STATE);
    const d1Here = acrossDays(rest.filter((g) => g.division === "D1"), MAX_PER_STATE - smaller.length);
    const shown = [...d1Here, ...smaller].sort((a, b) => a.start.getTime() - b.start.getTime());
    const more = rest.length - shown.length;
    const rows = shown.map(line);
    if (more > 0) {
      const url = `${SITE}/?range=weekend&date=${dayKey(friday)}&state=${code}&utm_source=newsletter`;
      rows.push(`<li>${link(url, `${more} more in ${name}`)}</li>`);
    }
    return rows.length ? `<h3>${name}</h3>\n<ul>\n${rows.join("\n")}\n</ul>` : "";
  }).join("\n");

  const day = spotlight(games);
  const spotlightHtml = day
    ? `<h2>Make a day of it</h2>
<p><strong>${esc(day.host)}</strong> has ${day.list.length} games on ${fmt(day.day, { weekday: "long" })} at ${esc(day.list[0].venue!)}:</p>
<ul>
${day.list.map(line).join("\n")}
</ul>`
    : "";

  const lead = marquee.find((g) => g.gender === "mens") ?? marquee[0] ?? gems[0];
  const subject = editorial.subjects?.[0] ?? `This weekend: ${lead ? `${lead.opponent} at ${lead.host}` : "New England college sports"} + more (${range})`;
  const sports = [...new Set(games.map((g) => g.sport))].map((s) => (s === "ice hockey" ? "hockey" : s === "basketball" ? "hoops" : s));

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(subject)}</title>
<style>body{max-width:600px;margin:0 auto;padding:16px;font:16px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#18181b;background:#fff}h1{font-size:24px}h2{font-size:19px;border-bottom:2px solid #ea580c;padding-bottom:4px;margin-top:32px}h3{font-size:16px;margin-bottom:4px}a{color:#c2410c}.logos{margin:20px 0 0}.logos+h3{margin-top:6px}li{margin-bottom:6px}</style>
</head><body>
<h1>Game Day New England: ${range}</h1>
<p>${esc(editorial.intro ?? `College ${sports.join(" and ")} close to home, from Division I to Division III.`)}</p>
<p>Below: the Division I ${[...new Set(d1.map((g) => g.sport))].map((s) => (s === "ice hockey" ? "hockey" : s)).sort().reverse().join(" and ")} highlights, plus a selection from Divisions II and III. Each state links to the rest. Times are Eastern.</p>
<h2>Marquee Division I</h2>
${marquee.map((g) => card(g, games, editorial)).join("\n")}
<h2>${gems.some((g) => g.division === "D2") ? "Division II and III picks" : "Division III picks"}</h2>
${gems.map((g) => card(g, games, editorial)).join("\n")}
${spotlightHtml}
<h2>Around the region</h2>
${byState}
<p>${link(`${SITE}/?utm_source=newsletter`, "Game Day New England")}</p>
<p><em>Game times change. Check the school's page before you head out. Independent guide, not affiliated with any school; names and logos belong to their owners.${failed.length ? " We couldn't read some schools' calendars this week, so a few games are missing." : ""}</em></p>
</body></html>
`;
  return { html, subject };
}

const INLINE: Record<string, string> = {
  h2: "font-size:19px;border-bottom:2px solid #ea580c;padding-bottom:4px;margin:28px 0 8px",
  h3: "font-size:16px;margin:6px 0 4px",
  p: "font-size:15px;line-height:1.5;margin:0 0 12px",
  ul: "padding-left:18px;margin:0 0 12px;font-size:14px;line-height:1.6",
};

/** beehiiv's HTML block keeps only the first line typed into it and drops page-level styles. */
function toEmail(html: string): string {
  const body = html
    .split("<body>")[1]
    .split("</body>")[0]
    .replace(/<h1>.*?<\/h1>/, "")
    .replace(/<p class="logos">/g, '<p style="margin:20px 0 0">')
    .replace(/<(h2|h3|p|ul)(?=[ >])(?![^>]*style=)/g, (_, tag) => `<${tag} style="${INLINE[tag]}"`)
    .replace(/\s*\n\s*/g, "");
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#18181b;text-align:left">${body}</div>`;
}

/**
 * For beehiiv's free plan, which has no HTML block: open this file in a browser, select all, copy
 * and paste into the post editor. Only headings, text, lists and links survive that, so no logos.
 */
function toPaste(html: string, subject: string): string {
  const body = html
    .split("<body>")[1]
    .split("</body>")[0]
    .replace(/<h1>.*?<\/h1>\n?/, "")
    .replace(/<p class="logos">.*?<\/p>\n?/g, "");
  return `<!doctype html>\n<meta charset="utf-8">\n<title>${esc(subject)}</title>\n<body>${body}</body>\n`;
}

async function main() {
  const friday = parseDateParam(process.argv[2]);
  if (!friday || fmt(friday, { weekday: "short" }) !== "Fri") {
    throw new Error("Pass the Friday of the weekend, e.g. 2027-01-08");
  }
  const { games, failed } = await collect(friday);
  const thursday = dayKey(new Date(friday.getTime() - 12 * 3_600_000));
  const editorial = loadEditorial(thursday);
  const { html, subject } = await render(friday, games, failed, editorial);
  mkdirSync("newsletter/issues", { recursive: true });
  const path = `newsletter/issues/${thursday}.html`;
  writeFileSync(path, html);
  const email = toEmail(html);
  writeFileSync(path.replace(/\.html$/, ".email.html"), email);
  console.log(`Email block: ${Math.round(Buffer.byteLength(email) / 1024)} KB`);
  writeFileSync(path.replace(/\.html$/, ".paste.html"), toPaste(html, subject));
  console.log(`Wrote ${path} (${Math.round(Buffer.byteLength(html) / 1024)} KB)\nSubject: ${subject}\nGames found: ${games.length}`);
  const count = (f: (g: Game) => string) => Object.entries(games.reduce<Record<string, number>>((m, g) => ({ ...m, [f(g)]: (m[f(g)] ?? 0) + 1 }), {}));
  console.log("by day:", count((g) => fmt(g.start, { weekday: "short" })).join("  "));
  console.log("by division:", count((g) => g.division).join("  "));
  console.log("by state:", count((g) => g.state).join("  "));
  if (failed.length) console.log(`NOT CHECKED - feed unavailable for ${failed.length} schools: ${failed.join(", ")}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
