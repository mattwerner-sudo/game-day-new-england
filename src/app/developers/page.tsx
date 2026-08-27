import type { Metadata } from "next";
import Link from "next/link";

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  title: "Developers | Game Day New England",
  description: "Free public API and MCP server for New England college sports schedule data.",
};

function Code({ children }: { children: string }) {
  return (
    <pre className="mt-2 overflow-x-auto rounded-lg bg-zinc-900 p-3 text-xs text-zinc-100 dark:bg-black">
      <code>{children}</code>
    </pre>
  );
}

export default function DevelopersPage() {
  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-black">
      <main className="mx-auto max-w-2xl px-4 py-10">
        <Link
          href="/"
          className="text-sm font-medium text-orange-600 hover:underline dark:text-orange-400"
        >
          🏆 Game Day New England
        </Link>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
          Developers
        </h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          Free, public, unauthenticated access to New England college sports schedule data - the
          same real data every page on this site is built from. No API key, no rate limit beyond
          basic abuse protection, no cost.
        </p>

        <div className="mt-8 space-y-8 text-sm leading-6 text-zinc-700 dark:text-zinc-300">
          <section>
            <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
              MCP server (for AI assistants)
            </h2>
            <p className="mt-2">
              Add this as a custom connector in Claude or any other MCP-compatible client to ask
              it things like &quot;what New England college hockey games are on this
              weekend?&quot; directly.
            </p>
            <Code>{`{
  "mcpServers": {
    "gdne": {
      "url": "${BASE_URL}/api/mcp"
    }
  }
}`}</Code>
            <p className="mt-2 text-zinc-500 dark:text-zinc-400">
              No authentication required. Exposes three tools: <code>search_games</code>,{" "}
              <code>get_school_schedule</code>, and <code>get_event_details</code>.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
              REST API
            </h2>

            <h3 className="mt-4 font-medium text-zinc-900 dark:text-zinc-100">
              <code>GET /api/v1/events</code>
            </h3>
            <p className="mt-1">Search games and special events.</p>
            <p className="mt-1 text-zinc-500 dark:text-zinc-400">
              Params (all optional): <code>range</code> (
              <code>today|weekend|week|month|season</code>, default <code>weekend</code>),{" "}
              <code>date</code> (<code>YYYY-MM-DD</code> anchor), <code>division</code>,{" "}
              <code>state</code> (two-letter NE state), <code>school</code> (school id),{" "}
              <code>sport</code>, <code>league</code>.
            </p>
            <Code>{`curl "${BASE_URL}/api/v1/events?range=weekend&sport=ice+hockey"`}</Code>

            <h3 className="mt-4 font-medium text-zinc-900 dark:text-zinc-100">
              <code>GET /api/v1/events/:id</code>
            </h3>
            <p className="mt-1">
              A single event, including ticket/streaming links, final score, and box score/recap
              when available.
            </p>

            <h3 className="mt-4 font-medium text-zinc-900 dark:text-zinc-100">
              <code>GET /api/v1/schools</code>
            </h3>
            <p className="mt-1">
              Every school this site covers, with id, name, and official website URL.
            </p>

            <h3 className="mt-4 font-medium text-zinc-900 dark:text-zinc-100">
              <code>GET /api/v1/leagues</code>
            </h3>
            <p className="mt-1">Every league/conference name currently in use.</p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
              Calendar feeds (ICS)
            </h2>
            <p className="mt-2">
              Real, subscribable calendar feeds - add to Google/Apple Calendar and new games
              appear automatically. See any school or league page for its{" "}
              <code>Subscribe to full schedule</code> link, or any event page for{" "}
              <code>Add to Calendar</code>.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
