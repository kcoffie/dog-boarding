# #387 design note: daytime visits the site no longer shows stay in the database and can reach the roster

**Status:** architect: proceed with changes (2026-12-08); all 12 findings folded in below. Kate's decisions (2026-12-08) at the end.

## Problem
`daytime_appointments` is only ever upserted, keyed on `(external_id, appointment_date)` (`upsertDaytimeAppointments`, `src/lib/scraper/daytimeSchedule.js:296-329`). Nothing removes or marks a row once the site stops showing it. The roster reads every DC/PG row for today and yesterday with no check that it is current (`queryAppointmentsByDate`, `src/lib/pictureOfDay.js:90-98`), so:

1. **Removed visits stay.** A visit taken off the schedule keeps its row. If the dog has no other current row that day, it shows on the roster although it is not on the schedule. If its only current row is with another worker, it shows under two workers.
2. **Check-ins leave a second row.** When a visit is checked in or completed, the site lists it under a new ID in the same series (`data-series`). The old ID's row stays beside the new one. The roster's per-worker dedupe by pet names hides it when the worker is the same.
3. **Nothing notices.** The Integration Check only reports visits on the site that are missing from the database (`compareDaytimeResults`, `scripts/integration-check.js:388-414`), never the other way.

Roster: yes (triage rule: high, due Tue 12-22). Pay: no (daytime credit comes from `nightStays`; `calculateDaytimeCredit` and `queryDaytimePetNames` are never called).

