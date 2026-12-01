# #399 design note: a booking's status on the booking site decides whether it counts

**Status:** draft for the architect (2026-12-01). Kate's decisions on #399 (2026-12-01) are folded in.

## Problem
The app reads a booking's page once and then trusts what it read. Bookings start on the booking site as requests, and a request ends as a stay or is declined. The app misses both endings:

1. **A declined request stays live.** `C63QhLyg` (11/24–11/28, 4 nights, $60) was read once on 10-27 while it was a request. It was declined later: it left the calendar, but its page still opens and says "Declined". The app kept it live, on that week's roster and in Gross, Net and Payroll.
2. **Requests count as nights and pay.** `nightStays` (`src/utils/calculations.js:42`) counts every live boarding whatever its `booking_status`. The matrix draws a request as a hollow box and the roster marks it "(?)", but the totals include it.
3. **The app never learns a status changed.** A booking is re-read only when its calendar title or URL changes (`describeEdit`, `src/lib/scraper/syncQueue.js:172`). A status change alone (Requested → In progress → Completed, or → Declined) changes neither, so `C63QhQEZ` was still "pending" in the app after its stay was completed.
4. **The status reader doesn't know "Declined" or "Completed".** `extractEventStatus` (`src/lib/scraper/extraction.js:320`) knows only "cancel" and "request"; any other text reads as `confirmed`.
5. **The removed-booking check doesn't read the page it opens.** Reconcile opens a booking that left the calendar; a redirect cancels it, but a page that opens is only reported ("its page still opens", `src/lib/scraper/reconcile.js:198`) and left as it is, though the response already holds the status. And after its stay leaves the two-week window, nothing looks at it again.

Kate's decisions (2026-12-01, on #399):
- Requests don't count in pay. Confirmed, in-progress and completed stays count. Requested, declined and cancelled don't. An unknown status sends an alert and doesn't count.
- Requests stay on the roster, marked "(?)" as today (a request can become a real stay: `C63QhQEZ` was still a request the day before it arrived).
- Record every status change, so the request lifecycle can be learned from real data.
- Booking site = source of truth: the sync fixes the data, never a hand edit.

## Evidence (read-only, 2026-12-01)
| Claim | Source |
|---|---|
| The calendar link of every booking carries a numeric `data-status`; the schedule parser already reads it (`status`, `src/lib/scraper/schedule.js:59`) and the daytime parser stores it (`daytime_appointments.status`, `src/lib/scraper/daytimeSchedule.js:168`) | code |
| Code **2 = Requested**: `C63QhLyg`, `C63QhMhd`, `C63QhRwg`, `C63QhR4m` (detail pages read "Requested", or were requests when the app read them) | `daytime_appointments` + the pages, read 12-01 with Kate's OK |
| Code **6 = Completed**: `C63QhQEZ`, `C63Qh7Ym`, `C63Qh7Yn` (pages read "Completed"); 6 is the latest code on most past boardings (about 150 rows since February) | same |
| Code **1 = Scheduled** (confirmed, not started): every upcoming confirmed boarding today (`C63QhS4J`, `C63QhPol`, …); 60 of 60 rows dated 12-01 | `daytime_appointments` |
| Code **5 = In progress**: the code on confirmed stays last read during the stay (`C63QhN3Q` 11/20–28, last read 11-28; `C63QhN5e`; `C63QhMFU`), and on 2 daycare visits read the same day | `daytime_appointments` |
| A declined request isn't on the calendar; its page opens (200, `data-start_scheduled`) with an `.event-status` of "Declined" | `C63QhLyg`'s page |
| The detail page's `.event-status` reads "Requested", "Completed", "Declined" or "Request canceled" (recorded fixture); a confirmed upcoming booking has none | pages above; `src/__tests__/scraper` fixtures |
| `booking_status` is free text with default `'confirmed'`, no constraint | `supabase/migrations/020_add_booking_status.sql` |
| `booking_status` is read in: `nightStays`' callers (none filter it), `BoardingMatrix.jsx:150` (pending → hollow), `api/roster-image.js:770` (pending → "(?)"), `src/lib/pictureOfDay.js:185` (skips `'cancelled'`), `appointmentFilter.js:59` (skips `'canceled'` on first read) | `git grep booking_status` |
| Live boardings the app holds as `pending`: 6. Site today: 1 Declined, 3 Completed, 2 Requested | #399 table |

