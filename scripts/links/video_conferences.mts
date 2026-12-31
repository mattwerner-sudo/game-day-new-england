// Stage 3: conference calendar feeds (same ICS format as the schools'). Used mostly for schools
// whose own site refuses automated requests.  npx tsx scripts/links/video_conferences.mts <outDir>
import { get, setCacheDir, blockedHosts } from "./video_lib.mjs";

export const CONFERENCE_HOSTS = [
  "newmacsports.com", "littleeast.com", "nacathletics.com", "cccathletics.com", "necsports.com",
  "northeast10.org", "nescac.com", "americaeast.com", "patriotleague.org", "ivyleague.com",
  "maacsports.com", "atlantic10.com", "ecachockey.com", "caccathletics.org", "caasports.com",
  "bigeast.com", "atlantichockeyamerica.com",
];
export const conferenceFeedUrl = (host: string) => `https://${host}/calendar.ashx/calendar.ics`;

if (process.argv[1].endsWith("video_conferences.mts")) {
  setCacheDir(`${process.argv[2]}/cache`);
  await Promise.all(
    CONFERENCE_HOSTS.map(async (h) => {
      const p = await get(conferenceFeedUrl(h));
      console.log(h, p.status, p.blocked ?? "", p.body.match(/BEGIN:VEVENT/g)?.length ?? 0, p.body.match(/Streaming Video:/g)?.length ?? 0);
    })
  );
  console.log("blocked", [...blockedHosts]);
}
