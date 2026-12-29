/**
 * Weekly newsletter generator. Writes one paste-into-beehiiv HTML file for a Fri-Sun weekend.
 *
 *   npx tsx scripts/newsletter.ts 2027-01-08     (the Friday)
 *
 * Reads the public API (no database credentials needed), then re-checks every game against the
 * HOST school's own live calendar feed. A game that feed doesn't list is left out, and the
 * opponent name, start time, ticket and stream links all come from the feed, not from our
 * database. That matters: the stored slate for Jan 8 2027 had wrong school matches
 * ("Maine" -> Maine Maritime, "Dartmouth" -> UMass Dartmouth) and repeated rows.
 *
 * Writes only facts. No records, rankings or player names - we don't have that data - and no
 * "free admission" claims, since we don't capture prices.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { getRangeWindow, isTimeTba, NE_TIME_ZONE, parseDateParam } from "../src/db/dateRange";
import { parseIcsEvents, RawIcsGame } from "../src/ingestion/sidearm/parse";
import { parseMatchup, parseStreamingInfo, parseTicketUrl, looksLikeMeetName } from "../src/ingestion/sidearm/normalize";
import { parsePrestoMatchup } from "../src/ingestion/presto/normalize";
import { fetchPrestoIcsFeed } from "../src/ingestion/presto/feed";
import { withTicketAffiliateTag } from "../src/lib/affiliate";

const SITE = "https://game-day-new-england.vercel.app";
const SPORTS = new Set(["ice hockey", "basketball", "football", "soccer", "lacrosse"]);
const STATES = [["MA", "Massachusetts"], ["CT", "Connecticut"], ["RI", "Rhode Island"], ["NH", "New Hampshire"], ["VT", "Vermont"], ["ME", "Maine"]] as const;
const RIVALRIES: [string, string, string][] = [
  ["Amherst", "Williams", "Little Three"],
  ["Amherst", "Wesleyan", "Little Three"],
  ["Williams", "Wesleyan", "Little Three"],
  ["Bowdoin", "Colby", "Maine's Colby-Bates-Bowdoin"],
  ["Bowdoin", "Bates", "Maine's Colby-Bates-Bowdoin"],
  ["Colby", "Bates", "Maine's Colby-Bates-Bowdoin"],
  ["Middlebury", "Norwich", "Vermont rivals"],
  ["New Hampshire", "Maine", "New Hampshire-Maine"],
  ["Boston College", "Boston University", "Battle of Comm Ave"],
  ["Harvard", "Yale", "Harvard-Yale"],
];

interface ApiEvent {
  id: string; type: string; sport: string; gender: string; division: string | null;
  homeSchoolName: string | null; venueName: string | null; venueCity: string | null; venueState: string | null;
  ticketUrl: string | null; sourceUrl: string | null; streamingVideoUrl: string | null; isExhibition: boolean;
}

export interface Game {
  host: string; opponent: string; sport: string; gender: string; division: string | null;
  start: Date; venue: string | null; city: string | null; state: string;
  ticket: string | null; stream: string | null; info: string; page: string; exhibition: boolean;
  rivalry: string | null; score: number;
}

const feeds = new Map<string, Promise<RawIcsGame[]>>();
function feed(key: string, load: () => Promise<string>): Promise<RawIcsGame[]> {
  let cached = feeds.get(key);
  if (!cached) {
    cached = load().then(parseIcsEvents);
    feeds.set(key, cached);
  }
  return cached;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; gdne-newsletter/1.0)" }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.text();
}

/** The host feed's own entry for this row, plus the opponent as that feed names it. */
async function confirm(e: ApiEvent): Promise<{ raw: RawIcsGame; opponent: string; info: string; exhibition: boolean } | string> {
  if (!e.sourceUrl) return "no host-school feed entry";
  const sidearm = e.sourceUrl.match(/^https:\/\/([^/]+)\/.*game_id=(\d+)&sport_id=(\d+)/);
  if (sidearm) {
    const [, hostname, gameId, sportId] = sidearm;
    const url = `https://${hostname}/calendar.ashx/calendar.ics?sport_id=${sportId}`;
    const raw = (await feed(url, () => fetchText(url))).find((g) => g.url?.includes(`game_id=${gameId}&`));
    if (!raw) return "removed from host feed";
    const m = parseMatchup(raw.summary);
    if (!m || !m.isHome) return "host feed does not list it as a home game";
    return { raw, opponent: m.opponentName, info: e.sourceUrl.replace("//admin.", "//"), exhibition: m.isExhibition };
  }
  // PrestoSports: stored URLs are sometimes "https://hosthttps://other/..." - keep the last one.
  const stored = e.sourceUrl.slice(e.sourceUrl.lastIndexOf("https://"));
  const { hostname, pathname } = new URL(stored);
  if (!pathname.includes("/boxscores/")) return "Presto entry with no per-game link";
  const raw = (await feed(hostname, () => fetchPrestoIcsFeed(hostname))).find((g) => g.url?.endsWith(pathname));
  if (!raw) return "removed from host feed";
  const m = parsePrestoMatchup(raw.summary, Boolean(raw.location));
  if (!m || !m.isHome) return "host feed does not list it as a home game";
  return { raw, opponent: m.opponentName, info: stored, exhibition: false };
}