Not yet seen (open, to learn from the change log): a request turning into code 1 before its stay, a cancellation of a confirmed booking whose page stays open, any code other than 1, 2, 5, 6.

## Options

### Where the status comes from
**A. The calendar's code for every booking on a page already read, and the opened page for a booking that left the calendar (recommended).** The nightly scan already fetches this week, next week and a cursor week; each listed booking's code is in that HTML. Reconcile already opens every live booking that left the two weeks; its response already holds `.event-status`. A small sweep opens past-dated requests that left the window. **Extra requests: 0 for anything on the calendar; about 0–2 a night for the sweep, capped at 10.**

**B. Re-read every live booking's page each night.** Simple, but about 30–40 extra requests a night against a hard load constraint (ADR-001, sync redesign). Rejected.

**C. Re-read only requests' pages each night.** About 2–6 requests a night, and it never sees a confirmed booking start or end. Rejected: A is cheaper and sees more.

### How the change log is kept
**A. A new table `booking_status_changes` (recommended):** one row per change (booking, old, new, where it was seen, the site's code or text, when). Queryable, and the lifecycle questions above become one query. Migration 033 (#323's becomes 034).
**B. Lines in the nightly alert only.** No migration, but the history is only in `message_log` text. Rejected as the record; the alert still names changes (below).

## Choice: A and A

## What changes
1. **One mapping, two inputs** (`src/lib/scraper/bookingStatus.js`, new):
   - Calendar code: `1 → 'confirmed'`, `2 → 'pending'`, `5 → 'in_progress'`, `6 → 'completed'`, anything else → `'unknown'`.
   - Page `.event-status` text, first match wins: contains "cancel" → `'canceled'`; "declin" → `'declined'`; "complet" → `'completed'`; "progress" → `'in_progress'`; "request" → `'pending'`; no status block → `'confirmed'`; any other text → `'unknown'`. `extractEventStatus` uses it (fixes cause 4).
   - `countsForPay(status)`: true for `confirmed`, `in_progress`, `completed`; false otherwise. `null` (old rows) reads as `confirmed`, as `useBoardings.js:39` does today.
   - `'pending'` keeps its name, so the matrix and roster need no change for requests.
