# Notify Jobs (Roster)

**Status:** Live (weekdays + Friday PM + hourly intraday). The 4am, 7am, 8:30am and Friday pm rosters need no DST edits (REQ-658, REQ-659); only intraday (off on Telegram) still does
**Last reviewed:** October 22, 2026 (all rosters on time from Vercel, REQ-658, REQ-659)

---

## Where the roster goes (REQ-655, since 2026-10-20)

Meta locked the WhatsApp account on 2026-10-17, so nothing below goes to WhatsApp any more. The Vercel env var **`ROSTER_CHANNEL`** picks the channel, and it is required: unset or a typo makes every notify run return 500 and go red.

- **`telegram` (now):** every roster goes to **Kate only** (`TELEGRAM_ALERT_CHAT_ID`, the alert bot), as a photo captioned `Roster 4am`, `Roster 7am`, `Roster 8:30am` or `Weekend roster`. `NOTIFY_RECIPIENTS` (staff) is not used. **Hourly intraday is off** (it skips with `channel_telegram`).
- **`twilio` (after #260 ships and A2P is approved):** staff by SMS/MMS, and intraday back on. Setting the value is the cutover, and setting it back to `telegram` is the fallback, but `twilio` only works once #260's code is deployed.
- The image is rendered once by `/api/roster-image` (or `/api/intraday-image`), stored in `roster-images`, and those bytes are sent. A render failure fails the run.
- The refresh alert goes to Kate through `alertAndLog` (job `notify-refresh-alert`), whatever the channel.

Below, "WhatsApp" describes the pre-2026-10-17 behaviour; the windows, hashes and gates are unchanged.

## What They Do

Vercel crons send the weekday rosters (4am, 7am, 8:30am) and the Friday weekend preview on time; `/api/notify` picks the window from the Pacific hour (REQ-658, REQ-659). GitHub keeps the 4am late fallback, manual runs for the other windows, and the hourly intraday check.

| Workflow         | File                   | Time (PDT)     | UTC             | Days     | Behavior                                                    |
| ---------------- | ---------------------- | -------------- | --------------- | -------- | ----------------------------------------------------------- |
| Notify 4am (on time) | Vercel crons → `/api/notify` | 4:00–5:59 AM | 11:00 and 12:00 | Mon–Fri | The one in the 4am Pacific hour sends; once a day (REQ-658) |
| Notify 4am (fallback) | `notify-4am.yml`     | 7:00 AM PDT / 6:00 AM PST | 14:00 | Mon–Fri  | Sends only if the on-time send didn't, and alerts Kate why    |
| Notify 7am       | Vercel crons → `/api/notify` | 7:00–7:59 AM | 14:00 (PDT) / 15:00 (PST) | Mon–Fri | Sends only if roster changed; claim `notify-7am-claim` (REQ-659) |
| Notify 8:30am    | Vercel crons → `/api/notify` | 8:00–8:59 AM | 15:00 (PDT) / 16:00 (PST) | Mon–Fri | Sends only if roster changed; also stores boarders snapshot; claim `notify-830am-claim` |
| Notify Friday PM | Vercel crons → `/api/notify` | 3:00–3:59 PM, 4pm retry | 22:00 + 23:00 (PDT) / 23:00 + 00:00 Sat (PST) | Fri only | Always sends — weekend boarding preview image; claim `notify-friday-pm-claim` |
| Manual re-sends  | `notify-7am.yml`, `notify-830am.yml`, `notify-friday-pm.yml` | — | — | — | `workflow_dispatch` only (token path, no claim) |
| Notify Intraday  | `notify-intraday.yml`  | 9am–8pm hourly | 16–23 + 0–3 UTC | Mon–Fri  | Sends delta image only when boarders changed since 8:30am   |

Every GitHub workflow here supports a manual run (`workflow_dispatch`). A failed on-time 7am, 8:30am or Friday pm call alerts Kate at once (`notify-alert`); ops-watch (17:00 UTC) and cron-health-check (GitHub, 00:30 UTC) report a window that didn't run.

---

## Why They Exist

Staff start arriving at different times. The 4am message guarantees everyone has a roster before their shift starts — even if the team reviews it at different hours. The 7am and 8:30am checks catch last-minute changes (a new booking overnight, a cancellation) without spamming if nothing changed.

Using GitHub Actions (not Vercel crons) because:
- Vercel Hobby crons are limited to one trigger per path per day, and these run 3× daily
- GH Actions has no timeout constraint — the notify endpoint itself runs in Vercel, so the workflow just fires a curl and checks the HTTP status

---

## How It Works

### The four workflows
Each workflow is a single step: a `curl` to `/api/notify?window={window}&token={INTERNAL_API_TOKEN}`. The token gates the endpoint against unauthorized calls. If the HTTP status isn't `200`, the step fails (shows red in GH Actions UI), which surfaces notify failures visibly.

### The `/api/notify` endpoint (`api/notify.js`)

The endpoint orchestrates the full notify flow:

1. **Refresh live schedule** — calls `refreshDaytimeSchedule()` to fetch the current week's page from AGYD and save it into `daytime_appointments` the same way the nightly scan does (marking the judged days' visits it no longer shows, #387). This ensures the image reflects live data, not just what was ingested at midnight. Uses `getSiteSession()`: the stored session, never a login (#324). While the booking-site breaker is tripped it skips the refresh with no warning (the breaker already alerted). If the refresh fails, or its save fails, holds a day or judges no day (#387), `sendRefreshAlert()` sends Kate a Telegram warning — but only once per day (deduplicates via `cron_health.result.alertDate`). A 429/403 or a tripped breaker sends no warning: the breaker already alerted.

2. **Get picture of day** — calls `getPictureOfDay()` from `pictureOfDay.js`. This selects one dog per active worker for the day, building a roster of {worker → boarding dog}.

3. **Compute worker diff** — calls `computeWorkerDiff()` to compare today's roster against yesterday's (stored in `cron_health`). Returns which workers have new dogs and which lost dogs since the previous send.

4. **Window gate:**
   - `window=4am` → no hash gate. The automatic calls (the Vercel trigger and the GitHub fallback) first check the Pacific hour (trigger 04:00–05:59, fallback from 06:00, both Mon–Fri), skip if a roster already went out today, and claim the day on `cron_health` `notify-4am-claim` so it goes out once. `force=1` or `date=` (token) skip all that. See REQ-658 and `src/lib/rosterTrigger.js`
   - `window=7am` or `window=8:30am` → hashes the current roster; if hash matches stored hash in `cron_health`, skips sending
   - `window=friday-pm` → always sends; generates a weekend-themed image (arrivals + departures from the run's hour on Friday to Monday noon, times as the booking site shows them, REQ-065) instead of the daily roster. Writes health record to `cron_health WHERE cron_name = 'notify-friday-pm'`

5. **Generate roster image** — constructs a URL to `/api/roster-image` (same Vercel deployment). Params:
   - `&ts=<jobRunAt ISO>` — job run time for the "as of [time], [day]" header line
   - `&sendWindow=<window>` — `4am`, `7am`, or `8:30am`. Drives badge display: `4am` suppresses the UPDATED! badge (no prior send exists to compare against)
   - `&lastSnapshot=<base64>` — (7am/8:30am only) the previous send's workers array, base64-encoded JSON. `roster-image.js` uses this to overlay dogs that changed since the last send in blue, so the recipient can see "what's new since the image you received 3 hours ago"

   Uses AGYD brand colors (Forest Green `#4A773C`, Sage Green `#78A354`). Blue `#2563eb` for intra-day changes.

6. **Upload + send via Meta Cloud API (WhatsApp)** — calls `sendRosterImage()` from `notifyWhatsApp.js`, which executes a two-step flow:
   1. **Upload (K-1b):** fetches the PNG buffer from the image URL, then POSTs it to Meta's media API (`POST /v18.0/{PHONE_NUMBER_ID}/media`, `multipart/form-data`). Returns a stable `media_id` from Meta's CDN. Upload happens once regardless of recipient count.
   2. **Send:** delivers the `dog_boarding_roster_3` template to each number in `NOTIFY_RECIPIENTS` with `{ image: { id: media_id } }` (not a URL). Returns a `wamid` per recipient on success.

   **Why upload-first:** Meta silently drops template sends when it cannot fetch image URLs from Vercel endpoints — the API accepts the call and returns a wamid, but the message never reaches the phone. Uploading to Meta's CDN first (K-1b, April 2) eliminates this dependency entirely.

7. **No recipient reached → failure (#255).** If every send came back `failed`, the endpoint records `cron_health` `notify` = `failure` (`No recipient received the roster (N of N sends failed)`), stores **no** hash and returns 500 (the workflow goes red). A failure row keeps the stored `lastHash` (REQ-658); the next window still sends, because no hash of the failed send was stored. friday-pm does the same with its `notify-friday-pm` row.
8. **Store hash + snapshot** (at least one recipient reached) — writes to `cron_health` (`notify` row): the roster hash (for the no-change gate), plus `snapshot: workers` (the full workers array from `getPictureOfDay`). The next window reads `snapshot` to build the intra-day blue overlay.

---

## Change Detection

### Morning roster hash (4am / 7am / 8:30am)

The roster hash is computed from the current set of {worker → dog name} pairs **plus the list of overnight boarders** (sorted by name). If any worker's dog changes, or if a new boarder is added/cancelled, the hash changes and the 7am/8:30am sends fire.

### Intra-day blue overlay (7am / 8:30am images)

When 7am or 8:30am generates an image, `notify.js` reads the `snapshot` from the previous send's `cron_health.result`. It base64-encodes this as `lastSnapshot` and passes it to `roster-image.js`. The image renderer compares each dog's `isAdded`/`isRemoved` state against the snapshot: dogs that appeared, disappeared, or flipped state are shown in blue (`#2563eb`) instead of green/red.

This answers "what changed since the last image you received?" rather than "what changed vs yesterday?". Blue takes priority over green/red.

- **4am**: no prior send → no snapshot → no blue. Falls back to green/red only.
- **4am**: UPDATED! badge suppressed (no prior send to compare against — badge would be misleading).
- **7am / 8:30am**: UPDATED! badge shown when `hasUpdates` is true (today vs yesterday diff exists).

This is a change from v4.1.1 where boarders were intentionally excluded from the hash. As of J-1 (v6.0.0), boarders are rendered in the Q Boarding box (R-1/PR #187) and included in the hash so boarder additions/removals trigger a resend.

Hash is stored in `cron_health WHERE cron_name = 'notify'`. Check it with:

```sql
SELECT result FROM cron_health WHERE cron_name = 'notify';
```

### Intraday delta (hourly job)

The 8:30am notify run stores a snapshot of tonight's boarders in `cron_health`:
```sql
SELECT result FROM cron_health WHERE cron_name = 'boarders-snapshot';
-- result: { snapshotDate, boarders: [{name, arrival_datetime, departure_datetime}], capturedAt }
```

Each hourly run:
1. Loads the snapshot (rejects if `snapshotDate` ≠ today — stale row from a prior day)
2. Queries current boarders from the `boardings` table
3. Computes delta: `added` = in current but not in snapshot; `cancelled` = in snapshot but not in current
4. Hashes the delta (djb2 over sorted names). If hash matches the last intraday send, skips — nothing new since the last hourly image
5. If delta is empty, skips
6. If delta is non-empty and new, sends the intraday delta image

Last intraday state stored in `cron_health WHERE cron_name = 'notify-intraday'`:
```sql
SELECT result FROM cron_health WHERE cron_name = 'notify-intraday';
-- result: { lastDeltaHash, lastDate, sentAt, addedCount, cancelledCount }
```

---

## DST Note

**The 4am, 7am, 8:30am and Friday pm rosters need no edits (REQ-658, REQ-659).** Each window has a Vercel cron in both seasons' UTC hour, and `/api/notify` sends only from the one in the right Pacific hour. The 4am roster's two Vercel crons (11:00 and 12:00 UTC) cover both seasons, and `/api/notify` sends from the one in the 4am Pacific hour. **Never move `notify-4am.yml` off `0 14 * * 1-5`:** it's the fallback, and before 06:00 Pacific it skips (`before_fallback_hour`), so a 4am-PST cron would leave it skipping every day while staying green.

**Only `notify-intraday.yml` still has PDT-only hours.** It sends nothing while `ROSTER_CHANNEL` is `telegram`; fix its hours with #260. Transition dates: second Sunday in March and first Sunday in November.

---

## Required Secrets

These are **GitHub Repository secrets** (Settings → Secrets → Actions → Repository secrets). They are separate from Vercel env vars — the two systems do not share secrets.

| Secret | Description |
|---|---|
| `APP_URL` | Vercel production URL (e.g. `https://qboarding.vercel.app`) |
| `INTERNAL_API_TOKEN` | Server-only token gating `/api/notify` and `/api/roster-image` (REQ-656) |

The notify endpoint itself (running in Vercel) also needs these env vars set in Vercel:

| Vercel Env Var | Description |
|---|---|
| `META_PHONE_NUMBER_ID` | Sender number ID from the Meta app dashboard |
| `META_WHATSAPP_TOKEN` | Permanent system user access token — must be assigned to both the QApp and the WhatsApp Business Account in Meta Business Suite |
| `META_ROSTER_TEMPLATE` | Approved template name for roster sends. Currently `dog_boarding_roster_3` (Utility category, IMAGE header, confirmed delivered April 2). Code default is `dog_boarding_roster` if unset. |
| `NOTIFY_RECIPIENTS` | Comma-separated E.164 numbers (Kate + second recipient TBD) |
| `VITE_SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role key — bypasses RLS |

---

## Files

| File | Purpose |
|---|---|
| `vercel.json` (`crons`) | The on-time 4am trigger: `/api/notify` at 11:00 and 12:00 UTC (REQ-658) |
| `.github/workflows/notify-4am.yml` | The 4am fallback at 14:00 UTC; manual run with a `force` checkbox |
| `src/lib/rosterTrigger.js` | The 4am Pacific-hour gates, the once-a-day claim, and the late/missed/no-data alert text |
| `.github/workflows/notify-7am.yml` | Manual 7am re-check (no schedule; Vercel sends it on time) |
| `.github/workflows/notify-830am.yml` | Manual 8:30am re-check (no schedule); stores the boarders snapshot |
| `.github/workflows/notify-friday-pm.yml` | Manual weekend preview re-send (no schedule) |
| `src/lib/rosterTrigger.js` | The Pacific-hour window map, the claim rows, the alert text and the window watchers (REQ-658, REQ-659) |
| `.github/workflows/notify-intraday.yml` | Hourly 9am–8pm PDT Mon–Fri — sends delta image when boarders changed since 8:30am |
| `api/notify.js` | Notify orchestrator endpoint (handles all windows incl. friday-pm); stores boarders snapshot at 8:30am |
| `api/notify-intraday.js` | Intraday delta handler — snapshot read, delta compute, hash gate, send |
| `api/roster-image.js` | PNG image generation endpoint (satori + resvg, token-gated; supports `type=weekend`); Q Boarding card shows compact date ranges |
| `api/intraday-image.js` | Intraday delta PNG endpoint (satori + resvg, token-gated); shows added/cancelled boarders |
| `src/lib/pictureOfDay.js` | `getPictureOfDay()`, `computeWorkerDiff()`, `hashPicture()`, `queryBoarders()` |
| `src/lib/notifyHelpers.js` | `refreshDaytimeSchedule()` — live schedule refresh before each send |
| `src/lib/notifyWhatsApp.js` | Meta Cloud API wrapper — `metaMediaUpload()` (K-1b upload-first), `sendRosterImage()`, `sendTextMessage()`, `getRecipients()` |

---

## Known Issues / Backlog

- **WhatsApp is locked (since 2026-10-17); the roster goes to Kate on Telegram (`ROSTER_CHANNEL`).** The WhatsApp delivery-receipt alert (G-1) was dropped in the 2026-10-22 triage; a real channel for Charlie and staff is #260. Until then Kate forwards the roster image by hand.
- **DST manual update:** only the intraday `.yml` (off on Telegram). The rosters need none (REQ-658, REQ-659).
- **The Vercel 7am call and the 4am fallback can land together at 14:00 UTC (PDT).** On a day the on-time 4am send failed, both may send (two rosters plus the late alert). A duplicate on a failure day is the accepted direction.
- **A watcher can race a retry call:** cron-health-check at 00:30 UTC can report a Friday pm (PST) that the 00:xx retry fixes minutes later, and ops-watch at 17:00 can race an 8:30am PST call at 16:59. Rare; read the claim row before acting.
- **7am and 8:30am can land seconds apart in PDT** (14:59 and 15:00 UTC). Both read the baseline before either writes it, so a changed roster could go out twice. Accepted.
