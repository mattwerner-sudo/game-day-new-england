// Stage 2: per-game video links from SIDEARM sport schedule pages (they carry links the calendar
// feed does not). Only sports with upcoming games that still lack a specific link are fetched.
//   npx tsx scripts/links/video_schedules.mts <outDir>
import { readFileSync, writeFileSync } from "node:fs";
import { get, setCacheDir, blockedHosts } from "./video_lib.mjs";
import { sportNameFromTitle } from "../../src/ingestion/sidearm/normalize";
import { sportFamily } from "../../src/ingestion/sportFamily";
import { classify } from "./video_classify.mjs";

const out = process.argv[2];
setCacheDir(`${out}/cache`);
const load = (f: string) => JSON.parse(readFileSync(`${out}/${f}`, "utf8"));
const schools = load("schools.json");
const events = load("events.json");

export interface ScheduleLink {
  schoolId: string;
  sportTitle: string;
  date: string; // YYYY-MM-DD, school local (Eastern)
  time: string | null; // HH:MM, 24h
  opponent: string;
  home: boolean | null;
  url: string;
  network: string | null;
  page: string;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const decode = (s: string) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// "ESPN+ Video for Men's Basketball vs Maine on January 2, 2027 at 4:00 PM" / "Watch video for ... versus ..."
const LABEL = /^(.*?)\b(?:watch )?video for (.+?) (vs\.?|versus|at) (.+?) on ([a-z]+)\.? (\d{1,2}), (\d{4})(?: at (\d{1,2})(?::(\d\d))? ?([ap])\.?m\.?)?/i;

function fromLabel(label: string, url: string, schoolId: string, page: string, network: string | null): ScheduleLink | null {
  const m = decode(label).match(LABEL);
  if (!m) return null;
  const [, prefix, sportTitle, vs, opponent, month, day, year, h, min, ap] = m;
  const mi = MONTHS.findIndex((x) => x.startsWith(month.toLowerCase()));
  if (mi < 0) return null;
  const hour = h ? (Number(h) % 12) + (ap.toLowerCase() === "p" ? 12 : 0) : null;
  return {
    schoolId,
    sportTitle,
    date: `${year}-${String(mi + 1).padStart(2, "0")}-${day.padStart(2, "0")}`,
    time: hour === null ? null : `${String(hour).padStart(2, "0")}:${min ?? "00"}`,
    opponent,
    home: vs.toLowerCase() !== "at",
    url,
    network: network || prefix.trim() || null,
    page,
  };
}

// Nuxt's payload is a flat array in which every object value is an index into the array.
function revive(arr: unknown[]) {
  const memo = new Map<number, unknown>();
  const r = (i: unknown, depth: number): unknown => {
    if (typeof i !== "number") return i;
    if (i < 0 || depth > 60) return null;
    if (memo.has(i)) return memo.get(i);
    const v = arr[i];
    if (Array.isArray(v)) {
      if (typeof v[0] === "string" && /^(Shallow)?(Reactive|Ref)$|^Empty|^Set$|^Map$/.test(v[0])) {
        const inner = v.length > 1 ? r(v[1], depth + 1) : null;
        memo.set(i, inner);
        return inner;
      }
      const list: unknown[] = [];
      memo.set(i, list);
      for (const x of v) list.push(r(x, depth + 1));
      return list;
    }
    if (v && typeof v === "object") {
      const obj: Record<string, unknown> = {};
      memo.set(i, obj);
      for (const [k, x] of Object.entries(v)) obj[k] = r(x, depth + 1);
      return obj;
    }
    memo.set(i, v);
    return v;
  };
  return r(0, 0);
}

export function parseSchedulePage(html: string, schoolId: string, page: string): ScheduleLink[] {
  const found: (ScheduleLink | null)[] = [];
  const nuxt = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (nuxt) {
    const seen = new Set<unknown>();
    const stack: unknown[] = [revive(JSON.parse(nuxt[1]))];
    while (stack.length) {
      const o = stack.pop();
      if (!o || typeof o !== "object" || seen.has(o)) continue;
      seen.add(o);
      const rec = o as Record<string, any>;
      const video = rec.media?.video;
      if (video?.url && video?.label) {
        const link = fromLabel(video.label, video.url, schoolId, page, rec.media.tv || null);
        if (link) {
          // The game's own fields are more reliable than the label text.
          if (typeof rec.date === "string") {
            link.date = rec.date.slice(0, 10);
            link.time = rec.tbd ? null : rec.date.slice(11, 16);
          }
          if (rec.location_indicator) link.home = rec.location_indicator === "H" ? true : rec.location_indicator === "A" ? false : null;
          if (rec.opponent?.title) link.opponent = rec.opponent.title;
          found.push(link);
        }
      }
      for (const v of Object.values(rec)) stack.push(v);
    }
  }
  for (const m of html.matchAll(/<a\b[^>]*>/g)) {
    const label = m[0].match(/aria-label="([^"]*video for [^"]*)"/i)?.[1];
    const href = m[0].match(/href="([^"]*)"/)?.[1];
    if (!label || !href) continue;
    let url: string;
    try {
      url = new URL(decode(href), page).href;
    } catch {
      continue;
    }
    found.push(fromLabel(label, url, schoolId, page, null));
  }
  const unique = new Map<string, ScheduleLink>();
  for (const l of found) if (l) unique.set(`${l.sportTitle}|${l.date}|${l.time}|${l.opponent}|${l.url}`, l);
  return [...unique.values()];
}