2. **Nightly scan applies calendar codes** (`runScheduleSync`, nightly cron only, as reconcile is; the Integration Check's scans stay check-only): for each listed booking with a stored boarding, map its code; if it differs from `boardings.booking_status`, update it and log the change. Same code on several day columns: the booking's latest column wins. Fixes causes 2–3 for everything on the calendar.
3. **Reconcile reads the page it already opened** (`classifyCandidateResponse` / `reconcileArchivedAppointments`): on `'present'`, map the page's status. `declined` or `canceled` → cancel the boarding as for a removed booking (`cancelBoardingForArchivedAppointment`, reason `'declined_on_site'` or `'request_canceled_on_site'`, within the same `MAX_ARCHIVES` budget); any other status → update and log it, and the "page still opens" line is dropped for it. Fixes cause 5 within the window.
4. **Past-request sweep** (after reconcile, same run): live boardings with `booking_status` in (`pending`, `unknown`), not listed on any page read tonight, check-out within the last 35 days, not already opened by reconcile. Open each page (`redirect: 'manual'`, the same `classifyCandidateResponse`), apply as in 3; a redirect to /schedule cancels as `'appointment_archived'`. Cap 10 a night (`MAX_CANDIDATES`); over the cap, none opened and the alert says so. This is what cancels `C63QhLyg` on the first night.
5. **One-time backfill, no site requests** (in migration 033): for live boardings held as `pending` whose latest `daytime_appointments` row (by `updated_at`) has code 1, 5 or 6, set the mapped status and log it with source `'backfill'`. Expected today: `C63QhQEZ`, `C63Qh7Ym`, `C63Qh7Yn` → `completed`. `C63QhLyg`'s latest code is 2 (from 10-28), so the sweep handles it.
6. **Pay counts only countable stays:** `nightStays` keeps a boarding only if `countsForPay(boarding.bookingStatus)`. Every total uses `nightStays` (REQ-036), so Dashboard, Calendar, Payroll, EmployeeTotals and the matrix totals all follow. The matrix still draws a request (hollow box), and its night isn't counted; the hollow box's tooltip says "Request: not counted in pay". Roster (`pictureOfDay`, `roster-image`) unchanged: requests stay with "(?)". A night whose only boarding is a request can't be assigned and paid as a boarding night: Outstanding shows none for it.
7. **First read** (`appointmentFilter.js`): skip `'declined'` as it skips `'canceled'` today. `'unknown'` is saved (so it's visible) but doesn't count.
8. **Alerts** (the nightly `sync-reconcile` message, no new job): one line per booking whose status changed tonight, e.g. "`C63QhRwg` request: Requested → Scheduled", "`C63QhLyg`: Declined on the site, cancelled", and "`X`: unknown status code 7 on the calendar, not counted until it's mapped". Also, each night, any request whose stay has started (still Requested on or after its check-in day): "not counted in pay until the site shows it in progress". A quiet night still sends nothing.
9. **Migration 033:** table `booking_status_changes` (`id`, `external_id`, `boarding_id` FK → boardings ON DELETE SET NULL, `old_status`, `new_status`, `source` in (`calendar`, `page`, `backfill`), `site_value` (the code or text), `seen_at` default now()); RLS on with no policies (service role only, like `site_access`); index on (`external_id`, `seen_at`). The backfill (5). A check script `supabase/checks/033_booking_status_check.sql` (rolled back): the table, its RLS, and the backfill's expected rows.
10. **Docs:** REQ-111 (booking status and pay), REQ-036 and REQ-108 notes, ADR-013 (a booking counts by its status on the site), RUNBOOK entry, `REQUEST_LIFECYCLE` stays in the private notes.

Tests (good-tests rules): recorded calendar and page shapes for each code and text, synthetic names; expected values by hand ("a request's two nights add $0 to Gross"); one rule per test; each seen failing. A guard test that `nightStays` is the only place pay filters status.

## Deploy order
Kate runs migration 033, then `supabase/checks/033_booking_status_check.sql` (must read ALL PASS, rolled back). Then merge, `check:deploy`. First night: the sweep should cancel `C63QhLyg` and the alert say so; `C63QhRwg` and `C63QhR4m` stay pending, on the roster with "(?)", out of pay.

## What breaks
- **Pay drops nights that were counted before:** every live request (2 upcoming today) leaves Gross/Net/Payroll. Intended. 0 live payments, so nothing paid changes.
- **A stay that really happened while the site still says Requested** (seen: `C63QhQEZ` the day before arrival) is out of pay until the site moves it on. The calendar code is read every night, so it counts from the first night the site shows 5 or 6. If the site leaves a real stay as Requested throughout, it stays out of pay: the alert lists requests whose stay has started, so Kate sees it.
- **An unmapped code drops a stay from pay** until it's mapped. The alert names the code and booking the first night it appears.
- **A declined booking with paid nights:** none exist (requests can't be paid after this change; 0 payments now). If one ever did, cancelling follows ADR-010; the payment is untouched, and #326 would flag it.
- **Load:** 0 extra requests for calendar bookings; sweep ≤ 10 a night, usually 0–2. Throttling (429/403) stops the run as today (`SiteThrottled`).
- **Integration Check** compares bookings, not statuses; unchanged.

## Threat
No new secret or external service. The new table holds booking IDs and statuses only (no names), service role only. The alert lines carry booking IDs and status words; reconcile's lines already carry pet names, unchanged.

## How we'll know it's working
- The first night: `C63QhLyg` cancelled with reason `'declined_on_site'`, a `booking_status_changes` row, the alert line; Gross for 11-24..27 down by $60 a night.
- `booking_status_changes` gains rows as requests move; Kate's lifecycle questions answered from it.
- 0 live boardings held as `pending` whose stay ended more than 35 days ago without a change row (query in the RUNBOOK).

## How we'll know when it isn't
- An unknown code or text: the alert says so the same night.
- The sweep over its cap: the alert says "not checked".
- A request whose stay has started and is still Requested: listed in the alert each night until it changes.
- The cron's `schedule` health row carries counts (`statusChanges`, `sweepOpened`), and ops-watch already reports a failed or missing run.
