# Design note: database backup and restore drill (#392, #393)

## Problem
The Supabase database holds the only copy of the app's own records: night assignments, payments and the nights they paid, employees and settings. It also holds the synced bookings and dogs. A bad migration, a mistaken `DELETE`, a compromised key or a lost project has to be recoverable from a copy kept outside Supabase.

Synced data (bookings, dogs, daytime visits) can be re-read from the booking site, slowly and at a request cost. The app's own records exist nowhere else, so this is high priority, by **Wed 12-23**.

Size: 24 tables in `public`, tens of thousands of rows, almost all of them in sync and log tables. A compressed dump is a few MB.

A backup counts only once a restore from it has worked (#393).

## Options
1. **`pg_dump` of the app's schemas from a scheduled GitHub job in a separate private repo, encrypted, kept as a workflow artifact.** Schema, functions, triggers, policies and data, restorable with standard tools. Needs a database login (new secret).
2. **Export every table as JSON through the REST API with the service key.** No new secret, but data only. Functions, triggers and policies come from replaying `supabase/migrations/`, which assumes production never drifted (migrations were run by hand). The drill would mostly test our own loader.
3. **`supabase db dump` (Supabase's documented path):** roles, schema and data across schemas, sign-in accounts included. It switches to the `postgres` role, so it needs the full-power connection string and can't use a read-only login.
4. **A paid Supabase plan** (daily backups inside Supabase). The copy lives with the provider it is meant to protect against.

**Choice: 1**, with a narrow read-only login. Option 3's main gain, sign-in accounts with the same IDs, isn't needed: after a total loss the few accounts are recreated by hand. (Correction, 12-14 first drill: four tables do link to accounts through a `user_id` "who created it" column, from the original schema file rather than the migrations. The restore makes a placeholder account per linked ID before restoring the links; see Restore drill.) Option 4 can be added later; it doesn't replace a copy outside Supabase.

## Design
### Backup job (nightly)
- **Where:** a separate private repo with one workflow. The app repo is public, and so are its Actions logs and artifacts.
- **When:** once a day at about 10:23 UTC (2:23am PST), a quiet hour between the integration check and the 4am roster. An odd minute, because GitHub delays on-the-hour schedules most.
- **Login:** a dedicated role, `backup_reader`:
  - `LOGIN BYPASSRLS` (to read past row-level security);
  - `SELECT` on the app's schemas (`public`, `backup`) and nothing else, so no `auth` (password hashes) and no `pg_read_all_data`;
  - `INSERT` on `cron_health_log` and `INSERT`/`UPDATE` on `cron_health`, its only writes, to record its own runs.

  Whether the project's `postgres` role can create a `BYPASSRLS` login is checked first (Supabase's own troubleshooting guide creates exactly this kind of role). If it can't, Kate decides between the full connection string and option 2.
- **Connection:** Supabase's **session pooler** (port 5432). The direct host is IPv6-only, and GitHub's runners have no IPv6.
- **One snapshot:**
  1. A `psql` session opens `BEGIN ISOLATION LEVEL REPEATABLE READ` and calls `pg_export_snapshot()`.
  2. `pg_dump --snapshot=<id> --format=custom --schema=public --schema=backup` runs while that transaction stays open.
  3. The **manifest** is taken inside the same transaction:
     - every table's row count;
     - the number of functions, triggers and policies in `public`;
     - an `md5` checksum of each pay table (`payments`, `payment_nights`, `night_assignments`), computed as `string_agg(row::text, '|' ORDER BY id)` with `TimeZone=UTC`, `DateStyle=ISO` and `extra_float_digits` pinned.

  If snapshot export doesn't work through the pooler (checked on the first manual run), the fallback is: pay tables compared exactly, a stated tolerance on sync and log tables.
- **Versions:** `pg_dump`'s major version is pinned to the server's (PostgreSQL apt repository). The job prints both and fails on a mismatch. The RUNBOOK says what to do: update the pinned major.
- **Encryption:** the dump and manifest are encrypted with `age` (Ubuntu's package) to a public key in the workflow, then uploaded as an artifact. An upload failure fails the run before success is recorded.
- **Kept:** private repos allow 1–400 days. Daily copies 30 days, Monday copies 90, the first copy of each month 400. A few MB each; GitHub Free includes 500 MB of artifact storage. The repo's retention setting must be 400 days; the job fails if it's lower, rather than letting the monthly copy expire early.
- **A green dump with bad data in it:** pay rows are only ever soft-deleted (#389), so their counts never fall. The job compares the manifest with the previous one and alerts on any drop in a pay table's count, or a sharp drop in dump size.
- **Not included:**
  - Sign-in accounts (`auth`): recreated by hand after a total loss (RUNBOOK). The app's `user_id` links to them are restored against placeholder accounts with the same IDs.
  - The private roster-image bucket: images can be regenerated, and old ones are lost. After a restore, old `message_log` image paths point at nothing. The RUNBOOK recreates the bucket as private and re-runs migration 026's storage policy.
- **Workflow hygiene:** `permissions: {}` for the backup (`actions: read` for the drill's download), `concurrency`, `timeout-minutes`. It runs on schedule and manual dispatch only, never on pull requests.
- **No booking-site requests.**

### Restore drill
- **Monthly, automated** (the 1st of each month, and after any change to the workflow): it decrypts the newest backup and restores it into a `supabase/postgres` container of the same version. That image has Supabase's roles and its `auth` and `extensions` schemas, which a plain Postgres container lacks: policies call `auth.role()` and `auth.uid()`, grants name Supabase's roles, and two tables default to `extensions.uuid_generate_v4()`.

  Pass = all of these:
  - `pg_restore` exits 0 (or only errors on a committed allow-list);
  - every row count matches the manifest;
  - the pay-table checksums match;
  - the counts of functions, triggers and policies match.

  The restore runs in three passes (structure, data, then indexes, constraints and triggers). Before the last, it creates the `backup_reader` role the grants name, and one placeholder account per ID the app's tables link to, so every link restores. A full custom-format restore creates triggers after the data loads, so the paid-night lock triggers (032) don't fire. Any data-only path sets `session_replication_role = replica` (RUNBOOK).
- **Once by hand, with Kate, before 12-23** (the real recovery path):
  1. Restore into a new, empty Supabase project.
  2. Blank the booking-site session there right away.
  3. Point a local copy of the app at it, with only that project's `VITE_SUPABASE_*` and no messaging or booking-site secrets, so the copy can't sync or send.
  4. Open a recorded payment and its nights.
  5. Time each step and write them into `docs/RUNBOOK.md` ("Restore the database").
  6. Delete the project afterwards.

### Alerts (silence is never success)
- Each run writes `cron_health` and `cron_health_log` (`db-backup`, `db-restore-drill`).
- A failed run alerts Kate on Telegram with `curl`, and a message Telegram doesn't accept fails the run too. The run goes red.
- **Ops-watch** (Vercel, outside GitHub's scheduler) reads the last *successful* run from `cron_health_log`, as it does for the daily check. Its findings:
  - the newest successful backup is more than 30 h old (the daily check's limit). Ops-watch runs at 17:00 UTC, so a normal age is about 7 h and one missed night about 31 h;
  - the newest passing drill is more than 35 days old;
  - either one has never been recorded.
- `check:daily` shows both.

## What breaks
- **Supabase upgrades Postgres:** the version check fails loudly until the pinned major is updated.
- **The password or pooler changes:** the dump fails with an alert. The RUNBOOK says where the login lives.
- **GitHub's scheduler runs late, or the workflow is disabled:** ops-watch's age finding fires whatever the cause.
- **The project is paused** (Free plan, inactivity): the dump fails. This doesn't happen while the sync runs daily.
- **Losing the GitHub account** loses the backups too. That's accepted at this scale; a second copy elsewhere is a later option.

## Threat
Secrets in the private backups repo, each with its reach:

| Secret | Reach if leaked |
|---|---|
| `backup_reader` login | Read every row of the app's schemas (client contact details in synced bookings, the stored booking-site session) and write two health tables. No `auth` schema, no other writes. |
| `age` private key (for the drill) | Decrypts the backups. Kate also keeps a copy in her password manager. |
| Telegram bot token + alert chat ID | Send messages to Kate's alert channel. The same values as the notes repo. |

- **The stored booking-site session** is plain text in the database, so every decrypted copy holds it: the drill container, the hand-drill project and Kate's machine. The drill container is thrown away, the hand drill blanks the session first, and encrypting it at rest is #391.
- **Logs** print versions, counts, sizes and timings, never data.
- **This public note** names no host, project ID, repo or key.

## How we'll know it's working
- A `db-backup` success every day, and an artifact for each day.
- A monthly `db-restore-drill` success, with every check in its pass rule met.
- The drill by hand done, timed and written into the RUNBOOK.
- A ledger row for #392 and one for #393.

## How we'll know when it isn't
- A Telegram alert from the failed run.
- An ops-watch line when the backup is more than 30 h old or the drill more than 35 days old, or either has never run, even if GitHub never started the job.
- A pay-table count drop alert.
- `check:daily` shows the stale row.

## Open questions, settled on the first manual run
Settled 12-14 (Kate ran the role SQL): the `BYPASSRLS` login works; Postgres 17.6; schemas beyond Supabase's own are `public` and `backup`; extensions `uuid-ossp`, `pgcrypto`, `pg_stat_statements` live in `extensions`.

1. Can `postgres` create a `BYPASSRLS` login? (Kate runs the role SQL, then `select rolbypassrls from pg_roles where rolname = 'backup_reader'`.)
2. Does a custom role log in through the session pooler, and do `pg_export_snapshot` and `--snapshot` work there?
3. Which schemas does production hold beyond `public` and `backup`? (A read-only query.)
4. Does the restore into `supabase/postgres` exit 0? Save the error list if not.
5. Is a second Free-plan project slot free for the hand drill?

## Architect review (2026-12-14): proceed with changes
6 must-fix, folded into this version: the restore container, the image bucket, the full secrets list, one snapshot for dump and manifest, ops-watch reads the last success from the log, the retention limits.

## Reviewer (2026-12-14): changes requested, fixed
3 must (a timeout or cancel alerted no one: alerts now run on cancel too, and the dump gives up on a held lock after 60 s; the 400-day copies would have been cut to the repo's 90-day setting: the job now fails when the setting is lower; the backup's checks had no tests: unit tests in the backups repo), 8 should (among them: a blank allow-list line allowed every error; the manifest's order followed the database's collation; the drill now runs after any Backup a push or a person starts, on that backup, with the manifest SQL the backup was made with; the drill's database starts in a step so a failed start still alerts).

## Kate's decisions (2026-12-14): all recommended
1. `pg_dump` with the narrow `backup_reader` login (if Supabase refuses the role, back to Kate).
2. A separate private repo for the backup job and its secrets.
3. Daily copies kept 30 days, Monday copies 90, the first of each month 400.
4. Kate keeps the `age` private key in her password manager; one copy as a secret for the monthly drill.
5. The drill restores into the `supabase/postgres` image of the server's version.
6. Sign-in accounts are not backed up (recreated by hand after a total loss).
7. Roster images are not backed up (regenerated).
8. The drill by hand: a second, empty Supabase project, the booking-site session blanked, no messaging or booking-site secrets, the project deleted afterwards. Setup 12-14, drill 12-14 or 12-15.
