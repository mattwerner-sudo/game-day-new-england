/** Undo the two source-side manglings seen in real feeds, and drop Google's cross-site tracker. */
export function repair(url: string): string {
  let u = url.replace(/^h+(?=https?:\/\/)/i, "");
  const nested = u.match(/\/(?:calendar\.ashx|sports\/[a-z-]+)\/((?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/.*)$/i);
  if (nested && !/\.(aspx|ashx|ics)/i.test(nested[1].split("/")[0])) u = `https://${nested[1]}`;
  return u.replace(/([?&])_gl=[^&#]*(&)?/, (_, a, b) => (b ? a : ""));
}
