# Anthropic Claude Connectors Directory — submission packet

Everything below is ready to copy-paste into the submission portal
(https://claude.ai/admin-settings/directory/submissions/new). Steps that need *you* specifically
are marked.

## 0. Prerequisites (yours to do — real blockers, checked directly against Anthropic's own docs)

1. **The portal requires a Team or Enterprise Claude.ai organization** - it's not available on
   individual/Pro plans. If your Claude.ai account isn't already on Team/Enterprise, this is a
   real cost decision before anything else here is reachable.
2. Only Organization Owners (or a custom Enterprise role with Directory/Libraries permission) can
   submit. On Team, this stays with Owners - no delegation available.
3. **Company name and website** are required fields in the portal's "Company" step.
   `LEGAL_ENTITY_NAME` isn't set yet in this app's own env vars either (still a placeholder on the
   live privacy policy) - decide on a real registered name (or your own name/DBA) before this
   step, same open item flagged since Section 54.
4. A **support contact** (name + email) for the "Listing" step - not something to guess on your
   behalf.

## 1. Connection

- **Server URL**: `https://game-day-new-england.vercel.app/api/mcp`
- **Transport**: Streamable HTTP (stateless - the server doesn't use sessions)
- **Same URL for every user** - yes, this is a single public server, not per-user

## 2. Tools

All 3 tools (`search_games`, `get_school_schedule`, `get_event_details`) already have `title` and
`readOnlyHint`/`destructiveHint` annotations set (`src/app/api/mcp/route.ts`) - confirmed live via
`tools/list` before writing this packet. The portal should sync them automatically and group them
under "read-only" with no flagged/missing-annotation warnings.

## 3. Listing

**Name** (max 100 chars)
Game Day New England

**Tagline** (max 55 chars)
New England college sports schedules & scores

**Description** (max 2,000 chars)
Ask about any New England college sporting event - Division I, II, or III, every varsity sport,
not just football and basketball. Game Day New England covers real-time schedules, scores, and
game details for 100+ colleges and universities across Connecticut, Maine, Massachusetts, New
Hampshire, Rhode Island, and Vermont.

Three tools:
- **search_games** - find games by date range, sport, school, league, division, state, or gender
- **get_school_schedule** - a specific school's full upcoming schedule
- **get_event_details** - ticket links, streaming/TV info, and final scores for one game

No account needed, no rate limits beyond basic abuse protection, completely free. Built from
official school athletics feeds, updated daily.

**Categories**
Sports (pick the closest match if "Sports" isn't offered exactly)

**Documentation URL**
https://game-day-new-england.vercel.app/developers

**Privacy Policy URL**
https://game-day-new-england.vercel.app/privacy
(already updated with a section describing exactly what the MCP server does and doesn't collect)

**Icon**
`chrome-extension/icons/icon128.png` (already in this repo - the same orange/white "GD" icon used
for the Chrome Web Store submission, Section 58/59)

**Slug**
Suggest `game-day-new-england` - **this is permanent once published**, confirm before submitting.

## 4. Use cases

**Primary use cases**: "What college games are on this weekend?", "When does [my school] play
next?", "Can I watch or buy tickets for [a specific game]?"

**What users need before connecting**: nothing - no account, no plan, no setup.

**Reads or writes**: reads only.

## 5. Authentication

Select **"No authentication"** - matches the deliberate "stay free and open" decision recorded in
CLAUDE.md Section 0.12/0.14. There's a real, separate `withMcpAuth` option in the installed SDK
if this ever changes, but nothing needs to change for this submission.

## 6. Data handling

- The underlying API is **your own, first-party** data (not proxied from a partner, not a third
  party's) - this app's own ingestion pipeline (CLAUDE.md Sections 9-53).
- Does **not** handle personal health data.
- Does **not** handle sponsored content (the "presented by" sponsor line, if
  `DIGEST_SPONSOR_NAME`/`DIGEST_SPONSOR_URL` are ever set per Section 49, only appears in the
  email/SMS digest - never in MCP tool output).

## 7. Test & launch

No test account needed - the server is fully public and unauthenticated. Confirm you've run each
tool yourself (via MCP Inspector or as a Custom Connector in Claude) before submitting - this
session already verified all three tools work correctly against real production data via direct
JSON-RPC calls (CLAUDE.md Section 68), but the portal specifically asks that *you* have run them,
not just that they've been verified.

## 8. Compliance (7 acknowledgments - real commitments, yours to make, not pre-answered here)

Worth having thought through before you hit each checkbox:
- **First-party API usage**: yes, this is our own data.
- **Financial transactions**: no - this app never processes payments; ticket links go to each
  school's own official ticketing vendor.
- **AI media generation**: no.
- **Prompt injection**: worth being aware of, not a known issue - tool output includes real event
  data sourced from ~100 schools' own athletics feeds (school/opponent names, venue names) plus
  one field (`recapText`) generated by this app's own Content Agent (CLAUDE.md Section 64,
  Claude Haiku 4.5, gated on real final scores only). No user-supplied or arbitrary third-party
  text is ever echoed back through a tool result.
- **Conversation data collection**: no - this app never sees or stores the user's conversation
  with Claude, only the fact that a tool was called (`McpToolCalled`, an anonymous Vemetric event
  with no conversation content).
- **Public documentation**: yes - `/developers`.

## After submitting

Review timelines aren't published by Anthropic; community reports range from two weeks to several
months. Track status and reviewer feedback at
https://claude.ai/admin-settings/directory/submissions. Escalations: mcp-review@anthropic.com.
