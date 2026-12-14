/**
 * Ops watch (REQ-651): daily outcome checks that run on Vercel, outside GitHub's scheduler.
 *
 * Every check asks "did the outcome happen?", not "did the job run?". A check that can't run is a
 * finding too: silence is never success. The I/O (Supabase, GitHub, the image endpoint, Kate's alert channel,
 * the email dispatch) is passed in, so the rules can be tested without it. Wiring: api/ops-watch.js.
 * Design: docs/specs/ops-watch-design-note.md.
 * @requirements REQ-651, REQ-652, REQ-657, REQ-659, REQ-662, REQ-665
 */
import { checkWindowRuns, morningWindowsDue } from './rosterTrigger.js';

const HOUR_MS = 3600e3;
const COULDNT = "Couldn't check";
const MAX_FINDING_CHARS = 200;
// 16 h: an item from the midnight scans still pending at 17:00 UTC has missed both detail crons and
// the 08:00 drain. 30: more than one Integration Check drain (20) behind (#278).
const BACKLOG_HOURS = 16;
const MAX_PENDING = 30;
const STALLED_HOURS = 36;

/** Hours since each scheduled workflow's last successful run before it's a finding. */
export const WORKFLOW_MAX_AGE_HOURS = {
  'gmail-monitor.yml': 3,
  'integration-check.yml': 12,
  'cron-health-check.yml': 26,
  'notify-4am.yml': 96, // 4 days: covers Friday → Monday
  'keepalive.yml': 192, // weekly, plus a day
};

const hoursSince = (iso, now) => (now.getTime() - new Date(iso).getTime()) / HOUR_MS;

/** 'YYYY-MM-DD' and weekday ('Mon'…) of `date` in Pacific time (handles DST). */
function pacific(date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday };
}

/** @param {{ pendingCount:number, oldestPendingAt:string|null, lastDoneAt:string|null }} q */
export function checkQueue(q, now) {
  if (q.pendingCount === 0) return [];
  const findings = [];
  if (q.oldestPendingAt && hoursSince(q.oldestPendingAt, now) > BACKLOG_HOURS) {
    const h = Math.round(hoursSince(q.oldestPendingAt, now));
    findings.push(`Sync backlog: ${q.pendingCount} items pending, oldest queued ${h}h ago`);
  }
  if (q.pendingCount > MAX_PENDING) {
    findings.push(`Sync queue deep: ${q.pendingCount} items pending (limit ${MAX_PENDING})`);
  }
  if (!q.lastDoneAt || hoursSince(q.lastDoneAt, now) > STALLED_HOURS) {
    findings.push(`Sync stalled: ${q.pendingCount} items pending and none processed in ${STALLED_HOURS}h`);
  }
  return findings;
}

/**
 * @param {{ sent: Array<{wamid:string, sent_at:string, recipient:string}>, deliveredWamids: string[] }} r
 *   notify-4am, notify-7am and notify-8:30am rows with status 'sent' (any recent ones; a day whose 4am
 *   send failed but 7am sent still had a morning roster), and wamids with a delivered/read webhook row.
 *   A Telegram send (recipient 'telegram', REQ-655) has no webhook: the Bot API accepting it for
 *   Kate's chat is its delivery.
 */
export function checkRoster({ sent, deliveredWamids }, now) {
  const today = pacific(now);
  if (today.weekday === 'Sat' || today.weekday === 'Sun') return [];
  const todays = sent.filter((m) => pacific(new Date(m.sent_at)).day === today.day);
  if (todays.length === 0) return [`No morning roster sent today (${today.day})`];
  const delivered = new Set(deliveredWamids);
  if (!todays.some((m) => m.recipient === 'telegram' || delivered.has(m.wamid))) {
    return [`Morning roster sent but not delivered to anyone (${todays.length} sends, no delivery receipt)`];
  }
  return [];
}

/**
 * @param {Record<string, string|null|{error:string}>} lastSuccess  workflow file → ISO time of its last
 *   successful scheduled run, null when it never succeeded, or { error } when GitHub couldn't be asked.
 */
