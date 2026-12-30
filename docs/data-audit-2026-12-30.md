# Data audit: school feeds vs. the live app (2026-12-30)

**Method.** `scripts/audit_feeds.py` compared each school's full calendar feed with
`/api/v1/events?range=weekend` for the 8 weekends from Fri 2027-01-01 to Sun 2027-02-21.
1,484 app rows, 6,866 feed entries, 105 of 105 feeds loaded. No database was read or written.

**How to read the numbers.** "Entries" are per school feed, so one game between two covered
schools can appear twice. "Rows" are distinct listings in the app. Ranking is by how much of
what a user sees is wrong or absent; there is no traffic data to weight by.

## 1. Most games are not in the app

Only **2,007 of 5,559** New England feed entries (36%) have a matching app row. About 2,880
games or meets are absent (2,724 of them head-to-head). Leaving out schools added to the seed
list today, it is still 1,992 of 5,307 (38%).

| School | In app / in feed |
|---|---|
| Amherst | 104 / 108 |
| Northeastern | 26 / 46 |
| Harvard | 30 / 103 |
| Boston College | 17 / 58 |
| Yale | 8 / 89 |
| Trinity | 8 / 106 |
| UConn | **0 / 51** |

Also at zero: Eastern Connecticut, UMass Boston, VTSU Castleton, Colby-Sawyer, Dean, Emmanuel,
Gordon, Maine-Farmington, Maine-Presque Isle, New Haven (plus schools only just added).
Examples missing: UConn vs. UMass Lowell men's hockey, Jan 9, 2 PM, Hartford; Bryant vs. Maine
men's basketball, Jan 2, 4 PM, Smithfield.

**Likely cause (inferred, not confirmed from logs): the nightly ingest never gets through the
school list.** UConn has 28 rows in September and none in December or January although its
feed has them and sport discovery still works today. Amherst, by contrast, has a final score
from Dec 29. The cron route looped over every school in the same order under a 300-second limit,
and a full run takes 15-25 minutes. **Check the Vercel cron logs to confirm.**

## 2. "Time TBA" on games that have a time

**277 rows** show TBA while the feed has a start time (439 of 1,484 rows are TBA in total).
Example: Tufts vs. Albertus Magnus hockey, Jan 2, feed 4:00 PM. Cause: not refreshed since the
times were announced (see 1).

## 3. Old times left beside new ones, and rows no feed has

- **92 rows** are superseded and safe to delete: 79 old start times, 12 wrong-school twins,
  1 date-shifted twin. Example: Amherst vs. Roger Williams hockey, Jan 1, listed at both
  3:00 PM (correct) and 7:00 PM.
- 48 matchups appear more than once on the same day.
- **63 rows** show a different time from the feed. Bentley vs. Franklin Pierce basketball,
  Feb 6: app 5:30 PM; feed 1:30 PM (women) and 3:30 PM (men).
- 62 rows are in no involved school's feed (cancelled, moved or placeholders such as
  "Salve Regina Tournament"); another 77 have a same-day game in that sport, but against a
  different opponent. Both need a look before deleting.

Cause: the dedupe key contains the start time, so any reschedule inserted a second row and
left the first one in place.

## 4. Wrong school shown

**45 rows** in the 8 weekends (more across the season). The opponent lookup was a substring
match, taking the first school alphabetically.

| Feed says | App showed | Should be |
|---|---|---|
| Maine | Maine Maritime | University of Maine |
| New Hampshire | Southern New Hampshire | University of New Hampshire |
| Providence | Johnson & Wales (Providence) | Providence College |
| UMass | UMass Dartmouth | UMass Amherst |
| MIT | Mitchell College | MIT |
| Williams | Roger Williams | Williams College |

The same rule also sent "Iona" and "American" to American International, "RIT" to Maine
Maritime, "Connecticut" to Central Connecticut and "RIC" to American International.
Example: BU vs. UMass hockey, Jan 8 at Agganis Arena, shows UMass Dartmouth.

Separately, one stale row shows UMass Lowell at **UMass Boston** (Mullins Center, Feb 19);
the feed says "at Massachusetts", i.e. Amherst.