const clean = (name: string) => name.replace(/^(#|No\.\s*)\d+(\/\d+)?\s+/i, "").trim();
const has = (name: string, key: string) =>
  new RegExp(`^(University of )?${key}( College| University)?( \\(.*\\))?$`, "i").test(name);

function rivalryFor(a: string, b: string): string | null {
  const hit = RIVALRIES.find(([x, y]) => (has(a, x) && has(b, y)) || (has(a, y) && has(b, x)));
  return hit ? hit[2] : null;
}

async function collect(friday: Date): Promise<{ games: Game[]; dropped: Map<string, number> }> {
  const { start, end } = getRangeWindow("weekend", friday);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: NE_TIME_ZONE }).format(friday);
  const rows: ApiEvent[] = JSON.parse(await fetchText(`${SITE}/api/v1/events?range=weekend&date=${day}`));
  const dropped = new Map<string, number>();
  const drop = (why: string) => dropped.set(why, (dropped.get(why) ?? 0) + 1);
  const byKey = new Map<string, Game>();

  for (const e of rows.filter((r) => r.type === "game" && SPORTS.has(r.sport))) {
    let found: Awaited<ReturnType<typeof confirm>>;
    try {
      found = await confirm(e);
    } catch {
      drop("host feed unreachable");
      continue;
    }
    if (typeof found === "string") { drop(found); continue; }
    const { raw, info, exhibition } = found;
    const opponent = clean(found.opponent);
    if (raw.start < start || raw.start >= end) { drop("moved outside this weekend"); continue; }
    if (/cancel|postpone|ppd/i.test(raw.summary)) { drop("cancelled or postponed"); continue; }
    if (looksLikeMeetName(opponent) || /^(tbd|tba)$/i.test(opponent)) { drop("opponent not set"); continue; }
    if (!e.homeSchoolName || !e.venueState) { drop("host or state missing"); continue; }

    const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: NE_TIME_ZONE }).format(raw.start);
    const key = [dayKey, e.homeSchoolName, opponent.toLowerCase(), e.sport, e.gender].join("|");
    const venue = e.venueName && !/^tbd$/i.test(e.venueName) && e.venueName !== e.venueCity ? e.venueName : null;
    const stream = parseStreamingInfo(raw.description).streamingVideoUrl ?? e.streamingVideoUrl;
    const ticket = parseTicketUrl(raw.description) ?? e.ticketUrl;
    const rivalry = rivalryFor(e.homeSchoolName, opponent);
    const game: Game = {
      host: e.homeSchoolName, opponent, sport: e.sport, gender: e.gender, division: e.division,
      start: raw.start, venue, city: e.venueCity, state: e.venueState,
      ticket, stream, info, page: `${SITE}/events/${e.id}?utm_source=newsletter`,
      exhibition: exhibition || e.isExhibition, rivalry,
      score: (rivalry ? 10 : 0) + (e.sport === "ice hockey" ? 2 : 1) + (isTimeTba(raw.start) ? 0 : 2) + (stream ? 1 : 0) + (ticket ? 1 : 0),
    };
    const existing = byKey.get(key);
    if (existing) drop("duplicate");
    if (!existing || (isTimeTba(existing.start) && !isTimeTba(game.start))) byKey.set(key, game);
  }
  return { games: [...byKey.values()].sort((a, b) => a.start.getTime() - b.start.getTime()), dropped };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleString("en-US", { timeZone: NE_TIME_ZONE, ...o });
const when = (d: Date) => `${fmt(d, { weekday: "short" })} ${isTimeTba(d) ? "(time TBA)" : fmt(d, { hour: "numeric", minute: "2-digit" })}`;
const label = (g: Game) => `${g.gender === "womens" ? "Women's" : g.gender === "mens" ? "Men's" : ""} ${g.sport}`.trim();
const matchup = (g: Game) => `${esc(g.opponent)} at ${esc(g.host)}`;
const link = (url: string, text: string) => `<a href="${esc(url)}">${text}</a>`;
const links = (g: Game) =>
  [g.ticket ? link(withTicketAffiliateTag(g.ticket), "Tickets") : null, g.stream?.startsWith("http") ? link(g.stream, "Stream") : null, link(g.info, "Game info")]
    .filter(Boolean)
    .join(" · ");

function card(g: Game): string {
  const where = [g.venue, g.city, g.state].filter(Boolean).join(", ");
  const note = [g.rivalry ? `${g.rivalry} matchup.` : null, g.exhibition ? "Exhibition game." : null].filter(Boolean).join(" ");
  return `<h3>${matchup(g)}</h3>
<p><strong>${label(g)}${g.division ? ` · ${g.division}` : ""}</strong> · ${when(g.start)} · ${esc(where)}${note ? `<br>${esc(note)}` : ""}<br>${links(g)}</p>`;
}

