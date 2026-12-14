# Dog Boarding App - Requirements

## How to Use This Document

- Every requirement has a unique ID: `REQ-XXX`
- Requirements are grouped by feature area
- Each requirement should have at least one test
- When adding features, add requirements here FIRST
- When fixing bugs, check if a requirement needs updating
- **Version tracking:** `Added:` shows when requirement was introduced
- **Status values:** `Planned` → `In Progress` → `Complete`

---

## Version History

| Version | Focus Area                     | Status      |
| ------- | ------------------------------ | ----------- |
| v1.0    | Core boarding management       | Complete    |
| v1.1    | Payroll & employee management  | Complete    |
| v1.2    | CSV import & past boardings    | Complete    |
| v1.3    | Authentication & invite system | Complete    |
| v2.0    | External data sync             | Complete (REQ-100–109)    |
| v2.1    | Bug fixes & parse degradation  | Complete (REQ-110); REQ-111 added with #399 |
| v2.2    | Revenue intelligence           | Complete (REQ-200–203)    |
| v2.3    | Data quality & UX polish       | Complete (REQ-300–306)    |
| v2.4    | Reporting & observability      | Complete (REQ-400–402)    |
| v3.0    | Boarding form scraping + modal | Complete (REQ-500–508)    |
| v4.0    | Daytime activity intelligence  | Complete (REQ-600–601)    |
| v4.1    | WhatsApp roster notifications  | Complete (REQ-610–612)    |
| v4.3    | Integration check              | Complete (REQ-620)        |
| v4.4    | Friday PM weekend notify       | Complete (REQ-630)        |
| v4.4.1  | Session self-healing + cron log| Complete (REQ-640–642)    |

---

## Authentication & Access Control

