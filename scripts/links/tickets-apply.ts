// Matches fetched ticket links to upcoming games. Dry run unless --apply.
//   npx tsx scripts/links/tickets-apply.ts [--include-unverified] [--apply]
//
// Only single-game purchase links are ever written to events.ticket_url, and only where it is
// empty or the current link is broken (404/410/unknown host). School- and sport-level ticket
// pages are written to school-ticket-pages.json and never onto a game.
// "Unverified" = published by the school, but the vendor refused the automated check.

import { readFileSync, writeFileSync } from "node:fs";
import postgres from "postgres";
import { OUT_DIR, classifyTicketUrl, etDay } from "./tickets-lib";
import type { Candidate, SchoolPage } from "./tickets-fetch";
import { sportNameFromTitle, genderForSport, genderFromCode, genderCodeFromTitle } from "../../src/ingestion/sidearm/normalize";
import { resolveSchool } from "../../src/ingestion/schoolNames";

const apply = process.argv.includes("--apply");
const includeUnverified = process.argv.includes("--include-unverified");

const read = <T>(name: string): T => JSON.parse(readFileSync(`${OUT_DIR}/${name}`, "utf8")) as T;
const candidates = read<Candidate[]>("candidates.json");
const pages = read<SchoolPage[]>("school-pages.json");
const verified = read<Record<string, { state: string; finalUrl: string }>>("verified.json");

