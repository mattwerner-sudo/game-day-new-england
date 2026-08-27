# OpenAI ChatGPT apps directory — submission packet

Everything below is ready for the OpenAI Developer Platform's app submission flow
(developers.openai.com). Steps that need *you* specifically are marked.

## 0. Prerequisites (yours to do)

1. An OpenAI Developer Platform account - account creation is yours to do, not something this
   session can do on your behalf.
2. Start a submission there to get issued a **domain verification token** - see step 1 below,
   this app's side is already scaffolded and waiting on that real token.

## 1. Domain verification (scaffolded, needs your real token)

OpenAI proves you own the server's domain by requesting
`https://game-day-new-england.vercel.app/.well-known/openai-apps-challenge` and expecting the
response body to be **only** the verification token they issue - no JSON, no wrapper text.

Already built: `src/app/.well-known/openai-apps-challenge/route.ts` reads
`OPENAI_APPS_CHALLENGE_TOKEN` from the environment and returns it as plain text - 404s until
that's set, same "inert until configured" pattern as every other vendor integration in this app
(Resend, Twilio, Vemetric). Confirmed locally: returns a real 404 today, since no token is set
anywhere yet.

**Once OpenAI issues you a real token**: set `OPENAI_APPS_CHALLENGE_TOKEN` in Vercel's
environment variables, redeploy, then confirm
`curl https://game-day-new-england.vercel.app/.well-known/openai-apps-challenge` returns exactly
that token before continuing the submission.

## 2. Server details

- **Production MCP server URL**: `https://game-day-new-england.vercel.app/api/mcp`
- **Authentication**: none - fully public, unauthenticated.
- **Demo credentials**: not applicable - no login required at all, so nothing to supply.
- **Content Security Policy**: this app doesn't currently set a CSP header anywhere (checked
  directly - no `Content-Security-Policy` in `next.config.ts` or middleware). Not a known blocker
  for MCP submission specifically, but if OpenAI's review flags it, that's a separate, real,
  site-wide security decision worth its own pass rather than a rushed addition here - note it,
  don't guess at one under submission pressure.

## 3. Tool annotations

All 3 tools already set every field OpenAI requires (`src/app/api/mcp/route.ts`,
`READ_ONLY_ANNOTATIONS`), confirmed live via `tools/list`:

| Field | Value | Why |
|---|---|---|
| `readOnlyHint` | `true` | All three tools only look up/retrieve data, never modify anything |
| `openWorldHint` | `false` | Nothing reaches outside this app's own closed database |
| `destructiveHint` | `false` | Nothing deletes, overwrites, or sends anything irreversible |

## 4. Metadata

Tool names, descriptions, and input/output schemas are already written for clarity (not just
technical correctness) - see the `description` field on each `registerTool()` call. Output
schemas are set on all three (`outputSchema` in each tool's config), matching OpenAI's stated
recommendation that output schemas aid comprehension.

## 5. Listing copy

Reuse the same name/tagline/description drafted for Anthropic's submission
(`ANTHROPIC_SUBMISSION.md` in this same folder) unless OpenAI's own character limits or format
requirements differ - check their submission form directly, since this wasn't independently
verified against OpenAI's exact field constraints the way Anthropic's were (their docs page
didn't specify exact limits at the time this was researched).

## After submitting

Track approval status in the OpenAI Developer Platform's submission dashboard.