## Evidence (read-only; service key, named columns; no booking-site requests beyond the one 12-07 page)
| Claim | Source |
|---|---|
| 12-07, as read on 12-08: 89 DC/PG rows for that date; 40 current, 49 not: 36 check-in leftovers (series still on the site under a newer ID) and 13 visits gone from the site. Of the 13: 8 hidden by the dedupe, 2 would put a dog under two workers, 3 would put a dog not on the schedule on the roster | private evidence file (one site page read 12-07 ~11:45am PT, Kate's OK) and table reads 12-08 |
| 12-08, as read on 12-08: 60 rows, 15 not current (9 hidden, 2 other worker, 4 no current row) | table read; not checked against the site |
| Check-ins change the ID for most visits every day: 36 of 53 series on 12-07 and 41 of 62 on 12-03 got a new ID during the day | table reads |
| In every two-row series on 12-07 (36), the newer ID is the row the latest read wrote: the old ID's absence and the new ID's presence arrive in the same page | table read |
| **`data-ts` is not the column's midnight for DC/PG:** 1000 of 1000 DC/PG rows since 11-01 have `day_ts` = the visit's start time. A DC visit open over several days (`is_multiday_end`) can carry a date outside the page's week (a 12-04 row written by a read of the 12-07 week page). The comment at `daytimeSchedule.js:149` is wrong | table reads; code |
| The same ID can appear on several dates (133 of 585 DC/PG IDs since 11-01): a recurring visit keeps its ID across days until it is checked in | table read |
| Three scheduled writers, all reading week pages (`/schedule/days-7/Y/M/D`): the nightly scan (`api/cron-schedule.js:53`, 00:05 UTC; this week, next week and a cursor week, `syncRunner.js:291-298`), the Integration Check's sync-before-compare (`scripts/integration-check.js:523`, GitHub 00/08/16 UTC), and the roster's refresh before each send (`refreshDaytimeSchedule`, `src/lib/notifyHelpers.js:44-120`; 11, 12, 14, 15, 16 UTC). Also manual: `workflow_dispatch`, a local IC run, `/api/notify?date=` (`notify.js:438-440`). The Friday-pm path returns before the refresh (`notify.js:391`) | code; `vercel.json`; `integration-check.yml` |
| Writers overlap: IC 16:00 UTC and the 8:30am refresh at 16:00; IC 00:00 (often late) and the nightly at 00:05; manual runs at odd minutes (05:33, 19:30, 22:18, 22:32 seen in the table) | schedules; table |
| Server fetches follow redirects (`auth.js:327-333`); only the browser proxy path refuses a 3xx (`:302-305`). `fetchScheduleHtml` (`syncRunner.js:109-118`) checks status and login text; `refreshDaytimeSchedule` (`notifyHelpers.js:72-75`) checks only `ok` | code |
| The parser silently drops a block with no `data-id` or href (`daytimeSchedule.js:142-147`), skips one with a bad `data-ts` (`:153-157`), and stores an unknown `cat-` as `service_category` null (`:181-185`) | code |
| Readers: `pictureOfDay.js:94` (roster, today + yesterday, DC/PG); `scripts/integration-check.js:328` (IC, today, every category); `api/roster-image.js:1025` (the "as of" fallback, through `getPictureOfDay`); `src/context/DataContext.jsx:235-253` (`queryDaytimePetNames`, exposed at `:287`, never called); `supabase/checks/033_booking_status_check.sql:20-24` (a one-time check). `notify-intraday` and `intraday-image` read only boarders | `grep -rn daytime_appointments` (incl. `.jsx`, `supabase/`) |
| The IC builds "today" from the runner's date (`integration-check.js:323-324`) and its midnight with local `setHours` (`:392`); GitHub runners are UTC, so the 00:00 UTC run compares San Francisco's **tomorrow**, while its browser loads `/schedule` (`:220`), the current week. Its DOM list dedupes by ID only (`:259-262`), so a recurring ID's later occurrence is dropped | code; `integration-check.yml` (no TZ) |
| Week pages are Sunday to Saturday | `docs/job_docs/sync-crons.md:77` (live pages, 10-19); the design below does not depend on it |

## Options
**A. Mark rows not current (recommended).** A `gone_at` column; every sighting clears it; a row the page should have shown but didn't gets it set; readers filter it. A wrong mark is visible and undone by the next read that sees the visit.
**B. Delete the rows.** No reader changes, but a wrong delete leaves no trace. Rejected.
**C. Readers keep only rows refreshed by the latest run.** No write change, but the writers run at different times with different pages, a part-failed run leaves mixed timestamps, and every reader carries the rule. Rejected.

## Choice: A, with these rules

**What a page may judge (findings 1, 4, 5).** A page judges a date only when all hold:
- the fetch was not redirected (`response.redirected` false and `response.url` the URL requested); a failed or redirected fetch judges nothing;
- the parser skipped no `/schedule/a/` block on the page (the parser returns a `skipped` count; any skip → the page judges nothing);
- the date is in the page's URL week (built from the same `Date` as the URL, as `sundayOf` does, `syncRunner.js:449-453`) **and** the page parsed at least one DC/PG visit on that date. A date with no parsed visit is not judged, so a cut-short or mis-dated page can't empty a day.

**What counts as seen.** Every `(external_id, appointment_date)` the page parsed, whatever its category. Only DC and PG rows are ever marked (what the roster and the IC read).

**The sanity stop (finding 2), in series, not IDs.** For a judged date, count the date's current series (before this page) whose series is not on this page. Check-in leftovers don't count: their series is still there. If more than half of the date's current series would go, that date is not marked and the run reports why. **Amended 12-08 (Kate, after review):** and at least 2 would go (migration 036); under the first rule a day with one visit was held on every read once that visit was replaced. Day one by series: 12-07 13 of 53, 12-08 15 of 60 (both 25%): passes. No DC/PG row has a null `series_id`.

**One step in Postgres (finding 3).** The upsert and the mark run in one database function (`sync_daytime_page`, called by RPC) that takes the page's rows, its judged dates and its `fetched_at` (when the HTML was fetched):
- each row it writes gets `seen_at = fetched_at` and `gone_at = null`, unless the row already has a `seen_at` newer than `fetched_at` (a later read already wrote it): then the row is left as it is;
- it marks `gone_at = fetched_at` only on DC/PG rows of the judged dates that this page didn't show **and** whose `seen_at` is older than `fetched_at`.
So a slow run can't undo a newer run's work in either direction, and both sides compare one clock (`fetched_at`, not the trigger's `updated_at`). One call per page.

The **check-in case needs no rule of its own**: a page shows the new ID and not the old one at once (36 of 36 on 12-07), so the old row is marked in the same step that writes the new one. Residual risk: a page showing neither ID drops that dog until the next read. The series stop won't catch one dog; the IC's both-ways compare will.

## What changes
1. Migration 035: `daytime_appointments.seen_at timestamptz`, `gone_at timestamptz` (null = current), a partial index on `(appointment_date) where gone_at is null`, and the function `sync_daytime_page` (service role only). `seen_at` starts as `synced_at` for existing rows.
2. `parseDaytimeSchedulePage` returns `{ rows, skipped }`; its comment on `data-ts` is corrected.
3. `runScheduleSync` and `refreshDaytimeSchedule` call `sync_daytime_page` once per page instead of `upsertDaytimeAppointments`, with the judged dates by the rules above. Booking-site requests: **0 new**.
4. Readers filter `gone_at is null`: `pictureOfDay.js:94`, `integration-check.js:328`. `queryDaytimePetNames` (`DataContext.jsx:235-253`) is deleted here instead of with #432. A guard test (fs-based) fails when any read of the table in `src/`, `api/`, `scripts/` or `supabase/` lacks the filter.
5. **The IC compares both ways, correctly (finding 6):** today is San Francisco's date (`siteNow()`); the DOM list is keyed by `(id, date of data-ts)`; the DB side is DC/PG and `gone_at is null`; a date is compared only if its column is on the page the browser loaded. A current DB row that the page doesn't show is an issue ("In the database but not on the schedule").
6. **Nothing fails silently (finding 10):** the function returns `{ upserted, marked, held, errors }`. The nightly puts `daytimeGone`, `held` and `errors` in its `cron_health` result and its alert. `refreshDaytimeSchedule` turns a hold or an error into a `warning`, which alerts through `sendRefreshAlert` (deduped per date: only the first window's hold reaches Kate; the IC catches what follows).

## Existing rows
No cleanup is needed for the roster. The roster and the IC read only today and yesterday, and each roster send is preceded by a refresh of the current week, so on the first day this week's stale rows are marked before anything reads them. Older weeks are never read by live code. Options for Kate: (1) leave older rows unmarked (recommended), or (2) an owner-run SQL that marks, in past weeks, a DC/PG row as gone when its series has a newer ID on the same date (check-in leftovers, provable from the table). Removed visits in past weeks can't be proven gone without site reads.

## What breaks
- **First day:** the roster's hash gate hashes `series_id` per dog (`pictureOfDay.js:459-470`). Marking check-in leftovers doesn't change it; removed visits do, so the first refresh sends an updated roster: about 6 changes for 12-08's numbers (2 dogs under a second worker, 4 dogs not on the schedule).
- **A parse change that hides visits** without skipping blocks: held by the series stop when large; a small one shows in the IC; the next good read undoes it.
- **On Saturday evening in SF** (00:05 UTC Sunday) the nightly reads the next two weeks, not the current one; the current week is still judged by the IC's 08 and 16 UTC runs and the roster refreshes. Consistent, because URL and week come from the same date.
- **`updated_at` moves on a mark** (trigger, migrations 015/019); the "as of" fallback may show a later time. Nothing compares against it any more.

## Threat
No new secret, job or service. A new function, executable by the service role only (revoke from `anon` and `authenticated`); RLS on the table unchanged (authenticated read, `018:90-93`). No client data added.

## How we'll know it's working
- Tests from recorded page shapes (synthetic names): a removed visit is marked; a check-in leftover is marked and its new ID isn't; a redirected, failed or partly skipped page marks nothing; a date with no parsed visit isn't judged; a DC row dated outside the page's week (open visit) is never judged; Boarding rows are never marked; a row seen again is current again; the series stop holds a date losing more than half its series; two interleaved runs (older `fetched_at` finishing last) neither revive a gone row nor mark a newer one. The function's checks run on the local PGlite harness, and Kate runs its check script on production.
- After deploy: the IC's "In the database but not on the schedule" list stays empty and its counts match.
- An IC run with any issue doesn't pass, so `check:daily`'s integration line stops being pass (`src/lib/dailyCheck.js:160-178`).

## How we'll know when it isn't
- The IC lists a row in the database but not on the schedule (a missed mark), or a visit missing from the database (a wrong mark not yet undone).
- A hold or an error: in the nightly alert, or the refresh warning.

## Questions for Kate
1. Mark (A) rather than delete (B)?
2. Older weeks: leave them (recommended) or run the check-in cleanup SQL?
3. The series stop at "more than half of a date's series": hold and report (recommended), or hold silently and let the IC catch it?
4. First day: the first roster send after deploy goes out as an update with about 6 dogs moved or removed. Fine, or deploy after the day's last send?

## Kate's answers (2026-12-08)
1. Mark (A).
2. Leave older weeks unmarked; no cleanup SQL.
3. A held date is reported (nightly alert, refresh warning).
4. No special deploy timing: the first send after deploy goes out as an update.