const line = (g: Game) => `<li>${when(g.start)}: ${matchup(g)} (${label(g)}) · ${links(g)}</li>`;

/** Highest score first, but no school appears twice in the same section. */
function pick(pool: Game[], n: number, used: Set<Game>): Game[] {
  const schools = new Set<string>();
  const out: Game[] = [];
  for (const g of [...pool].sort((a, b) => b.score - a.score || a.start.getTime() - b.start.getTime())) {
    if (out.length === n) break;
    if (used.has(g) || isTimeTba(g.start) || schools.has(g.host) || schools.has(g.opponent)) continue;
    schools.add(g.host).add(g.opponent);
    used.add(g);
    out.push(g);
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

function render(friday: Date, games: Game[]): { html: string; subject: string } {
  const sunday = new Date(friday.getTime() + 2 * 86_400_000);
  const range = `${fmt(friday, { month: "short", day: "numeric" })}-${fmt(sunday, { day: "numeric" })}`;
  const used = new Set<Game>();
  const marquee = pick(games.filter((g) => g.division === "D1"), 5, used);
  const gems = pick(games.filter((g) => g.division === "D2" || g.division === "D3"), 6, used);

  // Doubleheader spotlight: the campus hosting the most timed games on one day.
  const slots = new Map<string, Game[]>();
  for (const g of games.filter((x) => !isTimeTba(x.start))) {
    const key = `${g.host}|${fmt(g.start, { weekday: "long" })}`;
    slots.set(key, [...(slots.get(key) ?? []), g]);
  }
  const best = [...slots.entries()]
    .filter(([, list]) => list.length > 1)
    .sort(([, a], [, b]) => new Set(b.map((g) => g.sport)).size - new Set(a.map((g) => g.sport)).size || b.length - a.length)[0];

  const rest = games.filter((g) => !used.has(g));
  const byState = STATES.map(([code, name]) => {
    const list = rest.filter((g) => g.state === code).sort((a, b) => b.score - a.score).slice(0, 6).sort((a, b) => a.start.getTime() - b.start.getTime());
    return list.length ? `<h3>${name}</h3>\n<ul>\n${list.map(line).join("\n")}\n</ul>` : "";
  }).join("\n");

  const lead = marquee.find((g) => g.sport === "ice hockey" && g.gender === "mens") ?? marquee[0] ?? gems[0];
  const subject = `This weekend: ${lead ? `${lead.opponent} at ${lead.host}` : "New England college sports"} + more (${range})`;
  const spotlight = best
    ? `<h2>Make a day of it</h2>
<p><strong>${esc(best[0].split("|")[0])}</strong> hosts ${best[1].length} games on ${best[0].split("|")[1]}:</p>
<ul>
${best[1].map(line).join("\n")}
</ul>`
    : "";

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(subject)}</title>
<style>body{max-width:600px;margin:0 auto;padding:16px;font:16px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#18181b;background:#fff}h1{font-size:24px}h2{font-size:19px;border-bottom:2px solid #ea580c;padding-bottom:4px;margin-top:32px}h3{font-size:16px;margin-bottom:4px}a{color:#c2410c}li{margin-bottom:6px}</style>
</head><body>
<h1>Game Day New England: ${range}</h1>
<p>College hockey and hoops close to home, from Division I to Division III. Times are Eastern.</p>
<h2>Marquee Division I</h2>
${marquee.map(card).join("\n")}
<h2>Division II and III picks</h2>
${gems.map(card).join("\n")}
${spotlight}
<h2>Around the region</h2>
${byState}
<p>${link(`${SITE}/?range=weekend&date=${new Intl.DateTimeFormat("en-CA", { timeZone: NE_TIME_ZONE }).format(friday)}&utm_source=newsletter`, "See every game this weekend")}</p>
<p><em>Game times change. Check the school's page before you head out.</em></p>
</body></html>
`;
  return { html, subject };
}

async function main() {
  const friday = parseDateParam(process.argv[2]);
  if (!friday || fmt(friday, { weekday: "short" }) !== "Fri") {
    throw new Error("Pass the Friday of the weekend, e.g. 2027-01-08");
  }
  const { games, dropped } = await collect(friday);
  const { html, subject } = render(friday, games);
  const thursday = new Intl.DateTimeFormat("en-CA", { timeZone: NE_TIME_ZONE }).format(new Date(friday.getTime() - 12 * 3_600_000));
  mkdirSync("newsletter/issues", { recursive: true });
  const path = `newsletter/issues/${thursday}.html`;
  writeFileSync(path, html);
  console.log(`Wrote ${path}\nSubject: ${subject}\nConfirmed games: ${games.length}`);
  for (const [why, n] of dropped) console.log(`  left out ${n}: ${why}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
