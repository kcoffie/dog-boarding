# Qboard Operator Runbook

**Who this is for:** the person responsible for keeping Qboard running. Currently: Kate.

**Philosophy:** the system is designed to alert you before you notice something is wrong. If you're reading this because you noticed a problem yourself, check the monitoring first — there should already be a WhatsApp alert with context.

---

## Quick health check

**One command (#403, REQ-662):** `npm run check:daily` (add `--all` to list info and pass lines). It reads production read-only and prints a `fail` / `warn` / `info` / `pass` line per check: rosters due so far today, nightly jobs, the schedule run's guards, the booking-site session, the queue, the latest Integration Check, sync-reconcile reports, alerts in the last 26 h, same-dog overlaps, missing rates, requests, status changes and live payments. A warning still open after 48 h becomes a `fail`. It exits 1 on any `fail` (2 if it crashed), and appends each run to `notes/checks/history.jsonl` (private notes) or `out/check-daily-history.jsonl`. **Scheduled (#413):** a workflow in the private notes repo runs `check:daily --scheduled` daily at 17:37 UTC (logs private). It skips the mutation check, alerts Kate on Telegram only when a new fail appears, writes the `cron_health` row `check-daily`, and commits the history to the notes. `history.jsonl` is union-merged there, so `session:start` pulls the notes with rebase. ops-watch (Vercel, 17:00 UTC) reports a stopped schedule: a finding when the newest scheduled `check-daily` run is missing, older than 30 h, or `failure` (a manual "Run workflow" doesn't count, so it can't hide a stopped schedule); a crash also shows as a red run. An alert that wasn't delivered is retried by the next run. To re-run, use the workflow's "Run workflow" button in the notes repo. Production deploy: `npm run check:deploy`.

**Mutation score (#407, REQ-663):** `check:daily` also reads the newest 10 finished `Mutation` runs on main through the GitHub CLI (`gh` must be signed in: job logs need auth even on a public repo). Each run's score is read from its log once and cached in `mutation-runs.json` next to the history (that file is the score over time). A drop of 1 point or more, no run in 8 days, or a newest run that didn't succeed = `warn`. If `gh` isn't available the line is a `warn` and every other check still runs.

**Plan check (#430, REQ-662):** `check:daily` also reads the private sprint plan (`notes/SPRINT_PLAN.md`) and the open issues (`gh issue list`, so `gh` must be signed in). It warns about an open issue no plan line names (put it in the plan's Inbox for Kate to place), an issue past its `by <weekday> M-DD` date or due within 2 days (raise it with Kate; re-date it in the plan if it moved), and a "Last re-plan" more than 3 days old (re-plan with Kate). Like every warning they become fails after 48 h. The scheduled run checks the plan too: its checkout includes `SPRINT_PLAN.md`, and a separate workflow step (the only one holding the token) writes the open issues to a file the check reads (`OPEN_ISSUES_FILE`). An "Open issues not read" warn from it means that step's `gh` failed: the warn carries gh's first error line; the full log is in the notes repo's Actions run. Re-run `check:daily` at session end after the plan is updated, before committing the notes, so the history the scheduled run ages from has the current plan lines.

**Handoff archive (#429, REQ-664):** at session end, after writing the handoff, run `npm run handoff:archive`. It keeps the current plan, the reference sections and the last 3 session records, and moves superseded plans and older records to `notes/archive/handoff-YYYY-QN.md` (newest first). `session:end` lists a handoff that still needs it. Commit the notes afterwards.

**Process ledger (#407, REQ-663):** the reviewer agent ends each review with a `REVIEW-SUMMARY` block (`.claude/agents/reviewer.md`). Save the review to a file and run `npm run ledger:review -- <file>` to add it to the ledger's Reviews table. `npm run ledger:data` checks every ledger table (a malformed row stops it, naming the line) and writes `ledger.json` with the totals. Both use `notes/LEDGER.md` (private notes) or `out/LEDGER.md`.

**Session start and end (#409, REQ-664):** `npm run session:start` pulls the private notes (and `main` when it's checked out), runs the suite against the baseline in the handoff's current "▶ Next session" section, then `check:daily`, `check:deploy` and `ledger:data`, prints that section, and ends with one line per step (exit 1 on any fail). `npm run session:end` (the last step, after the notes are pushed; writes nothing) lists uncommitted or unpushed work in the repo and the notes and a ledger that doesn't parse (exit 1 when any), open PRs (listed only), and how long ago `check:daily` last ran. It also (#414) lists as open a missing handoff or one whose "▶ Next session" isn't dated the session's start day or today (SF) or is unchanged since `session:start` (which records the heading and start time in `out/session-start.json`), and any PR merged on those days (SF, Dependabot skipped) with no row in the ledger's Reviews table. A suite with a failed test file or an unhandled error fails `session:start` even when its Tests line shows no failures. The judgment steps are the project skills `.claude/skills/session-start` and `session-end`; private details live in `notes/SESSION_RITUAL.md`.

By hand, run these SQL queries in the Supabase dashboard to get a full system status in 30 seconds:

```sql
-- 1. Cron pipeline — did the overnight sync run?
SELECT cron_name, last_ran_at, status, result, error_msg
FROM cron_health
ORDER BY cron_name;

-- 2. Queue — is anything stuck?
SELECT status, type, COUNT(*)
FROM sync_queue
GROUP BY status, type
ORDER BY type, status;

-- 3. Recent boardings — is data flowing in?
SELECT b.external_id, d.name, b.arrival_datetime, b.updated_at
FROM boardings b JOIN dogs d ON b.dog_id = d.id
ORDER BY b.updated_at DESC
LIMIT 10;

-- 4. Notify state — when was the last roster image sent? (status 'failure' + error_msg = last run failed; result is then null)
SELECT status, error_msg, result FROM cron_health WHERE cron_name = 'notify';
```

---

## Failure playbook

### "I didn't get the roster this morning"

**Since 2026-10-20 the roster comes to Kate's Telegram** (`ROSTER_CHANNEL=telegram`, REQ-655). The WhatsApp steps further down are kept for reference only.

**How the 4am roster is sent (REQ-658, #321):** two Vercel crons call `/api/notify` at 11:00 and 12:00 UTC; the one that lands in 04:00–05:59 Pacific (Mon–Fri) sends. The GitHub `notify-4am` workflow at 14:00 UTC (7am PDT / 6am PST) is the fallback: it sends only if the on-time send didn't, and then Telegram says **"The 4am roster went out late … The on-time send <reason>."** Every 4am call first claims the day on the `cron_health` row `notify-4am-claim`, so the roster goes out once.
- **"went out late … never ran today":** Vercel didn't call (cron missing from the deploy, or a Vercel outage). Check Vercel → qboard → Settings → Cron Jobs lists two `/api/notify` entries, and the claim row (below).
- **"… found no roster data":** 0 workers at 4–6am. You also got a "No roster data for …" alert at 4am. Check the midnight crons (`cron_health` `schedule` / `detail`) and the daytime refresh.
- **"… failed: <error>":** the error is the on-time call's 500 (see the 500s below).
- **"… started but didn't finish":** the on-time call crashed or timed out mid-send (it may have sent; you may get two rosters).
- **"… couldn't be checked":** the claim row couldn't be read when the fallback ran (a Supabase blip); read it now (below).
- **Two rosters on a bad morning:** 7am and the fallback both run at 14:00 UTC; on a day the on-time send failed, both may send. Expected, and only on failure days.
- **"Roster image fetch failed: HTTP 401/403"** on the on-time call: the trigger renders from `https://qboarding.vercel.app`; check that domain is still the production domain and not behind Deployment Protection.
- **"didn't go out on time … A later roster already went out":** nothing was re-sent; read the reason the same way.
- **No roster and no alert:** Vercel didn't send and the GitHub fallback didn't run either. ops-watch reports "No morning roster sent today" at 17:00 UTC. Send it now with the forced run (Manual operations).
- **Claim row:** `SELECT status, result, error_msg, updated_at FROM cron_health WHERE cron_name = 'notify-4am-claim';` — `success` + today's `result.date` = sent (by `result.trigger`: `vercel` on time, `github` late); `failure` = the day is open and a later call retries; `started` = in progress (or crashed; taken over after 10 minutes).
- **Daylight time needs nothing:** after a change, the other UTC cron becomes the 4am one. To check, read the claim row's `result.at` the next weekday.
- **500 `ROSTER_CHANNEL is not set…` or `is "…"`:** set `ROSTER_CHANNEL` in Vercel (qboard → Production) to `telegram`, then redeploy (env changes apply only after a deploy).
- **500 `Roster image fetch failed: HTTP …`:** the image endpoint is broken. Check `/api/roster-image?type=weekend&token=…` (see "Roster image broken").
- **500 `No recipient received the roster (1 of 1 sends failed): Telegram sendPhoto …`:** Telegram refused it. `400 … chat not found` means `TELEGRAM_ALERT_CHAT_ID` is wrong; `401` means `TELEGRAM_BOT_TOKEN` is wrong. No hash was stored, so the next window sends again.
- **"The 7am / 8:30am / Friday pm roster failed at … : <error>"** (job `notify-alert`, REQ-659): the on-time call for that window failed; the error is its 500 (the cases above apply). Re-send by hand: Actions → `notify-7am` / `notify-830am` / `notify-friday-pm` → Run workflow. For 7am, the 8:30am check sends any change anyway.
- **"The 7am roster didn't run on <date>"** (ops-watch or cron-health-check): Vercel skipped that cron. Check Vercel → qboard → Settings → Cron Jobs lists **13** entries (8 for `/api/notify`), and the window's claim row: `SELECT status, result FROM cron_health WHERE cron_name IN ('notify-7am-claim','notify-830am-claim','notify-friday-pm-claim');`. One skip is a Vercel blip; two in a row needs investigating.
- **"… roster failed at … : no roster data":** no roster data at that window although the 4am call didn't report none (the day's data vanished after 4am, or the 4am call never ran) (a bad sync or refresh). Check the sync and the daytime refresh before the next window.
- **Switching channels:** change `ROSTER_CHANNEL` in the evening and redeploy. The 7am/8:30am hash gate compares against what was already sent that day, so a mid-morning switch sends nothing new until the roster changes.

**WhatsApp (before 2026-10-17, reference)**

**Step 1: Check GitHub Actions**

Go to the repo → Actions → `notify-4am` → latest run.

- **Run didn't trigger:** the scheduled workflow didn't fire (GitHub Actions outage or missed schedule). Trigger it manually via `workflow_dispatch`.
- **Run failed:** check the step logs. The curl response body will show the error.
  - `No recipient received the roster (N of N sends failed)`: Meta rejected every recipient (token expired, template rejected, number problem). See the Meta token and template steps. Nothing else to do for the roster itself: no hash was stored, so the next window sends again.
- **Run succeeded:** the endpoint returned 200. Check Vercel logs for `/api/notify`.

**Step 2: Check Vercel logs**

Vercel dashboard → Functions tab → filter for `/api/notify`. Look for:
- `[Notify] shouldSend: false` — the hash matched (nothing changed since last send). This is correct behavior for 7am/8:30am. The 4am window never hash-gates (since REQ-658 it skips only as `already_sent` / `already_claimed` / outside its hour).
- `[NotifyWA] Meta API credentials not configured` — `META_PHONE_NUMBER_ID` or `META_WHATSAPP_TOKEN` is missing from Vercel env vars.
- `[NotifyWA] Failed to send to ***-***-XXXX: Meta API error 401` — token is invalid or expired. Regenerate the system user token in Meta Business Settings.
- `[Notify/Refresh]` errors — the live schedule refresh failed. Non-fatal; notify should still proceed with DB data.

**Step 3: Verify the Meta token**

In Meta Business Settings → System Users → Admin → confirm the system user is assigned to both the App (QApp) and the WhatsApp Business Account with Full control. Re-generate the token if needed, update `META_WHATSAPP_TOKEN` in Vercel env and GitHub Secrets.

---

### "The cron health check sent an alert"

The alert message will say which cron missed a run or had consecutive failures (auth, schedule, or detail).

**If `cron-auth` is missing/failed:**
- The other crons don't log in themselves (#324): they use the stored session until its 30 h stamp passes, then record `session_failed`
- Check Vercel logs for `/api/cron-auth` — look for auth errors (`[Auth]` / `[SiteLogin]` log lines)
- Common causes: external site password changed (that trips the breaker: see "Booking site blocked"), site is down, Vercel function error, `CRON_SECRET` missing from Vercel's env (every cron returns 401 and writes no `cron_health` row; ops-watch is down too, so only cron-health-check alerts)
- Manual fix (a 5xx or a timeout, not a refused login): trigger `cron-auth` manually via `curl https://qboarding.vercel.app/api/cron-auth -H "Authorization: Bearer $CRON_SECRET"`, then trigger `cron-schedule`

---

### "Booking site blocked" (Telegram alert, or an ops-watch line)

The breaker (#324, REQ-657) tripped: the booking site refused the app's login, or answered 429 (too many requests) or 403 (refused). Until it's cleared, **nothing contacts the booking site**: the sync crons, Sync Now, the roster refresh and the Integration Check all stop (`action: 'site_blocked'`, recorded as success because the alert already went out). The roster keeps using the data already in the app. ops-watch repeats it daily.

1. Read the reason: Settings → "Booking site access", or `SELECT blocked_at, blocked_reason, cleared_at, cleared_by FROM site_access;` (service key; the table has no policies).
2. **"it refused the login":** the app's own booking-site password is wrong or was changed. Update `EXTERNAL_SITE_PASSWORD` in Vercel (qboard → Production) and redeploy **before** Clear, or Clear's login fails and trips it again.
3. **"it answered 429 / 403":** the site is throttling the account. Wait (a few hours at least), and don't press Clear repeatedly: each Clear is one login.
4. Press **Clear** in Settings. It records who cleared it, then logs in at once. "Cleared and signed in" means the next runs work; an error means it tripped again (new alert).

**If `cron-schedule` is missing/failed:**
- Boardings won't be queued for the next cycle
- The queue won't grow — existing queue items will still be processed by detail crons
- Check Vercel logs for `/api/cron-schedule`

**If `cron-detail` is missing/failed (but auth + schedule are OK):**
- Appointments are queued but not being fetched/saved
- The queue will process normally the next night
- No data loss — items stay in the queue with `status = 'pending'`

---

### "Q Boarding sync: N booking(s) to check" (Telegram, job `sync-detail`)

One message per run, one line per booking (its ID and title), each sent once until what it says changes. Two kinds of line (#344).

**Pages that weren't read (REQ-660).** The booking site didn't show the booking, so nothing was written for it: no dog, boarding or sync row changed. Once per URL.

- **"now redirects to the schedule (stay moved or cancelled?)":** the booking last held a stay. Open it on the booking site from the schedule (not the old link):
  - **Moved** (new start time or dates): nothing to do. Its URL changed, so the next scan (4 a day) re-queues it and reads it.
  - **Cancelled or gone:** its boarding is still in the app until reconciliation catches it (#316). Mark it archived (below) if it affects tonight's roster or pay.
- **"redirected to …" anywhere else:** the site sent the page somewhere unexpected. Check the booking on the site; if it keeps happening across bookings, the site changed and the sync needs a look.
- **"had no check-in/check-out dates":** a booking page came back without its dates, so the site's page layout may have changed. If several arrive, stop and check the HTML before trusting new syncs.
- Playgroup series that redirect but never held a stay are counted (`redirected_to_schedule` in the detail result) but not alerted. "Held a stay" means a boarding under the booking's ID, or dates on its sync row or that row's previous version.

**Pets the sync wouldn't decide (REQ-661).** The page was read and everything else was saved; the line says what wasn't. The booking site is the source of truth: fix the data at the source or by SQL Kate runs, never by hand in the app.
- **"pet N is "X" on the booking site but "Y" in the app (not renamed)":** the sync never renames a dog. Check pet N's page on the booking site. If the app's name is wrong, rename the row by SQL; if the app's dog is a different dog, its stored pet ID is wrong: stop and look before changing anything.
- **"linked pet N ("X") to the app's dog of that name (…): …":** information. A dog that had no pet ID was given one, with the evidence named. If the evidence looks wrong (e.g. a dog entered by hand for another client), check pet N's page and clear the ID by SQL.
- **"… the app has a dog with that name, but nothing shows it's this pet" / "… bookings from another client" / "N dogs in the app have that name and no pet ID":** nothing was saved for that pet; its boarding is missing from the app. Check pet N's page, then either set the right dog's `external_pet_id` to N by SQL (the next read links the boarding) or, if no app dog is that pet, leave it: the next read creates one only once no same-name dog without an ID is left, so merge or rename the duplicate first.
- **"pet N (…) is on 2 dogs in the app":** migration 030 isn't in place, or it failed. Run its pre-check and fix the duplicate.
- **"the page gave no usable pet ID" / "the page has a client but no pet the sync could read (layout change?)":** the booking site's page may have changed. If several arrive, stop and check the HTML before trusting new syncs.
- **"pet N (…): no price on the page carries its ID":** rates weren't read for that pet (its stored rates are kept). If every two-pet booking says this, the raw page doesn't carry `data-pet` on its prices: the sync needs a change.
- **"boarding … is on a dog that isn't on this booking's page now" / "one dog (…) has 2 boardings on this booking":** old data from before #344. Check the booking on the site and fix the boarding rows by SQL (archive or move); the sync never moves a boarding.
- **"its form job is for pet N, not its boarding's dog's pet ID":** a form job queued before #344 PR 2 named the wrong pet. Nothing was fetched; the next read of the booking queues the right one.

**After the #344 PR 2 deploy (once):**
1. Before the deploy, Kate runs migration 030 (`supabase/migrations/030_unique_dog_pet_id.sql`): the pre-check in its header (expect 0 rows), then the two statements, outside 23:30–01:30 UTC.
2. After the deploy, re-queue the current and upcoming bookings so PR 2 reads them (about 18 booking pages, once; second pets then get their IDs and form jobs):
   ```sql
   -- preview
   SELECT q.external_id, s.check_out_datetime FROM sync_queue q JOIN sync_appointments s ON s.external_id = q.external_id
   WHERE q.type = 'appointment' AND q.status = 'done' AND s.check_out_datetime >= now();
   -- re-queue
   UPDATE sync_queue q SET status = 'pending', retry_count = 0, last_error = NULL, next_retry_at = NULL, queued_at = now()
   FROM sync_appointments s
   WHERE s.external_id = q.external_id AND q.type = 'appointment' AND q.status = 'done' AND s.check_out_datetime >= now();
   ```

- **Known gap (accepted):** each item is marked as reported before the alert is sent. If a run is killed in the seconds between (a Vercel timeout), that one alert is lost; the item's `meta.detail_redirect` in `sync_queue` still records it.

### Deploying #387 (migration 035, once)
1. Before merging the #387 PR, Kate runs `supabase/migrations/035_daytime_gone.sql` in the Supabase SQL editor, then `supabase/checks/035_daytime_gone_check.sql` (must end in `check 035: ALL PASS (rolled back)`); then migration 036 (`036_daytime_stop_minimum.sql`) and `supabase/checks/036_daytime_stop_check.sql` (`check 036: ALL PASS`). On `SOME FAILED`, don't merge.
2. Order matters: the roster's read filters `gone_at`, so code deployed before the migration fails the roster.
3. After the first nightly scan, `SELECT status, error_msg, result->'daytimeGone', result->'daytimeHeld', result->'daytimeUnjudged' FROM cron_health WHERE cron_name = 'schedule';`

### Daytime visits held or not judged (#387)
- **"daytime visits not marked on <date>: 2 or more would go, more than half":** the page didn't show 2 or more of that day's current visits, and that was more than half of them (migration 036). Look at the schedule page for that day. If the site really dropped them, the next read marks nothing either, so mark them by SQL after checking each ID on the site; if the page was wrong, nothing to do.
- **"N schedule page(s) judged no day":** a page was redirected or had a visit the parser couldn't read (the Vercel log names the link). Nothing was marked, so removed visits stay on the roster until a good read. If it repeats every night, the page layout changed: check the HTML before changing the parser.
- **"N daytime page save(s) failed":** `sync_daytime_page` errored; the Vercel log has the message. The roster uses the last saved data.

### "Ops watch sent an alert" (WhatsApp "Q Boarding ops watch", or a GitHub email from "Ops alert")

`/api/ops-watch` runs on Vercel once a day, some time between 17:00 and 17:59 UTC (Hobby cron precision) and checks outcomes, not just whether jobs ran. Every line of the alert is one finding:
- **Schedule scan … (failed / hung / got the login page / found no appointments / last run Nh ago):** the nightly `cron-schedule` didn't do its job (#275). `SELECT status, error_msg, result FROM cron_health WHERE cron_name = 'schedule';` For `sync_settings read failed`, check Supabase. For `N enqueue(s) failed`, `result.failedEnqueueIds` names them. For the login page, check AGYD's login (cron-auth's row). One night's miss is caught up by the next scans.
- **Sync backlog / Sync queue deep / Sync stalled:** the detail queue isn't draining (oldest pending over 16 h, more than 30 pending, or nothing processed in 36 h). If `requeuedEdited` in the `schedule` `cron_health` row is large, unchanged appointments are being re-queued again (#278). See "Queue is backed up". To drain by hand: `node scripts/drain-queue.js` with `.env.local` loaded (sends nothing, about 7–10 s per item).
- **Booking site blocked since … Nothing syncs until Clear in Settings:** the breaker is tripped. See "Booking site blocked".
- **No morning roster / not delivered:** the 4am roster is sent by Vercel's crons (REQ-658): read the `notify-4am-claim` row first (see "I didn't get the roster this morning"), then today's `notify-4am` fallback run in Actions, and the `message_delivery_status` rows. "Not delivered" with Meta errors usually means a token or template problem.
- **Workflow X: last success Nh ago:** open that workflow in Actions. If it's disabled, enable it. If it's failing, read the error (an expired Gmail token is a common one).
- **Roster image broken:** call `/api/roster-image?type=weekend&token=…`. A 500 with `FUNCTION_INVOCATION_FAILED` means the function crashed on load. The last time (#246) a dependency bump caused it.
- **Daily check: last scheduled run Nh ago / never recorded a scheduled run / failed:** the scheduled `check:daily` (#413) stopped or broke. Open the notes repo's `Daily check` workflow in Actions: if it's disabled, enable it; if its runs fail, read the log (a missing or rotated secret is the likely cause; the four it needs are listed at the top of the workflow). `SELECT ran_at, status, error_msg, result FROM cron_health_log WHERE cron_name = 'check-daily' ORDER BY ran_at DESC LIMIT 5;` (`result.event` says scheduled or manual; ops-watch counts scheduled runs only). "failed: check:daily alert not delivered" also shows as "Alerts not delivered (check-daily)": one problem, two lines; the next run retries the alert.
- **Database backup: last success Nh ago / has never succeeded, Restore drill: last pass N days ago / has never passed:** see "Database backup alerts".
- **Couldn't check …:** the check itself failed. Fix that first: missing `GH_ACTIONS_TOKEN`, an expired token, or Supabase down.

**To see today's findings without alerting:** `curl -H "Authorization: Bearer $CRON_SECRET" "https://qboarding.vercel.app/api/ops-watch?dryRun=1"`.

`cron-health-check` (GitHub) reports ops-watch itself when it hasn't run for 26 h, so each scheduler watches the other.

---

### Database backup alerts (#392, #393)
The nightly backup and the monthly restore drill run in the private backups repo (its README and workflows say how). `SELECT ran_at, status, error_msg, result FROM cron_health_log WHERE cron_name IN ('db-backup', 'db-restore-drill') ORDER BY ran_at DESC LIMIT 5;`
- **"Database backup FAILED":** open the run. A version mismatch means Supabase upgraded Postgres: update `PG_MAJOR` (and the drill's image tag) in the workflows. A login error means `BACKUP_DB_URL` (the `backup_reader` session-pooler string) or its password changed.
- **"Database backup: saved, but it looks wrong":** a pay table shrank (payments are never deleted) or the dump halved. Find out why before anything else. If it was intended (a payment removed by SQL on purpose), re-run Backup by hand with `accept_drop`.
- **"Restore drill FAILED":** the newest backup didn't restore cleanly or doesn't match its manifest. The backups still exist; find which check failed in the run. An expected `pg_restore` error goes in the repo's `drill-allowlist.txt`, with the reason in the commit.

### Restore the database (#393)
Never into production unless production is lost. Steps (to be timed in the first drill by hand):
1. Download the newest backup artifact from the backups repo (Actions → Backup → the run → artifact) and decrypt with the `age` key from Kate's password manager: `age -d -i key.txt -o db.dump db.dump.age` (and `manifest.tsv.age`).
2. Create an empty Supabase project and restore with `pg_restore` 17 as `postgres`, using the project's session-pooler string, the way the backups repo's `scripts/drill.sh` does: create the `backup_reader` role (`NOLOGIN`, the grants name it), restore `--section=pre-data` then `--section=data`, insert one placeholder sign-in account per ID the app's tables link to (`scripts/auth_refs.py` writes the SQL from the dump's post-data section), then restore `--section=post-data`. "schema public already exists" is expected. A data-only restore into an existing schema needs `SET session_replication_role = replica` first (the paid-night lock triggers, 032).
3. **Right away:** blank the booking-site session (`UPDATE site_access SET session_cookies = NULL;`), so the copy can't act on the site.
4. Recreate the private `roster-images` bucket and re-run migration 026's storage policy. Old `message_log` image paths point at nothing; that's expected.
5. Recreate the sign-in accounts by hand (they aren't in the backup). Old rows keep pointing at the placeholder accounts (who created them); new work uses the new accounts.
6. Check against the manifest: run the backups repo's `scripts/manifest.sql` (after `SET TimeZone = 'UTC'; SET DateStyle = 'ISO'; SET extra_float_digits = 3;`) and compare.
7. Point the app at it only with that project's `VITE_SUPABASE_*`, and no messaging or booking-site secrets, until it's meant to replace production.

### "The Keepalive workflow failed" (or no notifications at all)

GitHub disables scheduled workflows after 60 days without a commit. Then notifications, the cron health check, the integration check and the Gmail monitor all stop silently (this happened 2026-08-24 and wasn't noticed until October). `Keepalive` runs every Monday at 12:00 UTC and refreshes each active workflow so that can't happen again.

**If it failed with "was disabled for inactivity":** a workflow got disabled anyway. GitHub → Actions → pick the workflow → **Enable workflow**. Do that for each one named, then run `Keepalive` by hand (Run workflow) and check it goes green.

**If it failed with "Could not refresh":** usually a GitHub outage or a token permission problem. Re-run it. If it keeps failing, check that `keepalive.yml` still has `permissions: actions: write`.

**To check the state of every workflow:** `command gh workflow list --all` (`gh` alone is a shell alias here). `disabled_inactivity` is the problem state. `disabled_manually` means someone turned it off on purpose.

---

### "The integration check reported missing appointments"

The check runs 3×/day and compares DB boardings against the live schedule page.

**Read the report carefully:** the message will list specific external IDs that appear on the schedule but are missing from the DB.

**Known false positive:** new bookings made after midnight (after the cron ran) will appear on the schedule but won't be in the DB yet. They'll sync overnight. If the IDs are for bookings that were just made today, this is expected.

**If it's a real gap:**
1. Trigger a manual sync from the app (Settings → External Sync → Sync Now)
2. If the appointment still doesn't appear, check the sync filter — the appointment might be getting filtered out. Look for the external ID in Vercel logs during a manual sync.
3. If filtered incorrectly, this is a bug — check `sync.js` filter logic.

**To trigger the integration check on-demand:**
GitHub Actions → `integration-check` → Run workflow.

**Did it run?** Runs 2 and 3 of the day send nothing when they pass. Every run that reaches the compare writes `cron_health` `integration-check` (`result`: `passed`, `issues`, `reported`; #422), and `check:daily` counts a passing row as the latest result. A `failure` row means a report was needed and not delivered.

---

### "The Gmail monitor is sending alerts for old/irrelevant emails"

The monitor catches all unread emails from GitHub, Vercel, and Supabase that match failure patterns. On first run after setup, it will alert on historical unread emails — all are deduped immediately after the first run.

**If you're getting repeat alerts for the same email:**
Check `gmail_processed_emails` in Supabase — the email ID should be there after the first alert. If it's not being deduped, there may be a DB write failure. Check GH Actions logs for the gmail-monitor run.

**If you want to suppress a specific email type:**
Edit the `KNOWN_SENDERS` array in `scripts/gmail-monitor.js` to adjust `subjectPatterns`. Note: Supabase newsletter emails (from `@supabase.com`) are intentionally caught by any-subject matching — the filter is broad by design.

---

### "The Supabase project is paused"

Supabase pauses free-tier projects after 7 days of inactivity.

**Symptoms:** all DB operations fail with connection errors. The Gmail monitor will catch the "Your Supabase Project has been paused" email and send an alert.

**Fix:**
1. Go to [supabase.com](https://supabase.com) → your project → click "Restore project"
2. Wait 1–2 minutes for the project to come back online
3. Trigger a manual sync to catch up on any missed overnight data

**Prevention:** visiting the Supabase dashboard or making any DB call counts as activity. The app's cron jobs run daily and count as activity, so the project should never pause while crons are healthy.

---

### "Queue is backed up (many `pending` items)"

Check the queue query above. If there are many pending items:

1. **Is the detail cron running?** Check `cron_health` for `cron-detail` — if it hasn't run recently, trigger it manually
2. **Is the session valid, and the breaker clear?** If `cron-auth` failed, the session may be expired: trigger `cron-auth` manually first. If Settings shows "Booking site blocked", see that section
3. **Are items stuck?** Items with `status = 'processing'` for more than 10 minutes are stuck. Run `resetStuck` logic or manually update them to `pending` via SQL:

```sql
UPDATE sync_queue
SET status = 'pending', attempts = attempts + 1
WHERE status = 'processing'
  AND updated_at < NOW() - INTERVAL '15 minutes';
```


**Drain it by hand** (sends no WhatsApp): load `.env.local`, then `node scripts/drain-queue.js [maxItems]`. It runs the crons' own `runDetailSync()` until the queue is idle, one item every ~7–10 s. On 2026-10-16 it drained 880 → 0 in about 2 h (835 skipped as daycare/same-day, 39 boardings created).
---

### Payroll: "One of these nights has already been paid" or a line above the Outstanding cards (#370)
- **"One of these nights has already been paid. The list has been refreshed."** Someone else (another tab, a double-click, a retry) paid one of the ticked nights first. The database refused the second payment and nothing was saved. Check Payment History: the night is there under the first payment.
- **"[date] is assigned to B but was paid to A."** The night was reassigned after it was paid. Since #389 a paid night can't be reassigned, so this only shows for data from before migration 032. To pay B instead, delete A's payment (all its nights return to Outstanding) and pay again.
- **"A night changed since this page loaded (reassigned, or "worked following day" changed)…"** (#389) Someone changed one of the nights in another tab after this page loaded. Nothing was saved; the page has refreshed. Check the amounts and pay again.
- **"[date] (name) can't be paid yet: a dog boarded that night has no rate."** Fix the rate on the booking site; the next sync brings it in. The app is never edited by hand.
- **Daily check `rate` fail (#312): "<booking> has no night rate" or "<booking> has a night rate of 0 on the booking: pay counts $0 (the dog's rate is not used)."** A current or upcoming boarding (requests included) that pay would count at $0. Fix the price on the booking site (never in the app); the next sync brings it in and the fail clears. A booking price of 0 wins over the dog's own rate, so a dog with a rate doesn't help. Before paying the nights, check that no affected night was already paid at $0 (Payment History); if one was, delete that payment and pay again once the rate is in.
- **Any other error in the Pay box** (for example "night amounts add up to…" or "cannot be changed"): the database refused a malformed payment. Nothing was saved. Note the text and report it as a bug.
- **Drift check** (expect 0 rows; Kate runs it in the SQL editor), from `supabase/migrations/032_paid_nights_locked.sql`. Since #389 a deleted payment holds no nights on purpose, so 031's older check would list every deleted payment; use this one:
  ```sql
  SELECT p.id FROM payments p
  LEFT JOIN (SELECT payment_id, count(*) AS n, sum(amount) AS total FROM payment_nights GROUP BY payment_id) pn
    ON pn.payment_id = p.id
  WHERE (p.deleted_at IS NULL AND (pn.payment_id IS NULL OR pn.n <> cardinality(p.dates) OR pn.total <> p.amount))
     OR (p.deleted_at IS NOT NULL AND pn.payment_id IS NOT NULL);
  ```

### Payroll: a paid night needs changing, or an employee can't be deleted (#389)
- **"This night is paid. Delete the payment to change it."** A night covered by a live payment is locked: its employee, its "worked following day" and clearing it are all refused by the database. To change it: Payroll → Payment History → Delete that payment (add a note saying why), change the night, then pay again. The payment is kept in the history, struck through, under "Show deleted". A payment can't be restored; paying again is the undo. Moving one night out of a several-night payment means re-paying all of them at current rates.
- **A night still shows "Paid" after its payment was deleted in another tab:** this tab hasn't heard about the delete. Reload the page.
- **"Someone else just set this night. The page has been refreshed."** Another tab set the same night first (one assignment per night). Look at what it now says and change it if needed.
- **"This employee has payments, so they can only be deactivated."** Anyone ever paid, even by a payment since deleted, stays in the list so the history keeps their name. Use Deactivate.
- **A booking-site change to a paid night** (cancelled, moved, repriced): the night stays paid at its stored amount. The sync never writes night assignments, so it isn't blocked; #326 is the alert for it.
- **Deleting a payment by hand** (Kate, SQL editor; there's no signed-in user there, so name yourself or it is refused):
  ```sql
  UPDATE payments SET deleted_at = now(), deleted_by_email = 'you@…', delete_note = 'why'
  WHERE id = '…';
  ```
  A plain `DELETE FROM payments` is refused for every role. The emergency hard delete (test data only, never a real payment) is in the migration's comments.
- **After any migration that touches `payments`, `payment_nights`, `night_assignments` or `employees`:** re-run `supabase/checks/031_payment_nights_check.sql`, `supabase/checks/032_paid_nights_locked_check.sql` and then `supabase/checks/034_payment_night_lines_check.sql`, in that order, each as **one run** in the SQL editor, when nobody is on Payroll (031's and 032's checks briefly lock `payments`). Each must read `ALL PASS (rolled back)`. A later migration that drops or replaces one of these triggers would otherwise switch a rule off silently. (031's and 032's checks switch 034's trigger off for their own run, which the closing error rolls back, so they still test their own rules. 034's check runs last because it would catch that trigger left off; so would this, which must return `O`: `SELECT tgenabled FROM pg_trigger WHERE tgname = 'payments_night_lines';`)
- **"night …: share + credit … is not the amount paid", "night_lines must be an object…" or another message naming `night_lines`** (#314, migration 034): the database refused a payment whose stored breakdown didn't add up. Nothing was saved. An open tab from before #314 shipped sends no breakdown: reload the page and pay again. If it happens after a reload, note the text and report it as a bug (roster/pay).

### Deploying #370 (migration 031), once
1. Kate runs `supabase/migrations/031_payment_nights.sql` (after its two pre-checks: 0 payments, `dates` is `date[]`).
2. Kate runs `supabase/checks/031_payment_nights_check.sql` as one run. It ends in an error by design; the text must start `check 031: ALL PASS (rolled back)`.
3. Merge, then `npm run check:deploy`.
4. Reload every open Payroll tab before recording a payment: an old tab's save is refused (no night amounts) and, on the old code, looks saved.
5. Re-run the Payroll step of the Phase 1 script (private notes).

### Deploying #389 (migration 032), once
1. Kate runs `supabase/migrations/032_paid_nights_locked.sql`. It stops itself, changing nothing, if a night has two assignments or a payment's night is assigned to someone else (the queries are at the top of the file).
2. Kate runs `supabase/checks/032_paid_nights_locked_check.sql`, then `supabase/checks/031_payment_nights_check.sql` (updated for 032), each as one run. Both must start `check 03x: ALL PASS (rolled back)`.
   **From step 1 until every tab is reloaded in step 4, don't pay anyone, delete a payment or delete an employee.** The old code doesn't send the "worked following day" nights, so its payment for a ticked night is refused with a raw database message; and its employee delete removes the person's unpaid nights before the database refuses the delete (the old Settings page doesn't show that error).
3. Merge, then `npm run check:deploy`.
4. Reload every open tab of the app, whatever page it's on (it's one app: a Settings tab runs the old code too). An old tab also shows deleted payments as live, and hides their freed nights from Outstanding, until reloaded. It can't pay a night twice.
5. Re-run the Payroll step of the Phase 1 script (private notes): pay a night, see it locked, delete the payment with a note, see it under "Show deleted", pay the night again.

### Deploying #399 (migration 033), once
1. Kate runs `supabase/migrations/033_booking_status.sql`. Its NOTICE says how many bookings moved on (read on 12-01: 36) and which stay pending (3). It stops itself, changing nothing, if a boarding holds a status outside the seven.
2. Right after, Kate runs `supabase/checks/033_booking_status_check.sql` as one run (before 4:05pm San Francisco time, when the nightly sync runs). It must start `check 033: ALL PASS (rolled back)`. Its INFO lines are counts to read, not tests.
3. Merge, then `npm run check:deploy`. The old code may run between steps 1 and 3: it only ever writes `confirmed`, `pending` or `canceled`, which the new constraint accepts, so nothing breaks.
4. The next morning: the declined booking is cancelled with reason `declined_on_site`, it has a `booking_status_changes` row, and the `sync-reconcile` alert names it. Gross for its nights drops by its rate a night.

### Deploying #314 (migration 034), once
1. Kate runs `supabase/migrations/034_payment_night_lines.sql`.
2. Kate runs `supabase/checks/031_payment_nights_check.sql`, then `supabase/checks/032_paid_nights_locked_check.sql`, then `supabase/checks/034_payment_night_lines_check.sql` last, each as one run. Each must start `check 03x: ALL PASS (rolled back)`. Then `SELECT tgenabled FROM pg_trigger WHERE tgname = 'payments_night_lines';` must return `O` (the trigger is on).
   **From step 1 until step 4, don't pay anyone.** Every open tab runs the old code, which sends no breakdown, so each payment it makes is refused (nothing is saved, and the page shows the error). If the Vercel deploy is held up (deploy quota), Payroll can't record pay until it ships: run 034 when no payment is due that day.
3. Merge, then `npm run check:deploy`.
4. Reload every open tab of the app.
5. Re-run the Payroll step of the Phase 1 script (private notes): pay a night, then check its stored breakdown (Kate, SQL editor): `SELECT night_lines FROM payments ORDER BY created_at DESC LIMIT 1;` shows that night's dogs, rates, percentage and share.

## Manual operations

### Force a full sync (browser)

Settings → External Sync → set date range → Sync Now. Or use the "Full sync" link for no date filter.

### Trigger the notify pipeline manually

GitHub Actions → `notify-4am` → Run workflow. **Tick "force"** to send now: without it, a run on a weekend, before 06:00 Pacific, or on a day the 4am roster already went out sends nothing (it answers 200 `skipped`). **Don't run it without force on a day the roster already went out**: if the on-time claim doesn't show it, you get a "didn't go out on time" alert. A forced run doesn't touch the 4am claim and sends no alert.

### Check what was sent today

```sql
SELECT status, error_msg, result FROM cron_health WHERE cron_name = 'notify';
-- status 'failure' = the last window failed (error_msg says why; result keeps the last good send, REQ-658)
-- result.lastHash = hash of last roster sent
-- result.lastDate = date of last send
```

### Clear a stuck queue item

```sql
UPDATE sync_queue SET status = 'pending' WHERE id = <id>;
```

### Adding a worker

The repo is public, so worker names are kept only in Supabase (#281).
1. Find the worker's AGYD UID: the `ew-<uid>` class on their events, or the "Unknown worker uid" warning in the sync logs.
2. Add the row in Supabase (SQL editor), not in a migration:
   ```sql
   INSERT INTO workers (external_id, name) VALUES (<uid>, '<display name>');
   ```
3. Add the UID to `WORKER_IDS` in `src/lib/workers.js`, in the roster column position you want, and update REQ-601 and `src/__tests__/workers.test.js`.
4. To retire someone, set `active = false` on their row. Their column then shows "Worker <uid>" until the UID is removed from `WORKER_IDS`.

### "Q Boarding sync, removed bookings" (Telegram, job `sync-reconcile`)
The nightly `cron-schedule` (00:05 UTC) checks this week's and next week's bookings against the booking site (#316, REQ-108).
- **"Cancelled <id> …: removed on the booking site, or moved outside the next two weeks":** its page answered a redirect to `/schedule` and it was on neither page. All its dogs' boardings are cancelled (off the rosters and pay). If it was really moved, it's restored when it next shows up on a schedule page (a `sync-detail` alert says so). Nothing to do unless the site still shows it on its old dates.
- **"Would cancel …" (report only):** the first night after the deploy; nothing changed.
- **"N booking(s) … their page still opens":** not on either week's page but still live. Not cancelled. If it keeps happening, the schedule reader may be missing bookings: look at the page.
- **"Not checked: …" / "Reconciliation stopped: …" / "N error(s)":** nothing was cancelled that night. More than 10 missing or more than 3 gone means a page probably didn't load right; it tries again the next night. Read the `schedule` row's `cron_health.result.reconcile`.
- **#399 lines (REQ-111):**
  - **"Cancelled <id> …: declined on the booking site" / "request canceled on the booking site":** its page says so. All its dogs' boardings are cancelled (off the rosters and pay). Nothing to do.
  - **"Now counted in pay" / "No longer counted in pay":** a stay's status moved on the site (e.g. a request completed). Check the dates if it's a surprise.
  - **"Status unknown, not counted in pay until mapped":** the site showed a code or text the app doesn't know. Add it to `src/utils/bookingStatus.js` (with a test) once its meaning is known; until then the stay is out of pay.
  - **"Two different calendar codes in one scan":** nothing changed for it; look at the calendar. If it repeats, the calendar reader may be wrong.
  - **"Not applied: N bookings would leave pay tonight":** a layout or parser change, not a real night. Nothing that would leave pay was changed. Look at the calendar page's `data-status` before the next night.
  - **"Request <id> … has started but is still Requested on the site":** the dog may be there, but the site hasn't confirmed it, so it isn't paid. Fix it on the booking site. **"… was never confirmed on the site: left out of pay"** is the last time it's named.
  - **"N past request(s) wait for tomorrow's check" / "Past-request check stopped: …":** the sweep opens at most 5 a night and stops on anything unexpected; it tries again the next night.
  - Every change, alerted or not, is in `booking_status_changes`: `select external_id, old_status, new_status, source, site_value, seen_at from booking_status_changes order by seen_at desc limit 50;`
  - Health query (should be 0): live boardings held as pending whose stay ended more than 35 days ago with no change row: `select count(*) from boardings b where b.cancelled_at is null and b.booking_status = 'pending' and b.departure_datetime < now() - interval '35 days' and not exists (select 1 from booking_status_changes c where c.boarding_id = b.id);`
- Don't fix a booking by hand: the booking site is the source of truth.

---

## Deploys (#298)
- **Only `main` deploys**, for every branch whose head contains #298. Vercel reads `git.deploymentEnabled` from the pushed commit's `vercel.json`, so a branch cut before #298 still builds on every push until it is rebased onto main. PRs and Dependabot branches then use none of Hobby's deployments and show no Vercel check. To get a preview of a UI change, push the branch as `preview/<name>`.
- **After every merge, run `npm run check:deploy`.** With no argument it checks main's head as GitHub reports it (not your local `origin/main`); or pass a SHA. It waits for qboard's Vercel status (context `Vercel`; `Vercel – qboard` on older commits), then checks the home page and `/api/roster-image` (200 `image/png`). Exit 1 means production did **not** change or doesn't answer.
- **Rate limits.** "retry in 24 hours" means the daily quota (100) ran out. A rate-limited deploy is never retried, so the next push to `main` after the reset ships everything. "retry in 5 minutes" is the short burst limit: push to main again (or redeploy) after 5 minutes.
- **Don't mass-push old branches** (history rewrites, bulk rebases): branches without #298 still build. That's what used up the quota on 2026-10-19.

## Vercel env for ops-watch
- `GH_ACTIONS_TOKEN`: fine-grained PAT, repository `kcoffie/dog-boarding` only, permissions **Actions: Read and write**. Used by `/api/ops-watch` to read workflow runs and dispatch `ops-alert.yml`. When it expires, ops-watch reports "Couldn't check the scheduled workflows".
- `CRON_SECRET`: Vercel sends it to crons; ops-watch and the sync crons reject every request without it.
- ops-watch also needs these in **Vercel** env (not just GitHub secrets): `TELEGRAM_BOT_TOKEN` and `TELEGRAM_ALERT_CHAT_ID` (Kate's alert channel, also used by `/api/send-question`), `INTERNAL_API_TOKEN` (roster image) and the Supabase keys. Env changes apply only after a redeploy. If `CRON_SECRET` is missing, every ops-watch call gets 401 and `cron-health-check` reports "ops-watch has never run".
- Email alerts arrive only if Kate's GitHub notification settings email her about failed Actions runs she triggered (Settings → Notifications → Actions).

## GitHub Actions secrets reference

All secrets must be **Repository secrets** (not environment secrets) for workflows to access them.

| Secret | Used by | Notes |
|---|---|---|
| `VITE_SUPABASE_URL` | All workflows (+ **notes repo**: check-daily, #413) | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | All workflows (+ **notes repo**: check-daily, #413) | Never expose to browser. Rotate: update here, Vercel **and** the notes repo |
| `EXTERNAL_SITE_USERNAME` | integration-check | **Unused since #324** (the check never logs in); Kate may delete it |
| `EXTERNAL_SITE_PASSWORD` | integration-check | **Unused since #324**; Kate may delete it |
| `META_PHONE_NUMBER_ID` | notify workflows | From Meta app dashboard |
| `META_WHATSAPP_TOKEN` | notify workflows | System user token — never expires |
| `NOTIFY_RECIPIENTS` | notify workflows | E.164, comma-separated |
| `ROSTER_CHANNEL` | Vercel env (not a secret) | Required. `telegram` = roster to Kate only, intraday off (REQ-655) |
| `TELEGRAM_BOT_TOKEN` | integration-check, health-check, gmail-monitor (+ Vercel: ops-watch, send-question; + **notes repo**: check-daily, #413; + **backups repo**: backup and drill alerts, #392) | `@qap_alert_bot` token from @BotFather. Rotate with `/revoke`, then update GitHub, Vercel, the notes repo **and** the backups repo |
| `TELEGRAM_ALERT_CHAT_ID` | same as above | Kate's private chat with the bot (from `getUpdates` after she messages it once) |
| `ANTHROPIC_API_KEY` | gmail-monitor | Optional one-line summary of each alert email (plain `fetch`, no SDK); skipped if unset |
| `GMAIL_CLIENT_ID` | gmail-monitor | Google Cloud OAuth2 |
| `GMAIL_CLIENT_SECRET` | gmail-monitor | Google Cloud OAuth2 |
| `GMAIL_REFRESH_TOKEN` | gmail-monitor | Long-lived, doesn't expire for personal accounts in test mode |
| `APP_URL` | notify workflows | `https://qboarding.vercel.app` |
| `INTERNAL_API_TOKEN` | notify workflows | Server-only token for the jobs' endpoints (REQ-656) |
| `BACKUP_DB_URL` | **backups repo** only: backup, drill (to record its run) (#392) | `backup_reader`'s session-pooler connection string (reads the app's schemas, writes only its run records). Rotate: `ALTER ROLE backup_reader PASSWORD …`, then update this secret |
| `AGE_SECRET_KEY` | **backups repo** only: restore drill (#393) | The `age` private key that opens the backups; the other copy is in Kate's password manager. Rotating it means a new key pair: put the new public key in `backup.yml`; older backups still need the old key |