export function checkWorkflowRuns(lastSuccess, now) {
  const findings = [];
  for (const [file, maxHours] of Object.entries(WORKFLOW_MAX_AGE_HOURS)) {
    // Stryker disable next-line Regex: the keys are fixed file names, so the $ anchor changes nothing
    const name = file.replace(/\.yml$/, '');
    const at = lastSuccess[file];
    if (at?.error) findings.push(`${COULDNT} workflow ${name}: ${at.error}`);
    else if (!at) findings.push(`Workflow ${name} has never succeeded (disabled or failing?)`);
    else if (hoursSince(at, now) > maxHours) {
      findings.push(`Workflow ${name}: last success ${Math.round(hoursSince(at, now))}h ago (limit ${maxHours}h)`);
    }
  }
  return findings;
}

/** @param {{ status:number, contentType:string }} r  response from the production weekend roster image */
export function checkImage({ status, contentType }) {
  if (status === 200 && contentType === 'image/png') return [];
  return [`Roster image broken: HTTP ${status} (${contentType})`];
}

const SCAN_MAX_AGE_HOURS = 26;

/**
 * The nightly schedule scan (`cron-schedule`) did its job: it finished, succeeded, got past the login
 * page and found appointments (#275). A working scan always finds some: 126–373 over 60 days.
 * @param {{ last_ran_at: string, status: string, result: Object|null, error_msg: string|null }|null} row
 *   the `schedule` row of `cron_health`
 */
export function checkScheduleScan(row, now) {
  if (!row) return ['Schedule scan has never recorded a run'];
  const h = Math.round(hoursSince(row.last_ran_at, now));
  if (hoursSince(row.last_ran_at, now) > SCAN_MAX_AGE_HOURS) {
    return [`Schedule scan: last run ${h}h ago (limit ${SCAN_MAX_AGE_HOURS}h)`];
  }
  if (row.status === 'started') return [`Schedule scan started ${h}h ago and never finished (hung or killed)`];
  if (row.status === 'failure') return [`Schedule scan failed: ${row.error_msg || 'no error recorded'}`];
  if (row.result?.action === 'session_cleared') return ['Schedule scan got the login page and scanned nothing (session cleared)'];
  if (row.result?.found === 0) return ['Schedule scan found no appointments'];
  return [];
}

const DAILY_CHECK_MAX_AGE_HOURS = 30;

/**
 * The scheduled daily check (#413, REQ-662) still runs. It runs from GitHub (the private notes repo),
 * so a schedule GitHub stops would otherwise be silent: this rule watches its heartbeat from Vercel.
 * 30 h: ops-watch runs between 17:00 and 17:59 UTC, so it normally sees a row up to ~24.5 h old
 * (17:37 UTC the day before) or minutes old (today's). A run GitHub starts ~5 h late still passes;
 * one missed day is a finding.
 * A `success` row may still hold fails: the check alerts on those itself.
 * @param {{ last_ran_at: string, status: string, error_msg: string|null }|null} row
 *   the newest scheduled `check-daily` run in `cron_health_log` (manual runs don't count)
 */
export function checkDailyCheck(row, now) {
  if (!row) return ['Daily check has never recorded a scheduled run'];
  if (hoursSince(row.last_ran_at, now) > DAILY_CHECK_MAX_AGE_HOURS) {
    const h = Math.round(hoursSince(row.last_ran_at, now));
    return [`Daily check: last scheduled run ${h}h ago (limit ${DAILY_CHECK_MAX_AGE_HOURS}h)`];
  }
  if (row.status === 'failure') return [`Daily check failed: ${row.error_msg || 'no error recorded'}`];
  return [];
}

export const BACKUP_MAX_AGE_HOURS = 30;
export const DRILL_MAX_AGE_DAYS = 35;

/**
 * The database backup and its restore drill (#392, #393, REQ-665) still run. Both run on GitHub (a
 * private repo), so this rule watches their last *successful* runs from Vercel: a failed run
 * overwrites cron_health's row, so the run log is read, not the latest row.
 * Backup, 30 h: it runs at 10:23 UTC and ops-watch at 17:00–17:59 UTC, so a good backup is ~7 h old
 * and one missed night ~31 h. Drill, 35 days: it runs on the 1st of each month (31 days apart at most).
 * @param {{ backup: string|null, drill: string|null }} last  ran_at of the newest successful
 *   `db-backup` and `db-restore-drill` runs in `cron_health_log`, or null when there is none
 */
