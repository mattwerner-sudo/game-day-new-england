// Stage 6: write the plan to events.streaming_video_url / tv_network. Dry run unless --apply.
//
//   export DATABASE_URL=...   (from .env.local; that is PRODUCTION)
//   npx tsx scripts/links/video_apply.mts <plan.json> [--apply] [tier flags]
//
// By default only empty or broken values are filled, from per-game links and channel links the
// school's own site lists for that home game or sport. Opt-in extras:
//   --upgrade             replace a channel/generic link with a per-game one
//   --clear-broken        null a live-stats or malformed value that has no replacement
//   --conference-channel  channel links listed only by the conference
//   --visitor-channel     channel links on road games and meets no seeded school hosts
//   --sport-pattern       channel inferred from the school's other home games in that sport
//   --generic             network landing pages (espn.com/watch/ and the like)
//
// A row is changed only if it still holds the value the plan was built from. updated_at is left
// alone on purpose: queries.ts (notSuperseded) reads it to tell which copy of a feed entry the
// last ingest refreshed, so bumping it here would hide the sibling rows.
import postgres from "postgres";
import { readFileSync } from "node:fs";

const [planFile, ...flags] = process.argv.slice(2);
const has = (f: string) => flags.includes(`--${f}`);
const known = ["apply", "upgrade", "clear-broken", "conference-channel", "visitor-channel", "sport-pattern", "generic"];
const unknown = flags.filter((f) => !known.includes(f.slice(2)));
if (!planFile || unknown.length) throw new Error(`usage: video_apply.mts <plan.json> [${known.map((k) => `--${k}`).join("] [")}]`);
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");

const tiers = new Set(["per-game", "per-game-conference", "channel-school-listed", "channel-statement"]);
if (has("conference-channel")) tiers.add("channel-conference");
if (has("visitor-channel")) tiers.add("channel-visitor-listed");
if (has("sport-pattern")) tiers.add("channel-sport-pattern");
if (has("generic")) tiers.add("generic");

const plan: any[] = JSON.parse(readFileSync(planFile, "utf8"));
const selected = plan.flatMap((p) => {
  if (p.action === "clear-broken") return has("clear-broken") ? [p] : [];
  if (!tiers.has(p.tier))
    // A broken value whose replacement was not opted into can still be cleared.
    return p.action === "replace-broken" && has("clear-broken") ? [{ ...p, action: "clear-broken", tier: null, url: null }] : [];
  return p.action !== "upgrade" || has("upgrade") ? [p] : [];
});

const apply = has("apply");
const sql = postgres(process.env.DATABASE_URL, {
  max: 1,
  ...(apply ? {} : { connection: { default_transaction_read_only: true } }),
});

const counts: Record<string, number> = {};
let stale = 0;
const tally = (p: any) => (counts[`${p.action} / ${p.tier ?? "-"}`] = (counts[`${p.action} / ${p.tier ?? "-"}`] ?? 0) + 1);

try {
  const current = new Map(
    (await sql`select id, streaming_video_url as url from events where id in ${sql(selected.map((p) => p.eventId))}`).map((r) => [r.id, r.url ?? null])
  );
  const unchanged = selected.filter((p) => current.has(p.eventId) && (current.get(p.eventId) || null) === (p.old || null));
  stale = selected.length - unchanged.length;
  if (!apply) unchanged.forEach(tally);
  else
    await sql.begin(async (tx) => {
      for (const p of unchanged) {
        const guard = p.old ? tx`streaming_video_url = ${p.old}` : tx`coalesce(streaming_video_url, '') = ''`;
        // A new destination gets its own label; an empty fill keeps a label already there.
        const network =
          p.action === "fill" ? tx`coalesce(tv_network, ${p.network})` : p.action === "clear-broken" ? tx`tv_network` : tx`${p.network}`;
        const res = await tx`update events set streaming_video_url = ${p.url}, tv_network = ${network} where id = ${p.eventId} and ${guard}`;
        if (res.count) tally(p);
        else stale++;
      }
    });

  console.log(apply ? "APPLIED" : "DRY RUN (nothing written)");
  console.table(counts);
  console.log("rows", Object.values(counts).reduce((a, b) => a + b, 0), "of", plan.length, "in the plan;", stale, "skipped because the row changed or is gone");
} finally {
  await sql.end();
}