### REQ-001: No Self Sign-Up
**Added:** v1.3 | **Changed:** v6.5.0 (#301) | **Status:** Complete

Accounts can't be created from the app. Kate adds staff in Supabase (Authentication → Users → Invite); Supabase sign-up is disabled. The invite-code sign-up page was removed because its code was checked only in the browser.

**Acceptance Criteria:**
- The login page has no "Create account" link and no link to `/signup`
- `/signup` redirects to `/login`

**Tests:** `src/__tests__/auth/login.test.jsx`, `src/__tests__/auth/signupRoute.test.jsx`

---

### REQ-002: User Login
**Added:** v1.3 | **Status:** Complete

Users can log in with email and password.

**Acceptance Criteria:**
- Login page accepts email and password
- Valid credentials redirect to app
- Invalid credentials show error
- Session persists across page refresh

**Tests:** `src/__tests__/auth/login.test.jsx`

---

### REQ-003: User Profile Display
**Added:** v1.3 | **Status:** Complete

Logged-in users can see their identity in the app.

**Acceptance Criteria:**
- Profile page displays user's email
- Avatar shows first letter of email
- Account Details section is visible

**Tests:** `src/__tests__/auth/profile.test.jsx`

---

### REQ-004: Password Self-Service
**Added:** v1.3 | **Status:** Complete

Users can change their own password.

**Acceptance Criteria:**
- Profile page has password change form
- New password must be 6+ characters
- Confirmation must match new password
- Success message shown after change
- Error message shown on failure

**Tests:** `src/__tests__/auth/profile.test.jsx`

---

### REQ-005: Shared Data Access
**Added:** v1.3 | **Status:** Complete

All authenticated users see all data (single organization model).

**Acceptance Criteria:**
- All authenticated users can view all dogs
- All authenticated users can view all boardings
- All authenticated users can edit any dog or boarding
- Unauthenticated users cannot access data

**Tests:** RLS policies verified via integration tests

---

### REQ-006: Invite Code Management
**Added:** v1.3 | **Changed:** 2026-10-28 (#307) | **Status:** Removed

Authenticated users can create and manage invite codes.

**Acceptance Criteria:**
- Can generate new invite codes
- Can optionally lock code to specific email
- Can view code status (active, used, expired)
- Can delete unused invite codes
- Deleted codes stay deleted (persist after refresh)

**Tests:** `src/__tests__/pages/SettingsPage.noInvites.test.jsx` (the section is gone)

**Removed (2026-10-28, #307):** nothing redeems an invite code since the sign-up page went (#301, REQ-001), so Settings no longer makes them; Kate adds accounts in Supabase. The Invite Users section and `useInvites` are gone. The `invite_codes` table stays (a later migration can drop it); the reset and cleanup scripts still clear it, and the seed script no longer fills it.

---

## Dogs

### REQ-010: Add Dog
**Added:** v1.0 | **Changed:** 2026-10-27 (#351) | **Status:** Removed

Users can add new dogs to the system.

**Acceptance Criteria:**
- Form requires name (non-empty)
- Form requires day rate (number >= 0)
- Form requires night rate (number >= 0)
- Dog appears in list after save
- New dogs default to active status

**Tests:** `src/__tests__/pages/DogsPage.noHandEdits.test.jsx`, `src/__tests__/context/DataContext.noHandEdits.test.jsx`, `src/__tests__/hooks/useDogs.test.js` (the controls and functions are gone)

**Removed (2026-10-27, #351):** the booking site is the source of truth for dogs, rates and boardings (Kate, 2026-10-23), so the app never adds, imports, edits, deletes or deactivates a dog by hand; a difference is a bug to fix at the source or in the sync. The Dogs page's controls, `DogForm`, `DogCsvImport` and the hook and context functions are gone (Kate, triage 2026-10-26: Deactivate too). The sync still sets `active` (a dog the site books again is set back to active, `src/lib/scraper/mapping.js`); the Dogs page greys an inactive dog as before.

---

### REQ-011: Edit Dog
**Added:** v1.0 | **Changed:** 2026-10-27 (#351) | **Status:** Removed

Users can edit existing dogs.

**Acceptance Criteria:**
- Edit form pre-fills current values
- Can update name, day rate, night rate
- Changes persist after save
- Cancel discards changes

**Tests:** `src/__tests__/pages/DogsPage.noHandEdits.test.jsx`, `src/__tests__/context/DataContext.noHandEdits.test.jsx`, `src/__tests__/hooks/useDogs.test.js` (the controls and functions are gone)

**Note (2026-10-23):** the Dogs page has had no Edit button since 2026-02-27, and that's by design (Kate): dogs and rates come only from the booking site, so the app can't drift from it. **Removed (2026-10-27, #351):** the form went with Add Dog (REQ-010).

---

### REQ-012: Delete Dog
**Added:** v1.0 | **Changed:** 2026-10-27 (#351) | **Status:** Removed

Users can delete dogs.

**Acceptance Criteria:**
- Confirmation required before delete
- Dog removed from list after delete
- Associated boardings are also deleted

**Tests:** `src/__tests__/pages/DogsPage.noHandEdits.test.jsx`, `src/__tests__/context/DataContext.noHandEdits.test.jsx`, `src/__tests__/hooks/useDogs.test.js` (the controls and functions are gone)

**Removed (2026-10-27, #351):** the booking site is the source of truth for dogs, rates and boardings (Kate, 2026-10-23), so the app never adds, imports, edits, deletes or deactivates a dog by hand; a difference is a bug to fix at the source or in the sync. The Dogs page's controls, `DogForm`, `DogCsvImport` and the hook and context functions are gone (Kate, triage 2026-10-26: Deactivate too). The sync still sets `active` (a dog the site books again is set back to active, `src/lib/scraper/mapping.js`); the Dogs page greys an inactive dog as before. It was the last path that deleted boardings by hand (`deleteBoardingsForDog`, REQ-036).

---

### REQ-013: Toggle Dog Active Status
**Added:** v1.0 | **Changed:** 2026-10-27 (#351) | **Status:** Removed

Users can mark dogs as active or inactive.

**Acceptance Criteria:**
- Active dogs appear in boarding dropdowns
- Inactive dogs hidden from booking forms
- Inactive dogs still visible in historical data
- Toggle persists after page refresh

**Tests:** `src/__tests__/pages/DogsPage.noHandEdits.test.jsx`, `src/__tests__/context/DataContext.noHandEdits.test.jsx`, `src/__tests__/hooks/useDogs.test.js` (the controls and functions are gone)

**Removed (2026-10-27, #351):** the booking site is the source of truth for dogs, rates and boardings (Kate, 2026-10-23), so the app never adds, imports, edits, deletes or deactivates a dog by hand; a difference is a bug to fix at the source or in the sync. The Dogs page's controls, `DogForm`, `DogCsvImport` and the hook and context functions are gone (Kate, triage 2026-10-26: Deactivate too). The sync still sets `active` (a dog the site books again is set back to active, `src/lib/scraper/mapping.js`); the Dogs page greys an inactive dog as before.

---

## Boardings

### REQ-020: Add Boarding
**Added:** v1.0 | **Changed:** v6.11.0 (#342) | **Status:** Removed

Users can add boarding reservations.

**Acceptance Criteria:**
- Must select a dog from dropdown
- Must specify arrival date and time
- Must specify departure date and time
- Departure must be after arrival
- Boarding appears on calendar and matrix after save

**Tests:** none (removed; the tests went with the code)

**Removed (2026-10-26, #342):** the booking site is the source of truth for dogs, rates and boardings (Kate, 2026-10-23), so the app never adds, edits or deletes a boarding by hand; a difference is a bug to fix at the source or in the sync. The screens and the hook functions are gone (REQ-036).

---

### REQ-021: Edit Boarding
**Added:** v1.0 | **Changed:** v6.11.0 (#342) | **Status:** Removed

Users can edit existing boardings.

**Acceptance Criteria:**
- Edit form pre-fills current values
- Date validation still applies
- Changes reflected in calendar and matrix

**Tests:** none (removed; the tests went with the code)

**Removed (2026-10-26, #342):** the booking site is the source of truth for dogs, rates and boardings (Kate, 2026-10-23), so the app never adds, edits or deletes a boarding by hand; a difference is a bug to fix at the source or in the sync. The screens and the hook functions are gone (REQ-036).

---

### REQ-022: Delete Boarding
**Added:** v1.0 | **Changed:** v6.11.0 (#342) | **Status:** Removed

Users can delete boardings.

**Acceptance Criteria:**
- Confirmation required before delete
- Boarding removed from calendar and matrix

**Tests:** none (removed; the tests went with the code)

**Removed (2026-10-26, #342):** the booking site is the source of truth for dogs, rates and boardings (Kate, 2026-10-23), so the app never adds, edits or deletes a boarding by hand; a difference is a bug to fix at the source or in the sync. The screens and the hook functions are gone (REQ-036).

---

### REQ-023: CSV Import
**Added:** v1.2 | **Changed:** v6.11.0 (#342) | **Status:** Removed

Users can import boardings from CSV files.

**Acceptance Criteria:**
- Accepts CSV with dog name, arrival, departure columns
- Shows preview before import
- Shows errors for invalid rows
- Successful rows create boardings
- Handles duplicate dog names gracefully

**Tests:** none (removed; the tests went with the code)

**Removed (2026-10-26, #342):** the booking site is the source of truth for dogs, rates and boardings (Kate, 2026-10-23), so the app never adds, edits or deletes a boarding by hand; a difference is a bug to fix at the source or in the sync. The screens and the hook functions are gone (REQ-036).

---

### REQ-024: Past Boardings Display
**Added:** v1.2 | **Status:** Complete

Past boardings are displayed separately from current/upcoming.

**Acceptance Criteria:**
- Past boardings shown in separate "Past Boardings" section
- Main boardings table shows only current and upcoming
- Past boardings section shows count of historical records
- Past boardings table has sortable columns

**Tests:** `src/__tests__/pages/DogsPage.pastBoardings.test.jsx`

---

## Boarding Matrix

### REQ-030: Display Matrix
**Added:** v1.0 | **Status:** Complete

Matrix shows dogs and dates in grid format.

**Acceptance Criteria:**
- Dogs listed in rows
- Dates shown in columns (configurable range)
- Day indicator (sun icon) when dog present during day
- Night indicator (moon icon) when dog stays overnight

**Tests:** `src/components/BoardingMatrix.test.jsx`

---

### REQ-031: Date Navigation
**Added:** v1.0 | **Status:** Complete

Users can navigate to different date ranges.

**Acceptance Criteria:**
- Previous day button moves back one day
- Next day button moves forward one day
- Previous week button moves back 7 days
- Next week button moves forward 7 days
- Today button returns to current date

**Tests:** `src/components/DateNavigator.test.jsx`

---

### REQ-032: Overnight Calculation
**Added:** v1.0 | **Status:** Complete

Matrix calculates overnight revenue correctly.

**Acceptance Criteria:**
- Night = dog staying past 5 PM into next day
- Night total = sum of night rates for all overnight dogs
- Net = night total × net percentage
- Gross displayed for each dog's boarding period

**Tests:** `src/utils/calculations.test.js`

**Note (2026-10-26, #342):** who stays which night and at what rate is decided in one place for every view: REQ-036.

---

### REQ-033: Employee Night Assignment
**Added:** v1.1 | **Status:** Complete

Users can assign employees to overnight shifts.

**Acceptance Criteria:**
- Each night column has employee dropdown
- Dropdown shows only active employees
- "N/A" option for nights with no employee needed
- Selection persists after page refresh
- Error feedback shown if save fails, for the employee and for "worked following day" alike, with the reason in words
- One assignment per night: a second row for a night is refused by the database (#389, migration 032)
- A night edit (employee, clearing, "worked following day") that changes no row, because the night was cleared, re-set or removed since the page loaded, is not shown as saved: the nights and payments are refreshed and "This night changed in another tab. The page has been refreshed." is shown (#396). A write that changes the row shows the night as the database saved it, both its employee and its "worked following day" (another tab may have changed the other one)
- A paid night is locked: shown as the employee with "Paid <date>" and no dropdown or checkbox; the database refuses changing its employee, its "worked following day" or its date, or clearing it, while a live payment covers it (#389, ADR-012)

**Tests:** `src/components/EmployeeDropdown.test.jsx`, `src/__tests__/hooks/useNightAssignments.test.js`, `src/__tests__/hooks/useNightAssignments.noRow.test.js`, `src/__tests__/paidNightsUi.test.jsx`, `src/__tests__/context/DataContext.paidNights.test.jsx`, `src/__tests__/paidNightsMigration.test.js`

---

### REQ-034: Matrix Sorting
**Added:** v1.0 | **Status:** Complete

Users can sort the matrix by various columns.

**Acceptance Criteria:**
- Can sort by dog name (A-Z, Z-A)
- Can sort by date columns (presence on that date)
- Sort handles ties appropriately
- Sort indicator shows current sort column and direction

**Tests:** `src/components/BoardingMatrix.test.jsx`

---

### REQ-035: Summary Cards
**Added:** v1.0 | **Status:** Complete

Matrix displays summary statistics.

**Acceptance Criteria:**
- "Nights Assigned" shows count of assigned nights in period
- "Dogs Tonight" shows count of dogs staying tonight
- "Active Dogs" shows total active dogs
- "Period Revenue" shows gross revenue for visible period

**Tests:** `src/components/SummaryCards.test.jsx`, `src/__tests__/pages/RevenueView.test.jsx`

---

### REQ-036: One Calculation for Nights and Pay
**Added:** v6.11.0 | **Status:** Complete (#342)

Every view that counts a night's dogs or money gets them from one function (`nightStays` in `src/utils/calculations.js`), so the Dashboard, the phone view, Summary cards, Employee Totals, Payroll, the Calendar (and its print view) and the Dogs page can't disagree. Before this, six copies used different rules: 10-23 showed Net $338 on the Dashboard and $286 on Payroll.

**Acceptance Criteria:**
- A cancelled boarding (`cancelled_at` set, REQ-108) has no night in any view
- A night counts at the booking's price (`boarding.night_rate`, what the booking site charged); with no price, the dog's rate; else $0. A booking priced $0 counts $0
- A dog counts once a night. If two of its boardings cover the night, the one that arrived first sets the rate (the lower boarding id on a tie), whatever order they load in (Kate, 2026-10-26)
- Count = the number of dogs staying; Gross = the sum of their rates; Net = Gross × that night's percentage. A view's list of overnight dogs is the same list its count comes from
- The daytime follow-on credit is paid from the day rates of the same dogs (once per dog)
- The Dashboard's rate column shows the booking's price for the dog's stays with a night in range, or a range ("$40–60") when they differ (Kate, 2026-10-26); a day visit doesn't change it. The phone list shows each dog's rate for that night
- A boarding's gross on the Dogs page is its nights × the same rate; a cancelled boarding shows as Cancelled at $0
- The Calendar leaves cancelled boardings out entirely (day cells, Arriving/Staying/Departing, print view), not only out of its totals
- **#399 (REQ-111):** a request, a declined request or an unknown status has no night in any view's count or money either (`countedBoardings`); the Calendar still lists live ones
- The app can't add, edit or delete a boarding by hand (REQ-020 to REQ-023 removed), nor a dog (REQ-010 to REQ-013 removed, #351; deleting a dog used to delete its boardings)
- **Every boarding is loaded (#314):** the app reads all boarding rows in pages (`fetchAllRows`), because one Supabase answer stops at 1,000 rows with no error. Pages are keyed by id (each asks for ids after the last one seen), so a row the sync edits while the list loads is still returned exactly once, and a server answering fewer rows than asked still gives every row. It stops at an empty page; an error on any page shows the error, never a short list; a page that adds no new row (the key ignored) is an error, not an endless loop. The list is then shown newest arrival first, then by id
- Out of scope: the Revenue view (it shows the billed amount per booking, REQ-202) and the roster image (server side)

**Tests:** `src/utils/calculations.test.js`, `src/__tests__/components/oneNightAcrossViews.test.jsx`, `src/__tests__/hooks/useBoardings.test.js`, `src/__tests__/fetchAllRows.test.js`

---

## Payroll

### REQ-040: Employee Totals
**Added:** v1.1 | **Status:** Complete

System calculates earnings per employee.

**Acceptance Criteria:**
- Totals calculated from night assignments
- Employee's total = sum of net amounts for their assigned nights
- "N/A" nights excluded from employee totals
- Date range can be selected

**Tests:** `src/components/EmployeeTotals.test.jsx`

---

### REQ-041: Mark as Paid
**Added:** v1.1 | **Status:** Complete

Users can record payments to employees.

**Acceptance Criteria:**
- Can select specific dates to mark as paid
- Select All / Deselect All buttons available
- Payment records date, employee, and amount
- Paid dates no longer show in outstanding
- Each night shows its own amount; a payment is the sum of the ticked nights, in whole cents (#370)
- Night pay and the daytime credit are each rounded to the cent (as displayed), then added (#370, Q2)
- A night is paid once: the database refuses a second payment for a paid night, whoever it's for, and a payment's nights and amounts can't be updated (#370, ADR-011, migration 031)
- A night assigned to one person but paid to another is left out of Outstanding, with a line saying who it was paid to (#370, Q1). Since #389 this can't arise for a new payment; the line stays as a guard
- A payment is refused unless each night is assigned to the person paid, with the same "worked following day" ticks the page priced it with; the page then refreshes and says a night changed (#389, Q3, migration 032)
- One click saves once: Confirm and Cancel are disabled while saving
- A failed save keeps the box open and shows the error; a failed delete shows an error

**Tests:** `src/components/PaymentDialog.test.jsx`, `src/pages/PayrollPage.test.jsx`, `src/__tests__/markAsPaid.test.jsx`, `src/__tests__/utils/payroll.test.js`, `src/__tests__/hooks/usePayments.test.js`, `src/__tests__/paymentNightsMigration.test.js`, `src/__tests__/utils/paidNights.test.js`, `src/__tests__/paidNightsUi.test.jsx`, `src/__tests__/paidNightsMigration.test.js`

---

### REQ-042: Payment History
**Added:** v1.1 | **Status:** Complete

Users can view and manage payment history.

**Acceptance Criteria:**
- Shows list of past payments
- Each payment shows date, employee, amount
- Can delete payment records
- Deletion confirmation required
- Deleting is a soft delete with an optional note: the payment stays, marked deleted with when and who (the signed-in email, set by the database), and its nights become unpaid and payable again (#389, ADR-012)
- A hard delete of a payment is refused by the database, for every role (#389)
- A deleted payment can't be restored or changed; to undo, pay again (#389)
- Anyone signed in can delete a payment until roles exist (#6)
- "Show deleted (n)" shows deleted payments struck through, with "Deleted <date, time> by <email>: <note>" in San Francisco time; they have no Delete
- Every reader of payments skips deleted ones: Outstanding, totals, the history and the paid-night lock (#389)

**Tests:** `src/pages/PayrollPage.test.jsx`, `src/__tests__/hooks/usePayments.test.js`, `src/__tests__/paidNightsUi.test.jsx`, `src/__tests__/utils/paidNights.test.js`, `src/__tests__/context/DataContext.paidNights.test.jsx`, `src/__tests__/paidNightsMigration.test.js`

---

### REQ-043: Outstanding Payments Display
**Added:** v1.1 | **Status:** Complete

System shows unpaid amounts per employee.

**Acceptance Criteria:**
- Outstanding calculated from unpaid assigned nights
- Total outstanding shown at bottom
- Updates when payments are recorded

**Tests:** `src/pages/PayrollPage.test.jsx`

---

### REQ-044: Payment Flow Integration
**Added:** v1.3 | **Status:** Complete

Marking dates as paid updates both payment history and outstanding balance.

**Acceptance Criteria:**
- After marking as paid, payment appears in payment history
- After marking as paid, dates no longer show in outstanding
- Payment history reflects correct employee, amount, and dates
- Deleting a payment restores dates to outstanding

**Tests:** `src/__tests__/hooks/usePayments.test.js`

---

### REQ-045: Pay Breakdown Stored With Each Payment
**Added:** v1.4 (#314) | **Status:** Complete

Each payment stores how every night was priced, so a breakdown can be shown for it at any time and always matches what was paid.

**Acceptance Criteria:**
- Mark as Paid stores, for each paid night: the percentage, each dog with its night rate, the gross (sum of the rates), the share (gross × percentage, to the cent), and, for a night with "worked following day", each dog's day rate, the day gross and the credit
- Share + credit equals the amount paid for that night, to the cent
- The database refuses a new payment whose lines are missing, name other nights, don't add up, or carry a credit on a night without "worked following day" (migration 034)
- Stored lines can't be changed afterwards (032's update rule)
- Payments made before 034 have no lines and show no breakdown

**Tests:** `src/__tests__/utils/payroll.test.js`, `src/__tests__/utils/nightLines.test.js`, `src/__tests__/paymentNightLinesMigration.test.js`

---

### REQ-046: Pay Breakdown Image
**Added:** v1.4 (#314) | **Status:** Complete

A payment's breakdown is one picture the owner can print, share from her phone or download, any time after the payment. The app never sends it anywhere.

**Acceptance Criteria:**
- Payment History shows a Breakdown button on each payment that has stored lines (REQ-045); older payments show none
- The picture shows the employee, the period, each night with its dogs and rates and gross × percentage = share, a "worked the next day" line with its day rates and credit where there is one, the number of nights, the total paid and the day it was paid
- It is drawn only from the stored lines: no pricing on the server, so it never changes
- Only a signed-in user can get it; the payment is read with that user's own token; the internal token does not open it; the response is never cached
- A deleted payment, an unknown one, or one without stored lines gets no picture, with the reason shown; an ID that isn't a UUID is refused before any read; errors never echo the ID
- Print prints only the picture; Share is offered only where the browser can share a file, and hands over the PNG; Download saves it as `pay-breakdown-<employee>-<first night>.png`

**Tests:** `src/__tests__/payBreakdown.test.js`, `src/__tests__/payBreakdownUi.test.jsx`

---

## Settings

### REQ-050: Net Percentage Configuration
**Added:** v1.1 | **Status:** Complete

Users can configure the net percentage for calculations.

**Acceptance Criteria:**
- Input accepts values 0-100
- Value persists after save
- Used in matrix net calculations
- Can have historical values (effective dates)

**Tests:** `src/pages/SettingsPage.test.jsx`

---

### REQ-051: Employee Management
**Added:** v1.1 | **Status:** Complete

Users can manage the employee list.

**Acceptance Criteria:**
- Can add new employees by name
- Can delete employees who have never been paid; deleting one removes their (unpaid) night assignments in the same step (#389, Q4)
- An employee with any payment, live or deleted, can't be deleted, only deactivated: no Delete, "Has payments: deactivate instead", and the database refuses it (#389, Q1)
- A refused delete is shown, not just logged
- Can toggle employee active status
- No duplicate names allowed
- Active employees appear in matrix dropdown
- Inactive employees hidden from dropdown but shown if currently selected

**Tests:** `src/pages/SettingsPage.test.jsx`, `src/__tests__/paidNightsUi.test.jsx`, `src/__tests__/context/DataContext.paidNights.test.jsx`, `src/__tests__/utils/paidNights.test.js`, `src/__tests__/paidNightsMigration.test.js`

---

## Utility Functions

### REQ-060: Date Formatting
**Added:** v1.0 | **Status:** Complete

System provides consistent date formatting.

**Acceptance Criteria:**
- formatDate returns readable date string
- formatTime returns readable time string
- formatDateTime combines date and time
- toDateInputValue returns HTML date input format
- toTimeInputValue returns HTML time input format

**Tests:** `src/utils/dateUtils.test.js`

---

### REQ-061: Nights Calculation
**Added:** v1.0 | **Status:** Complete

System calculates nights for boarding periods.

**Acceptance Criteria:**
- calculateNights returns correct night count
- Handles same-day arrivals and departures
- Accounts for time of day (5 PM cutoff)

**Tests:** `src/utils/dateUtils.test.js`

---

### REQ-062: Employee Helper Functions
**Added:** v1.1 | **Status:** Complete

System provides employee lookup utilities.

**Acceptance Criteria:**
- getEmployeeNameById returns name from ID
- getEmployeeIdByName returns ID from name
- getEmployeeName handles legacy formats
- isEmployeeActive checks active status

**Tests:** `src/utils/employeeHelpers.test.js`

---

### REQ-063: Revenue Calculations
**Added:** v1.0 | **Status:** Complete

System calculates revenue correctly.

**Acceptance Criteria:**
- calculateGross computes total before net percentage
- calculateNet applies net percentage correctly
- countOvernightDogs returns correct count for date
- calculateBoardingGross computes single boarding revenue

**Tests:** `src/utils/calculations.test.js`

---

### REQ-064: Today is San Francisco's date
**Added:** 2026-10-26 (#350) | **Status:** Complete

The business runs on San Francisco time (`America/Los_Angeles`), whatever the device's timezone (Kate, 2026-10-26). "Today" in the app is San Francisco's date, and every calendar date the app builds keeps its own day, never shifted through UTC.

**Acceptance Criteria:**
- `businessToday()` is San Francisco's date: at 9pm Pacific it is still that day on a device in UTC, Paris or Tokyo, before and after a DST change
- Dogs Tonight, the phone view's opening day and its "today" highlight use San Francisco's today
- A payment is dated with San Francisco's today (`paid_date`), wherever it is recorded from
- The Dashboard (14 days), Payroll (last 30 days), the Today buttons, the Calendar's month, its today mark and Print range (a week), the net percentage's effective date and the manual sync range (60 days) all start from San Francisco's today
- Calendar dates become `YYYY-MM-DD` from their own year, month and day (`toDateStr`), never via `toISOString()`; day counts between dates (`daysBetween`) don't change across a DST change

**Not yet (PR 2 of #350):** booking times and other stored moments are still shown and compared in the device's timezone; they wait on the booking times being read correctly from the booking site.

**Tests:** `src/__tests__/businessToday.test.jsx`

---

### REQ-065: Booking times read as the booking site shows them
**Added:** 2026-10-26 (#353) | **Status:** Complete (PR 1 #357: server side; PR 2: screens)

The booking site stores each booking's times as San Francisco clock times written as UTC (10:00am is `10:00Z`, all year, no DST shift). They stay stored that way and are read only through `src/utils/siteClock.js` (ADR-009), so every date and time matches the site on any device and any server.

**Acceptance Criteria:**
- A booking time reads as the site's San Francisco date and time (`siteDate`, `siteTime`), labelled "PT", with the host in UTC, Pacific, Paris, Tokyo, `Pacific/Kiritimati` or `Pacific/Pago_Pago`, before and after a DST change
- Only the date is shown when the time isn't known: a title-only date (no AM/PM label and a time of 00:00, 07:00, 08:00 or 23:00), or an AM/PM label that contradicts the time (the Friday roster logs it) (Kate, Q2, Q5, Q6)
- Comparisons with "now" use San Francisco's now written the same way (`siteNow`)
- The Friday pm roster lists bookings from the run's hour (San Francisco, rounded down) to Monday noon, including Friday-afternoon arrivals and departures and Monday-morning pick-ups; its header reads "Fri – Mon" (Kate, Q4)
- Server dates don't depend on the runtime's zone: the roster's boarders, form matching, a boarding's form job (until the end of its departure day), Sync Now's date filter and reconcile window, and a title-only date (`Date.UTC` midnight)
- No file that names a booking-time field reads it with a local-zone call outside `siteClock.js`, unless the line is marked `// real-moment:` (guard test)

- The screens (PR 2, = #350 PR 2): the Dogs page shows "Oct 29, 2026 10:00 AM PT" (date only under the rules above) and its Current/Upcoming/Past badge compares with `siteNow`; the Calendar puts each booking on its site dates (grid, day panel, print view) with site times; nights (`calculateNights`, `isOvernight`) and day presence (`isDayPresent`, "before 5pm" on the site clock, Kate Q1) use site dates; Sync History shows booking dates as the site does and run times in San Francisco time ("PT"); the form view's Date Discrepancy uses the booking's site dates; upcoming forms run to the end of the departure day in San Francisco, and the query filters forms, not just the embedded boarding (`!inner`)

**Tests:** `src/__tests__/siteClock.test.js`, `src/__tests__/scraper/syncSiteRange.test.js`, `src/__tests__/siteClockGuard.test.js`, `src/__tests__/rosterImage.test.js`, `src/__tests__/siteClockScreens.test.jsx`, `src/__tests__/siteClockHelpers.test.js`

---

## v2.0: External Data Sync

### REQ-100: External Source Authentication
**Added:** v2.0 | **Status:** Complete

Scraper can authenticate with the external booking system.

**Acceptance Criteria:**
- Can store authentication credentials securely (not in code)
- Can authenticate using stored session/cookies
- Can re-authenticate when session expires
- Authentication failures logged with clear error messages
- Credentials stored in environment variables, not database

**Tests:** `scraper/auth.test.js`

---

### REQ-101: Appointment List Scraping
**Added:** v2.0 | **Status:** Complete

Scraper can retrieve list of appointments from schedule page.

**Acceptance Criteria:**
- Can navigate to schedule page
- Can extract all appointment links from page
- Can filter for boarding appointments only
- Can handle pagination if present
- Can specify date range to scrape

**Tests:** `scraper/schedule.test.js`

---

### REQ-102: Appointment Detail Extraction
**Added:** v2.0 | **Status:** Complete

Scraper can extract full details from individual appointment pages.

**Acceptance Criteria:**
- Extracts appointment info (service type, status, dates, duration, staff)
- Extracts client info (name, emails, phone, address)
- Extracts access instructions and notes
- Extracts pet info (name, breed, medical, behavioral)
- Handles missing fields gracefully (null, not error)
- Stores source URL for reference

**Tests:** `scraper/extraction.test.js`

---

### REQ-103: Data Mapping to App Schema
**Added:** v2.0 | **Status:** Complete

Scraped data maps correctly to existing app data models.

**Acceptance Criteria:**
- External appointments create/update Dog records
- External appointments create/update Boarding records
- Client info stored appropriately (new table or notes)
- Duplicate detection by external_id
- Existing manual entries not overwritten without flag

**Tests:** `scraper/mapping.test.js`

---

### REQ-104: Sync Scheduling
**Added:** v2.0 | **Status:** Complete

Sync can run automatically on a schedule.

**Acceptance Criteria:**
- Can configure sync interval (hourly, daily, manual)
- Sync runs in background without blocking UI
- Last sync timestamp displayed in app
- Can trigger manual sync from UI
- Sync status visible (running, success, failed)

**Tests:** `scraper/scheduler.test.js`, `components/SyncStatus.test.jsx`

---

### REQ-105: Sync Conflict Resolution
**Added:** v2.0 | **Status:** Deferred

System handles conflicts between external and local data.

**Acceptance Criteria:**
- External data marked with `source: 'external'`
- Local edits to external data flagged as overridden
- Option to prefer external or local on conflict
- Sync log shows what changed
- Can revert local changes to external data

**Tests:** `scraper/conflicts.test.js`

---

### REQ-106: Sync Error Handling
**Added:** v2.0 | **Status:** Complete

Sync failures are handled gracefully and reported.

**Acceptance Criteria:**
- Individual appointment failures don't stop full sync
- Failed extractions logged for manual review
- Rate limiting handled (automatic delays)
- Network failures trigger retry with backoff
- Error notifications to admin (optional)

**Tests:** `scraper/errors.test.js`

---

### REQ-108: Archive Reconciliation
**Added:** v2.0 | **Status:** Complete

When an appointment is amended on the external site, a new appointment is created
and the old one disappears from the schedule page. The old record must be detected
and archived so it doesn't appear as an active boarding.

**Acceptance Criteria:**
- After each sync, active DB records not seen on the schedule are identified as candidates
- Candidates whose `source_url` returns a valid appointment page are NOT archived (warn + log)
- Candidates whose `source_url` redirects to `/schedule` are marked `sync_status: 'archived'`; the proof rule, the limits and what stops reconciliation are in REQ-657
- A DB query failure in reconciliation is logged and reconciliation is skipped (sync still succeeds)
- `sync_logs` records the count of archived appointments (`appointments_archived`)
- For date-range syncs, only records overlapping the sync window are checked
- For full syncs (no date range), all active records not seen are checked
- Confirmation fetches are paced like every booking-site request (REQ-657)
- A boarding marked gone (`cancelled_at` set) is left out everywhere the boarding matrix already hides it: the morning roster, the weekend roster, payroll (night pay and the daytime follow-on credit), the matrix page's employee totals, summary cards and revenue table. The row is kept, never deleted (#322)
- **Every night, not only on Sync Now (#316, ADR-010):** the nightly `cron-schedule` reconciles the two weeks it reads (this week's and next week's pages, Sunday to Saturday, as site clock values). A stay that ended on the window's Sunday isn't checked. A booking seen on any page that night (the cursor week included) is never a candidate. Only the nightly cron does this; the Integration Check's scans don't
- A removed booking cancels **every one of its boardings** (`<id>` and each `<id>_pN`, one per dog), then is archived; a failed write leaves it active for the next night
- The first night after the deploy (before `RECONCILE_LIVE_FROM`, San Francisco's date) only reports what it would cancel (Kate, Q5)
- **A cancelled booking back on the booking site is restored on proof:** when a page shows its ID again it's re-queued (`meta.restore`); after its page is read as a booking and saved, its boardings' `cancelled_at` / `cancellation_reason` are cleared and it's active again. A redirect leaves it cancelled; if one of its dogs already has another live boarding over those dates, it stays cancelled and Kate is told. Sync Now re-queues it the same way (it used to skip archived bookings forever)
- One Telegram alert per night with anything to say (job `sync-reconcile`, watched by ops-watch): each booking cancelled ("would cancel" the first night), each re-read, live pages missing from the schedule, any stop or error. A quiet night sends nothing. A restore or a blocked restore is told in the detail run's `sync-detail` alert
- The `schedule` row's `cron_health` result carries `reconcile` (mode, candidates, present, gone, archived, restores, skipped, errors, alertDelivered); an undelivered alert makes the run a failure
- **#399 (REQ-111):** a candidate whose page opens is read for its status: declined or cancelled is cancelled like a removed booking (reason `declined_on_site` / `request_canceled_on_site`), any other status is written; a past-request sweep follows reconcile

**Tests:** `src/__tests__/scraper/reconcile.test.js`; #316: `src/__tests__/scraper/removedBookings.test.js`, `src/__tests__/scraper/restoreDetail.test.js`, `src/__tests__/scraper/runSyncSafety.test.js`, `src/__tests__/scraper/syncRunner.test.js`, `src/__tests__/syncCronHandlers.test.js`; #322: `src/__tests__/utils/calculations.test.js`, `src/__tests__/pictureOfDay.test.js`, `src/__tests__/rosterImage.test.js`, `src/pages/PayrollPage.test.jsx`, `src/components/EmployeeTotals.test.jsx`, `src/components/SummaryCards.test.jsx`, `src/__tests__/pages/RevenueView.test.jsx`

---

### REQ-109: Automated Scheduled Sync (micro mode)
**Added:** v2.0 | **Status:** Complete

The system automatically syncs appointment data on a schedule using three Vercel
cron functions. They have no explicit `maxDuration`: the project runs on Vercel's Fluid compute (runs of 10.7–22.7 s finish with no `maxDuration` set, which the old 10 s Hobby limit wouldn't allow), whose Hobby default and maximum are 300 s (#316).

**Architecture:**

| Cron | Schedule | Function |
|------|----------|----------|
| `cron-auth` | Daily 0:00 UTC | Re-authenticate and cache session in DB (unconditional) |
| `cron-schedule` | Daily 0:05 UTC | Scan schedule pages, queue boarding candidates |
| `cron-detail` | Daily 0:10 UTC | Fetch detail page for one queued appointment or boarding form |
| `cron-detail-2` | Daily 0:15 UTC | Second detail processor — doubles throughput on Hobby plan |

**Acceptance Criteria:**
- `cron-auth` always re-authenticates on every run — no skip-if-valid logic (unconditional refresh prevents the race condition where a late-stored session appears valid but expires before morning notify windows)
- `cron-auth` stores new session cookies and expiry in `site_access` after successful auth, through `loginToSite` (REQ-657: it doesn't log in while the breaker is tripped, and a rejected login trips it)
- `cron-schedule` fetches this week, next week and a rotating cursor week per call (see Shared runners below)
- `cron-schedule` cursor advances 7 days each call, wraps back to today after 8 weeks (~today+56d)
- `cron-schedule` filters known non-boarding titles before enqueueing (same patterns as `sync.js`)
- `cron-detail` picks the oldest pending item from `sync_queue`, fetches the detail page, upserts to DB
- `cron-detail` resets items stuck in `processing` for more than 10 minutes at the start of each run
- Failed detail fetches retry up to 3 times with backoff: +5m, +10m, then permanently `failed`
- All cron handlers require `Authorization: Bearer $CRON_SECRET` and reject every request when `CRON_SECRET` is unset (locally too: set it in `.env.local`)
- Session error (server rejects cached cookies) → clear DB session + return 200 (cron-auth will re-auth)
- Removed-booking reconciliation of the two weeks read runs nightly in `cron-schedule` (REQ-108, ADR-010, #316); the full reconciliation runs only via manual sync or standard mode
- `SYNC_MODE=standard` env var enables upgrade path to full `runSync()` without code changes
- All env vars (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_EXTERNAL_SITE_*`) accessible
  via `process.env` fallback in cron context (where `import.meta.env` is unavailable)

**Shared runners (`src/lib/scraper/syncRunner.js`, used by `cron-schedule`, `cron-detail` and integration-check step 0):**
- *Schedule scan (`runScheduleSync`):*
  - Fetches this week's page, next week's (+7 days), and the cursor week's. The cursor page is left out when the cursor is less than 7 days from either of the other two, so a run fetches 2 or 3 pages
  - A page URL is `/schedule/days-7/YYYY/M/D`, with no leading zeros
  - No session → `session_failed`; nothing is fetched
  - A page that is a login form (contains both `login` and `password`) → the cached session is cleared and the run returns `session_cleared`; nothing is enqueued and the cursor doesn't move
  - A non-OK HTTP status throws, so the cron handler records a failure
  - An appointment on two pages is counted and queued once
  - A title matching `nonBoardingPatterns` is skipped (counted in `skipped`). Any other is enqueued with its ID, its absolute URL, its title (else the pet name), and its first pet ID as `meta.external_pet_id` (else no meta)
  - One failed enqueue doesn't stop the others; `queued` counts only the ones that succeeded
  - All the pages' daytime events are upserted in one call; `daytimeUpserted` / `daytimeErrors` report its result
  - The cursor is saved as cursor + 7 days (`YYYY-MM-DD`, a local date): the existing `sync_settings` row is updated, or a row is inserted when none exists. With no cursor stored, the cursor is today. A next cursor past today + 56 days wraps back to today; exactly today + 56 is kept
  - Returns `action: 'ok'` with `pagesScanned`, `found`, `skipped`, `queued`, the pending `queueDepth`, and `cursorAdvancedTo` equal to the saved cursor date
- *Re-queueing an edited appointment (B-3, #205; #278).* AGYD gives a boarding stay one link timestamp (its start), but a recurring daycare or playgroup series one per occurrence, so the timestamp a scan sees for a series changes with the date and the cursor week. `enqueue()` returns what it did (`queued`, `requeued_edited`, `requeued`, `url_change_ignored`, `unchanged`). For an item that is already `done` (and not `resetIfDone`):
  - **Title changed** (stored and incoming both non-empty after trimming, and different) → re-queued as `pending`, with the new title and URL stored. The incoming title is the one the scan stores (`title`, else the pet name)
  - **URL changed, title the same**, and the detail step did **not** skip the item → re-queued, with the new URL and title stored (a stay whose start moved)
  - **URL changed, title the same**, and the detail step skipped the item (`meta.detail_skip` is set) → not re-queued and not written; returns `url_change_ignored`
  - A stored URL that's null, or an incoming URL with no timestamp, skips the URL rule. An empty stored or incoming title skips the title rule
  - Items that are `pending` or `processing` are never changed by a scan. `failed` items are re-queued, with the scan's URL and title stored
  - Every re-queue merges the scan's meta over the stored meta (so a stored `external_pet_id` survives a scan copy without one) and drops `detail_skip`. A blank incoming title never replaces a stored one
  - When the detail step skips an appointment (REQ-104 filters), it marks the item done with `meta.detail_skip` set to the skip reason, keeping the rest of its meta. A re-queue drops the flag until the next detail result
  - The scan result, and the `schedule` cron health row, report `requeuedEdited` and `urlChangesIgnored`
- *Schedule page parsing (`parseScheduleHtml`):* every `/schedule/a/<id>/<timestamp>` link is one appointment (first one wins for a repeated ID), with trimmed pet, client, time and title text, every `data-pet` ID, and a relative link made absolute. A link without both an ID and a numeric timestamp is ignored
- *Detail step (`runDetailSync`), one queue item per call:*
  - No session → `session_failed`, before anything is dequeued
  - Stuck items are reset first unless `runResetStuck: false`; an empty queue → `idle`
  - **Form item:** with no `external_pet_id` it is marked done (`skipped`, `no_pet_id`). Otherwise the form is fetched and stored for its boarding and pet → done, `form_stored`
  - **Appointment item:** the appointment ID and timestamp come from the item's URL (if the URL doesn't match, the item's `external_id` and no timestamp). A missing pet name falls back to the queued title. An appointment the detail filters reject (REQ-104) is marked done, `skipped` with the filter's reason, and is not saved. Otherwise it is saved with the item's pet ID → done, and the action is `created`, `updated` (sync, dog or boarding record changed) or `unchanged`
  - **Session expired** during a form or detail fetch → the session is cleared and the item goes back to `pending` (not a retry); returns `session_cleared`
  - **Any other fetch or save error**, including a thrown value that isn't an `Error` → the item is marked failed with the error's first 200 characters (retry/backoff per above); returns `form_failed`, `failed` or `save_failed`
  - Every processed item reports the pending `queueDepth`
- *`sync_settings` access (#275).* Every reader and writer (cursor, browser sync settings) reads the row through `readSettingsRow`: `order('id')`, `limit(1)`, `maybeSingle()`. So if a duplicate row ever appears, they all use the lowest id, rather than splitting the cursor and session across rows (`.limit(1).single()` returns an arbitrary row, it doesn't error)
  - A read error throws `sync_settings read failed: …`. An empty table is "no row" (cursor = today, no cached session). A writer never inserts after a failed read
  - A failed cursor write throws `sync_settings cursor write failed: …`. Either throw fails the scan, so `cron-schedule` records `failure`
  - The session is no longer in `sync_settings`: it moved to `site_access` (REQ-657, #324). No runner logs in; `ensureSession` is gone
- *Failed enqueues (#275).* A scan where any enqueue threw returns `action: 'enqueue_failed'`, with `failedEnqueues` (the count) and `failedEnqueueIds` (the first 5), plus the usual counts. `cron-schedule` records it as `failure` with error `N enqueue(s) failed` and the counts in `result`. The cursor still advances: at about 4 scans a day it cycles in about 2 days, and one item that always fails mustn't freeze it. An insert that hits the unique key (`23505`, a concurrent scan queued it first) returns `unchanged`, not a failure. Integration Check step 0 drains after `enqueue_failed` as after `ok`
- *Still true:* `session_cleared` is recorded as health success (a single expired session is routine; `cron-auth` re-logs in daily). A persisting one is reported by ops-watch's schedule-scan rule (REQ-651) and its 16 h oldest-pending rule

**DB schema additions (run migration before first deploy):**
```sql
ALTER TABLE sync_settings
  ADD COLUMN sync_mode VARCHAR DEFAULT 'micro',
  ADD COLUMN session_cookies TEXT,
  ADD COLUMN session_expires_at TIMESTAMPTZ,
  ADD COLUMN schedule_cursor_date DATE;

CREATE TABLE sync_queue (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  external_id TEXT NOT NULL UNIQUE,
  source_url TEXT NOT NULL,
  title TEXT,
  status VARCHAR DEFAULT 'pending',
  retry_count INTEGER DEFAULT 0,
  last_error TEXT,
  queued_at TIMESTAMPTZ DEFAULT NOW(),
  processing_started_at TIMESTAMPTZ,
  processed_at TIMESTAMPTZ,
  next_retry_at TIMESTAMPTZ
);
```

**Tests:** `src/__tests__/scraper/syncQueue.test.js`, `src/__tests__/scraper/syncRunner.test.js`, `src/__tests__/syncCronHandlers.test.js`

---

### REQ-107: Sync Admin UI
**Added:** v2.0 | **Status:** Deferred

Administrators can manage sync settings and view status.

**Acceptance Criteria:**
- Settings page has "External Sync" section ✅
- Can enable/disable automatic sync (deferred)
- Can configure sync interval (deferred)
- Can view sync history (last 10 syncs) (not yet built)
- Can view sync errors (not yet built)
- Can trigger manual sync with date range ✅ (`SyncSettings.jsx`, date pickers added v2.0)

**Tests:** `pages/SyncSettings.test.jsx`

---

### REQ-110: HTML Parse Degradation Detection
**Added:** v2.0 | **Status:** Complete

The scraper parses third-party HTML using CSS selectors. If agirlandyourdog.com updates
their appointment page template, extraction silently returns nulls — the business owner
would notice bad data before we do.

**Acceptance Criteria:**
- After each sync run, count detail fetches where `pet_name` is null OR `check_in_datetime` is null
- If null rate exceeds threshold (e.g., >20% of fetches), write `status: 'parse_degraded'` to `sync_logs`
- Include `parse_null_count` and `parse_total_count` in the degraded log entry
- UI surfaces a visible warning when latest sync log has `status: 'parse_degraded'`
- Threshold is configurable (constant in `config.js`, not hardcoded)
- Does not fire on syncs with 0 detail fetches (e.g., all appointments unchanged)

**Tests:** `src/__tests__/scraper/sync.test.js`

---

### REQ-111: A Booking's Status on the Booking Site Decides Whether It Counts
**Added:** v6.x (#399) | **Status:** Complete

Bookings start on the booking site as requests; a request ends as a stay or is declined. The app used to read a booking's status once and never learn it changed, and counted requests in pay. Design note: `docs/specs/399-booking-status-design-note.md`. ADR-013.

**Acceptance Criteria:**
- **Seven statuses** (`src/utils/bookingStatus.js`): `confirmed`, `in_progress`, `completed`, `pending` (a request), `declined`, `canceled`, `unknown`. Calendar `data-status` codes: 1 → confirmed, 2 → pending, 5 → in progress, 6 → completed; blank or 0 says nothing and is never written; any other number → unknown. Page `.event-status` text, first match wins: "cancel" → canceled, "declin" → declined, "complet" → completed, "progress" → in progress, "request" → pending, other text → unknown; no status block → confirmed
- **Only confirmed, in-progress and completed stays count** in nights and money (Kate, 2026-12-01); an old row with no status counts as confirmed. Every view that prices nights reads boardings through `countedBoardings` (guard test): Dashboard, phone view, Summary cards, Employee Totals, Payroll, Calendar totals, Revenue, the Dogs page's gross ($0 for a stay that doesn't count)
- **Requests stay on the rosters**, marked as not confirmed: a hollow box titled "Not confirmed: not counted in pay" on the matrix and "(?)" on the weekend roster, for any status that doesn't count (unknown too). The Calendar still lists them (it's the schedule). The morning boarders list leaves out a declined or cancelled request
- **One writer** (`applyBookingStatus`, `src/lib/scraper/bookingStatus.js`; guard test): writes every dog's boarding of the booking and logs each real change in `booking_status_changes` (old, new, source `calendar`/`page`/`sweep`/`detail`/`backfill`, the site's code or text). A page with no status block never moves `in_progress` or `completed` back to `confirmed`; the calendar's own code may
- **Nightly scan (`cron-schedule` only):** applies each booking's calendar code from that night's pages. A booking shown with two different codes in one scan is left alone and reported. If more than 5 bookings would leave pay in one night, none of those moves is applied and Kate is told; other moves still are
- **Reconcile reads the page it opens** (REQ-108): declined → every dog's boarding cancelled with reason `declined_on_site`, "Request canceled" → `request_canceled_on_site`, and the sync row archived (counted within the 3-a-night limit); any other status is written; only a confirmed page is still reported as "page still opens"
- **Past-request sweep** (after reconcile, same run): bookings with a live boarding held as pending, unknown, declined or canceled, checked out in the last 35 days, not seen or opened tonight, not checked in the last 3 days. Oldest check-out first, at most 5 a night, none after 180 s of the run; the rest wait and the alert says how many. Declined/cancelled → cancelled as above; a redirect to /schedule → cancelled as removed, but more than 3 of those in one night cancels none of them (as reconcile, ADR-010); any other status written. Every cancel happens before its status is written, so a failed cancel leaves the status as it was. Each opened booking is stamped `status_checked_at`. An unexpected answer stops the sweep only; a 429/403 stops the run
- **Every server-side detail read** (detail cron, Integration Check drain) writes the page's status through the writer; a re-read skipped as declined or cancelled still writes it. **Sync Now writes no status** (it runs as the signed-in user, who can't write the log; the nightly run records it). A first read of a declined request saves nothing (as for a cancelled one)
- **Alert** (the nightly `sync-reconcile` message; a quiet night still sends nothing; a 429 or any error in the sweep still sends it, then ends the run): stays now counted / no longer counted in pay (including detail reads' changes from the last 24 h), unknown statuses, code conflicts, the mass-change guard, bookings cancelled by the sweep, the sweep's backlog, stop and errors, and each night a request whose stay has started but is still Requested ("not counted in pay until the site shows it in progress or completed"), with a final line 35 days after check-out ("never confirmed on the site: left out of pay")
- The `schedule` row's `cron_health` result carries `statusChanges`, `sweepOpened`, `statusGuardTripped`. `api/cron-schedule.js` may run 300 s (Fluid compute's default, made explicit)
- **Migration 033:** `booking_status_changes` (RLS on, no policies: service role only), `sync_appointments.status_checked_at`, a one-time backfill from the stored calendar codes (live `pending` boardings whose latest scan shows exactly one code of 1, 5 or 6, logged as `backfill`), then a CHECK on `boardings.booking_status` (the seven, or null). Check script `supabase/checks/033_booking_status_check.sql`

**Tests:** `src/utils/bookingStatus.test.js`, `src/__tests__/scraper/bookingStatusWriter.test.js`, `src/__tests__/scraper/statusReconcile.test.js`, `src/__tests__/scraper/detailStatus.test.js`, `src/__tests__/bookingStatusGuard.test.js`, `src/__tests__/bookingStatusMigration.test.js`, `src/__tests__/scraper/nightlyStatusWiring.test.js`, `src/__tests__/scraper/runSyncSafety.test.js`, `src/__tests__/components/oneNightAcrossViews.test.jsx`, `src/utils/calculations.test.js`, `src/__tests__/pages/RevenueView.test.jsx`, `src/__tests__/rosterImage.test.js`, `src/__tests__/pictureOfDay.test.js`, `src/__tests__/syncCronHandlers.test.js`, `src/__tests__/scraper/extraction.test.js`, `src/__tests__/scraper/appointmentFilter.test.js`

---

---

## v2.2: Revenue Intelligence

### REQ-200: Extract Pricing From Appointment Pages
**Added:** v2.2 | **Status:** Complete

During each appointment detail fetch, parse the `#confirm-price` section to extract
the billed amount and per-service line items. The external site stores pricing in
machine-readable `data-*` attributes — rate in cents (÷ 100), qty × 100 (÷ 100).

**Acceptance Criteria:**
- New `extractPricing(doc)` function in `extraction.js`
- Returns `{ total, lineItems }` or `null` if `#confirm-price` section missing (null = not error)
- `total`: parsed from `.toggle-field.text.quote` text via `/\$(\d+(?:\.\d+)?)/` → float
- Each line item: `{ serviceName, rate, qty, amount }` where `rate = parseFloat(data-rate)/100`, `qty = parseFloat(data-qty)/100`
- Night rate identified from first service line whose name does NOT match day-only patterns (config list)
- Day-only patterns in `SCRAPER_CONFIG.dayServicePatterns`: `/day/i`, `/daycare/i`, `/DC /i`, `/pack/i`
- If only ONE service line exists → night rate stays null (cannot safely classify)
- If total text unparseable → return null, log warn
- Individual line item parse errors → skip that item, log warn, continue with others
- `pricing_line_items` (JSONB) and `appointment_total` (decimal) stored in `sync_appointments`
- NOT added to parse degradation check — missing pricing is expected on some appointments

**Tests:** `src/__tests__/scraper/extraction.test.js` (new `extractPricing` suite, min 8 tests)

---

### REQ-201: Sync Rates and Billed Amount to App Records
**Added:** v2.2 | **Status:** Complete

Use extracted pricing to populate financial fields on `dogs` and `boardings`, making the
external site the authoritative source for rates.

**Acceptance Criteria:**
- `mapToBoarding()` populates `billed_amount` from `appointment_total` when available
- `mapToBoarding()` populates `night_rate` from identified night line item rate; `day_rate` from day line item rate
- `mapToDog()` sets `night_rate` and `day_rate` from extracted rates **every sync** (external site = source of truth)
- `mapToDog()` does NOT update rates when pricing extraction returned null (no pricing data → preserve existing)
- When pricing absent: `billed_amount`, `night_rate`, `day_rate` all null on new boarding — no error
- **Migration `013_add_pricing_columns.sql`:**
  - `boardings`: `billed_amount NUMERIC(10,2)`, `night_rate NUMERIC(10,2)`, `day_rate NUMERIC(10,2)` (all nullable)
  - `sync_appointments`: `appointment_total NUMERIC(10,2)`, `pricing_line_items JSONB`
- Existing boardings with null values fall back to dog-level rates in calculations (no breakage)

**Tests:** `src/__tests__/scraper/mapping.test.js` (new pricing suite, min 10 tests)

---

### REQ-202: Revenue Reporting View
**Added:** v2.2 | **Status:** Complete

Users can see actual revenue generated by boarding appointments over a selected period.

**Acceptance Criteria:**
- New "Revenue" section (location TBD: matrix page or separate tab)
- Lists boardings in date range with: dog name, check-in, check-out, revenue amount
- Revenue shown as `billed_amount` for external boardings when available
- Revenue fallback for manual boardings or pre-v2.2 records: `night_rate × nights` computed
- Boardings using computed fallback shown with indicator (e.g., "est." label)
- Period total shown at bottom of list
- "Period Revenue" summary card on matrix uses `billed_amount` (not computed) for external boardings
- Respects existing date range navigation

**Tests:** `src/__tests__/pages/RevenueView.test.jsx` or extend `BoardingMatrix.test.jsx`

---

### REQ-203: Payroll Calculations Use Extracted Rates
**Added:** v2.2 | **Status:** Complete

Payroll uses per-boarding night rates extracted from sync when available, replacing the
dog-level default that starts at $0 for all synced dogs.

**Acceptance Criteria:**
- For a given night, employee earnings = (sum of each boarding dog's rate for that night) × net_percentage
- Rate per dog per night: use `boarding.night_rate` if set; fall back to `dog.night_rate`
- If both null/zero: dog contributes $0 to night total (same behavior as today, no regression)
- No changes to payroll UI layout — calculation change only
- Existing payroll tests still pass with no changes
- New tests cover: rate from boarding (preferred), fallback to dog rate, fallback to zero

**Tests:** `src/__tests__/utils/calculations.test.js` (extend payroll suite, min 6 new tests)

---

---

## v2.4 — Reporting & Observability

### REQ-400: Calendar Print / Export
**Added:** v2.4 | **Status:** Complete

Users can print or export to PDF a day-by-day schedule for any date range, formatted to
match the calendar day detail panel.

**Acceptance Criteria:**
- "Print" button on the Calendar page header opens a date range modal
- Default range = first day to last day of the currently displayed month
- "Generate & Print" triggers `window.print()` — compatible with browser print-to-PDF
- Print view renders one section per calendar day in the selected range
- Days with no bookings are skipped entirely (not shown in output)
- Each day section shows: date header, Arriving / Staying / Departing groups, overnight count + Gross + Net summary
- Layout and labels match the existing day detail panel
- All navigation, sidebar, and app chrome is hidden via `@media print`

**Tests:** N/A (print UI — manual verification)

---

### REQ-401: Cron Health Monitoring
**Added:** v2.4 | **Status:** Complete

Each cron job records its last run time and outcome in the database, visible on the Settings
page. Replaces reliance on ephemeral Vercel logs (which expire in ~1 hour on Hobby plan).

**Acceptance Criteria:**
- New `cron_health` table: `cron_name` (unique text), `last_ran_at`, `status` (`success`/`failure`), `result` (JSONB), `error_msg`, `updated_at` — one row per cron, always the latest run
- New `cron_health_log` table: append-only history (`cron_name`, `status`, `result`, `error_msg`, `ran_at`) — every run appended, never overwritten. Created by **Migration 021**.
- **Migration 014** creates `cron_health` with RLS enabled; authenticated users can SELECT
- `writeCronHealth()` helper (`api/_cronHealth.js`) upserts to `cron_health` AND appends to `cron_health_log` — both writes are non-fatal (failure logs a warning but never breaks the calling cron)
- All cron handlers (`cron-auth`, `cron-schedule`, `cron-detail`, `cron-detail-2`, `notify`) call `writeCronHealth` on completion
  - Success path: writes run stats as `result` JSON (e.g. queued count, pages scanned)
  - Catch block: writes `status = 'failure'` and `error_msg`
- `cron-health-check` alerts on 2 consecutive failed **runs**: it skips the `started` rows each run logs first, so a failure, started, failure, started log counts as 2 in a row (#275). The alert includes the latest `error_msg`
- Settings page shows a "Cron Health" card with 3 rows (Auth / Schedule / Detail):
  - Last ran timestamp displayed as relative time ("3 hours ago") and absolute datetime on hover
  - Green badge for `success`, red badge for `failure`
  - Result summary (e.g. "12 queued, 2 pages scanned")
  - "Never" shown if cron has not run yet

**Tests:** `src/__tests__/scraper/cronHealth.test.js` (helper), `src/__tests__/cronHealthCheck.test.js` (consecutive failures), `src/__tests__/syncCronHandlers.test.js` and `src/__tests__/notifyHandler.test.js` (each handler records success/failure); the Settings card is manual

---

### REQ-402: Code Review & Hardening
**Added:** v2.4 | **Status:** Complete

Audit and harden the application.

**Acceptance Criteria:**
**Security audit complete (March 2, 2026). Full findings are in the private working notes.**

MUST-FIX:
- [x] MUST-1: Remove VITE_ prefix from `EXTERNAL_SITE_USERNAME` / `EXTERNAL_SITE_PASSWORD`; move credential reading to server-side proxy only (affects sync-proxy.js, auth.js, sync.js, cron-auth.js) — commit 80ff992. ⚠️ **Rename env vars in Vercel dashboard before next deploy.**
- [x] MUST-2: Add hostname validation to sync-proxy `fetch` action to prevent SSRF — commit 80ff992

RECOMMENDED:
- [x] REC-1: Add authentication to `/api/sync-proxy` endpoint — `VITE_SYNC_PROXY_TOKEN` Bearer token (intentionally public, browser-readable). Set in Vercel dashboard. Skipped in local dev when unset. commit cc3a9e5
- [x] REC-2: cron-detail `session_cleared` path — add `writeCronHealth` call before return — commit 80ff992
- [x] REC-3: CRON_SECRET guard — superseded: the crons reject every request when it's absent (#239)
- [x] REC-4 (partial): batchSync.js removed (commit 154c408) + deletionDetection.js + stagedVerification.js (commit 80ff992). historicalSync.js kept (useful for rebuild from scratch). SyncHistoryPage cluster kept (REQ-107 backlog).
- [x] REC-5: Remove dead `SCRAPER_CONFIG.retryDelays` (not used by cron path) — commit 80ff992

DELIVERABLE:
- [x] Save `docs/REQ-402-security-report-FINAL.md` at completion — written March 2, 2026

**Tests:** All existing 651 tests must pass after changes. No new tests required (server-side env vars are not testable in unit tests without real secrets).

---

---

## Boarding Form Scraping & Modal (v3.0)

### REQ-500: Extract External Pet ID from Schedule HTML
**Added:** v3.0 | **Status:** Complete

The schedule page HTML contains `data-pet` attributes identifying each pet in an appointment.
`parseSchedulePage` must extract these IDs and include them in the returned appointment objects.
The IDs are then stored on the `dogs` table (`external_pet_id`) and passed to form-fetch jobs.

**Acceptance Criteria:**
- `parseSchedulePage` returns `petIds: string[]` for each appointment
- Single-pet appointment returns `petIds: ['10008']` (example)
- Multi-pet appointment returns all pet IDs in document order
- Appointment with no `event-pet-wrapper[data-pet]` elements returns `petIds: []`
- `dogs.external_pet_id` is populated/updated on the next sync for that dog
- Migration 016 adds `external_pet_id TEXT` column + index to `dogs` table

**Tests:** `src/__tests__/scraper/schedule.petids.test.js`

---

### REQ-501: Scrape and Store Boarding Information Forms
**Added:** v3.0 | **Status:** Complete

After a boarding is upserted, if the boarding is current or upcoming and the dog has an
`external_pet_id`, a form-fetch job is enqueued in `sync_queue` (type='form'). The
`cron-detail` job processes it: fetches `/pets/{external_pet_id}/forms`, filters to
form 7913, fetches the best-matching submission detail, and upserts to `boarding_forms`.

**Acceptance Criteria:**
- Migration 016 creates `boarding_forms` table with `boarding_id` FK (UNIQUE), `submission_id`, `submission_url`, `form_submitted_at`, `form_arrival_date`, `form_departure_date`, `date_mismatch`, `form_data JSONB`, `fetched_at`
- Migration 016 adds `type VARCHAR DEFAULT 'appointment'` and `meta JSONB DEFAULT '{}'` to `sync_queue`
- `parseFormsListPage` extracts submissions from form 7913 only; deduplicates by submission ID
- `parseFormDetailPage` extracts all field label/value pairs; identifies arrival/departure date fields
- `findFormForBoarding` returns most recent submission on or before boarding arrival; falls back to most recent overall; null if empty
- `fetchAndStoreBoardingForm` upserts the form data for the given boarding
- Dogs already in DB pick up `external_pet_id` on their next sync cycle

**Tests:** `src/__tests__/scraper/forms.test.js`

---

### REQ-502: Date Discrepancy Detection
**Added:** v3.0 | **Status:** Complete

When storing a boarding form, the app compares the form's confirmed arrival/departure dates
against the booking dates. A mismatch is recorded in the `date_mismatch` boolean column
and surfaced prominently in the UI.

**Acceptance Criteria:**
- `date_mismatch = true` when `form_arrival_date ≠ boarding.arrival_datetime` (date part) OR `form_departure_date ≠ boarding.departure_datetime` (date part)
- `date_mismatch = false` when dates match exactly
- `date_mismatch = false` when form dates are null (no date fields in form)
- Form dates are stored as-is (form wins, not booking dates)
- UI surfaces the mismatch prominently (amber alert in modal)

**Tests:** `src/__tests__/scraper/forms.test.js` (date_mismatch detection logic suite)

---

### REQ-503: Boarding Form Modal UI
**Added:** v3.0 | **Status:** Complete

A modal displays the full boarding information form for a dog. Priority fields are shown
first, followed by remaining fields. If dates are mismatched, an amber alert is shown.
A print button prints the form cleanly.

**Acceptance Criteria:**
- Modal opens from dog name button in BoardingMatrix (dashboard) and DogsPage boardings table
- Header shows dog avatar initials + "{Dog Name} — Boarding Form"
- Submitted date shown in header subtitle
- If `date_mismatch`: amber alert box showing booking dates vs form dates
- Priority fields section (CONFIRM ARRIVAL DATE, CONFIRM DEPARTURE DATE, ARRIVAL TIME, DEPARTURE TIME, FEEDING INSTRUCTIONS, MEDICATIONS/MEDICAL CONDITION, TRAVEL DETAILS AND BEST CONTACT)
- "Additional Information" divider + remaining fields
- Print button calls `window.print()`; print CSS hides app chrome, shows form content
- Escape key and click-outside close the modal
- Body overflow locked while modal is open

**Tests:** Manual/visual (no automated UI tests for this component)

---

### REQ-504: Missing Form Indicator
**Added:** v3.0 | **Status:** Complete

Dog names in the BoardingMatrix and DogsPage boardings table are shown as clickable buttons.
If no form has been found for the relevant boarding, the button is styled amber with a tooltip.
If a form is found, the button is styled indigo.

**Acceptance Criteria:**
- Dog names in BoardingMatrix (desktop + mobile) are `<button>` elements for upcoming boardings
- Dog names in DogsPage boardings table are `<button>` elements
- No form found → amber color + "No Boarding Form Found!" tooltip
- Form found → indigo color + "View boarding form" tooltip
- "Relevant boarding" = most imminent current/upcoming boarding for the dog
- `isBoardingUpcoming(boarding)` = the boarding departs today or later in San Francisco (`siteDate(departure) >= siteDate(siteNow())`, REQ-065)
- `useBoardingForms()` hook queries `boarding_forms` joined to `boardings` with `!inner`, so only forms whose boarding departs from San Francisco's today (site clock midnight) on are returned; returns `formsByBoardingId` map

**Tests:** Manual/visual for the link colours; `src/__tests__/siteClockHelpers.test.js` for the upcoming rule and the query

---

### REQ-505: Forms Scraper Logging
**Added:** v3.0 | **Status:** Complete

`forms.js` uses the `syncLogger` pattern with structured log prefixes so debugging a failed
form fetch is straightforward from Vercel logs.

**Acceptance Criteria:**
- `[Forms] 🔍 Fetching forms list for pet {id} ({name})`
- `[Forms] 📋 Found N submissions for form 7913 (pet {id})`
- `[Forms] 🎯 Boarding match: submission {id} (submitted {date})`
- `[Forms] ⚠️ Date mismatch: booking=..., form=...` (warn level)
- `[Forms] ✅ Stored boarding form for boarding {id} (sub {id}, mismatch={bool})`
- `[Forms] ❌ No form 7913 submissions found for pet {id}`
- `[Forms] ⚠️ All submissions after boarding arrival — using most recent (sub {id})` (warn level)
- `[CronDetail] 📋 Processing form job: boarding_id={...}, pet_id={...}`

**Tests:** Verified by inspection of log output during `forms.test.js` test run

---

### REQ-506: Boarding Form Modal — Reliable Centering via Portal
**Added:** v3.0 | **Status:** Complete

`BoardingFormModal` uses `position: fixed` for its backdrop and panel. If any ancestor
element has `transform`, `will-change: transform`, `filter`, or `contain: layout` applied,
`fixed` is repositioned relative to that element instead of the viewport, causing the modal
to appear at the bottom or be partially off-screen.

Fix: render the modal via `ReactDOM.createPortal` into `document.body` so it always escapes
the component tree and positions relative to the viewport.

**Acceptance Criteria:**
- Clicking a dog name on the Dashboard or Dogs page opens the boarding form modal fully
  centred in the viewport, regardless of scroll position or ancestor CSS transforms
- Backdrop covers the full viewport at 50% opacity
- Modal panel is vertically and horizontally centred
- Escape key and click-outside still close the modal

**Tests:** `src/__tests__/components/BoardingFormModal.test.jsx` (portal mock verifies rendering through createPortal)

---

### REQ-507: Boarding Form Link — Three-State Color Coding
**Added:** v3.0 | **Status:** Complete

Dog name links in `BoardingMatrix` and `DogsPage` boardings table should use three colours
to communicate form status at a glance:

| State | Color | Condition |
|-------|-------|-----------|
| No boarding form found | **Red** (`text-red-600`) | `relevantBoarding && !formData` |
| Form found, no important fields | **Amber** (`text-amber-600`) | `formData` exists but `priorityFields.length === 0` |
| Form found with fields | **Indigo** (`text-indigo-700`) | `formData` exists and `priorityFields.length > 0` |
| No upcoming boarding | Slate (default) | `!relevantBoarding` |

Currently red and amber are swapped — "no form" uses amber instead of red.

**Acceptance Criteria:**
- Dog with no form record in `boarding_forms` → red link with tooltip "No boarding form found"
- Dog with form record but zero priority fields → amber link with tooltip "Form found — no key fields"
- Dog with form record and at least one priority field → indigo link
- Same colour logic applies in both `BoardingMatrix` and `DogsPage` boarding table
- Colour logic extracted into a shared helper (optional, to avoid duplication)

**Tests:** `src/__tests__/components/BoardingMatrix.test.jsx`

---

### REQ-508: Boarding Form Modal — Show Source URL
**Added:** v3.0 | **Status:** Complete

`boarding_forms.submission_url` already holds the full URL to the form detail page on the
external booking site (e.g. `https://agirlandyourdog.com/pets/10008/forms/7913/view/12345`).
The modal should display it so the user can open the original form in a new tab.

**Acceptance Criteria:**
- Modal footer (or header sub-line) includes a "View on site →" link
- Link opens `submission_url` in a new tab (`target="_blank" rel="noopener noreferrer"`)
- Link is not rendered when `submission_url` is absent or null
- Link is hidden during print (`print:hidden`)

**Tests:** `src/__tests__/components/BoardingFormModal.test.jsx`

---

---

## v4.0 — Daytime Activity Intelligence

### REQ-600: Daytime Appointment Ingestion
**Added:** v4.0 | **Status:** Complete

The cron pipeline ingests all DC (Daycare) and PG (Pack Group) appointments from the weekly schedule page, storing them in `daytime_appointments` with per-worker attribution.

**Acceptance Criteria:**
- `daytimeSchedule.js` parses schedule HTML using regex (Node.js safe — no DOMParser)
- Extracts `data-id`, `data-ts`, `data-start`, `data-status`, `data-series`, `class="ew-{uid}"` (worker), `cat-{id}`, `ser-{id}` (service) from `.day-event` elements
- Only DC (cat-5634/ser-10692) and PG (cat-7431/ser-15824) appointments are stored
- `cron-schedule.js` calls daytime ingest after boarding queue pass
- `daytime_appointments` table stores: `external_id`, `series_id`, `worker_id`, `service_type` (`DC`/`PG`), `appointment_date`, `start_time`, `pet_names`, `status`, `raw_data`
- Upsert on `external_id` — re-running is safe

**Tests:** `src/__tests__/scraper/daytimeSchedule.test.js`

---

### REQ-601: Worker Registry
**Added:** v4.0 | **Status:** Complete

The `workers` table stores the known roster of workers with their external UIDs, enabling per-worker roster grouping.

**Acceptance Criteria:**
- `workers` table: `id`, `external_id` (unique integer, the `ew-{uid}` value), `name`, `active`
- Six known workers (UIDs 61023, 208669, 141407, 174385, 189436, 164375). Their names are stored only in the `workers` table, never in the repo (it is public, #281); `src/lib/workers.js` holds the UIDs and the roster column order
- The roster image reads worker names from the `workers` table (active rows)
- `daytime_appointments.worker_external_id` holds the event's worker UID (0 = none); it has no foreign key
- Unknown `ew-{uid}` values stored as-is; unmatched workers logged as warn. A known UID or uid 0 (no worker) logs no warning

**Tests:** `src/__tests__/scraper/daytimeSchedule.test.js`, `src/__tests__/workers.test.js`

---

## v4.1 — WhatsApp Roster Notifications

### REQ-610: Daily Roster Image Generation
**Added:** v4.1 | **Status:** Complete

`/api/roster-image` generates a branded PNG showing each worker's dogs for the day, with day-over-day diff indicators.

**Acceptance Criteria:**
- Token-gated (`?token=` matching the server-only `INTERNAL_API_TOKEN`, REQ-656)
- Uses `satori` + `resvg` to render JSX → PNG
- AGYD brand colors: forest green `#4A773C` header, sage `#78A354` headings, charcoal `#333333` body
- Green `+` for newly added dogs (series not in yesterday's set), red strikethrough for removed dogs
- `getPictureOfDay()` in `src/lib/pictureOfDay.js` computes worker diffs from `daytime_appointments`
- Boarding dogs shown in a separate section below worker rosters
- `satori` pinned exactly to a patched release, 0.33.5–0.34.x: not below 0.33.5 (unescaped SVG, #416). 0.33+ loads harfbuzzjs's `hb.wasm` at run time, so `vercel.json` must list it in `includeFiles` for both image functions; without it they crash at load (preview 12-04, likely also #246's 0.35 crash). 0.35+ stays untried until a preview passes
- A name holding markup characters (`<`, `&`, `"`, `</svg>`) shows as written and adds no SVG markup (#416; guards our text, which 0.26.0 already escaped; the advisory's fix comes from the version)

**Tests:** `src/__tests__/imageRenderReal.test.js` renders the daily, weekend and intraday images through the real satori + resvg and checks the satori pin and the `hb.wasm` include; `src/__tests__/lib/pictureOfDay.test.js` covers diff logic

---

### REQ-611: Morning Notify Delivery Windows
**Added:** v4.1 | **Status:** Complete

Vercel crons call `/api/notify` at three windows each weekday morning (REQ-658, REQ-659).

**Acceptance Criteria:**
- The 4am roster is sent on time by Vercel crons, with `notify-4am.yml` as the late fallback at 14:00 UTC (REQ-658)
- The 7am and 8:30am checks are sent on time by Vercel crons, in the 7am and 8am Pacific hours (REQ-659). `notify-7am.yml` and `notify-830am.yml` are manual runs only
- A token call is `GET /api/notify?window=4am|7am|8:30am`
- `notify.js` refreshes daytime schedule live before building image (not stale midnight data)
- Sends to all numbers in `NOTIFY_RECIPIENTS` via the Meta WhatsApp Cloud API

**Tests:** `src/__tests__/notifyHandler.test.js` (handler); delivery itself is checked in production by ops-watch (REQ-651)

---

### REQ-612: Hash-Gated Deduplication
**Added:** v4.1 | **Status:** Complete

7am and 8:30am windows skip sending if roster hasn't changed since last send.

**Acceptance Criteria:**
- After each send, `hashPicture(data)` stored in `cron_health.result.lastHash` for cron `notify`
- On next window: if hash matches → skip send, log "no change"
- 4am sends whatever the hash (first window of day), once per Pacific day for the automatic calls (REQ-658)
- A send that reached **no** recipient (every result `failed`) does not count as sent (#255): the hash is not stored, `cron_health` `notify` records `failure` with `No recipient received the roster (N of N sends failed)`, and the endpoint returns 500 so the workflow run goes red. The next window has no baseline and sends again. A send that reached at least one recipient counts as sent.
- `friday-pm` always sends (no hash gate)
- `shouldSendNotification(window, lastHash, currentHash)` in `pictureOfDay.js`

**Tests:** `src/__tests__/lib/pictureOfDay.test.js`, `src/__tests__/notifyHandler.test.js`

---

### REQ-613: A visit the schedule no longer shows leaves the roster
**Added:** #387 (2026-12-08) | **Status:** In progress

A daytime (DC/PG) visit stays current only while the booking site's schedule shows it. Design: `docs/specs/387-stale-daytime-rows-design-note.md`.

**Acceptance Criteria:**
- Each schedule page read (nightly scan, Integration Check, roster refresh) is saved with `sync_daytime_page` (migration 035): its rows become current (`gone_at` null, `seen_at` = when the page was fetched)
- A page judges a date only when its fetch was not redirected, the parser skipped no visit on it, the date is in the page's week, and the page showed at least one DC/PG visit on that date
- On a judged date, a DC/PG row the page didn't show is marked gone (`gone_at`); Boarding rows are never marked
- A check-in leftover (old ID, same series) is marked like any removed visit; the new ID is current
- A row a newer read wrote or marked is never changed by an older read finishing later
- A date where at least 2 of its current series would go, and that is more than half, is held (nothing marked) and reported (migration 036: a quiet day whose one visit is replaced is marked)
- The roster and the Integration Check read only current rows (`gone_at is null`)
- Booking-site requests: none added

**Tests:** `src/__tests__/daytimeGoneMigration.test.js`, `src/__tests__/scraper/daytimeGone.test.js`, `src/__tests__/daytimeReadersFilterGone.test.js`, `src/__tests__/scraper/syncRunner.test.js`, `src/__tests__/notifyHelpers.test.js`, `src/__tests__/syncCronHandlers.test.js`, `src/__tests__/pictureOfDay.test.js`, `src/__tests__/integrationCheckDaytime.test.js`; on production, `supabase/checks/035_daytime_gone_check.sql` and `supabase/checks/036_daytime_stop_check.sql`

---

## v4.3 — Integration Check

### REQ-620: Automated DB vs Live Schedule Check
**Added:** v4.3 | **Status:** Complete

An independent GH Actions script verifies that the DB matches the live external schedule 3× daily, alerting on discrepancies.

**Acceptance Criteria:**
- `scripts/integration-check.js` runs in GH Actions (`integration-check.yml`) at 1am, 9am, 5pm PDT and on-demand via `workflow_dispatch`
- Loads session from DB (`sync_settings`); renders schedule page via Playwright (headless Chromium)
- Extracts all boarding + DC/PG appointment IDs from live DOM
- Queries DB: boardings in past-7d → today+7d window; current DC/PG daytime appointments (`gone_at` null) for San Francisco's today (#387; the runner's UTC date would be the next day at the 00:00 UTC run)
- Flags: IDs on schedule missing from DB; IDs in DB with `Unknown` dog name; daytime events on schedule missing from DB; current daytime rows in the DB that today's schedule column doesn't show (#387), or one issue when the column is empty but the DB has rows. A DOM daytime visit is keyed by ID and day (a recurring visit keeps its ID across days)
- Sends the text report to Kate through `sendAlert` (Telegram, REQ-652); exits 1 when the report was needed but not delivered
- Exits 0 when the report was delivered or not needed: discrepancies are reported, not fatal
- Every run that reaches the compare records its outcome in `cron_health` `integration-check` after the report (#422): `success` when the report was delivered or not needed, `failure` (`Integration Check report not delivered`) when it was needed and not delivered; `result` = `{ passed, issues, reported }`. A passing run 2 or 3 sends nothing, so this row is how `check:daily` (REQ-662) knows it ran
- Canceled/request-type bookings are a known false positive (not imported); documented in `docs/job_docs/integration-check.md`
- Daycare-only schedule titles are not boarding candidates: PG day schedules, make-up days, no charge, daycare, N/C, a bare date, and `Wknd DC` / `Weekend DC` without a date range (#272). A title that merely names the "DC full-time" tier still is (#198)
- Step 3 (Claude vision name-check) silently skipped when `ANTHROPIC_API_KEY` has no credits

**Tests:** `src/__tests__/integrationCheckFilter.test.js` (daycare-only filter), `src/__tests__/integrationCheckReport.test.js` (report and exit code), `src/__tests__/integrationCheckDaytime.test.js` (daytime compare both ways, San Francisco's date). The Playwright extraction itself is verified manually.

---

## v4.4 — Friday PM Weekend Notify

### REQ-630: Friday PM Weekend Boarding Preview
**Added:** v4.4 | **Status:** Complete

Every Friday afternoon, an image previews weekend boarding activity (arrivals and departures from Friday afternoon to Monday noon).

**Acceptance Criteria:**
- Vercel crons send it in the 3pm Pacific hour on Fridays, with the 4pm hour as a retry (REQ-659). `notify-friday-pm.yml` is a manual run only
- `GET /api/notify?window=friday-pm` generates a weekend-themed image
- Shows two sections: dogs arriving and dogs departing from the run's hour on Friday to Monday noon (header "Fri – Mon"), with check-in/out times as the booking site shows them ("Sat 10:15 AM PT") and night counts (REQ-065)
- Always sends regardless of hash (weekend preview is always useful)
- A send that reached no recipient records `notify-friday-pm` `failure` (`No recipient received the roster (N of N sends failed)`) and returns 500 (#255)
- `cron_health` row written for `notify-friday-pm`

**Tests:** `src/__tests__/notifyHandler.test.js`

---

## v4.4.1 — Session Self-Healing

### REQ-640: Unconditional cron-auth Re-authentication
**Added:** v4.4.1 | **Status:** Complete

`cron-auth` always re-authenticates on every run. The prior "skip if valid" logic caused a race condition: if the session was stored a few minutes after midnight (e.g. 00:27), the midnight cron saw it as still valid and skipped re-auth. The session expired at 00:27 the next day, leaving all morning notify windows without a session.

**Acceptance Criteria:**
- `cron-auth` calls `authenticate()` unconditionally — no session validity check before auth
- Response always includes `{"action": "refreshed", "expiresAt": "..."}` on success (no `"action": "skipped"`)
- `writeCronHealth` records the refreshed state after every run

**Tests:** `src/__tests__/scraper/auth.test.js`, `src/__tests__/syncCronHandlers.test.js`

---

### REQ-641: Roster refresh alert (was: ensureSession self-healing)
**Added:** v4.4.1 | **Status:** Complete (self-healing login removed by #324, REQ-657)

`ensureSession()` used to let `cron-schedule`, `cron-detail` and `notify` log in themselves when the session was missing. **Superseded (2026-10-21, #324):** only `cron-auth` and Clear log in; every other path reads the stored session with `getSiteSession` and never logs in (REQ-657). What remains here is the refresh alert.

**Acceptance Criteria:**
- `sendRefreshAlert` deduplicates: only 1 alert per day (checks `alertDate` in the `notify-refresh-alert` cron_health result)

**Tests:** `src/__tests__/notifyHandler.test.js` (refresh alert dedup)

---

### REQ-642: Cron Health History Log
**Added:** v4.4.1 | **Status:** Complete

`cron_health` stores only the latest run per cron. `cron_health_log` is an append-only companion that records every run, enabling post-hoc debugging (e.g. seeing that cron-auth ran at 00:12 and skipped re-auth — even after the next run overwrites `cron_health`).

**Acceptance Criteria:**
- **Migration 021** creates `cron_health_log(id SERIAL, cron_name TEXT, status TEXT, result JSONB, error_msg TEXT, ran_at TIMESTAMPTZ)` — append-only, no upsert
- RLS enabled; authenticated users can SELECT
- `writeCronHealth()` inserts to `cron_health_log` on every call (in addition to upsert on `cron_health`)
- Log insert failure is non-fatal — logs a warning, does not throw
- Rows accumulate indefinitely (no TTL at this scale)

**Tests:** `src/__tests__/scraper/cronHealth.test.js` (2 new tests)

---

### REQ-700: Send a Question
**Added:** v6.2.0 | **Status:** Complete

Users can send a question or comment to Kate directly from the nav user dropdown. The message goes to Kate's alert channel (`sendAlert`, Telegram — REQ-652), the same one cron-health-check and gmail-monitor use.

**Acceptance Criteria:**
- "Send a Question" button in the nav user dropdown (desktop) and mobile menu
- Clicking opens a modal with a "Question / Comment" label, textarea (max 1000 chars), character counter, Send and Cancel buttons
- On Send, the message is delivered to Kate through her alert channel (`sendAlert`, Telegram — REQ-652) as `Question from <the signed-in user's email>:`. The sender comes from the verified user, never from the request body
- Loading state ("Sending…") shown while in-flight; "Sent!" confirmation on success; inline error message on failure
- Modal auto-closes 1.5 seconds after a successful send
- `POST /api/send-question`: accepts only a signed-in user (REQ-656), rejects empty or >1000-char messages, calls `sendAlert`; returns 502 when the message wasn't delivered (REQ-652)

**Tests:** `src/__tests__/sendQuestion.test.js`

---

### REQ-701: Overnight Staff Calendar Grid
**Added:** v6.2.0 | **Status:** Complete

The Calendar page shows a second calendar grid below the dog boarding calendar, labeled "Overnight Staff", showing which employee worked each overnight boarding shift.

**Acceptance Criteria:**
- A full-width "Overnight Staff" grid appears below the dog boarding calendar, sharing the same month/navigation state
- Each cell that has a night assignment shows a colored name chip (using `stringToColor`) with the employee's name
- Cells with `employeeId === null` show a neutral "N/A" pill
- Cells with no assignment at all are blank
- The grid is read-only (no click/select behavior)
- Today's date is highlighted in the staff grid matching the dog grid style

**Tests:** `src/__tests__/pages/CalendarStaffGrid.test.js` (7 tests)

---

## v6.3 — Ops: Silence Is Never Success

### REQ-650: Scheduled Workflow Keep-Alive
**Added:** v6.3.0 | **Status:** Complete

GitHub disables a repo's scheduled workflows after 60 days without a commit. That happened on 2026-08-24 and stopped every notification silently. A weekly keep-alive workflow refreshes each active workflow so the timer never runs out, and fails loudly when one has already been disabled.

**Acceptance Criteria:**
- Runs weekly (Monday 12:00 UTC) and on demand (`workflow_dispatch`)
- Only workflows defined in `.github/workflows/` are considered (GitHub's built-in ones, like Dependabot, are skipped)
- A workflow in state `active` is refreshed by calling GitHub's enable endpoint for it (this includes the keep-alive itself)
- A workflow in state `disabled_inactivity` is **not** re-enabled automatically: the run fails and names it, so Kate decides
- A workflow in state `disabled_manually` is left alone and is not a failure (someone turned it off on purpose)
- A workflow in any other state (e.g. `deleted`) is ignored: not refreshed, not a failure
- An enable call that fails makes the run fail and names the workflow; the remaining workflows are still refreshed
- If the listing holds no workflows from `.github/workflows/` at all, the run fails (the keep-alive itself should always be there; an empty answer is never "all fine")
  - Workflows that are all disabled on purpose still count as listed: that run passes
- **Known exception to the Ops gate (until #237):** a failed keep-alive shows only as a red run plus GitHub's email to whoever last edited its cron. It sends no WhatsApp, because an alert sent from GitHub would share the scheduler it is reporting on. ops-watch on Vercel (#237) is the real alert

**Tests:** `src/__tests__/workflowHealth.test.js`

---

### REQ-651: Ops Watch (outcome check outside GitHub)
**Added:** v6.3.0 | **Status:** Complete

A daily Vercel cron (`/api/ops-watch`, 17:00 UTC) checks the outcomes the client depends on, from a scheduler GitHub can't switch off. It runs once a day and reports every finding in one message. Design: `docs/specs/ops-watch-design-note.md`.

**Acceptance Criteria:**
- **Queue backlog:** a finding when the oldest `pending` `sync_queue` item was queued more than 16 h ago (#278; was 48 h)
- **Queue depth:** a finding when more than 30 `sync_queue` items are `pending` (#278)
- **Sync stalled:** a finding when there are `pending` items and no item reached `done` in the last 36 h; an empty queue is never a finding
- **Morning roster (Mon–Fri, Pacific date):** a finding when no `notify-4am` message was `sent` today, and a different finding when one was sent but none of its wamids has a `delivered` or `read` webhook row. Weekends are never checked
- **Scheduled workflows:** a finding for each workflow whose last successful run is older than its limit (gmail-monitor 3 h, integration-check 12 h, cron-health-check 26 h, notify-4am 4 days, keepalive 8 days), or that has never succeeded
- **Roster image:** a finding when the production weekend roster image doesn't return HTTP 200 with an `image/png` body
- **Couldn't check:** a query error, a missing token, or a GitHub API error is a finding naming what couldn't be checked; it is never treated as healthy
- With any finding: one alert to Kate (`sendAlert`, Telegram — REQ-652) listing all of them, **and** a dispatch of `ops-alert.yml` (which fails, so GitHub emails Kate). With none: nothing is sent
- The endpoint requires `Authorization: Bearer $CRON_SECRET` and rejects every request when `CRON_SECRET` is unset (fails closed)
- Each run is recorded in `cron_health` as `ops-watch`: `success` when every check ran and the alert (if any) went out, otherwise `failure`
- `cron-health-check` reports `ops-watch` when its last run is more than 26 h old
- **Schedule scan (#275):** one finding, from the `schedule` row of `cron_health`, in this order: no row; last run more than 26 h ago; still `started` (hung or killed); `failure` (with its error); `result.action` is `session_cleared`; `result.found` is 0. A successful scan with no recorded `result` isn't treated as found = 0
- **Scheduled daily check (#413, REQ-662):** one finding, from the newest `check-daily` run in `cron_health_log` that was scheduled (`result.event` = `schedule`, or no event recorded: runs from before it was recorded). A manual re-run (`workflow_dispatch`) never counts, so it can't hide a stopped schedule. In this order: no row; last run more than 30 h ago (ops-watch runs 17:00–17:59 UTC, so a normal row is at most ~24.5 h old; a run started ~5 h late passes and a missed day is a finding); `failure` (with its error). A `success` row whose check found fails is not a finding: the check alerted on those itself
- **Database backup and restore drill (#392, #393, REQ-665):** from the run log (`cron_health_log`), the newest *successful* `db-backup` and `db-restore-drill` runs (a failed run overwrites `cron_health`'s row, so that row isn't read). Findings, backup first: no successful backup; the last one more than 30 h old (it runs at 10:23 UTC, so a good one is ~7 h old at 17:00 and a missed night ~31 h); no passing drill; the last one more than 35 days old (monthly, on the 1st)

**Tests:** `src/__tests__/opsWatch.test.js`

---

### REQ-652: Kate's alerts on Telegram
**Added:** v6.4.0 | **Status:** Complete

Every alert to Kate goes through one function, `sendAlert(text)` (`src/lib/alertKate.js`), which sends it to her through a dedicated Telegram bot. WhatsApp alerts stopped when Meta disabled the account (2026-10-18). A failed alert is never silent. Design: `docs/specs/telegram-alerts-design-note.md` (#259).

**Acceptance Criteria:**
- `sendAlert(text)` sends a plain-text Telegram `sendMessage` (no `parse_mode`) to `TELEGRAM_ALERT_CHAT_ID` through the bot `TELEGRAM_BOT_TOKEN`, once, with no retry and a 15 s timeout
- It never throws; it returns `[{ to: 'telegram', status: 'sent' | 'failed', error? }]`
- Missing `TELEGRAM_BOT_TOKEN` or `TELEGRAM_ALERT_CHAT_ID` → `failed` with `Telegram alert channel not configured`, and no request is made
- A Telegram error → `failed` with `Telegram sendMessage <error_code>: <description>`. A network error or timeout → `failed` (`network error` / `timed out`). No error text or log line contains the bot token
- Text longer than 4000 characters is cut to 4000 code points, ending in `…` (an emoji is never split)
- `alertDelivered(results)` is true only when at least one result is `sent`
- **Callers:**
  - `cron-health-check`, `integration-check` and `gmail-monitor` alert through `sendAlert`. When an alert they sent wasn't delivered, the run exits 1, so it goes red and GitHub emails Kate. Integration discrepancies alone still exit 0
  - `gmail-monitor` marks an email processed only after its alert was delivered, so the next run retries it
  - `send-question` returns `502 { ok: false }` when the question wasn't delivered (including a missing channel configuration), and `200 { ok: true }` only when it was
  - `ops-watch` sends its findings through `sendAlert` (and the GitHub email as before)
- **ops-watch rule:** any `message_log` row with `status = 'failed'` in the last 24 h for job `cron-health-check`, `integration-check`, `gmail-monitor` or `send-question` is one finding naming the count and the jobs

**Tests:** `src/__tests__/alertKate.test.js`, plus each caller's tests

---

### REQ-653: No real contact details in tests
**Added:** v6.4.0 | **Status:** Complete

The repo is public, so tests carry fictional contact details only (#264). CI rejects a realistic phone number or personal email in any test file: `src/__tests__` and every colocated `*.test.*` (`npm run check:test-pii`, `scripts/no-test-pii.sh`, in the Lint job).

**Acceptance Criteria:**
- A North American number written as `+1` and 10 digits, or as 3-3-4 digit groups split by `(`, `)`, `.`, `-` or a space, fails the check unless its area code or exchange is 555
- A bare 10-digit run with no `+1` and no separators, and a phone-shaped group inside a longer digit run, pass (timestamps and IDs)
- An email address fails unless its domain (any case, or a subdomain of it) is `example.com/.org/.net`, `test.com`, `domain.com`, or a service sender the tests match on (`github.com`, `vercel.com`, `supabase.com`, `anthropic.com`, `someothertool.io`). A lookalike such as `example.com.evil.io` fails
- A failing check prints each offending line, with its file and line number, and exits 1
- `check:test-pii` fails when git finds no test files, so it can never pass on empty input

**Tests:** `src/__tests__/noTestPii.test.js`

---

### REQ-654: Post-merge deploy check
**Added:** v6.4.0 | **Status:** Complete

A green PR doesn't mean production changed. On 2026-10-19 a merge hit Vercel's daily deploy limit and production silently stayed on the previous commit (#298). After every merge, `npm run check:deploy [sha]` waits for the commit's Vercel status, then checks that production answers.

**Acceptance Criteria:**
- With no SHA given, the commit checked is main's current head **as GitHub reports it** (a local `origin/main` is stale until fetched and would re-check the previous, already-deployed commit). The output names that commit's short SHA and subject. If GitHub can't be asked, the check fails with one line saying so
- Only qboard's commit status counts: context `Vercel` (since the duplicate project was disconnected, Vercel posts it unnamed) or `Vercel – qboard` (as it was with two projects). Other contexts (`Vercel – dog-boarding`, `codecov`) are ignored. When it was posted more than once, the newest one (by `updated_at`) wins
- No qboard status yet, or one in state `pending`, means keep waiting (every 20 s by default)
- State `success` means deployed. Any other state (`failure`, `error`) fails at once, and the message gives the state and Vercel's description (for example "Deployment rate limited — retry in 24 hours.")
- Still waiting when the timeout runs out (10 min by default) fails, and the message says what it was last waiting on: the last state and description, or that no Vercel status ever arrived (`no Vercel status`)
- A GitHub error while polling the statuses fails the check with one line naming the error (no stack trace)
- Only once deployed is production checked (before that it would describe the previous deploy): the home page (`https://qboarding.vercel.app`) must return 200, and `/api/roster-image?type=weekend&token=…` (token URL-encoded) must return 200 with content type `image/png`. Each wrong answer is reported on its own line. Production not answering at all is a failure too
- The check exits 1 on any failure, and 0 only when the deploy succeeded and production answered right

**Tests:** `src/__tests__/deployCheck.test.js`

---

### REQ-655: Roster channel (Telegram to Kate until Twilio)
**Added:** v6.4.0 | **Status:** Complete

Meta locked the WhatsApp Business Account on 2026-10-17, so the roster reached no one. Until Twilio SMS (#260) is approved, the roster goes to Kate only, on Telegram, chosen by one Vercel setting so the cutover to Twilio is one change. Design: `docs/specs/roster-channel-design-note.md`.

**Acceptance Criteria:**
- `ROSTER_CHANNEL` is required. The only value today is `telegram`. Unset or any other value fails `/api/notify` and `/api/notify-intraday` before any work: 500 with `ROSTER_CHANNEL is not set; expected one of: telegram` (or `is "<value>"`), and a failure in cron_health (`notify`, `notify-friday-pm` or `notify-intraday`). An unchanged 7am/8:30am window doesn't hide a bad value
- On `telegram`, the roster goes to `TELEGRAM_ALERT_CHAT_ID` only. Staff numbers (`NOTIFY_RECIPIENTS`) play no part, and an empty `NOTIFY_RECIPIENTS` doesn't skip the send
- The image is rendered once. Those bytes are stored (before the send) and sent as a Telegram photo. Captions: `Roster 4am` / `Roster 7am` / `Roster 8:30am`, `Weekend roster`, `Roster update`
- An image that can't be rendered fails the run (500, cron_health failure, hash not stored) with `Roster image fetch failed: HTTP <status>`, `Roster image fetch: timed out` or `Roster image fetch: network error`. No error, result, log line or response ever contains the image URL, the proxy token or the bot token
- A Telegram send that fails is a result `{ to: 'telegram', status: 'failed', error }`, where the error is `Telegram sendPhoto <error_code>: <description>`, `Telegram sendPhoto: timed out`/`network error`, or `Telegram not configured (…)`. A send that reached no one fails the run, with the reasons in the error, and stores no hash
- Hourly intraday images are for staff, so they're off on `telegram`: the run skips with reason `channel_telegram` before reading anything. On a channel where they're on, a send that reached no one fails the run and stores no delta hash (the next hour retries)
- The refresh alert goes to Kate through `alertAndLog` (job `notify-refresh-alert`). Only a delivered alert is recorded for the day's dedup, and an undelivered one is an ops-watch "alerts not delivered" finding
- ops-watch's morning roster check counts a `notify-4am` `message_log` row with recipient `telegram` and status `sent` as delivered (the Bot API accepted it for Kate's chat)

**Tests:** `src/__tests__/rosterChannel.test.js`, `src/__tests__/notifyHandler.test.js`, `src/__tests__/notifyIntraday.test.js`, `src/__tests__/opsWatch.test.js`

---

### REQ-656: No secret in the browser
**Added:** v6.5.0 | **Status:** Complete

The proxy token was built into the public JavaScript bundle (`VITE_` prefix), so anyone could call the internal endpoints with it (#301). Browser calls now prove a signed-in user; the jobs use a server-only token. Design: `docs/specs/browser-auth-design-note.md`.

**Acceptance Criteria:**
- `/api/send-question` and `/api/sync-proxy` accept only a Supabase user access token (`Authorization: Bearer <jwt>`), checked against Supabase's `GET /auth/v1/user` with a 5 s timeout. The server token is not accepted there
- The check fails closed: missing `VITE_SUPABASE_URL` or `VITE_SUPABASE_ANON_KEY` → 500 `Server misconfigured`; no or malformed header, a rejected token, or a 200 without a user id → 401 `Unauthorized`; a Supabase 5xx, network error, timeout or unreadable body → 503 `Sign-in check unavailable`. None of these is a pass, and nothing else runs
- `sync-proxy` fetches only with GET; any other method → 400 `Only GET is allowed`, and the booking site is never called
- The browser sends the session's access token, read with `getSession()` on every proxy call (so a long sync uses a refreshed token). The server jobs that import the scraper still load under plain Node
- The jobs' endpoints (`notify`, `notify-intraday`, `roster-image`, `intraday-image`), ops-watch's image check, the notify workflows and `check:deploy` use `INTERNAL_API_TOKEN`. Unset, those endpoints answer 401
- No browser code reads a token through `import.meta.env`; no secret has a `VITE_` prefix
- `api/run-sync.js` (an unused token-guarded full sync) is gone
- Known cost: a manual sync makes one sign-in check per proxied page (hundreds in a long historical sync). A slow or throttled Supabase answers 503 partway through; the sync stops rather than passing unchecked

**Tests:** `src/__tests__/verifyUser.test.js`, `src/__tests__/sendQuestion.test.js`, `src/__tests__/syncProxyAuth.test.js`, `src/__tests__/scraper/browserProxyAuth.test.js`, `src/__tests__/cronAuthNodeImport.test.js`

---

### REQ-657: Booking-site safety
**Added:** v6.6.0 | **Status:** Complete (#324 parts A and B; migration 029 dropped the old `sync_settings` session columns on 2026-10-22)

The booking-site account is the client's; a rate limit or a lockout hurts her business. Every request is paced, the first sign of throttling ends the run, and reconciliation marks a booking gone only on proof. Design: `docs/specs/sync-redesign-design-note.md`, "Before any unattended run".

**Acceptance Criteria:**
- Every booking-site request (sync, detail, forms, reconciliation, roster refresh, Integration Check step 0, and the server-side login) goes through one paced queue per process: each starts at least `delayBetweenRequests` (1.5 s) after the previous one, including two requests made at the same moment. A 429/403 on a login stops that run as a failed login; the browser's login through `sync-proxy` goes away in part B
- A 429 or 403 throws `SiteThrottled`. Every later request in that run throws it without touching the site. `setSession` (Node runs) and the start of `runSync` (Sync Now) begin a new run. A 5xx doesn't stop the run
- No retries inside a run (`withRetry` is gone); the next scheduled run is the retry
- `runSync` stops at a `SiteThrottled` from a booking, reconciliation or the form drain: the run fails, with no further booking, reconciliation or form drain
- `runDetailSync` puts an item back to pending on `SiteThrottled` without using a retry, and re-throws it. Integration Check step 0 sends its report and skips the browser check after it. The roster refresh treats any non-2xx as a failed fetch
- 0 appointments across the whole schedule scan fails `runSync` and `runScheduleSync` before anything else
- Reconciliation opens each candidate without following redirects. **Gone** = a redirect whose `Location` is exactly `/schedule` on the booking site's own host (what a removed booking's URL answers). A 200 appointment page is present (warned, not marked). Anything else — another redirect, an error status, an unrecognised page, a fetch error — stops reconciliation and marks nothing
- More than 10 candidates: reconciliation is skipped without opening any. More than 3 gone: none are marked. Every candidate is checked before any is marked. A stop is reported in the run's result, `sync_logs.errors` and the last-sync message
- The historical import (Settings) and the local dev server's login proxy are gone

*Part B: the session, the breaker and one login (#324)*
- The session and the breaker live in `site_access`: one row (a boolean key that must be true), row-level security on and no policies, so only the service key reads or writes it (migration 028). Columns: `session_cookies`, `session_expires_at`, `blocked_at`, `blocked_reason`, `cleared_at`, `cleared_by`
- `getSiteSession` is the one way a run gets the session. It never logs in. It throws `SITE_BLOCKED` while the breaker is tripped, `NO_SESSION` with no cookie or a passed stamp, and fails closed when the read fails. `runScheduleSync`, `runDetailSync`, the roster refresh, Integration Check and `sync-proxy` use it
- Only `cron-auth` and Clear log in, both through `loginToSite`, which checks the breaker first. A stored session is stamped 30 h (Kate, 2026-10-21)
- **Only a lockout risk trips the breaker:** a rejected login (the login form back, or a non-5xx non-redirect answer), or a 429/403 on any page or the login. A 5xx, a timeout, a network error or an unrecognised page fails that run without tripping. The first trip records `blocked_at` and its reason and alerts Kate once (Telegram, `alertAndLog`, job `site-access`); a later trip keeps the first reason and sends nothing. A trip that can't be recorded still alerts
- The alert says when (Pacific), why, that nothing contacts the booking site until Clear, where Clear is, and that the roster uses the data already in the app. For a rejected login it adds "Update the password in Vercel before you press Clear."
- While tripped, no path contacts the site: the runners return `site_blocked` before fetching or dequeuing; `cron-auth`, `cron-schedule` and `cron-detail` record it as health **success** with `action: 'site_blocked'` (not a cron failure: the breaker alerted, and ops-watch reports it daily); the roster refresh returns no warning; Integration Check exits before the browser check; `sync-proxy` answers 423 `{ blocked: true }`
- In Node, `setSession(cookies, { supabase })` gives the run its database, and `authenticatedFetch` trips the breaker on a 429/403. In the browser, `sync-proxy` trips it on the server. Integration Check's browser page load trips it on a 429/403 too
- A login answered with a redirect back to `/login` is a rejected login (trips), not a success
- A missing `site_access` row is an error, never "not blocked": reads fail closed, and a trip that finds no row still alerts. `cron-auth` uses the service key only
- One alert per throttle: the roster refresh and Integration Check step 0 send nothing of their own for a 429/403 (the breaker alerted)
- In the browser, a redirect on a normal fetch (`sync-proxy` follows none) is an error: to `/login` it's "Session expired", otherwise it names the Location. Reconciliation asks for redirects (`redirect: 'manual'`) and reads them
- Migration 028 copies the session into `site_access` and empties it in `sync_settings`. Migration 029 then drops those two `sync_settings` columns (`session_cookies`, `session_expires_at`) and nothing else; no code reads them
- `sync-proxy` keeps the session on the server: it adds the stored cookie itself and never returns it or a Set-Cookie. It has no login action. It fetches only the sync pages (`/schedule`, `/schedule/days-7/Y/M/D`, `/schedule/a/<id>[/<ts>]`, `/pets/<id>/forms`, `/pets/<id>/forms/<n>/view/<n>`) on the site's own host over https (no other port, no credentials in the URL), GET only, follows no redirects, and returns the status and `Location`. No stored session → 503 `{ noSession: true }`; a failed read → 500. The browser treats `blocked` as `SiteBlocked`, which stops Sync Now as a 429 does
- **Clear** (Settings → `POST /api/site-access`, a signed-in user): one conditional update clears it only while blocked and records who and when, so two presses clear and log in once (the second is 409). It then logs in at once; a refused login trips it again with a new alert (502). `GET /api/site-access` returns `{ blocked, reason, since, hasSession }` only (`hasSession` is a boolean). Settings says when there's no session yet (not blocked; the sync waits for the nightly sign-in)
- ops-watch reports a tripped breaker every day (`Booking site blocked since <time>: <reason>. Nothing syncs until Clear in Settings`), and `site-access` is in `ALERT_JOBS`, so an undelivered trip alert is a finding too

**Tests:** `src/__tests__/scraper/auth.test.js`, `src/__tests__/scraper/browserProxyAuth.test.js`, `src/__tests__/scraper/reconcile.test.js`, `src/__tests__/scraper/runSyncSafety.test.js`, `src/__tests__/scraper/syncRunner.test.js`, `src/__tests__/syncProxyAuth.test.js`, `src/__tests__/notifyHelpers.test.js`, `src/__tests__/scraper/siteAccess.test.js`, `src/__tests__/scraper/siteLogin.test.js`, `src/__tests__/siteAccessHandler.test.js`, `src/__tests__/syncCronHandlers.test.js`, `src/__tests__/opsWatch.test.js`, `src/__tests__/opsWatchHandler.test.js`, `src/__tests__/integrationCheckSession.test.js`, `src/components/SiteAccessCard.test.jsx`

---

### REQ-658: The 4am roster on time
**Added:** v6.7.0 | **Status:** Complete (#321)

GitHub starts scheduled runs hours late, so the 4am roster arrived at 8–10am. Vercel crons now send it in the 4am Pacific hour, and the GitHub schedule stays as a late fallback that alerts Kate when it had to send. Design: `docs/specs/roster-trigger-design-note.md` (architect-reviewed, Kate's decisions 2026-10-22).

**Acceptance Criteria:**
- Two Vercel crons call `/api/notify` with no query string, at `0 11 * * *` and `0 12 * * *`. `api/notify.js` has `maxDuration` 60 (a send takes about 10 s). The trigger renders the roster image from the production domain (`https://qboarding.vercel.app`), not the request's host, which for a cron can be a protected deployment URL
- **The on-time trigger is a request whose `Authorization` is exactly `Bearer <CRON_SECRET>`.** Nothing in the query makes a request the trigger, and a `trigger` param is ignored. With `CRON_SECRET` unset, no header is the trigger (fails closed), and the request needs the token as before
- The trigger takes no query: the Pacific hour picks the window (REQ-659). A `window`, a `date` or a `force` param is 400, and nothing is read or sent
- **The trigger sends the 4am roster only from 04:00 to 05:59 `America/Los_Angeles`, Monday to Friday.** Outside every window (REQ-659), it returns 200 `skipped` / `outside_window` and reads and writes nothing. So in PDT the 11:00 UTC call sends and the 12:00 call is a retry. In PST the 11:00 call (3am) skips and the 12:00 call sends. Nobody edits a cron for daylight time
- **The GitHub fallback** (the token, `window=4am`, no `date`, no `force`) sends only Monday to Friday (else 200 `skipped` / `not_a_weekday`) and only at 06:00 Pacific or later (else 200 `skipped` / `before_fallback_hour`); neither skip touches the database. `notify-4am.yml` runs at `0 14 * * 1-5` (7am PDT / 6am PST)
- **Once per Pacific day, for the trigger and the fallback:**
  - It's checked before the channel check, the daytime refresh and the roster build.
  - If today's claim already shows a sent roster, or a roster already went out today (the `notify` row's `lastDate` is today **and** its `sentAt` falls on today's Pacific date), the call returns 200 `skipped` / `already_sent`. A roster sent earlier for a future date (a `date=` preview) doesn't count, and neither does a stored send with no time.
  - Otherwise it claims the day on the `cron_health` row `notify-4am-claim`, which is created on first use. The claim is one conditional update, which succeeds only when the row's date isn't today, its status is `failure`, or it is `started` and was last updated over 10 minutes ago (a crash). A lost claim returns 200 `skipped` / `already_claimed` and sends nothing. Two calls at the same moment send once
  - A send that reached someone sets the claim to `success`, recording the date, the trigger (`vercel` or `github`) and the send time.
  - A failed send, a send that reached nobody, or a bad `ROSTER_CHANNEL` sets the claim to `failure` with the error, so a later call tries again.
- **No roster data on a claimed call** (0 workers) sends nothing, sets the claim to `failure` with outcome `no_data`, and alerts Kate (job `notify-4am-alert`). That's once per day: a later call that also finds no data doesn't alert again
- **When the fallback had to send, it alerts Kate** (job `notify-4am-alert`), naming the send time (Pacific) and why the on-time trigger didn't send: it never ran today, it found no roster data, it failed (with the error), it started and didn't finish, or it couldn't be checked (the claim row couldn't be read). If a later window already sent today's roster and the on-time trigger never did, the fallback sends nothing and alerts the same way. An alert that isn't delivered doesn't fail the send
- `force=1` with the token re-sends the 4am roster now, past the fallback hour, the already-sent check and the claim; it doesn't touch the claim or alert. `notify-4am.yml`'s manual run has a `force` checkbox that passes it. A `date` with the token works as before, with no claim and no fallback hour
- **A `notify` failure keeps the stored `lastHash` / `lastDate`.** Before this, a failure wrote `result: null`, so the next 7am / 8:30am window had no baseline and re-sent an unchanged roster
- `notify-4am-alert` is in ops-watch's `ALERT_JOBS`, so an undelivered alert is a finding. ops-watch's "No morning roster sent today" rule reads `message_log` `notify-4am`, `notify-7am` and `notify-8:30am` `sent` rows (REQ-659); the alerts are logged under their own job so they can't count as a roster

**Tests:** `src/__tests__/rosterTrigger.test.js`, `src/__tests__/notifyHandler.test.js`, `src/__tests__/scraper/cronHealth.test.js`, `src/__tests__/opsWatch.test.js`, `src/__tests__/rosterTriggerConfig.test.js`

---

### REQ-659: 7am, 8:30am and Friday pm on time
**Added:** v6.8.0 | **Status:** Complete (#321, #257)

The 7am, 8:30am and Friday 3pm rosters were GitHub schedules, 4–6 h late and PDT-only. They now come from Vercel crons on the REQ-658 pattern, so daylight time needs no edits, and each has a failure alert and a watcher. Design: the addendum in `docs/specs/roster-trigger-design-note.md` (architect-reviewed; Kate's decisions 2026-10-22). Decision record: `docs/adr/004-rosters-on-vercel-crons-with-claim-rows.md`.

**Acceptance Criteria:**
- **The Pacific hour picks the trigger's window:** 04:00–05:59 Mon–Fri `4am`; 07:00–07:59 Mon–Fri `7am`; 08:00–08:59 Mon–Fri `8:30am`; 15:00–16:59 Fri `friday-pm` (the 16:00 hour is a retry). Any other hour is 200 `skipped` / `outside_window` with nothing read or written
- Vercel crons call `/api/notify` with no query at `0 11`, `0 12`, `0 14`, `0 15`, `0 16 * * *` and `0 22`, `0 23 * * 5` and `0 0 * * 6` (13 crons in the project). The 8:30am roster lands anywhere from 8:00 to 8:59
- **Each window claims its own `cron_health` row before any work:** `notify-7am-claim`, `notify-830am-claim`, `notify-friday-pm-claim` (the same claim as REQ-658). A lost claim returns 200 `skipped` / `already_claimed` and makes no booking-site request. A duplicate delivery at the same moment sends once
- The claim ends `success` with outcome `sent`, or `unchanged` (the hash gate skipped). No roster data at 7am/8:30am is `success` / `no_data` only when today's 4am claim also recorded `no_data` or is still `started` (a 4am call in progress reports its own); otherwise it is `failure` and alerts (`… roster failed at … : no roster data`)
- **Every failed trigger call for these windows alerts Kate** (job `notify-alert`, in ops-watch's `ALERT_JOBS`): a claim that can't be made, a bad `ROSTER_CHANNEL`, a failed weekend send and a failed weekday send. Text: `⚠️ The <7am|8:30am|Friday pm> roster failed at <time> on <date>: <error>`. The claim records `failure` with the error. A failed 4am trigger call and a failed token call don't use this alert (the 4am fallback and the red GitHub run are their signals)
- The trigger's weekend roster is rendered from the production domain, like the daily windows
- **Watchers:** ops-watch (17:00 UTC) reports each of today's 7am and 8:30am windows that didn't finish (and on Saturday, Friday's Friday pm). cron-health-check (GitHub, 00:30 UTC) reports the same for the Pacific day of (now − 12 h), Friday pm included on Fridays. One line per window: didn't run, failed (with the error), or started but didn't finish
- A token call (`?window=7am|8:30am|friday-pm&token=…`) works as before, with no gate and no claim. `notify-7am.yml`, `notify-830am.yml` and `notify-friday-pm.yml` have no schedule, only `workflow_dispatch`

**Tests:** `src/__tests__/rosterTrigger.test.js`, `src/__tests__/notifyHandler.test.js`, `src/__tests__/opsWatch.test.js`, `src/__tests__/opsWatchHandler.test.js`, `src/__tests__/cronHealthCheckAlert.test.js`, `src/__tests__/rosterTriggerConfig.test.js`

---

### REQ-660: Booking pages read without following redirects
**Added:** v6.9.0 | **Status:** Complete (#344, PR 1)

The server's fetch followed redirects. A booking URL the site won't show (an edited stay's old timestamp, some playgroup series) answers 302 → `/schedule`, and the sync read the whole week's schedule as that booking: a dog got another pet's ID, a dog was renamed, and $0 dogs were created (74 of 481 saved bookings, 2026-02 to 2026-10). Design: `docs/specs/344-pet-id-design-note.md` (architect-reviewed, approved by Kate 2026-10-23). Decision record: `docs/adr/008-dog-identity-is-the-pet-id.md`.

**Acceptance Criteria:**
- Booking pages (`fetchAppointmentDetails`) and boarding form pages are fetched with `redirect: 'manual'` on every path (cron-detail, cron-detail-2, the Integration Check, Sync Now). One shared classifier (`src/lib/scraper/redirects.js`) reads the answer; reconciliation uses it too, unchanged
- **A redirect to exactly `/schedule`:** nothing is written (no dog, boarding or sync row). The queue item is marked done with `meta.detail_redirect = { kind, url }`, never `detail_skip`, so the next scan re-queues it when its URL changes (an edited stay is read again). Result `redirected_to_schedule`, not a failure
- **A redirect to `/login`:** the session-expired error, as before (session cleared, item re-queued). A form page's login redirect does the same
- **Any other redirect:** nothing is written; result `redirected_elsewhere`; marked done, not retried as a failure. A form page that redirects fails the form job and stores no form
- **A booking page with no check-in or no check-out writes nothing** (checked before the dog is saved); result `dateless_page`, marked done with `meta.detail_dateless = url`, no `detail_skip`
- **Kate is told once per URL** (job `sync-detail`, in ops-watch's `ALERT_JOBS`): a `/schedule` redirect for a booking that last held a stay (a boarding under its ID, or dates on its sync row; when that can't be read, it's assumed), any other redirect, and a dateless page. **One message per run:** cron-detail (one item a run) and the Integration Check's drain (up to 20 items) each send a single summary, `⚠️ Q Boarding sync: <n> booking(s) to check` with one line per booking (the header was "booking page(s) not read" until REQ-661 added its notices)
- Sync Now counts a redirected or dateless page as skipped, not failed, and writes nothing for it
- Booking-site load: a redirected booking costs 1 request instead of 2 (the schedule is no longer fetched after it)

**Tests:** `src/__tests__/scraper/redirects.test.js` (real Node fetch against a local server), `src/__tests__/scraper/detailRedirect.test.js`, `src/__tests__/scraper/syncQueue.test.js`, `src/__tests__/scraper/runSyncSafety.test.js`, `src/__tests__/syncCronHandlers.test.js`, `src/__tests__/opsWatch.test.js`

### REQ-661: A dog is its booking-site pet ID
**Added:** v6.10.0 | **Status:** Complete (#344, PR 2)

The sync paired the schedule's first `data-pet` with the detail page's first pet name, matched dogs by the last booking's ID and then by an arbitrary name match, and overwrote both name and pet ID on every sync. Two-pet bookings never gave the second pet an ID, so its form was never fetched. Design: `docs/specs/344-pet-id-design-note.md` (v3). Decision record: `docs/adr/008-dog-identity-is-the-pet-id.md`.

**Acceptance Criteria:**
- **Each pet's ID comes from its own element** on the booking's page: an element whose class list holds exactly `event-pet`, with a digits-only `data-pet` (trimmed) that equals the `href="/pets/N"`. A pet whose element fails that gets no ID and nothing is saved for it (reported). `event-pets` / `event-pet-wrapper` are never pets
- **The client** is read from `.event-clients-pets[data-uid]` (ID, null unless exactly one block) and the `event-client` element (name; `event-clients-pets` no longer blanks it). The ID is kept in the stored booking (`raw_data.client_uid`)
- **Rates belong to a pet by the `data-pet` on its price div** when the booking has two or more pets; a pet with no price div of its own gets no rates. With one pet, every price on the page is its own
- **Finding the dog:** a dog holding the pet ID is the dog. The sync **never renames a dog** (a different name on the site is reported) and never writes `dogs.external_id`. A pet ID on two dogs writes nothing for that pet (reported)
- **Linking a same-name dog with no pet ID** (exact name, ignoring case and outer spaces) needs evidence (Kate, 2026-10-24): this same booking already has a boarding on that dog, or the dog's stored bookings name the same client (by client ID where both have one, else by name). Any stored booking from another client rules it out. No evidence, another client, or two same-name dogs without an ID: nothing is saved for that pet (reported). Same name but a different pet ID is another dog: a new one is made
- **A pet ID is written only where none is stored, in the same query** (`.is('external_pet_id', null)`); 0 rows changed or a unique violation (23505) re-reads who holds the ID. Migration 030 makes `dogs.external_pet_id` unique (NULLs allowed); the code works with or without it
- **Boardings:** each dog keeps the boarding it already has on the booking (`<id>` or `<id>_pN`); a pet without one takes the first free of `<id>`, `<id>_p1`, `<id>_p2`… A change in pet order never moves a boarding. The `<id>` boarding carries the booking's total; the others carry none. Every pet's boarding gets the booking's dates, AM/PM and status. A boarding of the booking on a dog that isn't on the page is left alone (reported). The sync row is linked to the dog and boarding holding `<id>`
- **Every pet with an ID gets its form job** (current or upcoming boardings, form not stored yet), by its own pet ID. **A form job is fetched only when its pet ID is its boarding's dog's** (`formJobPetMatches`, both form paths): otherwise it's marked `meta.form_skip = 'pet_id_mismatch'`, nothing is requested, and Kate is told
- **Every link by name is reported** with its evidence. **A dog holding two boardings of one booking** keeps `<id>` first, and Kate is told
- **A multi-pet page whose prices don't carry a pet's ID:** that pet's stored dog and boarding rates are kept, and Kate is told (rates by ID were confirmed on the rendered page only). Each price is classed night or day by its own service wrapper
- **A dog the booking site still books is made active again, unless it was entered by hand** (`source = 'manual'`: Kate's choice stands)
- **Names:** the dog search escapes LIKE wildcards and allows spaces around the stored name; numeric HTML entities in page text are decoded (an apostrophe is `&#039;`)
- **A page with a client block (`.event-clients-pets`) but no readable pet** writes no dog or boarding and is reported (a layout change, never a staff dog)
- **A page with no pet element and no client block** (a staff member's dog, #49) is named from the title before its first date (a title that starts with its dates names no dog). Exactly one same-name dog without a pet ID is it, none means a new one without a pet ID, more than one writes nothing (reported)
- **The schedule's pet IDs are a cross-check only:** queued as `meta.schedule_pet_ids` (no longer `meta.external_pet_id`, which appointment items no longer read); one missing from the booking's page is logged
- **Reported = Kate's one alert per run** (job `sync-detail`, REQ-660): the booking, its title and every notice, once per change of what it says (`meta.detail_notice`). Sync Now (the browser) logs them; the next nightly read of the booking reports them
- Booking-site load: 2 form requests per second pet on a current or upcoming multi-pet boarding; nothing else new

**Tests:** `src/__tests__/scraper/detailPets.test.js`, `src/__tests__/scraper/petIdentity.test.js` (pages built on two real two-pet bookings, in `twoPetPages.js`; database fake `fakeSupabase.js`), `src/__tests__/scraper/migration030.test.js`, `src/__tests__/scraper/formPetGuard.test.js`, `src/__tests__/scraper/syncRunner.test.js`, `src/__tests__/scraper/runSyncSafety.test.js`

---

### REQ-662: Daily health check
**Added:** v6.11.0 | **Status:** Complete (#403)

The production checks used to be a dozen hand-run queries at the start of each working session. A declined booking was reported every night for 17 nights as "missing from the schedule, page still opens" and stayed counted the whole time: each night it was only a warning. `npm run check:daily` runs every check in one command, gives each a status, ages warnings into failures, and keeps a history. Rules: `src/lib/dailyCheck.js`; runner: `scripts/check-daily.js`.

**Acceptance Criteria:**
- **Statuses:** every result is `pass`, `info`, `warn` or `fail`, with a check name, a key (what it is about, e.g. a booking ID) and one line of detail. The command exits 1 when any result is `fail`, else 0
- **Rosters (Pacific time, Mon–Fri):** a window is due from 7:00 (4am roster), 8:00 (7am), 10:00 (8:30am) and, on Fridays only, 17:00 (Friday pm). Each due window's claim row must show today's date and `success`. Every window of the previous weekday (Friday pm when that was a Friday) not yet due today must show that day's date, or today's if it already ran early. Another date = fail ("didn't run"), another status = fail with the recorded error. So a missed Friday pm shows on Saturday, Sunday and Monday
- **Nightly jobs** `auth`, `schedule`, `detail`: never run, last run more than 26 h ago, or last status not `success` = fail
- **Schedule run:** `statusGuardTripped` true = fail; reconcile errors above 0 = fail. A run that ended early (any `action`, e.g. `site_blocked`), found 0 bookings, skipped reconcile (`reconcile.skipped`), or recorded no status guard result = warn, one each. Else pass. No recorded result = warn
- **Booking-site session:** no row = fail; blocked and not cleared = fail; expired (or no expiry) = warn; else pass
- **Detail queue:** any failed job = fail; else any pending or processing = warn; else pass
- **Integration Check:** no result in the last 26 h = fail; the latest passed (starts with ✅) = pass; else one warn per issue line (`•`), keyed by the line. A passing run 2 or 3 sends no message, so the run's `cron_health` row `integration-check` counts too (#422): a `success` row with `result.passed` true, within 26 h and newer than the latest message = pass; any other row leaves the message to decide
- **Sync reconcile reports:** each booking ID listed after "page still opens" = one warn keyed by the ID (a repeat in another message is not counted twice). "Request <ID> … has started but is still Requested" or "… was never confirmed" = warn keyed by the ID (left out of pay). A problem line (starts "Status unknown", "Two different", "Reconciliation stopped/skipped", "Past-request check stopped", "Not applied", or contains "error(s)") = warn keyed by its text with digits ignored. Any other line (an action the sync took) = info
- **Alerts to Kate** (ops-watch's alert job list, less `integration-check` and `sync-reconcile` (their own checks) and `gmail-monitor`, `send-question` (forwards), plus `ops-watch`) in the last 26 h: one warn each, keyed by job and text with digits ignored, so the same alert on later days ages
- **Which bookings:** live (not cancelled) and not declined or canceled on the site; requests are included (they count once confirmed). Every row is read, page by page
- **Same-dog overlap** between two such boardings (each starts before the other ends) = one fail per pair; none = pass
- **Unknown status:** a boarding departing today or later whose site status couldn't be mapped (`unknown`, out of pay) = warn keyed by its ID
- **Rates (#312):** such a boarding departing today or later whose nights pay counts at $0 = fail. The check uses pay's own `nightRate` (REQ-203): the booking price, else the dog's rate, else 0. A booking price of 0 is used as is, so it fails even when the dog has a rate ("night rate of 0 on the booking: pay counts $0"); otherwise "no night rate". The alert is the scheduled daily run (next morning, 9:37am PST): quick enough, since pay is by period (Kate, 2026-12-04)
- **Requests** (`booking_status` `pending`): arrival today or earlier = warn (it may be boarding while still a request); later = info
- **Status changes** since the last run (or the last 26 h, whichever is earlier) and the live payment count: info
- **Warnings age:** a warn or fail keeps the time it was first seen, carried from the previous run when the same check and key was a warn or fail there; otherwise it is first seen now. A warn first seen 48 h or more ago becomes a fail that says since when. Pass and info carry no first sighting
- **History:** each run is one JSON line (time, counts, every result) written outside the public repo (`notes/checks/history.jsonl` when the private notes are present, else `out/`). Only named columns are read; `sync_appointments` is not read
- **The previous run (#413)** is the history entry with the latest `at`, not the last line (two writers, union-merged). A line that isn't JSON, or has no valid `at`, stops the check naming the line. Blank lines are skipped
- **Exit codes (#413):** 0 nothing failed, 1 something failed, 2 the check crashed. A scheduled run that finished exits 0, or 1 when its alert wasn't delivered, so its workflow goes red (and GitHub emails Kate) only then and on a crash: an open fail isn't repeated every day
- **Scheduled runs (#413, `--scheduled`)** run daily at 17:37 UTC, weekends included, from a workflow in the private notes repo (its logs are private; the history holds booking IDs). They skip the mutation check and carry its previous results forward, marked `carried` and keeping their first sighting, so its warnings keep aging. They send one Telegram alert (job `check-daily`) only when a fail appears that wasn't a fail in the previous run (Kate, 2026-12-03). A scheduled run records `alerted` (true, false, or null when no alert was needed) in its history line; when the previous run's alert wasn't delivered, its fails count as new again, so the alert is retried. The alert gives the total fail count, how many are new, and up to 5 new fail lines, each cut to 200 characters, then "…and N more". They write the `cron_health` row `check-daily`: `success` when the check finished and any alert was delivered (counts and alert outcome in `result`), `failure` on a crash or an undelivered alert. `result.event` records how the run was started (GitHub's `GITHUB_EVENT_NAME`: `schedule` or `workflow_dispatch`; `local` outside Actions, never null), on a crash too. Session runs never write it. The decision (exit code, heartbeat or not) is one function, `finishRun`
- **No alert loop (#413):** a `check-daily` message is never read as an alert by the next run. ops-watch watches its undelivered sends like the other alert jobs
- **Watched from outside GitHub (#413):** ops-watch (REQ-651) reports the newest scheduled `check-daily` run when it is missing, older than 30 h, or `failure`; manual runs don't count

- **Plan (#430):** read from the private sprint plan (`notes/SPRINT_PLAN.md`) and the open issues (`gh issue list`; when `OPEN_ISSUES_FILE` is set, as in the scheduled run, that file instead: a separate token-holding step wrote it, so the token isn't given to the check step). An issue list that isn't a JSON list of `{ number, title }` = warn, never "no open issues". Status lines (blockquotes) place and date nothing. An open issue no other line names = warn (`unplaced:N`). A due date is `by <weekday> M-DD` on a line, for the issues named between the previous date on that line (or its start) and it, so a list with a date per item dates each item; other shapes ("due Fri 12-11", "by 12-11") date nothing; an issue dated on several lines is due on the latest; the year is the one nearest today. "Placed" means any non-status line names it (January, February and backlog lines place work too). An open issue past its date, or due within 2 days, = warn (`due:N`). No `Last re-plan: YYYY-MM-DD`, or one more than 3 days old = warn (`replan`). Open issues that can't be read = warn, and the re-plan is still checked. The `Last re-plan` in a status line doesn't count. No plan file (a clone without the private notes) = one info line, nothing checked; a plan file that can't be read = warn. The scheduled run's checkout includes the plan, so it checks it. If a scheduled checkout ever lacks it, that run carries the previous run's plan results forward (as it does the mutation check), so they keep their first-seen time and age to fail after 48 h, but it finds no new plan problem. All pass = one pass line

**Tests:** `src/__tests__/dailyCheck.test.js`, `src/__tests__/dailyCheckScheduled.test.js`, `src/__tests__/opsWatch.test.js` (the ops-watch rule), `src/__tests__/planCheck.test.js`

### REQ-663: Process metrics collected automatically
**Added:** v6.12.0 | **Status:** Complete (#407)

How well the development process works was only known by rebuilding it by hand: the repo-wide mutation score lived in CI logs (not recorded anywhere for six weeks), what the reviewer agent caught lived in PR comments, and the ledger's totals were counted by hand. These are now collected as they happen. Rules: `src/lib/processMetrics.js`; runners: `scripts/check-daily.js`, `scripts/record-review.js`, `scripts/ledger-data.js`.

**Acceptance Criteria:**
- **Score from a log:** the score is the number in Stryker's "Final mutation score of X" line (colour codes ignored), with the break threshold when the line names one; killed, timeout, survived and no-coverage counts come from the "All files" row when present, else null. A log with no final score has no score
- **Mutation check** (a `check:daily` result, id `mutation`), over the newest 10 finished `Mutation` runs on main: none = warn; the newest older than 8 days = warn; the newest not `success` = warn naming the run; no run with a score = warn. Else the newest scored run is compared with the one before it: a drop of 1 point or more = warn keyed by the run (so it ages like any warning); a smaller drop = info; same or higher = pass. The runs can't be read (no `gh`, not signed in) = warn, and the other checks still run
- **Recorded:** each run's score is read from its log once and cached next to the history (`mutation-runs.json`, the score over time; runs no longer listed stay). A run with no job, whose log is gone (HTTP 404 or 410), or whose log has no final score is cached with no score. Any other failure to read a log (network, 5xx, rate limit) is not cached: that run is left out, named in one warn keyed by the run, and read again on the next check. Each history line carries `metrics.mutation` (score, time, run, previous score)
- **Reviewer summary:** the reviewer ends with one `REVIEW-SUMMARY` block of `key: value` lines: `ref`, `verdict` (`approve` or `changes-requested`), `must`, `should`, `nit` (whole numbers), `roster_pay` (`yes` or `no`). Missing, repeated, a missing, repeated or malformed field, or `approve` with a must = error, nothing recorded. `npm run ledger:review -- <file>` adds one row (date in San Francisco, ref, verdict, counts, roster/pay); a row the same as the table's last row is refused (a double run) to the end of the ledger's Reviews table, creating the table before Promises when there is none
- **Ledger as data:** `npm run ledger:data` reads the Defects, Promises and Reviews tables, each under a `##` heading whose first word names it (`## Promises (dated …)` = Promises); any other heading ends a table. A header that isn't the expected columns, a row with the wrong number of cells, or a defect whose "Caught by" doesn't start with a gate (test, mutation, reviewer, architect, build, check, IC, alert, Kate, prod) = error naming the section and line; no Defects rows = error. Totals: defects by gate, defects whose roster/pay cell says yes, defects whose "Open for" starts with "open", promises on time of those decided (On time starts yes or no), reviews and reviews with a must. Written to `ledger.json` next to the ledger
- The ledger and the score cache name no one in the public repo: they are written to the private notes (`notes/`) when present, else `out/` (both git-ignored)

**Tests:** `src/__tests__/processMetrics.test.js`

### REQ-664: Session start and end as code
**Added:** v6.12.0 | **Status:** Complete (#409; handoff and review checks #414)

Each working session started and ended with the same long prompt, pasted by hand. The mechanical part is now one command each, and the judgment part is a project skill (`.claude/skills/session-start`, `session-end`) that reads its private details from the private notes. Rules: `src/lib/sessionRitual.js`; runners: `scripts/session-start.js`, `scripts/session-end.js`.

**Acceptance Criteria:**
- **Current plan:** the handoff's current section is the first heading `## ▶ Next session…` (a superseded one is headed `## (superseded) ▶ …` and never matches), up to the next `## ` heading. None = no plan, said so
- **Baseline:** the first "N passed / M skipped" in that section (bold marks ignored); none = no baseline
- **Suite:** read from vitest's "Tests" summary line (passed, failed, skipped; colour codes ignored), its "Test Files … N failed" line (a file that couldn't load) and its "Errors N error(s)" line (unhandled errors), and vitest's exit code. No Tests line, a failed test, a failed file, an error, a non-zero exit, or fewer passed than the baseline = fail; no baseline = info; else pass. The baseline is main's suite after the last merge
- **session:start** pulls the private notes and pulls `main` only when `main` is checked out (else fetches and says which branch; a failed fetch = fail), runs the suite, `check:daily`, `check:deploy` and `ledger:data`, prints the current plan, and ends with one line per step. A failing step doesn't stop the others; any fail exits 1
- **Open work** (from `git status --porcelain=v1 --branch`, stdout only): uncommitted files (up to 5 named), a branch with no upstream, commits ahead of the upstream: one line each, for the repo and for the private notes. A `git status` that fails is open work naming the error, never clean
- **session:end** writes nothing (the ledger is checked with `ledger:data --check`). Open work or a ledger that doesn't parse = open, exit 1. Open PRs are listed only (dependency PRs are always open; a failed list is printed, not counted). It says how long ago `check:daily` last ran ("N h ago" under 2 days, else "N d ago"). It is the session's last step, after the notes are pushed
- **The session's days (#414):** session:start records the current plan's heading and its start time in `out/session-start.json` (git-ignored). session:end checks the San Francisco day session:start ran and today, so a session that runs past midnight still checks the day it started. No marker, a marker 36 hours old or more (an earlier session's, when session:start was skipped), or one from the future = today only
- **Handoff rewritten (#414):** session:end lists as open: no handoff file; no "Next session" section; a heading that names none of the session's days (YYYY-MM-DD); a heading identical to the recorded one (a second session on the same day that didn't rewrite the plan); a marker file that is unreadable or has no heading. No marker = only the date is checked. Without the private notes (a public clone) the handoff is missing, so session:end exits 1 there by design
- **Every PR merged this session reviewed (#414):** each PR merged on one of the session's days (SF; an evening merge is the next day in UTC and still counts) needs a row in the ledger's Reviews table whose Ref is its branch, `#N` or `PR #N`; any verdict counts (a changes-requested review is followed by its fixes, not a second review). Else it's open, naming the PR. Dependabot PRs (by author or branch) are skipped. A `gh` list that fails or isn't a JSON list is open, never read as "none merged"; a missing or broken ledger counts as no reviews
- **Handoff archive (#429):** `npm run handoff:archive` keeps the handoff's preamble, its reference sections (START HERE, the current Next session, facts) and the 3 highest-numbered `## Session N` records; it moves every superseded block (`(superseded)` anywhere in its heading) and every other session record (`## Session N`, `## Previous session (N)`, `## Earlier session(s)`) to `notes/archive/handoff-YYYY-QN.md`, by the quarter of the first date in the section (its heading's, when it has one), else today's. A `## ` line inside a ``` code fence is text, not a heading; CRLF reads as LF. Moved sections go on top of the archive file (newest first, file order kept); a new file gets a title for its quarter. A handoff already archived is left unchanged. session:end lists a handoff that still has sections to move as open, naming the command (it still writes nothing itself)
- The skills hold no client, pet, staff or business names; anything private is read from `notes/SESSION_RITUAL.md`

**Tests:** `src/__tests__/sessionRitual.test.js`

### REQ-665: Database backup and restore drill
**Added:** v6.13.0 | **Status:** In progress (#392, #393)

The database holds the only copy of the app's own records. A nightly backup is kept outside Supabase, and a monthly drill restores it to prove it works. The jobs run in a private repo (design: `docs/specs/database-backup-design-note.md`); this repo holds what watches them: `checkBackups` in `src/lib/opsWatch.js` (ops-watch) and `checkBackupRows` in `src/lib/dailyCheck.js` (`check:daily`).

**Acceptance Criteria:**
- **Backup:** nightly; dump and manifest from one snapshot; encrypted; kept 30 days (Mondays 90, the 1st of the month 400). A failed, timed-out or cancelled run, a `payments` count lower than the last good backup's, `payment_nights` or `night_assignments` at half or less of a count of 10 or more, a pay table missing, or a dump under half the last one's size, alerts Kate and records `failure`
- **Drill:** monthly and after any change to the jobs; pass = `pg_restore` clean (every error line allow-listed; blank allow-list lines ignored; a non-zero exit with no error line fails) and the restored copy's manifest, read with the backup's own copy of the manifest SQL, equals the backup's
- **Ops-watch:** see REQ-651 (newest successful backup over 30 h, drill over 35 days, either never: a finding)
- **check:daily**, from the `cron_health` rows: backup `failure` or older than 30 h = fail, never run = warn; drill `failure` = fail, older than 35 days or never run = warn. Each fail names the row's error

**Tests:** `src/__tests__/opsWatch.test.js`, `src/__tests__/opsWatchHandler.test.js`, `src/__tests__/dailyCheck.test.js`

---

## How to Add a New Requirement

1. Add entry to this document with next available ID in the appropriate section
2. Write acceptance criteria (specific, testable conditions)
3. Write tests that verify the criteria
4. Add test file reference to requirement
5. Implement feature
6. Verify tests pass
7. Run `npm run check:requirements` to confirm coverage

## Requirement ID Ranges

- **REQ-001 to REQ-009**: Authentication & Access Control
- **REQ-010 to REQ-019**: Dogs
- **REQ-020 to REQ-029**: Boardings
- **REQ-030 to REQ-039**: Boarding Matrix
- **REQ-040 to REQ-049**: Payroll
- **REQ-050 to REQ-059**: Settings
- **REQ-060 to REQ-069**: Utility Functions
- **REQ-070 to REQ-079**: PWA & Mobile (future)
- **REQ-080 to REQ-089**: Calendar (future)
- **REQ-200 to REQ-209**: Revenue Intelligence (v2.2)
- **REQ-300 to REQ-309**: Data Quality & UX Polish (v2.3)
- **REQ-400 to REQ-409**: Reporting & Observability (v2.4)
- **REQ-500 to REQ-509**: Boarding Form Scraping & Modal (v3.0)
- **REQ-600 to REQ-609**: Daytime Activity Intelligence (v4.0)
- **REQ-610 to REQ-619**: WhatsApp Roster Notifications (v4.1)
- **REQ-620 to REQ-629**: Integration Check (v4.3)
- **REQ-630 to REQ-639**: Friday PM Weekend Notify (v4.4)
- **REQ-640 to REQ-649**: Session Self-Healing & Observability (v4.4.1)
- **REQ-650 to REQ-659**: Ops — keep-alive & stale-data alerts (v6.3)