export function checkBackups(last, now) {
  const findings = [];
  if (!last.backup) findings.push('Database backup has never succeeded');
  else if (hoursSince(last.backup, now) > BACKUP_MAX_AGE_HOURS) {
    findings.push(`Database backup: last success ${Math.round(hoursSince(last.backup, now))}h ago (limit ${BACKUP_MAX_AGE_HOURS}h)`);
  }
  if (!last.drill) findings.push('Restore drill has never passed');
  else if (hoursSince(last.drill, now) > DRILL_MAX_AGE_DAYS * 24) {
    findings.push(`Restore drill: last pass ${Math.floor(hoursSince(last.drill, now) / 24)} days ago (limit ${DRILL_MAX_AGE_DAYS} days)`);
  }
  return findings;
}

/**
 * The booking-site breaker (#324, REQ-657): a finding every day it stays tripped. It alerted once
 * when it tripped; this keeps it from being forgotten.
 * @param {{ blocked_at: string|null, blocked_reason: string|null }|null} row  the site_access row
 */
export function checkSiteAccess(row) {
  if (!row?.blocked_at) return [];
  return [`Booking site blocked since ${row.blocked_at}: ${row.blocked_reason}. Nothing syncs until Clear in Settings`];
}

/** Jobs whose alerts go to Kate; a failed message_log row for any of them is a finding (REQ-652). */
export const ALERT_JOBS = ['check-daily', 'cron-health-check', 'integration-check', 'gmail-monitor', 'send-question', 'notify-refresh-alert', 'site-access', 'notify-4am-alert', 'notify-alert', 'sync-detail', 'sync-reconcile'];

/**
 * @param {Array<{job_name: string}>} failedRows  message_log rows with status 'failed' for ALERT_JOBS
 *   in the last 24 h.
 */
export function checkFailedAlerts(failedRows) {
  if (failedRows.length === 0) return [];
  const jobs = [...new Set(failedRows.map((r) => r.job_name))].sort();
  return [`Alerts not delivered in the last 24h: ${failedRows.length} (${jobs.join(', ')})`];
}

/**
 * Run every check, then alert once on Kate's alert channel and by email when there are findings.
 * `ok` is false when a check couldn't run or an alert couldn't be sent.
 */
export async function runOpsWatch(d) {
  const now = d.now();
  const findings = [];

  const checks = [
    ['the sync queue', async () => checkQueue(await d.loadQueueStats(), now)],
    ['the schedule scan', async () => checkScheduleScan(await d.loadScheduleHealth(), now)],
    ['the booking-site breaker', async () => checkSiteAccess(await d.loadSiteAccess())],
    ['the morning roster', async () => checkRoster(await d.loadRosterRows(), now)],
    // 17:00 UTC is after the last 8:30am call in both seasons (REQ-659).
    ['the roster windows', async () => checkWindowRuns(await d.loadWindowClaims(), morningWindowsDue(now))],
    ['the scheduled workflows', async () => checkWorkflowRuns(await d.loadLastSuccess(), now)],
    ['the roster image', async () => checkImage(await d.fetchImage())],
    ['the alert log', async () => checkFailedAlerts(await d.loadFailedAlerts())],
    ['the daily check', async () => checkDailyCheck(await d.loadDailyCheckHealth(), now)],
    ['the database backup', async () => checkBackups(await d.loadBackupRuns(), now)],
  ];
  for (const [what, run] of checks) {
    try {
      findings.push(...(await run()));
    } catch (err) {
      findings.push(`${COULDNT} ${what}: ${err.message}`);
    }
  }
  // Long API errors would make one finding swamp the message.
  for (let i = 0; i < findings.length; i++) findings[i] = findings[i].slice(0, MAX_FINDING_CHARS);
  const allChecksRan = !findings.some((f) => f.startsWith(COULDNT));

  if (findings.length === 0) return { ok: true, findings };

  const text = `⚠️ Q Boarding ops watch (${pacific(now).day})\n${findings.map((f) => `• ${f}`).join('\n')}`;
  // A channel counts as delivered only when its sender resolves true; a throw counts as not delivered.
  // Stryker disable next-line ArrowFunction: () => undefined is as falsy as () => false here
  const delivered = await Promise.all([d.sendAlert(text), d.sendEmail(text)].map((p) => p.then((v) => v === true, () => false)));
  return { ok: allChecksRan && delivered.every((x) => x), findings };
}
