// Stage 1: every school's calendar feed and homepage. Read-only, public pages only.
//   npx tsx scripts/links/video_fetch.mts <outDir>   (needs schools.json from video_dump.mts)
import { readFileSync, writeFileSync } from "node:fs";
import { get, setCacheDir, blockedHosts } from "./video_lib.mjs";

const out = process.argv[2];
setCacheDir(`${out}/cache`);
const schools: { id: string; name: string; website_url: string; cms_platform: string }[] = JSON.parse(
  readFileSync(`${out}/schools.json`, "utf8")
);

const feedUrl = (s: (typeof schools)[number]) => {
  const host = new URL(s.website_url).hostname;
  return s.cms_platform === "sidearm"
    ? `https://${host}/calendar.ashx/calendar.ics`
    : `https://${host}/composite?print=ics`;
};

const report: Record<string, unknown>[] = [];
let next = 0;
async function worker() {
  while (next < schools.length) {
    const s = schools[next++];
    const feed = await get(feedUrl(s));
    const home = await get(s.website_url);
    report.push({
      id: s.id,
      name: s.name,
      cms: s.cms_platform,
      feedUrl: feed.url,
      feedStatus: feed.status,
      feedBlocked: feed.blocked,
      feedEvents: feed.body.match(/BEGIN:VEVENT/g)?.length ?? 0,
      streamLines: feed.body.match(/Streaming Video:/g)?.length ?? 0,
      homeStatus: home.status,
      homeBlocked: home.blocked,
    });
    console.log(s.name, feed.status, feed.blocked ?? "", report.at(-1)!.feedEvents, report.at(-1)!.streamLines, home.status, home.blocked ?? "");
  }
}
// 8 workers, but video_lib still caps requests in flight at 4 and 1/sec per host.
await Promise.all(Array.from({ length: 8 }, worker));
writeFileSync(`${out}/fetch_report.json`, JSON.stringify(report, null, 1));
console.log("blocked hosts", [...blockedHosts]);
