# ADR-013: A booking's status on the booking site decides whether it counts

**Status:** Accepted (Kate, 2026-12-01 decisions on #399; architect: proceed with changes, 13 findings folded in)
**Date:** 2026-12-01 (#399)
**Extends:** ADR-010 (removed bookings cancelled nightly): reconcile now also reads the status on the page it opens.

---

## Context
- Bookings start on the booking site as requests. A request ends as a stay (Requested → Completed) or is declined. A declined request leaves the calendar, but its page still opens.
- The app read a booking's page once and re-read it only when its calendar title or URL changed. A status change changes neither, so the app never learned it.
- The status reader knew only "cancel" and "request"; "Declined" and "Completed" read as confirmed.
- Requests counted in nights and pay. A declined request stayed live, on the roster and in pay (the case that started #399, 4 nights). 36 real past stays were still held as requests.
- Evidence, options and the architect's review: `docs/specs/399-booking-status-design-note.md`.

## Decision
- **Seven statuses, one mapping** (`src/utils/bookingStatus.js`): confirmed, in progress, completed, pending (a request), declined, canceled, unknown. The calendar's `data-status` code and the page's status text both map here. A code or text nobody has seen is `unknown`, never `confirmed`.
- **Only confirmed, in-progress and completed stays count** in nights and money. Requests stay on the rosters, marked as not confirmed (a request can still become a stay). Every view that prices nights reads boardings through one filter, `countedBoardings`.
- **One writer** (`applyBookingStatus`) for every path that learns a status: the nightly calendar codes, the pages reconcile and the sweep open, and every detail read. It writes every dog's boarding of the booking and logs each real change in `booking_status_changes`, so the request lifecycle can be learned from real data. A page with no status block never moves a stay back from in progress or completed.
- **Where the status comes from, cheapest first:**
  - the calendar codes the nightly scan already reads (0 extra requests);
  - the page reconcile already opens for a booking missing from the calendar (0 extra);
  - a small sweep of past requests that left the calendar: at most 5 pages a night, each booking at most every 3 days, only within 35 days of check-out.
- **A declined or cancelled booking is cancelled like a removed one** (ADR-010's all-or-nothing cancel and archive, with its own reason), and is restored the same way if the site lists it again. The cancel comes first, then the status, so a failed cancel leaves nothing half done. The sweep keeps ADR-010's cap: more than 3 removed pages in a night cancels none of them.
- **Only server-side runs write statuses.** The change log is service-role only; Sync Now runs in the browser as the signed-in user, so it writes no status and the nightly run records it. No new database permission for signed-in users.
- **Guards, not a report-only night** (Kate's Q2): more than 5 bookings leaving pay in one night applies none of those moves; two codes in one scan changes nothing. Each is in that night's alert. Migration 033's backfill is checked on production before the merge.
- **A request still Requested after check-in is named every night**, then once more 35 days after check-out ("left out of pay"). The site is fixed, never the app.

## Options rejected
- **Re-read every live booking's page each night:** about 30–40 extra requests a night against a hard load limit.
- **Re-read only requests' pages each night:** never sees a confirmed stay start or end, and costs more than the calendar codes.
- **Keep the change history only in the alert text:** it would live only in `message_log`; a table makes the lifecycle questions one query.
- **A report-only first night:** the backfill is proven by the check script before the merge, and the first night's only expected cancel is a booking Kate confirmed is declined.

## Consequences
- A real stay the site leaves as Requested is out of pay until the site moves it on; the alert names it each night.
- An unknown code or text is out of pay until mapped; the alert names it the first night.
- Without the backfill, 36 real past stays would have left pay: it runs in the migration, before the code ships.
- The nightly run may take longer: up to ~2 min on a busy night. `maxDuration` is set to 300 s (Fluid compute's default, made explicit; the design note's 60 s would have cut reconcile short), and the sweep stops opening pages after 180 s. A 429 or any other error in the sweep still sends the night's alert first.
- The Calendar still lists live requests and unknown statuses (it's the schedule); only the money leaves them out.

## How we'll know
- First night: the declined booking is cancelled (`declined_on_site`), with its change row and alert line.
- `booking_status_changes` gains rows as stays move scheduled → in progress → completed.
- RUNBOOK query: no live boarding held as pending whose stay ended more than 35 days ago without a change row.
