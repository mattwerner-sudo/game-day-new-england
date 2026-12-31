// Stage 5: request every existing and proposed link once to find dead ones. Sites that refuse or
// challenge us are recorded as unverified.  npx tsx scripts/links/video_verify.mts <outDir>
// Re-run video_match.mts afterwards so dead links drop out of the plan.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { get, setCacheDir, blockedHosts } from "./video_lib.mjs";
import { repair } from "./video_repair.mjs";

const out = process.argv[2];
setCacheDir(`${out}/cache`);
const urls: string[] = JSON.parse(readFileSync(`${out}/candidate_urls.json`, "utf8"));
const all = [...new Set(urls.flatMap((u) => [u, repair(u)]))];
const results: Record<string, { status: number; finalUrl: string; blocked?: string }> = existsSync(`${out}/verify.json`)
  ? JSON.parse(readFileSync(`${out}/verify.json`, "utf8"))
  : {};

// One queue per host so a slow host does not hold up the others.
const byHost = new Map<string, string[]>();
for (const u of all) {
  if (results[u]) continue;
  try {
    const host = new URL(u).host;
    (byHost.get(host) ?? byHost.set(host, []).get(host)!).push(u);
  } catch {
    results[u] = { status: 0, finalUrl: u, blocked: "not a URL" };
  }
}
let done = 0;
await Promise.all(
  [...byHost.values()].map(async (list) => {
    for (const u of list) {
      const p = await get(u);
      results[u] = { status: p.status, finalUrl: p.finalUrl, blocked: p.blocked };
      if (++done % 100 === 0) console.log(done);
    }
  })
);
writeFileSync(`${out}/verify.json`, JSON.stringify(results, null, 1));
const tally: Record<string, number> = {};
for (const u of all) {
  const r = results[u];
  const key = r.blocked ? r.blocked : String(r.status);
  tally[key] = (tally[key] ?? 0) + 1;
}
console.log(all.length, "urls", tally, "blocked hosts", [...blockedHosts]);
for (const u of all) if ([404, 410].includes(results[u].status)) console.log("dead", u);
