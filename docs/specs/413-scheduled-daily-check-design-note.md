# Design note: the daily check on a schedule — #413

## Problem
`npm run check:daily` (#403, REQ-662) runs only when a working session starts. Its warnings age into failures after 48 h (REQ-662), but only if the check runs: on days without a session, nothing ages and nothing is reported. Anything that only the daily check sees (a missed roster window from the previous weekday, a stuck request, an unknown status, a mutation-score drop) waits for the next session. The job alerts (ops-watch, cron-health-check, Integration Check) keep running either way. They cover "did the job run", not everything the daily check covers.

## Constraints
- **The output is private.** Each result line can hold a booking ID and alert text, which is why the history is written to the private notes and never to the public repo. **The Actions logs of a public repo are public.** So the check can't run in this repo's GitHub Actions without hiding most of what it says.
- **The alert must run outside the job's own scheduler** (ENGINEERING_PROCESS gate). A missed run must alert too.
- **Reuse, don't add services:** Telegram alerts (`alertAndLog`, REQ-652), `cron_health` rows, and ops-watch's "last success" ages (REQ-651).

## Options
1. **A workflow in this (public) repo** that prints only counts and sends the details to Telegram. The history has to reach the private notes somehow: a PAT that can push to the notes repo, stored as a secret in a public repo. The log shows counts only. **Rejected:** a write token to the private repo sits in the public repo's secrets, and the public log is one careless `console.log` away from a booking ID.
2. **A workflow in the private notes repo** that checks out this repo at `main`, runs `check:daily`, commits the history back to the notes, and alerts on fail. Its logs are private. The history stays where it is today. The repo's own `GITHUB_TOKEN` can push to the notes; it needs no token for this repo, which is public.
3. **A Vercel cron** (`api/check-daily.js`). It runs outside GitHub, but it can't run `gh` (the mutation check), has nowhere private to write the history (Vercel logs keep 1 h), and adds to the Hobby cron count. **Rejected.**

**Choice: 2.**

## Design
- **Workflow:** `.github/workflows/check-daily.yml` **in the notes repo**. It checks out the notes, then checks out `kcoffie/dog-boarding` at `main` into `app/`. It moves the notes checkout to `app/notes/`, so `privatePath` finds it as it does locally. It runs `npm ci` and then `npm run check:daily`.
- **Schedule:** daily at 17:30 UTC (9:30am PST / 10:30am PDT), weekends included. That's after ops-watch (17:00 UTC) and the 8:30 roster. The time is UTC; the DST note goes at the top of the workflow, as in the others.
- **History:**
  - The job commits `checks/history.jsonl` and `checks/mutation-runs.json` back to the notes repo as `chore: daily check <date>`.
  - Sessions also append to `history.jsonl`, so the notes get `.gitattributes`: `checks/history.jsonl merge=union`. Two appends then never conflict.
  - `mutation-runs.json` is a cache keyed by run. If it conflicts, the session's copy wins. The next run re-reads any missing log (REQ-663 already handles a missing cache entry).
  - The push retries once after `git pull --rebase`.
- **Alert on fail:**
  - If the check exits 1 (any `fail`), the job sends one Telegram message through `alertAndLog` (job name `check-daily`). The message holds the fail count and the first 5 fail lines, each cut to 200 characters. It goes to Kate's private channel only, which already receives booking IDs in other alerts.
  - The workflow then ends red, so GitHub also emails Kate (second channel).
  - Warnings don't alert. They age into fails, which do.
- **Heartbeat (missed run):**
  - The job writes a `cron_health` row (`cron_name = 'check-daily'`, success or failure) as its last step, whether the check passed or not.
  - **ops-watch** (Vercel, outside GitHub) gets one more rule: the last `check-daily` row is older than 30 h. That allows for GitHub's late starts: a 16 h late start was seen 11-30 (#402).
  - It's one more `cron_health` read in `runOpsWatch` and one line in `opsWatch.js`, tested like the others.
- **Mutation check in CI:** job logs need auth even on a public repo. The notes repo's `GITHUB_TOKEN` is scoped to the notes repo. **Open question 1.**
- **Inactivity:** GitHub disables schedules after 60 days without a commit. This job commits every day, so the notes repo never goes quiet. ops-watch's 30 h rule catches a disabled schedule anyway.

## Secrets (new, in the notes repo only)
| Secret | Why | If leaked |
|---|---|---|
| `VITE_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | `check:daily` reads production (named columns only, read-only by code) | Full database access: the same key Vercel and this repo's Actions already hold. One more place holds it, and that place is private. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (names as in this repo) | the fail alert | Someone could send messages as the bot to Kate's chat |
| (maybe) a read-only fine-grained PAT for `kcoffie/dog-boarding` Actions | the mutation check's job logs | Read access to workflow logs, which are public anyway |

Adding secrets is Kate's to do (her rule). The service-role key in one more place is the real cost. A read-only database role would be smaller, but it's a new role and migration: **Open question 2**.

## What breaks
- **Notes repo Actions minutes:** private repos get 2,000 free minutes a month (Free plan). One run is about 3 min (`npm ci` plus the check), so about 90 a month.
- **Session and job write history at the same time:** union merge; the push retries once.
- **`check:daily` itself crashes** (exits non-zero with no summary): the alert step runs on `failure()` and says "check:daily didn't finish", with the last 5 log lines.
- **Telegram down:** the workflow is still red, so GitHub emails Kate. The `cron_health` row is `failure`.
- **The check reads `gh` for the mutation score.** If that's refused, it's a `warn` (REQ-663), never a silent pass.

## How we'll know it's working
- Tests:
  - The new ops-watch rule (29 h old = fine; 31 h = finding; no row = finding).
  - The alert text builder (the first 5 fails, cut, with the count).
- A `workflow_dispatch` run with Kate's OK. It must:
  - commit a history line,
  - write a `cron_health` row,
  - send no alert on a clean day.
  
  Then one forced-fail run, with Kate's OK, because it sends a message.
- The first scheduled morning: a history line at about 17:30 UTC; ops-watch quiet the next day.

## Open questions for the architect / Kate
1. Mutation logs from the notes repo's job: add a read-only PAT, or skip the mutation check in scheduled runs (`--no-mutation`, sessions still run it)?
2. Service-role key in the notes repo, or a read-only Postgres role (new migration)?
3. 17:30 UTC daily incl. weekends, or weekdays only?
