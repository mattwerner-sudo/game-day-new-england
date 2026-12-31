// Collects ticket links each school publishes on its own site. Reads the database (SELECT only),
// writes JSON to TICKETS_OUT (default data/links/tickets). Run with DATABASE_URL set:
//   npx tsx scripts/links/tickets-fetch.ts
//
// Sources:
//   SIDEARM  /services/responsive-calendar.ashx (month grid, every sport, with each game's
//            "Tickets" link) and /services/adaptive_components.ashx scoreboard (pac_tickets)
//   Presto   ticket links on the school's sport schedule pages
//   Both     the athletics homepage's ticket links and /tickets page (school-level pages)

import { mkdirSync, writeFileSync } from "node:fs";
import postgres from "postgres";
import { OUT_DIR, politeGet, pool, blockedHosts, classifyTicketUrl } from "./tickets-lib";

const MONTHS = ["1/1/2027", "2/1/2027", "3/1/2027", "4/1/2027", "5/1/2027", "6/1/2027"];
const VENDOR = /(evenue\.net|etix\.com|ticketmaster\.com|hometownticketing\.com|gofan\.co|tixr\.com|tscheckout\.com|purplepass\.com|ticketreturn\.com|showare\.com|universitytickets\.com|seatgeek\.com|audienceview|ticketleap\.com|eventbrite\.com|bryanttickets\.com)/i;

export interface Candidate {
  school: string;
  host: string;
  gameId: string | null;
  sport: string; // the source's own title, e.g. "Men's Ice Hockey"
  day: string; // YYYY-MM-DD
  location: string; // "H" | "A" | "N"
  opponent: string;
  url: string;
  source: string;
}
export interface SchoolPage {
  school: string;
  url: string;
  label: string;
  foundOn: string;
  sport?: string;
}
interface SchoolReport {
  school: string;
  division: string;
  platform: string;
  status: string[];
  freeAdmissionText: string | null;
}

type School = { name: string; division: string; website_url: string; cms_platform: string };

const candidates: Candidate[] = [];
const pages: SchoolPage[] = [];
const reports: SchoolReport[] = [];

