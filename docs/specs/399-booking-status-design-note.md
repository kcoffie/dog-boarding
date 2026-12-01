# #399 design note: a booking's status on the booking site decides whether it counts

**Status:** architect: proceed with changes (2026-12-01); all 13 findings folded in below. Kate's decisions on #399 (2026-12-01) are folded in; her answers to the last two questions are at the end. Built 2026-12-01 (REQ-111, ADR-013); what the build changed is under "Build notes" at the end.

## Problem
The app reads a booking's page once and then trusts what it read. Bookings start on the booking site as requests, and a request ends as a stay or is declined. The app misses both endings:

1. **A declined request stays live.** `C63QhLyg` (11/24–11/28, 4 nights, $60) was read once on 10-27 while it was a request. It was declined later: it left the calendar, but its page still opens and says "Declined". The app kept it live, on that week's roster and in Gross, Net and Payroll.
2. **Requests count as nights and pay.** `nightStays` (`src/utils/calculations.js:42`) and `RevenueView` (`src/components/RevenueView.jsx:8`) count every live boarding whatever its `booking_status`. The matrix draws a request as a hollow box and the roster marks it "(?)", but the totals include it.
3. **The app never learns a status changed.** A booking is re-read only when its calendar title or URL changes (`describeEdit`, `src/lib/scraper/syncQueue.js:172`). A status change alone changes neither. **36 live past stays** (April–November) are still `pending` in the app although the calendar shows them completed.
4. **The status reader doesn't know "Declined" or "Completed".** `extractEventStatus` (`src/lib/scraper/extraction.js:320`) knows only "cancel" and "request"; any other text reads as `confirmed`.
5. **The removed-booking check doesn't read the page it opens.** Reconcile opens a booking that left the calendar; a redirect cancels it, but a page that opens is only reported ("its page still opens", `src/lib/scraper/reconcile.js:198`), though the response already holds the status. Once its stay leaves the two-week window, nothing looks at it again.

Kate's decisions (2026-12-01, on #399):
- Requests don't count in pay. Confirmed, in-progress and completed stays count; requested, declined and cancelled don't. An unknown status sends an alert and doesn't count.
- Requests stay on the roster, marked "(?)" as today (a request can become a real stay: `C63QhQEZ` was still a request the day before it arrived).
- Record every status change, so the request lifecycle can be learned from real data.
- Booking site = source of truth: the sync fixes the data, never a hand edit.

## Evidence (read-only, 2026-12-01)
| Claim | Source |
|---|---|
| Each booking's calendar link carries a numeric `data-status`. The nightly scan's daytime parser reads it per day column (`parseDaytimeSchedulePage`, `src/lib/scraper/daytimeSchedule.js:168`) and stores it (`daytime_appointments.status`). The scan's booking parser (`parseScheduleHtml`, `syncRunner.js:128`) does **not** read it; `schedule.js:59` is the browser path only | code (architect 1) |
| The table's own comment: `1=upcoming, 5=in-progress, 6=completed` | `supabase/migrations/018_*.sql:44` |
| Code **2 = Requested**: `C63QhLyg`, `C63QhMhd`, `C63QhRwg`, `C63QhR4m` (pages read "Requested", or were requests when the app read them) | `daytime_appointments` + the pages, read 12-01 with Kate's OK |
| Code **6 = Completed**: `C63QhQEZ`, `C63Qh7Ym`, `C63Qh7Yn` read "Completed" on their pages; 6 is the latest code on most past boardings | same |
| Code **1 = Scheduled**: every upcoming confirmed boarding today (`C63QhS4J`, `C63QhPol`, …) | `daytime_appointments` |
| Code **5 = In progress**: on confirmed stays last read during the stay (`C63QhN3Q`, `C63QhN5e`, `C63QhMFU`) | `daytime_appointments` |
| A declined request isn't on the calendar; its page opens (200, `data-start_scheduled`) with `.event-status` "Declined" | `C63QhLyg`'s page |
| Page `.event-status` texts seen: "Requested", "Completed", "Declined", "Request canceled" (fixture). A confirmed upcoming booking has none. "In progress" not yet seen on a page | pages above; fixtures |
| Live boardings: 393. Held as `pending`: 39. Of those, 36 have a latest calendar code of 6 or 5 (35 × 6, 1 × 5), 3 a code of 2 (`C63QhLyg`, `C63QhRwg`, `C63QhR4m`). Live `confirmed` boardings whose latest code is 2: **0**. No booking has two codes in its latest scan | production query (script in the session scratchpad) |
| `booking_status` writers: `mapping.js:92` (new boarding) and `mapping.js:509` (every page read), reached from the detail cron, the Integration Check's `drainDetailQueue` (`scripts/integration-check.js:473-489`) and Sync Now (`sync.js:398`). No log of changes | code (architect 4) |
| `booking_status` readers: `BoardingMatrix.jsx:150,154` and `api/roster-image.js:770` (`=== 'pending'`), `pictureOfDay.js:185` (`'cancelled'`, a spelling nothing writes: extraction writes `'canceled'`), `appointmentFilter.js:59` | `git grep` |
| `booking_status` is free text, default `'confirmed'`, no constraint | `supabase/migrations/020_add_booking_status.sql` |

