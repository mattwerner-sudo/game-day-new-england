// Stage 4: match what the school feeds, schedule pages and conference feeds say to database events
// and write a plan. Offline: reads the cache only.  npx tsx scripts/links/video_match.mts <outDir>
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { get, setCacheDir } from "./video_lib.mjs";
import { classify, type LinkKind } from "./video_classify.mjs";
import { CONFERENCE_HOSTS, conferenceFeedUrl } from "./video_conferences.mjs";
import { parseIcsEvents } from "../../src/ingestion/sidearm/parse";
import { sportTitleFromSummary, sportNameFromTitle, genderForSport, genderFromCode, genderCodeFromTitle } from "../../src/ingestion/sidearm/normalize";
import { sportFamily } from "../../src/ingestion/sportFamily";
import { resolveSchool } from "../../src/ingestion/schoolNames";
import { repair } from "./video_repair.mjs";

const out = process.argv[2];
setCacheDir(`${out}/cache`);
const load = (f: string) => JSON.parse(readFileSync(`${out}/${f}`, "utf8"));
const schools: any[] = load("schools.json");
const events: any[] = load("events.json");
const schoolName = new Map(schools.map((s) => [s.id, s.name]));
// Hand-checked: what a school's own watch page says about where its home games stream.
const statements: any[] = JSON.parse(readFileSync(new URL("./video_statements.json", import.meta.url), "utf8"));
const verify: Record<string, { status: number; finalUrl: string; blocked?: string }> = existsSync(`${out}/verify.json`) ? load("verify.json") : {};
const dead = (url: string) => [404, 410].includes(verify[url]?.status ?? 0);

const etDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const etTime = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" });
const day = (d: string | Date) => etDate.format(new Date(d));
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const norm = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+(?=$|\?)/, "").toLowerCase();

const participants = (e: any): string[] => [e.home_school_id, e.away_school_id, ...(e.participating_school_ids ?? [])].filter(Boolean);
const byUid = new Map<string, any[]>();
const bySchoolDay = new Map<string, any[]>();
const push = (m: Map<string, any[]>, k: string, v: any) => (m.get(k) ?? m.set(k, []).get(k)!).push(v);
for (const e of events) {
  push(byUid, e.source_event_id, e);
  for (const s of new Set(participants(e))) push(bySchoolDay, `${s}|${day(e.start_datetime)}`, e);
}

function sportGender(title: string) {
  const sport = sportNameFromTitle(title);
  return { family: sportFamily(sport), gender: genderForSport(sport, genderFromCode(genderCodeFromTitle(title))) };
}
const sameSport = (e: any, sg: { family: string; gender: string }) =>
  sportFamily(e.sport) === sg.family && (e.gender === sg.gender || e.gender === "coed" || sg.gender === "coed");

type Source = "school-feed" | "school-schedule" | "conference";
interface Candidate {
  url: string;
  raw: string;
  network: string | null;
  source: Source;
  schoolId: string | null; // the school whose site said it
  page: string;
}
const candidates = new Map<string, Candidate[]>();
const unmatched: Record<string, number> = {};
function add(e: any, c: Omit<Candidate, "url">) {
  const url = repair(c.raw.trim());
  const network = c.network && !/https?:|\.com\/|^.{40,}$/i.test(c.network) ? c.network.trim() : null;
  push(candidates, e.id, { ...c, url, network });
}

/**
 * The event a school's listing refers to, or nothing when there is any doubt. More than one row
 * comes back only for copies of the same game (same start, same opponent) already in the database.
 */