const bareHost = (url: string) => {
  try {
    // SIDEARM's calendar files give admin.<school> for the same site.
    return new URL(url).host.replace(/^(www|admin)\./, "").toLowerCase();
  } catch {
    return "";
  }
};
const finalOf = (url: string) => verified[url]?.finalUrl || url;
const stateOf = (url: string) => verified[url]?.state ?? "unchecked";
// https, on the public host: SIDEARM's feeds name the admin. one, which redirects the same way.
const https = (url: string) => url.replace(/^http:\/\//i, "https://").replace(/^https:\/\/admin\./i, "https://");

// A URL offered for games on two or more different days isn't a single-game page.
const daysByUrl = new Map<string, Set<string>>();
for (const c of candidates) {
  const key = https(finalOf(c.url));
  daysByUrl.set(key, (daysByUrl.get(key) ?? new Set()).add(c.day));
}
function kindOf(url: string) {
  const final = finalOf(url);
  const kind = classifyTicketUrl(final);
  return kind === "game" && (daysByUrl.get(https(final))?.size ?? 0) > 1 ? "page" : kind;
}

function teamKey(title: string): string {
  const sport = sportNameFromTitle(title);
  return `${sport}|${genderForSport(sport, genderFromCode(genderCodeFromTitle(title)))}`;
}
// Presto schedule paths are short codes.
const PRESTO_SPORTS: Record<string, string> = {
  mbkb: "basketball|mens", wbkb: "basketball|womens", mice: "ice hockey|mens", wice: "ice hockey|womens",
  fball: "football|mens", bsb: "baseball|mens", sball: "softball|womens", msoc: "soccer|mens", wsoc: "soccer|womens",
  mlax: "lacrosse|mens", wlax: "lacrosse|womens", wvball: "volleyball|womens", mvball: "volleyball|mens", fh: "field hockey|womens",
};
const candidateTeam = (c: Candidate) => (c.source === "presto-schedule" ? (PRESTO_SPORTS[c.sport] ?? c.sport) : teamKey(c.sport));

type Game = {
  id: string; ticket_url: string | null; source_url: string | null; sport: string; gender: string;
  start_datetime: Date; home: string | null; away: string | null; opponent_name_raw: string | null;
};

async function main() {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const schools = await sql<{ name: string; state: string; division: string; website_url: string }[]>`select name, state, division, website_url from schools order by name`;
  const games = await sql<Game[]>`
    select e.id, e.ticket_url, e.source_url, e.sport, e.gender, e.start_datetime, e.opponent_name_raw,
           hs.name as home, aws.name as away
    from events e
    left join teams ht on ht.id = e.home_team_id left join schools hs on hs.id = ht.school_id
    left join teams att on att.id = e.away_team_id left join schools aws on aws.id = att.school_id
    where e.type = 'game' and e.status = 'scheduled' and e.start_datetime > now()`;

  const byGameId = new Map<string, Candidate[]>();
  const byHomeDay = new Map<string, Candidate[]>();
  const byOpponentDay = new Map<string, Candidate[]>();
  const hostsBySchool = new Map<string, Set<string>>();
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => map.set(key, [...(map.get(key) ?? []), value]);
  for (const x of [...candidates.filter((c) => c.location !== "A"), ...pages]) {
    hostsBySchool.set(x.school, (hostsBySchool.get(x.school) ?? new Set()).add(bareHost(finalOf(x.url))));
  }
  for (const c of candidates) {
    if (c.gameId) push(byGameId, `${bareHost(`https://${c.host}`)}|${c.gameId}`, c);
    if (c.location === "A") {
      // Published by the visitor: usable only if it points at the host the home school itself uses.
      const home = resolveSchool(c.opponent, schools)?.name;
      if (home && hostsBySchool.get(home)?.has(bareHost(finalOf(c.url)))) push(byOpponentDay, `${home}|${candidateTeam(c)}|${c.day}`, c);
    } else push(byHomeDay, `${c.school}|${candidateTeam(c)}|${c.day}`, c);
  }

  const slot = (g: Game) => `${g.home}|${g.sport}|${g.gender}|${etDay(g.start_datetime)}`;
  const gamesPerSlot = new Map<string, number>();
  for (const g of games) gamesPerSlot.set(slot(g), (gamesPerSlot.get(slot(g)) ?? 0) + 1);

  const usable = (c: Candidate) =>
    kindOf(c.url) === "game" && stateOf(c.url) !== "broken" && (includeUnverified || stateOf(c.url) === "ok");

  const upgrades: { id: string; school: string; old: string; url: string }[] = [];
  const plan: { id: string; school: string; sport: string; day: string; old: string | null; url: string; via: string; verified: boolean }[] = [];
  const stats = { upcomingGames: games.length, alreadyHadLink: 0, existingBroken: 0, existingIsGenericPage: 0, genericWithSingleGameLinkAvailable: 0, matchedButUnverified: 0, ambiguous: 0 };

  for (const g of games) {
    const broken = g.ticket_url !== null && stateOf(g.ticket_url) === "broken";
    if (g.ticket_url) {
      stats.alreadyHadLink++;
      if (broken) stats.existingBroken++;
      else if (classifyTicketUrl(finalOf(g.ticket_url)) !== "game") stats.existingIsGenericPage++;
    }
    if (!g.home) continue;

    let via = "school-game-id";
    let found: Candidate[] = [];
    const gameId = g.source_url?.match(/game_id=(\d+)/i)?.[1];
    if (gameId) found = byGameId.get(`${bareHost(g.source_url!)}|${gameId}`) ?? [];
    if (!found.length) {
      const key = `${g.home}|${g.sport}|${g.gender}|${etDay(g.start_datetime)}`;
      const sameOpponent = (c: Candidate) => {
        const theirs = resolveSchool(c.opponent, schools)?.name;
        return !theirs || !g.away || theirs === g.away;
      };
      found = (byHomeDay.get(key) ?? []).filter(sameOpponent);
      via = "school-date";
      if (!found.length) {
        found = byOpponentDay.get(key) ?? [];
        via = "visiting-school";
      }
      // Two games in one slot and two different links: no way to tell which is which.
      if ((gamesPerSlot.get(slot(g)) ?? 0) > 1 && new Set(found.map((c) => https(finalOf(c.url)))).size > 1) {
        stats.ambiguous++;
        continue;
      }
    }
    const best = found.filter(usable).sort((a, b) => Number(stateOf(b.url) === "ok") - Number(stateOf(a.url) === "ok"))[0];
    // A working link already there is left alone, even a generic one - only listed for review.
    if (g.ticket_url && !broken) {
      if (best && classifyTicketUrl(finalOf(g.ticket_url)) !== "game") {
        stats.genericWithSingleGameLinkAvailable++;
        upgrades.push({ id: g.id, school: g.home, old: g.ticket_url, url: https(best.url) });
      }
      continue;
    }
    if (!best) {
      if (found.some((c) => kindOf(c.url) === "game" && stateOf(c.url) !== "broken")) stats.matchedButUnverified++;
      continue;
    }
    plan.push({ id: g.id, school: g.home, sport: `${g.gender} ${g.sport}`, day: etDay(g.start_datetime), old: g.ticket_url, url: https(best.url), via, verified: stateOf(best.url) === "ok" });
  }

  // School-level and sport-level pages: reported separately, never written onto a game.
  const junk = /\/news\/|sign-?in|log-?in|student|exchange|parking|mobile-?ticket|season-?ticket|sign-?up|\/promotions\/|\/\/help\.|\/test$/i;
  const alive = (url: string) => stateOf(url) !== "broken" && !junk.test(url) && classifyTicketUrl(finalOf(url)) === "page";
  const schoolPages = schools.map((s) => {
    // The athletics homepage itself (or "#" on it) is not a ticket page.
    const homepage = (url: string) => bareHost(url) === bareHost(s.website_url) && new URL(url).pathname === "/";
    const mine = pages.filter((p) => p.school === s.name && !p.sport && alive(p.url) && !homepage(p.url));
    const rank = (p: SchoolPage) =>
      (/\/tickets\/?($|\?)|tickets(-index)?\.aspx|information\/tickets/i.test(p.url) ? 4 : 0) +
      (/^(buy )?tickets?( office| central| info(rmation)?)?$/i.test(p.label.trim()) ? 3 : 0) +
      (/evenue|hometownticketing|gofan|etix|tscheckout|ticket/i.test(bareHost(p.url)) ? 2 : 0) +
      (stateOf(p.url) === "ok" ? 1 : 0);
    const main = [...mine].sort((a, b) => rank(b) - rank(a))[0];
    const sportPages: Record<string, string> = {};
    for (const c of candidates) {
      if (c.school === s.name && c.location !== "A" && kindOf(c.url) === "page" && stateOf(c.url) !== "broken") sportPages[candidateTeam(c)] ??= https(c.url);
    }
    return { school: s.name, division: s.division, ticketPage: main ? https(main.url) : null, ticketPageVerified: main ? stateOf(main.url) === "ok" : false, sportPages };
  });

  const bySchool = new Map(schoolPages.map((s) => [s.school, s]));
  const planned = new Set(plan.map((p) => p.id));
  const coverage = { perGame: 0, sportPageOnly: 0, schoolPageOnly: 0, nothing: 0, noHomeSchool: 0 };
  for (const g of games) {
    const existingOk = g.ticket_url && stateOf(g.ticket_url) !== "broken";
    const s = g.home ? bySchool.get(g.home) : undefined;
    if (planned.has(g.id) || (existingOk && classifyTicketUrl(finalOf(g.ticket_url!)) === "game")) coverage.perGame++;
    else if (!s) coverage.noHomeSchool++;
    else if (existingOk || s.sportPages[`${g.sport}|${g.gender}`]) coverage.sportPageOnly++;
    else if (s.ticketPage) coverage.schoolPageOnly++;
    else coverage.nothing++;
  }

  const perSchool: Record<string, number> = {};
  for (const p of plan) perSchool[p.school] = (perSchool[p.school] ?? 0) + 1;

  writeFileSync(`${OUT_DIR}/school-ticket-pages.json`, JSON.stringify(schoolPages, null, 1));
  writeFileSync(`${OUT_DIR}/generic-links-to-review.json`, JSON.stringify(upgrades, null, 1));
  writeFileSync(`${OUT_DIR}/apply-plan.json`, JSON.stringify(plan, null, 1));

  console.log(apply ? "APPLY" : "DRY RUN", includeUnverified ? "(including unverified)" : "(verified links only)");
  console.log(stats);
  console.log("updates planned:", plan.length, "verified:", plan.filter((p) => p.verified).length, "unverified:", plan.filter((p) => !p.verified).length);
  console.log("matched by:", plan.reduce<Record<string, number>>((m, p) => ((m[p.via] = (m[p.via] ?? 0) + 1), m), {}));
  console.log("coverage of upcoming games after applying:", coverage);
  console.log("by home school:", perSchool);
  console.log("schools with a school-level page:", schoolPages.filter((s) => s.ticketPage).length, "of", schools.length);

  if (apply) {
    let written = 0;
    for (const p of plan) {
      // Only if the row still holds what was read above.
      const res = await sql`update events set ticket_url = ${p.url}, updated_at = now() where id = ${p.id} and ticket_url is not distinct from ${p.old}`;
      written += res.count;
    }
    console.log(`written: ${written}, skipped because the row changed: ${plan.length - written}`);
  }
  await sql.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
