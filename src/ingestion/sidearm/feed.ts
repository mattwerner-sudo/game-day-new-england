const UA = "Mozilla/5.0 (compatible; ne-sports-aggregator/0.1; +https://ne-sports-aggregator.local)";

/** Fetch the real SIDEARM iCal feed for one sport at one school. */
export async function fetchIcsFeed(hostname: string, sportId: number): Promise<string> {
  const url = `https://${hostname}/calendar.ashx/calendar.ics?sport_id=${sportId}`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    throw new Error(`Failed to fetch ICS feed for ${hostname} sport_id=${sportId}: ${res.status}`);
  }
  return res.text();
}

/** The school's whole calendar, every sport - for sites that don't list their sports to us. */
export async function fetchCombinedIcsFeed(hostname: string): Promise<string> {
  const url = `https://${hostname}/calendar.ashx/calendar.ics`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Failed to fetch combined ICS feed for ${hostname}: ${res.status}`);
  return res.text();
}