function findEvents(schoolId: string, date: string, time: string | null, sg: { family: string; gender: string }, opponent: string | null): any[] {
  let found = (bySchoolDay.get(`${schoolId}|${date}`) ?? []).filter((e) => sameSport(e, sg));
  if (!found.length) return [];
  const other = opponent ? resolveSchool(opponent, schools) : null;
  const opponentAgrees = (e: any) => {
    if (!opponent) return false;
    if (other) return participants(e).includes(other.id);
    const a = (e.opponent_name_raw ?? e.event_name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const b = opponent.toLowerCase().replace(/^(#|no\.\s*)\d+\s+/, "").replace(/[^a-z0-9]/g, "");
    return Boolean(a && b && (a.includes(b) || b.includes(a)));
  };
  const near = (e: any) => time !== null && Math.abs(minutes(etTime.format(new Date(e.start_datetime))) - minutes(time)) <= 75;
  // A different seeded opponent means a different game.
  if (other) found = found.filter((e) => e.type !== "game" || !e.home_school_id || !e.away_school_id || participants(e).includes(other.id));
  if (found.length > 1) {
    const both = found.filter((e) => near(e) && opponentAgrees(e));
    found = both.length ? both : found.filter(near).length === 1 ? found.filter(near) : found.filter(opponentAgrees);
  }
  if (found.length > 1 && found.every((e) => opponentAgrees(e) && near(e) && e.start_datetime === found[0].start_datetime)) return found;
  if (found.length !== 1) return [];
  return near(found[0]) || opponentAgrees(found[0]) ? found : [];
}

// 1. School calendar feeds.
const videoLine = /^Streaming Video:\s*(\S+)/m;
const tvLine = /^TV:\s*(.+)$/m;
for (const s of schools.filter((s) => s.cms_platform === "sidearm")) {
  const feed = await get(`https://${new URL(s.website_url).hostname}/calendar.ashx/calendar.ics`);
  if (feed.status !== 200) continue;
  const calendarName = feed.body.match(/^X-WR-CALNAME:(.*)$/m)?.[1]?.trim() ?? "";
  for (const g of parseIcsEvents(feed.body)) {
    const raw = g.description?.match(videoLine)?.[1];
    if (!raw) continue;
    let matches = (byUid.get(g.uid) ?? []).filter((e) => participants(e).includes(s.id));
    if (!matches.length) {
      const title = sportTitleFromSummary(g.summary, calendarName);
      const opponent = g.summary.match(/\s+(?:vs\.?|at)\s+(.+?)(?:\s+-\s+.*)?$/i)?.[1] ?? null;
      if (title) matches = findEvents(s.id, day(g.start), etTime.format(g.start), sportGender(title), opponent);
    }
    if (!matches.length && g.start > new Date()) unmatched["school-feed"] = (unmatched["school-feed"] ?? 0) + 1;
    for (const e of matches)
      add(e, { raw, network: g.description?.match(tvLine)?.[1] ?? null, source: "school-feed", schoolId: s.id, page: feed.url });
  }
}

// 2. School schedule pages.
for (const l of existsSync(`${out}/schedule_links.json`) ? load("schedule_links.json") : []) {
  const found = findEvents(l.schoolId, l.date, l.time, sportGender(l.sportTitle), l.opponent);
  for (const e of found) add(e, { raw: l.url, network: l.network, source: "school-schedule", schoolId: l.schoolId, page: l.page });
  if (!found.length && l.date >= day(new Date())) unmatched["school-schedule"] = (unmatched["school-schedule"] ?? 0) + 1;
}

// 3. Conference feeds. Titles read "<Sport> <Team A> vs|at <Team B>".
const SPORT_PREFIX = /^(?:(?:men'?s|women'?s)\s+)?(?:(?:ice |field )?hockey|basketball|baseball|softball|lacrosse|soccer|volleyball|tennis|golf|football|wrestling|squash|rowing|water polo|gymnastics|(?:alpine |nordic )?skiing|swimming(?: and diving| & diving)?|(?:indoor |outdoor )?track(?: and field| & field)?|cross country)$/i;
for (const host of CONFERENCE_HOSTS) {
  const feed = await get(conferenceFeedUrl(host));
  if (feed.status !== 200) continue;
  for (const g of parseIcsEvents(feed.body)) {
    const raw = g.description?.match(videoLine)?.[1];
    if (!raw) continue;
    const m = g.summary.replace(/^\[[^\]]*\]\s*/, "").match(/^(.+?)\s+(vs\.?|at)\s+(.+?)(?:\s+-\s+.*)?$/i);
    if (!m) continue;
    const words = m[1].trim().split(/\s+/);
    let title: string | null = null;
    let first: any = null;
    let firstName = "";
    for (let i = 1; i < words.length; i++) {
      const sport = words.slice(0, i).join(" ");
      if (!SPORT_PREFIX.test(sport)) continue;
      title = sport; // keep the longest sport prefix that leaves a team name
      firstName = words.slice(i).join(" ");
      first = resolveSchool(firstName, schools);
    }
    if (!title) continue;
    const second = resolveSchool(m[3], schools);
    const home = m[2].toLowerCase() === "at" ? second : first;
    const away = m[2].toLowerCase() === "at" ? first : second;
    if (!home && !away) continue;
    const sg = sportGender(title);
    const found = (bySchoolDay.get(`${(home ?? away).id}|${day(g.start)}`) ?? []).filter(
      (e) =>
        sameSport(e, sg) &&
        Math.abs(new Date(e.start_datetime).getTime() - g.start.getTime()) <= 75 * 60_000 &&
        (home && away
          ? participants(e).includes(home.id) && participants(e).includes(away.id)
          : home
            ? e.home_school_id === home.id
            : e.away_school_id === away.id && !e.home_school_id)
    );
    if (found.length === 1)
      add(found[0], { raw, network: g.description?.match(tvLine)?.[1] ?? null, source: "conference", schoolId: null, page: feed.url });
  }
}

// A URL carried by games more than three days apart is a channel, whatever it looks like.
const datesByUrl = new Map<string, number[]>();
for (const e of events) {
  const urls = [e.streaming_video_url && repair(e.streaming_video_url), ...(candidates.get(e.id) ?? []).map((c) => c.url)];
  for (const u of new Set(urls.filter(Boolean))) push(datesByUrl, norm(u as string), new Date(e.start_datetime).getTime());
}
function kindOf(url: string): LinkKind {
  const kind = classify(url)!;
  const dates = datesByUrl.get(norm(url));
  if (kind === "per-game" && dates && Math.max(...dates) - Math.min(...dates) > 3 * 86400_000) return "channel";
  return kind;
}

// Channels each school itself lists for its home games, to vet what visitors and conferences say.
const homeUrls = new Map<string, Set<string>>();
const sportChannel = new Map<string, Map<string, { count: number; url: string; network: string | null; page: string }>>();
for (const e of events) {
  for (const c of candidates.get(e.id) ?? []) {
    if (!e.home_school_id || c.schoolId !== e.home_school_id) continue;
    (homeUrls.get(e.home_school_id) ?? homeUrls.set(e.home_school_id, new Set()).get(e.home_school_id)!).add(norm(c.url));
    if (c.source !== "school-feed" || !["channel", "per-game"].includes(kindOf(c.url))) continue;
    const key = `${e.home_school_id}|${sportFamily(e.sport)}|${e.gender}`;
    const urls = sportChannel.get(key) ?? sportChannel.set(key, new Map()).get(key)!;
    const entry = urls.get(norm(c.url)) ?? { count: 0, url: c.url, network: c.network, page: c.page };
    entry.count++;
    urls.set(norm(c.url), entry);
  }
}

function rank(e: any, c: Candidate, kind: LinkKind): number | null {
  if (kind === "broken" || kind === "not-video" || dead(c.url)) return null;
  const own = e.home_school_id && c.schoolId === e.home_school_id;
  const visitor = c.schoolId && e.home_school_id && c.schoolId !== e.home_school_id;
  if (kind === "per-game") return c.source === "conference" ? 3 : visitor ? 2 : 1;
  // A visitor's channel is only trusted when the host uses that same channel.
  if (kind === "channel" && visitor && !homeUrls.get(e.home_school_id)?.has(norm(c.url))) return null;
  if (kind === "channel") return c.source === "conference" ? 6 : own ? 4 : 5;
  return c.source === "conference" ? 8 : 7;
}

interface Plan {
  eventId: string;
  date: string;
  sport: string;
  gender: string;
  home: string | null;
  old: string | null;
  oldKind: LinkKind | null;
  url: string | null;
  network: string | null;
  kind: LinkKind | null;
  tier: "per-game" | "per-game-conference" | "channel-school-listed" | "channel-visitor-listed" | "channel-statement" | "channel-conference" | "channel-sport-pattern" | "generic" | null;
  action: "fill" | "replace-broken" | "clear-broken" | "upgrade";
  access: string;
  source: string;
  sourcePage: string;
}
const plans: Plan[] = [];
let conflicts = 0;

const access = (url: string, network: string | null) =>
  /espn\+|espnplus/i.test(`${network} ${url}`) || /flosports|flocollege|flohockey/i.test(url) || /peacock/i.test(`${network} ${url}`)
    ? "subscription (paid service)"
    : "not stated";

for (const e of events) {
  const old: string | null = e.streaming_video_url;
  const oldKind = old ? (dead(old) ? "broken" : kindOf(old)) : null;
  const ranked = (candidates.get(e.id) ?? [])
    .map((c) => ({ c, kind: kindOf(c.url), r: rank(e, c, kindOf(c.url)) }))
    .filter((x) => x.r !== null)
    // Same rank: the schedule page is fresher than the calendar feed.
    .sort((a, b) => a.r! - b.r! || Number(b.c.source === "school-schedule") - Number(a.c.source === "school-schedule"));
  let best: (typeof ranked)[number] | undefined = ranked[0];
  if (best) {
    const rivals = new Set(ranked.filter((x) => x.r === best!.r).map((x) => norm(x.c.url)));
    // Meets and neutral games: two schools naming different links leaves no way to pick.
    if (rivals.size > 1 && new Set(ranked.filter((x) => x.r === best!.r).map((x) => x.c.schoolId)).size > 1) {
      const host = ranked.find((x) => x.r === best!.r && x.c.schoolId === e.venue_school_id);
      conflicts++;
      best = host;
    }
  }

  let pick: { url: string; network: string | null; kind: LinkKind; tier: Plan["tier"]; source: string; page: string } | null = null;
  if (best) {
    // A channel on a game no seeded school hosts (road game, meet) says nothing about home games.
    const tier = best.r! <= 2 ? "per-game" : best.r === 3 ? "per-game-conference" : best.r! <= 5 ? (e.home_school_id ? "channel-school-listed" : "channel-visitor-listed") : best.r === 6 ? "channel-conference" : "generic";
    pick = { url: best.c.url, network: best.c.network, kind: best.kind, tier, source: `${best.c.source}${best.c.schoolId ? `: ${schoolName.get(best.c.schoolId)}` : ""}`, page: best.c.page };
  }
  // What the school's own watch page says about where a sport's home games stream.
  if ((!pick || pick.tier === "generic" || pick.tier === "channel-conference") && e.home_school_id) {
    const st = statements.find(
      (s) => s.school === schoolName.get(e.home_school_id) && (s.sports === "all" || s.sports.includes(sportFamily(e.sport))) && !(s.except ?? []).includes(sportFamily(e.sport))
    );
    if (st) pick = { url: st.url, network: st.network ?? null, kind: "channel", tier: "channel-statement", source: `statement: ${st.school}`, page: st.page };
  }
  if (!pick && e.home_school_id) {
    const urls = [...(sportChannel.get(`${e.home_school_id}|${sportFamily(e.sport)}|${e.gender}`)?.values() ?? [])];
    if (urls.length === 1 && urls[0].count >= 3 && kindOf(urls[0].url) === "channel" && !dead(urls[0].url))
      pick = { url: urls[0].url, network: urls[0].network, kind: "channel", tier: "channel-sport-pattern", source: `other ${e.sport} home games in the feed (${urls[0].count})`, page: urls[0].page };
  }

  let action: Plan["action"] | null = null;
  if (!old) action = pick ? "fill" : null;
  else if (oldKind === "broken" || oldKind === "not-video") {
    if (!pick && repair(old) !== old && !["broken", "not-video"].includes(classify(repair(old))!) && !dead(repair(old)))
      pick = { url: repair(old), network: e.tv_network, kind: kindOf(repair(old)), tier: "channel-school-listed", source: "repaired existing value", page: "" };
    action = pick && pick.tier !== "generic" ? "replace-broken" : "clear-broken";
    if (action === "clear-broken") pick = null;
  } else if (pick && pick.kind === "per-game" && oldKind !== "per-game" && norm(pick.url) !== norm(old)) action = "upgrade";
  if (!action) continue;

  plans.push({
    eventId: e.id,
    date: day(e.start_datetime),
    sport: e.sport,
    gender: e.gender,
    home: schoolName.get(e.home_school_id) ?? null,
    old,
    oldKind,
    url: pick?.url ?? null,
    network: pick?.network ?? null,
    kind: pick?.kind ?? null,
    tier: pick?.tier ?? null,
    action,
    access: pick ? access(pick.url, pick.network) : "",
    source: pick?.source ?? "",
    sourcePage: pick?.page ?? "",
  });
}

writeFileSync(`${out}/plan.json`, JSON.stringify(plans, null, 1));
const csv = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
const columns = Object.keys(plans[0] ?? {}) as (keyof Plan)[];
writeFileSync(`${out}/plan.csv`, [columns.join(","), ...plans.map((p) => columns.map((c) => csv(p[c])).join(","))].join("\n"));
writeFileSync(
  `${out}/existing_links.csv`,
  ["eventId,date,sport,home,kind,http,url"]
    .concat(
      events
        .filter((e) => e.streaming_video_url)
        .map((e) => [e.id, day(e.start_datetime), e.sport, schoolName.get(e.home_school_id), dead(e.streaming_video_url) ? "broken" : kindOf(e.streaming_video_url), verify[e.streaming_video_url]?.status, e.streaming_video_url].map(csv).join(","))
    )
    .join("\n")
);
writeFileSync(`${out}/candidate_urls.json`, JSON.stringify([...new Set([...events.map((e) => e.streaming_video_url), ...plans.map((p) => p.url)].filter(Boolean))]));

const count = (rows: any[], f: (r: any) => string) => rows.reduce((m, r) => ((m[f(r)] = (m[f(r)] ?? 0) + 1), m), {} as Record<string, number>);
console.log("plan", plans.length, count(plans, (p) => `${p.action} / ${p.tier}`));
console.log("existing links by kind", count(events.filter((e) => e.streaming_video_url), (e) => (dead(e.streaming_video_url) ? "broken" : kindOf(e.streaming_video_url))));
console.log("conflicting participant links", conflicts, "unmatched upcoming listings", unmatched);
