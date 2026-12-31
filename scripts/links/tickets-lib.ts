// Shared helpers for the ticket-link fetcher and apply script. Public pages only; a host that
// blocks or challenges a request is recorded and not asked again.

export const OUT_DIR = process.env.TICKETS_OUT ?? "data/links/tickets";
const UA = "Mozilla/5.0 (compatible; ne-sports-aggregator/0.1)";
const HOST_GAP_MS = 1100;

export const blockedHosts = new Map<string, string>(); // host -> reason
const hostChain = new Map<string, Promise<void>>();

async function hostTurn(host: string): Promise<void> {
  const previous = hostChain.get(host) ?? Promise.resolve();
  const next = previous.then(() => new Promise<void>((r) => setTimeout(r, HOST_GAP_MS)));
  hostChain.set(host, next);
  await previous;
}

export interface Fetched {
  state: "ok" | "broken" | "blocked" | "error";
  status: number;
  finalUrl: string;
  body: string;
  note?: string;
}

/** GET with manual redirects, so every hop obeys the per-host rate limit and block list. */
export async function politeGet(url: string): Promise<Fetched> {
  let current = url;
  for (let hop = 0; hop < 8; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      return { state: "broken", status: 0, finalUrl: current, body: "", note: "not a URL" };
    }
    if (!/^https?:$/.test(parsed.protocol)) return { state: "error", status: 0, finalUrl: current, body: "", note: "not http" };
    const host = parsed.host;
    const blocked = blockedHosts.get(host);
    if (blocked) return { state: "blocked", status: 0, finalUrl: current, body: "", note: blocked };
    await hostTurn(host);
    let res: Response;
    try {
      res = await fetch(current, { headers: { "User-Agent": UA }, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      const code = (err as { cause?: { code?: string } }).cause?.code;
      const state = code === "ENOTFOUND" ? "broken" : "error";
      return { state, status: 0, finalUrl: current, body: "", note: code ?? String(err) };
    }
    const waf = res.headers.get("x-amzn-waf-action") || res.headers.get("cf-mitigated");
    if (waf || res.status === 403 || res.status === 429 || res.status === 401) {
      const reason = waf ? `HTTP ${res.status} challenge (${waf})` : `HTTP ${res.status}`;
      blockedHosts.set(host, reason);
      await res.body?.cancel();
      return { state: "blocked", status: res.status, finalUrl: current, body: "", note: reason };
    }
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      current = new URL(location, current).toString();
      // A queue/CAPTCHA page is a challenge too: stop rather than walk into it.
      if (/captcha|queue-it\.net|\/_Incapsula/i.test(current)) {
        return { state: "blocked", status: res.status, finalUrl: current, body: "", note: "redirected to a queue/CAPTCHA" };
      }
      continue;
    }
    const body = await res.text().catch(() => "");
    // Incapsula answers 200 with a tiny challenge frame.
    if (body.length < 3000 && /_Incapsula_Resource/.test(body)) {
      blockedHosts.set(host, "Incapsula challenge");
      return { state: "blocked", status: res.status, finalUrl: current, body: "", note: "Incapsula challenge" };
    }
    const state = res.status === 404 || res.status === 410 ? "broken" : res.ok && res.status !== 202 ? "ok" : "error";
    return { state, status: res.status, finalUrl: current, body };
  }
  return { state: "error", status: 0, finalUrl: current, body: "", note: "too many redirects" };
}

export async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (i < items.length) await work(items[i++]);
    })
  );
}

export type LinkKind = "game" | "page" | "resale";

/** Is this URL a purchase page for one event, or a school/sport-level page? Unknown = "page". */
export function classifyTicketUrl(url: string): LinkKind {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "page";
  }
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  const path = u.pathname;
  if (/(^|\.)(stubhub|vividseats|seatgeek|tickpick|gametime|ticketsmarter)\./.test(host)) return "resale";
  // /event/<season>/<item>, or the same under /promotions/ (a game's promo-code link).
  if (host.endsWith("evenue.net")) return /^\/(promotions\/)?event\/[^/]+\/[^/]+/i.test(path) ? "game" : "page";
  if (host.endsWith(".vivenushop.com")) return /^\/event\/.+/.test(path) ? "game" : "page";
  if (host === "eventbrite.com") return /^\/e\/.+-\d+/.test(path) ? "game" : "page";
  if (host === "athletics.tickets.princeton.edu") return /^\/events\/[0-9a-f]{8,}/i.test(path) ? "game" : "page";
  if (host === "etix.com") return /\/ticket\/p\/\d+/.test(path) ? "game" : "page";
  if (host.endsWith("ticketmaster.com")) return /\/event\/[0-9A-F]{10,}/i.test(path) ? "game" : "page";
  if (host.endsWith("hometownticketing.com")) {
    const last = path.split("/").filter(Boolean).pop() ?? "";
    const decoded = path.includes("/boxoffice/") ? Buffer.from(last, "base64").toString("utf8") : path;
    return /\/event\/\d+/.test(decoded) ? "game" : "page";
  }
  if (host === "gofan.co") return /^\/(app\/)?event\/\d+/.test(path) ? "game" : "page";
  if (host === "tixr.com") return /\/events\/.+-\d+/.test(path) ? "game" : "page";
  if (host.endsWith("tscheckout.com")) return /^\/event\/.+/.test(path) ? "game" : "page";
  // Vivenu storefronts on school domains: /event/<slug> or /events/<slug>.
  if (/^(tickets\.(saintanselmhawks|merrimackathletics)\.com|bryanttickets\.com)$/.test(host)) {
    return /^\/events?\/.+-.+/.test(path) ? "game" : "page";
  }
  if (/seatselect\.asp/i.test(path) && /performance_ids=/i.test(u.search)) return "game";
  return "page";
}

/** Calendar day in New England for a UTC instant. */
export function etDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(date);
}
