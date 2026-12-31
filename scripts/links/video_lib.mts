// Polite cached fetcher for public pages: 1 request/second/host, 4 hosts at once, robots.txt
// honoured, and a host that blocks or challenges us is recorded and left alone.
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

export const UA = "Mozilla/5.0 (compatible; schedule-link-checker/1.0)";

export interface Page {
  url: string;
  finalUrl: string;
  status: number;
  body: string;
  blocked?: string; // why we backed off
}

let cacheDir = "";
export function setCacheDir(dir: string) {
  cacheDir = dir;
  mkdirSync(dir, { recursive: true });
}

export const blockedHosts = new Map<string, string>();
const hostQueue = new Map<string, Promise<unknown>>();
const hostLast = new Map<string, number>();
const robots = new Map<string, Promise<RegExp[]>>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let active = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  while (active >= 4) await new Promise<void>((r) => waiting.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

function perHost<T>(host: string, fn: () => Promise<T>): Promise<T> {
  const prev = hostQueue.get(host) ?? Promise.resolve();
  const next = prev.then(async () => {
    const wait = (hostLast.get(host) ?? 0) + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await slot(fn);
    } finally {
      hostLast.set(host, Date.now());
    }
  });
  hostQueue.set(host, next.catch(() => {}));
  return next;
}

function challengeReason(status: number, headers: Headers, body: string): string | undefined {
  if (status === 403) return "403";
  if (status === 429) return "429";
  if (status === 401) return "401";
  if (status === 406) return "406 refused";
  if (status === 202 && headers.get("x-amzn-waf-action")) return "202 aws-waf challenge";
  if (headers.get("cf-mitigated") === "challenge") return "cloudflare challenge";
  if (body.length < 20000 && /g-recaptcha|h-captcha|cf-challenge|Just a moment\.\.\.|Request unsuccessful\. Incapsula/i.test(body))
    return "captcha/challenge page";
  return undefined;
}

async function raw(url: string): Promise<Page> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,text/calendar,application/json;q=0.9,*/*;q=0.8" },
    signal: AbortSignal.timeout(30_000),
    redirect: "follow",
  });
  const body = await res.text();
  return { url, finalUrl: res.url, status: res.status, body, blocked: challengeReason(res.status, res.headers, body) };
}

// Rules for "User-agent: *" only; "Allow" overrides are ignored, which errs on the side of not fetching.
function disallowed(origin: string): Promise<RegExp[]> {
  let p = robots.get(origin);
  if (!p) {
    p = perHost(new URL(origin).host, () => raw(`${origin}/robots.txt`)).then(
      (r) => {
        if (r.blocked) blockedHosts.set(new URL(origin).host, `robots.txt: ${r.blocked}`);
        if (r.status !== 200) return [];
        const rules: RegExp[] = [];
        let applies = false;
        let lastWasAgent = false;
        for (const line of r.body.split(/\r?\n/)) {
          const m = line.replace(/#.*/, "").match(/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i);
          if (!m) continue;
          const [, k, v] = m;
          if (k.toLowerCase() === "user-agent") {
            applies = (lastWasAgent && applies) || v === "*";
            lastWasAgent = true;
            continue;
          }
          lastWasAgent = false;
          if (applies && k.toLowerCase() === "disallow" && v)
            rules.push(new RegExp("^" + v.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*"), "i"));
        }
        return rules;
      },
      () => []
    );
    robots.set(origin, p);
  }
  return p;
}

export async function get(url: string): Promise<Page> {
  const file = `${cacheDir}/${createHash("sha1").update(url).digest("hex")}.json.gz`;
  if (existsSync(file)) {
    const cached: Page = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));
    // A host that challenged us on an earlier run is still off limits.
    if (cached.blocked) blockedHosts.set(new URL(url).host, cached.blocked);
    return cached;
  }
  const u = new URL(url);
  const skip = (why: string): Page => ({ url, finalUrl: url, status: 0, body: "", blocked: why });
  const rules = await disallowed(u.origin);
  if (blockedHosts.has(u.host)) return skip(blockedHosts.get(u.host)!);
  if (rules.some((r) => r.test(u.pathname + u.search))) return skip("robots.txt disallows");
  let page: Page;
  try {
    page = await perHost(u.host, () => (blockedHosts.has(u.host) ? Promise.resolve(skip(blockedHosts.get(u.host)!)) : raw(url)));
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    return skip(`fetch failed: ${err.cause?.code ?? err.name}`);
  }
  if (page.blocked) blockedHosts.set(u.host, page.blocked);
  if (page.status && page.status < 500) writeFileSync(file, gzipSync(JSON.stringify(page)));
  return page;
}