## 5. TBA games shown a day early at 7 PM

**29 rows.** Date-only feed entries were read as midnight UTC on the server, which is 7 PM
Eastern the day before. Example: Williams at Middlebury track is Sat Jan 16 (time TBA); the app
says Fri Jan 15, 7:00 PM. 27 entries in all show a time the feed never gave.

## 6. Home games hidden for lack of a state

**74 feed entries** have no state in their location (or no location), so the New England filter
would never show them. Example: Bentley women's hockey vs. Assumption, Jan 31. Many of the rest
are TBD playoff placeholders.

## 7. Broken links

**39 rows** have a doubled Presto `sourceUrl`
(`https://ccsubluedevils.comhttps://ccsu.prestosports.com/...`): Lesley 18, Central
Connecticut 7, Endicott 6, Bridgewater State 6, Mount Holyoke 2.

## Smaller items

- **Venues:** 82 rows have venue "TBD". Only 4 state conflicts with the host feed were found
  (e.g. Franklin Pierce hockey in Winchendon, MA listed with NH).
- **Feeds:** the first run failed for Fitchburg State (404), MCLA (404) and VTSU Johnson (TLS
  error). `schools.ts` was changed by other work during the audit and all 105 then loaded.
- **Not in the app yet:** Brandeis, Post, Framingham, Salem and Worcester State were added to
  the seed today and need seed + ingest.
- **Not errors:** some "same school, two games at once" hits are real tri-meets.

## What was fixed in code (not deployed, not run against a database)

| Problem | Change |
|---|---|
| Wrong school (4) | `src/ingestion/schoolNames.ts`: strict matching plus aliases, no substring fallback. Unknown names stay as the feed wrote them. |
| Old times kept (3) | `reschedule.ts` + `upsert.ts`: a changed time updates the row. Doubleheaders are preserved and the host's time wins. |
| Day-early TBA (5) | `icsDate.ts`: date-only entries are Eastern midnight. |
| Hidden home games (6) | SIDEARM home games with no state use the school's city and state. |
| Doubled links (7) | Presto URLs resolved properly. |
| Partial refresh (1, 2) | Cron takes the stalest schools first and stops at 240s; discovery failures are recorded. |

`npx tsc --noEmit` is clean and 186 tests pass. Ingestion was also run end to end against a
throwaway local PGlite (8 schools from cached feeds, 2,601 rows): 16 of 17 reschedule scenarios
passed, and the second and third runs changed no rows. Testing also turned up and fixed an older
bug: the dedupe key had no sport, so two sports between the same schools at the same minute
overwrote each other.

**Known limit:** if the host's feed lists only one game of a doubleheader and the visitor's lists
only the other, the two are treated as one game and the host's time is kept.

The cron fix rotates through schools but still does only part of the list per night. If a
school takes 10-25 seconds, a full rotation takes about 4-10 days. For a weekly newsletter or
a current app, run the full ingest elsewhere (for example a scheduled GitHub Action).

## Cleanup for the owner (none of this has been run)

Existing rows do not repair themselves until they are re-ingested. In order, from this working
tree, with `DATABASE_URL` set to production:

```bash
npx tsx scripts/seed.ts                       # adds the newly seeded schools
npx tsx scripts/ingest.ts --all               # 15-25+ min; fills gaps and times
npx tsx scripts/reconcile.ts                  # dry run, then --apply
python3 scripts/audit_feeds.py --refresh --refresh-api --work-dir /tmp/gdne-audit
npx tsx scripts/cleanup-superseded.ts /tmp/gdne-audit/superseded.json          # dry run
npx tsx scripts/cleanup-superseded.ts /tmp/gdne-audit/superseded.json --apply  # after reading it
```

`seed.ts` only inserts new schools. A website or platform changed in `schools.ts` for a school
already in the database (today's feed-URL fixes) needs a manual update of that row.

Deploy the code too, or the nightly cron will keep writing rows with the old rules.
`cleanup-superseded.ts` skips any row a fan follows or has been alerted about.
