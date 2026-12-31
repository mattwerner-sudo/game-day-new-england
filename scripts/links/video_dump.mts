// Read-only snapshot of schools and upcoming events for link research. SELECT only.
// Run order, all with the same <outDir>: video_dump, video_fetch, video_conferences,
// video_schedules, video_match, video_verify, video_match again, then video_apply <outDir>/plan.json.
import postgres from "postgres";
import { writeFileSync } from "node:fs";

const out = process.argv[2];
const sql = postgres(process.env.DATABASE_URL!, { max: 1, connection: { default_transaction_read_only: true } });

const schools = await sql`select id, name, conference, division, state, website_url, cms_platform from schools order by name`;
const events = await sql`
  select e.id, e.type, e.sport, e.gender, e.start_datetime, e.status, e.source, e.source_event_id,
         e.tv_network, e.streaming_video_url, e.source_url,
         ht.school_id as home_school_id, at.school_id as away_school_id, e.opponent_name_raw,
         v.school_id as venue_school_id, e.event_name, e.participating_school_ids
  from events e
  left join teams ht on ht.id = e.home_team_id
  left join teams at on at.id = e.away_team_id
  left join venues v on v.id = e.venue_id
  where e.start_datetime >= now() - interval '1 day' and e.status = 'scheduled'`;
writeFileSync(`${out}/schools.json`, JSON.stringify(schools));
writeFileSync(`${out}/events.json`, JSON.stringify(events));
console.log("schools", schools.length, "events", events.length, "with video", events.filter((e) => e.streaming_video_url).length);
await sql.end();