Not yet seen (to learn from the change log): a request turning into code 1 before its stay; a cancelled confirmed booking whose page stays open; any code other than 1, 2, 5, 6.

## Options

### Where the status comes from
**A. The calendar code for every booking on a page already read, and the opened page for a booking that left the calendar (recommended).** The nightly scan already fetches this week, next week and a cursor week, and already parses each column's code. Reconcile already opens every live booking that left the two weeks. A small sweep opens past-dated requests that left the window. **Extra requests: 0 for anything on the calendar; the sweep usually 0–2 a night, capped (below).**
**B. Re-read every live booking's page each night.** About 30–40 extra requests a night against a hard load constraint. Rejected.
**C. Re-read only requests' pages each night.** Never sees a confirmed booking start or end, and costs more than A. Rejected.

### How the change log is kept
**A. A new table `booking_status_changes` (recommended).** Queryable; the lifecycle questions become one query. Migration 033 (#323's becomes 034).
**B. Lines in the nightly alert only.** The history would live only in `message_log` text. Rejected as the record.

## Choice: A and A

## What changes
1. **One mapping** (`src/lib/scraper/bookingStatus.js`, new). Spelling: `'canceled'` (as extraction writes it). Statuses: `confirmed`, `in_progress`, `completed`, `pending`, `declined`, `canceled`, `unknown`.
   - Calendar code: `1 → confirmed`, `2 → pending`, `5 → in_progress`, `6 → completed`; **blank or 0 → no information (never written)**; any other number → `unknown`.
   - Page `.event-status`, first match wins: "cancel" → `canceled`; "declin" → `declined`; "complet" → `completed`; "progress" → `in_progress`; "request" → `pending`; other text → `unknown`; **no status block → `confirmed`**. `extractEventStatus` uses it.
   - `countsForPay(status)`: true for `confirmed`, `in_progress`, `completed`, and `null` (old rows read as confirmed, `useBoardings.js:39`).
2. **One writer, `applyBookingStatus(externalId, status, source, siteValue)`**, used by every path (calendar, reconcile, sweep, and `mapping.js` with source `'detail'`, so the detail cron, the Integration Check's drain and Sync Now all go through it). It:
   - writes every boarding of the booking (`<id>` and `<id>_pN`, via `findBookingBoardings`, `mapping.js:662`);
   - logs only real changes, one row per boarding;
   - **never lets a page with no status block (`confirmed`) downgrade `in_progress` or `completed`** (a page read during a stay would otherwise flip-flop with the calendar);
   - never writes from a blank or 0 calendar code.
3. **Nightly scan applies calendar codes** (`runScheduleSync`, nightly cron only; the Integration Check's own scans stay check-only, but its detail drain uses the writer in 2). Source: `parseDaytimeSchedulePage`'s rows for the same pages; for each booking, the row with the latest `appointment_date`. If one scan shows a booking with two different codes, write nothing for it and alert.
   - **Mass-change guard:** if more than 5 bookings would move out of "counts" in one night (`confirmed`/`in_progress`/`completed` → anything else), apply none of those and alert ("not applied: N bookings would leave pay, check the calendar parser"). Moves into "counts" and moves among countable statuses still apply. A layout change that drops `data-status` gives blanks, which write nothing anyway.
4. **Reconcile reads the page it already opened.** On `'present'`, map the page's status and apply it. `declined` or `canceled` → the gone path's all-or-nothing archive and undo (`reconcile.js:228-249`): archive the `sync_appointments` row and cancel its boardings, with `cancelBoardingForArchivedAppointment` taking a reason parameter (`'declined_on_site'`, `'request_canceled_on_site'`; today it hard-codes `'appointment_archived'`, `reconcile.js:110`), within `MAX_ARCHIVES`. Archived, it stops being a nightly candidate; if the site lists it again, the existing restore path brings it back (`syncRunner.js:465-470`, `reconcile.js:268`; the save at `syncRunner.js:813` writes the page status before the restore at :825). Any other status → applied and logged, and the "page still opens" line is dropped for it.
5. **Past-request sweep** (after reconcile, same run). Candidates: bookings (grouped by booking ID, one request per booking) with a live boarding whose `booking_status` is `pending` or `unknown`, not listed on any page read tonight, not opened by reconcile, check-out within the last 35 days, and `status_checked_at` older than 3 days or empty. Opens the newest URL from `sync_queue` (as reconcile does, `reconcile.js:177-183`), `redirect: 'manual'`, the same `classifyCandidateResponse`. Applies as in 4; a redirect to /schedule archives and cancels as `'appointment_archived'`. Stamps `status_checked_at`. Opens the oldest 5 by check-out; the rest wait for the next night, and the alert says how many. An unexpected answer stops the sweep only (reconcile's results stand). `SiteThrottled` stops the run as today. First night: `C63QhLyg` is cancelled.
6. **Run time:** worst case 3 pages + 10 reconcile + 5 sweep = 18 requests at ≥ 1.5 s pacing (`config.js:11`) plus response time, about 30–45 s. `api/cron-schedule.js` has no `maxDuration` in `vercel.json`; set it to 60 s explicitly, and the sweep stops opening pages once the run has used 40 s.
7. **One-time backfill, no site requests** (in migration 033). For each live boarding held as `pending`: take the booking's `daytime_appointments` rows (joined on `regexp_replace(b.external_id, '_p\d+$', '')`) at that booking's maximum `updated_at`; if they carry exactly one code and it is 1, 5 or 6, set the mapped status and log it (source `'backfill'`); otherwise skip it and list it. **Expected: 36 bookings (35 → `completed`, 1 → `in_progress`); 0 skipped; 3 stay `pending`** (`C63QhLyg`, `C63QhRwg`, `C63QhR4m`). The reverse case (confirmed in the app, code 2 on the calendar) is 0 today; the check script asserts it.
8. **Pay counts only countable stays:** one shared `countedBoardings(boardings)` (live and `countsForPay`), used by `nightStays` and `RevenueView`. Dashboard, Calendar, Payroll, EmployeeTotals, the matrix totals and Revenue all follow. A guard test fails if any money view reads boardings without it.
9. **Display:** the matrix's hollow box and the roster's "(?)" use `!countsForPay(status)` instead of `=== 'pending'`, so an `unknown` stay looks unconfirmed too. Hollow box tooltip: "Not confirmed: not counted in pay". `pictureOfDay.js:185`'s dead `'cancelled'` check goes; `cancelled_at` stays the test. Requests stay on the roster.
10. **First read** (`appointmentFilter.js`): skip `declined` as it skips `canceled` today.
11. **Alerts** (the nightly `sync-reconcile` message; no new job). Only changes that affect pay or the roster: into or out of "counts", declined or cancelled, unknown code or text, a code conflict, the mass-change guard, the sweep's backlog. Every change still goes to the table. Also, each night, a request whose stay has started (still Requested on or after check-in): "not counted in pay until the site shows it in progress or completed"; it stops 35 days after check-out with a final line, "left out of pay: fix it on the booking site if the dog stayed". A quiet night still sends nothing.
12. **Migration 033:**
    - Table `booking_status_changes`: `id`, `external_id` (the bare booking ID), `boarding_id` (FK → boardings ON DELETE SET NULL), `old_status`, `new_status`, `source` in (`calendar`, `page`, `sweep`, `detail`, `backfill`), `site_value` (code or text), `seen_at` default now(). RLS on, no policies (service role only). Index on (`external_id`, `seen_at`).
    - `sync_appointments.status_checked_at timestamptz`.
    - CHECK on `boardings.booking_status` in the seven values (or null), after the backfill.
    - The backfill (7).
    - Check script `supabase/checks/033_booking_status_check.sql` (rolled back): table, RLS, constraint, the 36 backfilled rows, 0 reverse-case rows.
13. **Docs:** REQ-111 (booking status decides pay), notes on REQ-036 and REQ-108, ADR-013, RUNBOOK entry. `REQUEST_LIFECYCLE` stays in the private notes.

Tests (good-tests rules): recorded calendar and page shapes for each code and text, synthetic names; expected values by hand ("a request's two nights add $0 to Gross"; "a page with no status block leaves `completed` as it is"); one rule per test; each seen failing. Guard tests: one status writer; one pay filter.

## Deploy order
Kate runs `supabase/migrations/033_booking_status.sql`, then `supabase/checks/033_booking_status_check.sql` (must read ALL PASS, rolled back). Then merge, `check:deploy`. First night: `C63QhLyg` archived and cancelled (`'declined_on_site'`), one alert line; `C63QhRwg` and `C63QhR4m` stay pending, on the roster with "(?)", out of pay.

## What breaks
- **Pay drops nights counted before:** 2 upcoming requests (`C63QhRwg` 3 nights, `C63QhR4m` 6 nights) leave Gross/Net/Payroll, and `C63QhLyg`'s 4 nights × $60 leave 11-24..27. Intended. 0 live payments, so nothing paid changes.
- **Without the backfill, 36 real past stays would leave pay.** The migration does the backfill before the code ships, and the check script proves it.
- **A real stay the site leaves as Requested** is out of pay until the site moves it on; the alert names it each night, then once more as "left out of pay".
- **An unmapped code** is out of pay until mapped; the alert names it the first night.
- **A declined booking with paid nights:** none possible after this (requests can't be paid); 0 payments now. If it ever happened, ADR-010's cancel leaves the payment as it is, and #326 would flag it.
- **Load:** 0 extra requests for calendar bookings; sweep ≤ 5 a night, each booking at most every 3 days. Throttling stops the run as today.

## Threat
No new secret or service. The new table holds booking IDs and statuses only (no names), service role only. Alert lines carry booking IDs and status words.

## How we'll know it's working
- First night: `C63QhLyg` cancelled with reason `'declined_on_site'`, its change row, its alert line; 11-24..27 Gross down $60 a night.
- `booking_status_changes` gains rows as stays move 1 → 5 → 6 and requests move on; Kate's lifecycle questions are answered from it.
- RUNBOOK query: 0 live boardings held as `pending` whose stay ended more than 35 days ago without a change row.

## How we'll know when it isn't
- Unknown code or text, code conflict, mass-change guard, sweep backlog: each in the alert the same night.
- The cron's `schedule` health row carries `statusChanges`, `sweepOpened`, `statusGuardTripped`; ops-watch already reports a failed or missing run.

## Questions for Kate
1. **In progress counts?** The site shows "in progress" (code 5) during a stay. Recommended: it counts, like confirmed and completed (otherwise every current stay would leave pay while the dog is there).
2. **Report-only first night?** As with #316 (ADR-010), the first night could only report what it would change, then apply from the second night. Recommended: **no**. The backfill is checked before the merge, and the first night's only cancel is `C63QhLyg`, which you've confirmed is declined.

## Kate's answers (2026-12-01)
1. In progress counts: **yes**.
2. Report-only first night: **no**; changes apply from the first night.

## Build notes (2026-12-01)
Where the build differs from the plan above, and why:
1. **The sweep also opens live boardings held as `declined` or `canceled`**, not only `pending`/`unknown`. A detail re-read that the filter skips (declined, cancelled) now writes the status (item 10), but only reconcile and the sweep cancel. Without this, such a boarding would sit live (out of pay, on the roster with "(?)") until it re-entered the two-week window.
2. **Reconcile still reports "page still opens" for a page with no status block** (confirmed). Item 4 drops the line for every non-cancel status; a confirmed booking missing from the calendar is still the "schedule reader may be missing bookings" signal, so it stays for that case only.
3. **The morning boarders list leaves out a live `declined` or `canceled` boarding** (item 9 replaced the dead `'cancelled'` check with the spellings the sync writes), for the night between a status write and the cancel.
4. **The Calendar still lists live requests and unknown statuses** (day cells and Arriving/Staying/Departing); only its totals leave them out. It's the schedule, as the rosters are. Open for Kate.
5. **Migration 033's check** gates on structure (the backfill left no qualifying request, no reverse case, each backfill row matches its code and boarding, none on a cancelled boarding) and shows the counts as INFO lines, so a booking that moved on between the 12-01 read and the run doesn't stop the deploy by itself.
6. **Reviewer (2026-12-01), changes made:** Sync Now writes no status (it runs as the signed-in user; the log is service-role only), so its saves and reconcile pass `writeStatus: false`. Cancels come before status writes. The sweep keeps ADR-010's "more than 3 removed: none" cap. A 429 in the sweep still sends the alert. Detail reads' changes from the last 24 h are in the alert. Check line 6c is INFO.
7. **Run time:** item 6's `maxDuration: 60` would have *lowered* the limit (the cron runs on Fluid compute's 300 s default, and reconcile alone can take ~85 s). Set to 300 s; the sweep's budget is 180 s.
