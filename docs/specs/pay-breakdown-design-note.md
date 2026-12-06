# Design note: pay breakdown image per employee (#314)

**Status:** draft for the architect, 2026-12-06. Due Fri 12-18 (high).

## Problem
After a pay period the owner tells each overnight employee what they're being paid and how. Nothing in the app shows it today: the Payroll page has a total per employee and a date list. Acceptance criterion 2 (UAT plan) asks for one page per employee that shows which nights, which dogs, the rates and the percentage, and the total. It must print cleanly, and the owner must be able to send **the same picture** to the employee's phone **from her own phone**. The app never sends it, since a message from the app would be tied to the owner's business. The employee should understand it without anyone explaining.

Constraints:
- **One calculation** (#342, #432): the breakdown adds no money rule. Nights and rates come from `nightStays()` / `nightRate()`. The percentage comes from the same by-date rule the Payroll page uses. Cents come from `toCents()`.
- **The booking site is the source of truth**: nothing on the breakdown can be edited by hand.
- **The repo is public**: no client data in code, tests or fixtures.

## Options
1. **A printable page in the app, with no image.** A breakdown view per employee in HTML with print CSS. On a phone, the owner sends a screenshot. *For:* no endpoint, no dependency. *Against:* the picture isn't one picture. A screenshot depends on her phone's screen and cuts off a long period, and paper and phone show different layouts.
2. **A PNG rendered on the server, the roster image's pipeline** (satori 0.33.5 → resvg, Inter fonts, `hb.wasm`, all already in production). A signed-in user's request makes `GET /api/pay-breakdown-image?payment=<id>`. The app fetches it as a blob and shows it with **Print**, **Share** (Web Share API with a file, which iOS Safari and Android Chrome support) and **Download** as the fallback. *For:* one picture for paper and phone, made the way the roster is made. The server reads the numbers from the database, not from the browser. *Against:* a new endpoint, and the calculation's import chain has to load in Node (below).
3. **A PNG rendered in the browser** (satori and resvg-wasm loaded on demand). *For:* the same picture with no endpoint. *Against:* about 2–3 MB of wasm and fonts in the client, and a second render setup to keep in step with the roster's (satori's pin, #416).

## Choice: 2
It gives one picture and reuses the pipeline we already run and watch. It adds no new secret and no new table. **The architect review below changes the details (no new function file; Q5 may store the lines at payment time).**

### Where the numbers come from: a recorded payment
The image is made from a **payment row**: its `dates`, `night_amounts`, `following_day_nights`, employee, `paid_date`. Paid nights are locked: their employee, their "worked following day" tick and their clear are refused (#389). So the total printed is the amount paid, to the cent, from the row that recorded it.

For each night the server rebuilds the lines from today's data, through the same functions the Payroll page uses:
- the dogs that stayed that night, with each dog's night rate: `nightStays(dogs, boardings, night)`;
- the night's gross, the percentage for that date (by-date rule) and the night's share: `calculateNet` → `toCents`;
- the daytime follow-on credit, if that night is in the payment's `following_day_nights` (stored and checked by migration 032), from `calculateDaytimeGross`;
- the night amount = night share + daytime credit, each rounded first (Q2, #370).

**Check before drawing:** each night's rebuilt amount must equal `night_amounts[night]`. If any night differs, there is **no image**. The endpoint returns 409 with the nights that differ ("Dec 3: paid $41.60, today $48.10"), and the app shows them. A difference means a booking changed on the site after the night was paid, and that is a pay question for the owner, not something a picture can hide. (Surfacing it elsewhere, such as in `check:daily`, is a separate item for the Inbox.)

A **soft-deleted** payment gets no image (404).

### What the image shows (synthetic example)
```
Pay breakdown: Alex                      Nov 16 – Nov 29, 2026
──────────────────────────────────────────────────────────────
Sun Nov 16   Biscuit $55 · Pepper $60            $115 × 65% = $74.75
Mon Nov 17   Biscuit $55                          $55 × 65% = $35.75
             + worked the next day: Biscuit day $35 × 65% = $22.75
…
──────────────────────────────────────────────────────────────
9 nights                                         Total $512.40
Paid Nov 30, 2026
```
- Dog names only. No client names, addresses or booking IDs.
- A dog's rate is the booking's price when it has one. That is the rate pay used.
- 800 px wide, like the roster. The height grows with the nights (about 30 px a night, about 1,000 px for 30 nights). That's legible on a phone and fits one printed page up to about 30 nights. Printing scales it to the page width.

### Code changes
- **Node-loadable calculation:** `calculations.js` imports `./dateUtils` and `./bookingStatus` without `.js`, so plain Node and the Vercel function can't load it. Add the extensions (Vite doesn't care). The by-date percentage rule moves out of `useSettings.js` into an import-free `netPercentage.js` used by both (#432's direction, no new math).
- `src/lib/payBreakdown.js`: pure. It takes payment + dogs + boardings + settings + day stays and returns the lines, or the nights that differ. Its tests use hand-worked expected values.
- `api/pay-breakdown-image.js`: `verifyUser` (REQ-656), a service-role read of named columns only (never `select('*')`), `payBreakdown`, satori → PNG. `vercel.json`: `includeFiles` `hb.wasm`, as roster-image has. The layout helpers are shared with `roster-image.js` only where that's trivial; the roster's file isn't refactored.
- Payroll page: a **Breakdown** button on each payment in the history. It opens the image with Print / Share / Download.
- Functions: 13 deploy today on Hobby. This adds one; the architect should confirm the current Hobby limit.

## What breaks
- **A booking changes after its night was paid:** the night differs, so there's no image and the app shows which night and by how much (above).
- **Percentage history edited for a paid date:** the same thing (it differs).
- **A dog renamed on the site:** the image shows today's name. The amount still checks.
- **The image function crashes** (satori/wasm, #416's class): the app shows "couldn't make the image" with the status. Nothing is sent and nothing else depends on it. `check:deploy` could also fetch one image of a synthetic payment, but there is no synthetic payment in production, so no.
- **A very long period** (more than 40 nights): a tall image, and print may run to two pages. Acceptable; the pay period is about two weeks.
- **Share not supported** (desktop Firefox): Download instead.

## Threat
- No new secret. A signed-in user's Supabase token is checked by `verifyUser`. Without one it returns 401, and it never takes `INTERNAL_API_TOKEN` (the browser must never hold it).
- What a signed-in user can see: the same data the Payroll page already shows them. No widening.
- The image holds an employee's name, dog names and pay. It leaves the app only when the owner shares it.
- The payment ID comes from the query string; the response never echoes it back into an error.

## How we'll know it's working
- The owner prints one and sends one (acceptance criterion 2); the employee's questions are noted (UAT feedback).
- Tests: `payBreakdown` against hand-worked periods (one night, following-day credit, a booking price that differs from the dog's rate, a percentage change mid-period, a night that differs, a deleted payment); the handler's 401 / 404 / 409 / 200.

## How we'll know when it isn't
- It's on-demand, with no schedule, so no ops-watch rule: a failure is in front of the person who pressed the button, with the reason.
- A 409 is the signal it was built to give: a paid night no longer matches the booking site.

## Decisions for Kate
- **Q1 When:** from a recorded payment only (recommended: the printed total is what was paid, and paid nights are locked). Or also a preview from Outstanding before Mark as Paid.
- **Q2 Branding:** a plain image with no business name (recommended, since it's the owner's to send). Or the business's name and colours, as the roster has.
- **Q3 Detail per night:** each dog with its rate, then the night's gross × % (recommended, as above). Or a dog count and the night's gross only.
- **Q4 Night that differs:** no image, and show which nights (recommended). Or draw it with the paid amount and mark the night.

## Architect review (2026-12-06): proceed with changes
Must 2, should 4, nit 1. What changes:
1. **No new function (must).** Vercel's Hobby limit is 12 functions per deployment, and 13 deploy today. Whatever lets the 13th through isn't verified, and a 14th could block every deploy, roster fixes included. The image is served by `api/roster-image.js` as its own branch (`?kind=pay&payment=<id>`), which already has `hb.wasm`. That branch checks the user's sign-in before the token. Tests cover both ways in, and it's tried on a `preview/**` branch first.
2. **The same data the page saw (must).** The hooks convert rows in their own ways: `useDogs` reads a missing day rate as NaN; `useBoardings` defaults the status to confirmed and maps `cancelled_at`. A server that reads rows any other way would show a correct night as different. The conversions move into one pure module that the hooks and the server both use. (`useBoardings` reads every boarding with no range, which Supabase caps at 1,000 rows: there were 409 on 12-06. That's a separate Inbox item, since the cap applies to the Payroll page too.)
3. **A percentage change "for all dates" wipes the history (should).** Every earlier night would then rebuild to a different amount and never get an image again. See Q5 and Q6.
4. **A difference can't be cleared (should).** Most likely cause: the nightly sync cancels a booking or changes its price after the night was paid. The option the note missed: **store each night's lines at Mark as Paid** (see Q5).
5. **Private image (should):** `Cache-Control: private, no-store`, not the roster's `public, max-age=300`. Read the rows with the caller's token, not the service role: RLS already lets any signed-in user read these tables, so there's no new access.
6. **iOS Share (should):** fetch the image when the viewer opens; call `navigator.share({ files })` directly in the tap handler, after `canShare`. A slow fetch after the tap uses up Safari's "recent tap" allowance.
7. **Nits:** compare in cents (`night_amounts` is stored in dollars). Check that the payment ID is a UUID. No daytime appointments are needed: the credit is the day rates of that night's dogs. A dog swapped for another at the same rate passes the check, and the image names today's dog (accepted).

### New decisions for Kate
- **Q5: rebuild from today's data, or store the lines at payment time?** Storing means a `night_lines` jsonb on each payment (the dogs, rates, percentage and credit per night). A database check makes its sums equal `night_amounts`. The image is drawn only from what was stored. **Recommended:** no drift and no 409s, and the endpoint needs no pricing rule and nothing loaded in Node. Payments that already exist have none: on 12-06 there were 2 payment rows and 0 live. Its cost: a migration (Kate runs it, with a check script) and a change to the guarded payment insert (#370/#389), so it goes through the pay-rule process (design note, DB guard, check).
- **Q6: a "for all dates" percentage change after payments exist.** With Q5's stored lines it no longer affects breakdowns. Should it still be blocked once a payment exists? Recommended: leave it (no breakdown depends on it).


## Kate's decisions (2026-12-06): all recommended
Q1 from a recorded payment only · Q2 plain, no business name · Q3 each dog with its rate, then gross × % · Q4 superseded by Q5 · **Q5 store the lines at Mark as Paid** · Q6 leave the "for all dates" percentage change as it is · the boarding row cap (Inbox) is fixed inside #314, with a `check:daily` warn at 800.

Kate also asked (12-06) whether "private" stops her looking at a breakdown later. It doesn't. "Private" means no public URL and no cached copy. The Breakdown button on a payment redraws it any time, identical, from the stored lines.

## Build, as decided (this replaces "Where the numbers come from" and "Code changes" above)
**Stored lines.** `payments.night_lines jsonb`, one entry per paid night, written by the Payroll page in the same insert as `night_amounts`:
```
"2099-06-15": { "percentage": 65, "dogs": [{ "name": "…", "rate": 55 }], "gross": 55, "share": 35.75,
                "dayDogs": [{ "name": "…", "rate": 35 }], "dayGross": 35, "credit": 22.75 }
```
- The page builds each night once, in `nightBreakdown()` (`calculations.js`, from `nightStays`). The amount it pays (`night_amounts`) and the lines it stores come from that one object, so they can't disagree.
- **Database guard (migration 034, its own trigger; 031/032's functions are untouched):** a new payment must carry `night_lines` with exactly its nights. Per night:
  - the percentage is 0–100;
  - each dog has a name and a rate ≥ 0, and `gross` is the sum of the rates (the same for `dayDogs` and `dayGross`);
  - `share` and `credit` are whole cents within half a cent of gross × % and dayGross × % (JS and SQL may round an exact half differently);
  - `credit` is 0 with no day dogs unless the night is in `following_day_nights`;
  - **share + credit = that night's `night_amounts`**.
  Payments from before 034 keep `night_lines` NULL and get no image ("made before breakdowns were saved"). On 12-06 the only 2 payment rows were both deleted. 032's update rule already compares the whole row, so stored lines can never change.
- **Image:** `api/roster-image.js?kind=pay&payment=<uuid>` (no new function). It checks the user's sign-in, reads the payment and the employee's name with the caller's token, and draws only from `night_lines`: no pricing on the server and nothing extra loaded in Node. It sends `Cache-Control: private, no-store`, returns 404 for a deleted payment or one with no lines, and 400 for an ID that isn't a UUID.
- **Payroll page:** a Breakdown button on each payment opens a viewer that fetches the PNG and offers Print, Share (`canShare`, then `share` in the tap) and Download.
- **Order:** PR 1 = migration 034 + check script + the page writing `night_lines`. Kate runs 034 and its check, then merges; an old tab's insert without lines is refused, so reload Payroll. PR 2 = the image and the viewer, tried on a `preview/**` branch first. PR 3 = the boarding row cap (all rows loaded in pages, plus the `check:daily` warn at 800).
