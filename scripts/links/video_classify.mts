// What a video URL points at, judged from its shape only.
//   per-game  one broadcast
//   channel   a school's or conference's channel page
//   generic   a network landing/search page that is not specific to the school
//   not-video a live-stats page filed as video
//   broken    malformed
export type LinkKind = "per-game" | "channel" | "generic" | "not-video" | "broken";

export function classify(url: string | null | undefined): LinkKind | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "broken";
  }
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  const path = u.pathname.toLowerCase();
  if (!/^https?:$/.test(u.protocol) || !host.includes(".") || /\s/.test(url) || path.includes("/calendar.ashx/") || /\/sports\/[a-z-]+\/[a-z0-9-]+\.(com|org|net|tv)\//.test(path) || /^h{2,}ttp/i.test(url))
    return "broken";
  if (/\/sidearmstats\/|statbroadcast\.com|sidearmstats\.com|livestats/.test(host + path)) return "not-video";

  if (host === "ncaa.com" && /^\/(liveschedule|march-madness-live)?\/?$/.test(path)) return "generic";
  if (host === "espn.com" || host === "plus.espn.com") {
    if (/\/watch\/player\/_\/(id|eventcalendarid)\//.test(path) || u.searchParams.has("gameId")) return "per-game";
    return "generic";
  }
  if (host === "youtube.com" || host === "m.youtube.com")
    return (path === "/watch" && u.searchParams.has("v")) || /^\/live\/.+/.test(path) ? "per-game" : "channel";
  if (host === "youtu.be") return "per-game";
  if (host === "boxcast.tv") return /^\/view(-embed)?\//.test(path) ? "per-game" : "channel";
  if (host === "necfrontrow.com") return /^\/game\/\d+/.test(path) ? "per-game" : path === "/" ? "generic" : "channel";
  if (u.searchParams.has("bfplayvid")) return "per-game";
  if (/(^|\.)(flocollege|flosports|flohockey)\.(com|tv)$/.test(host) || host === "go.flocollege.com") {
    if (/^\/(live|events)\/\d+/.test(path)) return "per-game";
    if (/^\/live\/\d+/.test(u.searchParams.get("redirect") ?? "")) return "per-game";
    return path === "/" ? "generic" : "channel";
  }
  if ((path === "/" || path === "") && /^(patriotleague\.tv|peacocktv\.com|gnacnetwork\.com|nsnsports\.net|americaeast\.tv|hockeyeast\.tv|ecachockey\.tv|foxsports\.com)$/.test(host))
    return "generic";
  if (/^(foxsports\.com|peacocktv\.com|tntdrama\.com|trutv\.com|usanetwork\.com|sny\.tv)$/.test(host)) return "generic";
  return "channel";
}