const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ");
const text = (html: string) => decode(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function absolute(href: string, base: string): string | null {
  try {
    const u = new URL(decode(href).trim(), base);
    return /^https?:$/.test(u.protocol) ? u.toString() : null;
  } catch {
    return null;
  }
}

function anchors(html: string, base: string): { url: string; label: string }[] {
  const out: { url: string; label: string }[] = [];
  for (const m of html.matchAll(/<a\b([^>]*?)href\s*=\s*["']([^"']+)["']([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const url = absolute(m[2], base);
    if (!url) continue;
    const aria = `${m[1]} ${m[3]}`.match(/aria-label\s*=\s*["']([^"']*)["']/i)?.[1];
    out.push({ url, label: (text(m[4]) || aria || "").slice(0, 120) });
  }
  return out;
}

const isTicketish = (a: { url: string; label: string }) =>
  (/ticket/i.test(a.label) || /ticket|evenue|gofan|hometown|etix|tixr/i.test(a.url)) &&
  !/\/news\/|\.(jpg|png|pdf)$|signin|login|student-?ticket|parking/i.test(a.url);

async function sidearm(school: School, base: string, report: SchoolReport): Promise<void> {
  const host = new URL(base).host;
  let calendarOk = 0;
  let events = 0;
  for (const month of MONTHS) {
    const res = await politeGet(`${base}/services/responsive-calendar.ashx?type=month&sport=0&location=all&date=${month}`);
    if (res.state !== "ok") {
      report.status.push(`calendar ${month}: ${res.state} ${res.status} ${res.note ?? ""}`.trim());
      if (res.state === "blocked") return;
      continue;
    }
    let grid: { events: any[] | null }[];
    try {
      grid = JSON.parse(res.body);
    } catch {
      report.status.push(`calendar ${month}: not JSON`);
      break;
    }
    calendarOk++;
    for (const e of grid.flatMap((d) => d.events ?? [])) {
      events++;
      const links = [e.media?.tickets?.url, ...(e.gamelinks ?? []).filter((g: any) => /ticket/i.test(g.title ?? "")).map((g: any) => g.url)];
      for (const link of links) {
        const url = link && absolute(link, base);
        if (!url) continue;
        candidates.push({ school: school.name, host, gameId: String(e.id), sport: e.sport?.title ?? "", day: String(e.date).slice(0, 10), location: e.location_indicator, opponent: e.opponent?.title ?? "", url, source: "sidearm-calendar" });
      }
    }
  }
  const board = await politeGet(`${base}/services/adaptive_components.ashx?type=scoreboard&start=0&count=1000&sport_id=0&name=scoreboard-list&extra=%7B%7D`);
  if (board.state === "ok") {
    try {
      const today = new Date().toISOString().slice(0, 10);
      for (const e of JSON.parse(board.body) as any[]) {
        if (String(e.date).slice(0, 10) < today) continue;
        for (const link of [e.media?.tickets, e.pac_tickets?.ticketLink]) {
          const url = typeof link === "string" && link && absolute(link, base);
          if (!url) continue;
          candidates.push({ school: school.name, host, gameId: String(e.id), sport: e.sport?.title ?? "", day: String(e.date).slice(0, 10), location: e.location_indicator, opponent: e.opponent?.title ?? e.opponent?.name ?? "", url, source: "sidearm-scoreboard" });
        }
      }
    } catch {
      report.status.push("scoreboard: not JSON");
    }
  } else report.status.push(`scoreboard: ${board.state} ${board.status}`);
  report.status.push(`calendar months read ${calendarOk}/${MONTHS.length}, ${events} entries`);
}

async function presto(school: School, base: string, homepage: string, report: SchoolReport): Promise<void> {
  const nav = new Set(anchors(homepage, base).map((a) => a.url));
  const schedules = [...new Set([...homepage.matchAll(/href="(\/sports\/[a-z0-9]+\/2026-27\/schedule)"/g)].map((m) => m[1]))];
  let read = 0;
  for (const path of schedules) {
    const res = await politeGet(`${base}${path}`);
    if (res.state !== "ok") {
      report.status.push(`${path}: ${res.state} ${res.status} ${res.note ?? ""}`.trim());
      if (res.state === "blocked") return;
      continue;
    }
    read++;
    // Anything ticket-like that isn't in the site-wide navigation. Presto rows carry no stable
    // game id, so these are only used when the URL itself is a single-event page.
    for (const row of res.body.split(/<tr\b|<div[^>]*class="[^"]*event-row/i)) {
      const found = anchors(row, base).filter((a) => isTicketish(a) && !nav.has(a.url));
      if (!found.length) continue;
      const date = row.match(/boxscores\/(\d{4})(\d{2})(\d{2})_/);
      for (const a of found) {
        if (classifyTicketUrl(a.url) === "game" && date) {
          candidates.push({ school: school.name, host: new URL(base).host, gameId: null, sport: path.split("/")[2], day: `${date[1]}-${date[2]}-${date[3]}`, location: "?", opponent: "", url: a.url, source: "presto-schedule" });
        } else pages.push({ school: school.name, url: a.url, label: a.label, foundOn: `${base}${path}`, sport: path.split("/")[2] });
      }
    }
  }
  report.status.push(`presto schedule pages read ${read}/${schedules.length}`);
}

async function runSchool(school: School): Promise<void> {
  const report: SchoolReport = { school: school.name, division: school.division, platform: school.cms_platform, status: [], freeAdmissionText: null };
  reports.push(report);
  const base = school.website_url.replace(/\/$/, "");
  const home = await politeGet(`${base}/`);
  if (home.state !== "ok") {
    report.status.push(`homepage: ${home.state} ${home.status} ${home.note ?? ""}`.trim());
    if (home.state === "blocked") return;
  }
  const realBase = home.state === "ok" ? new URL(home.finalUrl).origin : base;
  const homeLinks = anchors(home.body, realBase).filter(isTicketish);
  for (const a of homeLinks) pages.push({ school: school.name, url: a.url, label: a.label, foundOn: `${realBase}/` });

  // The school's own ticket page: the one its nav points at, else the conventional /tickets.
  const own = homeLinks.find((a) => new URL(a.url).hostname.replace(/^www\./, "") === new URL(realBase).hostname.replace(/^www\./, ""));
  const tried = own?.url ?? `${realBase}/tickets`;
  const page = await politeGet(tried);
  if (page.state === "ok") {
    // A guessed /tickets counts only if the page says it is about tickets (no soft 404s).
    const heading = [...page.body.matchAll(/<(title|h1)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => text(m[2])).join(" ");
    if (!own && /ticket|admission|box office/i.test(heading) && !/not found|404/i.test(heading)) {
      pages.push({ school: school.name, url: page.finalUrl, label: "Tickets page", foundOn: tried });
    }
    for (const a of anchors(page.body, page.finalUrl)) {
      if (VENDOR.test(new URL(a.url).hostname)) pages.push({ school: school.name, url: a.url, label: a.label, foundOn: page.finalUrl });
    }
    report.freeAdmissionText = text(page.body).match(/.{0,100}(admission (is |to [^.]{0,60}is )?free|free (of charge|admission)|no (admission )?charge|free to attend).{0,100}/i)?.[0] ?? null;
  }

  if (school.cms_platform === "presto") await presto(school, realBase, home.body, report);
  else await sidearm(school, realBase, report);
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  let schools = await sql<School[]>`select name, division, website_url, cms_platform from schools order by name`;
  const existing = await sql<{ ticket_url: string }[]>`
    select distinct ticket_url from events where ticket_url is not null and start_datetime > now() and status = 'scheduled'`;
  await sql.end();
  if (only) schools = schools.filter((s) => s.name.includes(only)) as typeof schools;

  let done = 0;
  await pool([...schools], 4, async (school) => {
    try {
      await runSchool(school);
    } catch (err) {
      reports.push({ school: school.name, division: school.division, platform: school.cms_platform, status: [`failed: ${err}`], freeAdmissionText: null });
    }
    console.log(`[${++done}/${schools.length}] ${school.name}: ${candidates.filter((c) => c.school === school.name).length} game links`);
  });
  save();

  // Verify every distinct link, four hosts at a time, one request per second per host.
  const urls = new Set<string>([...candidates.map((c) => c.url), ...pages.map((p) => p.url), ...existing.map((e) => e.ticket_url)]);
  const byHost = new Map<string, string[]>();
  for (const url of urls) {
    let host = "invalid";
    try {
      host = new URL(url).host;
    } catch {}
    byHost.set(host, [...(byHost.get(host) ?? []), url]);
  }
  console.log(`verifying ${urls.size} links on ${byHost.size} hosts`);
  const verified: Record<string, { state: string; status: number; finalUrl: string; note?: string }> = {};
  let checked = 0;
  await pool([...byHost.values()].sort((a, b) => b.length - a.length), 4, async (list) => {
    for (const url of list) {
      const { state, status, finalUrl, note } = await politeGet(url);
      verified[url] = { state, status, finalUrl, note };
      if (++checked % 100 === 0) {
        console.log(`  verified ${checked}/${urls.size}`);
        writeFileSync(`${OUT_DIR}/verified.json`, JSON.stringify(verified, null, 1));
      }
    }
  });
  writeFileSync(`${OUT_DIR}/verified.json`, JSON.stringify(verified, null, 1));
  save();
  console.log("done");
}

function save() {
  writeFileSync(`${OUT_DIR}/candidates.json`, JSON.stringify(candidates, null, 1));
  const seen = new Set<string>();
  const uniquePages = pages.filter((p) => {
    const key = `${p.school}|${p.url}|${p.sport ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  writeFileSync(`${OUT_DIR}/school-pages.json`, JSON.stringify(uniquePages, null, 1));
  writeFileSync(`${OUT_DIR}/schools.json`, JSON.stringify(reports.sort((a, b) => a.school.localeCompare(b.school)), null, 1));
  writeFileSync(`${OUT_DIR}/blocked.json`, JSON.stringify(Object.fromEntries(blockedHosts), null, 1));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