const SLUG_ALIASES: Record<string, string> = {
  mbkb: "basketball", wbkb: "basketball", mbball: "basketball", wbball: "basketball", mih: "ice hockey", wih: "ice hockey",
  mice: "ice hockey", wice: "ice hockey", mhockey: "ice hockey", whockey: "ice hockey", baseball: "baseball", bsb: "baseball",
  sball: "softball", sb: "softball", mlax: "lacrosse", wlax: "lacrosse", msoc: "soccer", wsoc: "soccer", fball: "football",
  fhockey: "field hockey", wvball: "volleyball", mvball: "volleyball", mten: "tennis", wten: "tennis", mgolf: "golf", wgolf: "golf",
};
const sportOfSlug = (slug: string) => SLUG_ALIASES[slug] ?? sportNameFromTitle(slug.replace(/^(mens|womens)-/, "").replace(/-/g, " "));

const links: ScheduleLink[] = [];
const pages: { school: string; page: string; status: number; blocked?: string; links: number }[] = [];
const queue = schools.filter((s: any) => s.cms_platform === "sidearm");

async function doSchool(s: any) {
  // Families this school still needs: an upcoming game it plays in with no specific video link.
  const needed = new Set(
    events
      .filter(
        (e: any) =>
          (e.home_school_id === s.id || e.away_school_id === s.id || e.participating_school_ids?.includes(s.id)) &&
          classify(e.streaming_video_url) !== "per-game"
      )
      .map((e: any) => sportFamily(e.sport))
  );
  if (!needed.size) return;
  const host = new URL(s.website_url).hostname;
  const home = await get(s.website_url);
  const navSlugs = (html: string) => [...html.matchAll(/href="(?:https?:\/\/[^"\/]+)?\/sports\/([a-zA-Z0-9-]+)\/schedule"/g)].map((m) => m[1]);
  const slugs = new Set(navSlugs(home.body));
  // Some home pages are a promotional splash whose "continue" link is /index.aspx.
  if (!slugs.size) for (const x of navSlugs((await get(`https://${host}/index.aspx`)).body)) slugs.add(x);
  if (!slugs.size) {
    const api = await get(`https://${host}/api/v2/sports`);
    try {
      for (const x of JSON.parse(api.body)) if (!x.nonSport && x.globalSportNameSlug) slugs.add(x.globalSportNameSlug);
    } catch {
      pages.push({ school: s.name, page: api.url, status: api.status, blocked: api.blocked ?? "no sport list", links: 0 });
    }
  }
  // No readable sport list: ask for the standard page names of the sports still missing links.
  if (!slugs.size || (slugs.size < 3 && !blockedHosts.has(host)))
    for (const family of needed as Set<string>) {
      if (["baseball", "football", "field hockey", "softball"].includes(family)) slugs.add(family.replace(/ /g, "-"));
      else if (family === "swimming") for (const g of ["mens", "womens"]) slugs.add(`${g}-swimming-and-diving`);
      else if (family === "track and field") for (const g of ["mens", "womens"]) slugs.add(`${g}-track-and-field`);
      else for (const g of ["mens", "womens"]) slugs.add(`${g}-${family.replace(/ /g, "-")}`);
    }
  const known = new Set(events.map((e: any) => sportFamily(e.sport)));
  for (const slug of slugs) {
    if (/club|esports|cheer|dance|-jv\b|^jv/.test(slug)) continue;
    const family = sportFamily(sportOfSlug(slug));
    // Skip a sport only when we recognise the slug and nothing is missing for it.
    if (known.has(family) && !needed.has(family)) continue;
    const url = `https://${host}/sports/${slug}/schedule`;
    const p = await get(url);
    let parsed: ScheduleLink[] = [];
    try {
      parsed = p.status === 200 ? parseSchedulePage(p.body, s.id, url) : [];
    } catch (e) {
      console.warn("parse failed", url, (e as Error).message);
    }
    links.push(...parsed);
    pages.push({ school: s.name, page: url, status: p.status, blocked: p.blocked, links: parsed.length });
  }
  console.log(s.name, slugs.size, "slugs,", links.filter((l) => l.schoolId === s.id).length, "video links");
}

if (process.argv[1].endsWith("video_schedules.mts")) {
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < queue.length) await doSchool(queue[next++]);
    })
  );
  writeFileSync(`${out}/schedule_links.json`, JSON.stringify(links));
  writeFileSync(`${out}/schedule_pages.json`, JSON.stringify(pages, null, 1));
  console.log("pages", pages.length, "links", links.length, "blocked", [...blockedHosts]);
}
