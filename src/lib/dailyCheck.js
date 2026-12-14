/**
 * Daily health check (#403, REQ-662): the rules behind `npm run check:daily`.
 *
 * The production checks that used to be run by hand at the start of each session, as one result
 * per check: 'pass', 'info', 'warn' or 'fail'. No I/O here: scripts/check-daily.js reads the data,
 * builds the snapshot and writes the history; this file only decides.
 *
 * Warnings age (ageResults): the same warning still open after WARN_AGE_LIMIT_MS becomes a fail.
 * A declined booking once warned "page still opens" for 17 nights while it stayed counted; with
 * this rule it fails on the third day.
 *
 * Every date and time is San Francisco time.
 *
 * @requirements REQ-662, REQ-665
 */
import { pacificClock, isWeekday, CLAIM_ROWS } from './rosterTrigger.js';
import { ALERT_JOBS as OPS_ALERT_JOBS } from './opsWatch.js';
import { countsForPay } from '../utils/bookingStatus.js';
import { nightRate } from '../utils/nightRate.js';

export const STATUSES = ['pass', 'info', 'warn', 'fail'];
export const HOUR_MS = 3600e3;
/** A warning open this long becomes a fail. */
export const WARN_AGE_LIMIT_MS = 48 * HOUR_MS;
/** The nightly jobs must have succeeded within this long. */
export const NIGHTLY_MAX_AGE_MS = 26 * HOUR_MS;
/** The nightly sync jobs, by cron_health row. */
export const NIGHTLY_CRONS = ['auth', 'schedule', 'detail'];
/**
 * Jobs read by their own check (not as alerts), and forwards that aren't alerts. check-daily's own
 * alert is here so yesterday's alert never becomes today's warning (and the next alert) (#413).
 */
export const NOT_ALERTS = ['integration-check', 'sync-reconcile', 'gmail-monitor', 'send-question', 'check-daily'];
/** Jobs whose message is an alert to Kate: ops-watch's list (kept in one place) less NOT_ALERTS, plus ops-watch itself. */
export const ALERT_JOBS = [...OPS_ALERT_JOBS.filter((j) => !NOT_ALERTS.includes(j)), 'ops-watch'];
/** sync-reconcile lines that report a problem (warn), not an action the sync took (info). */
export const RECONCILE_PROBLEM = /^(Status unknown|Two different|Reconciliation (stopped|skipped)|Past-request check stopped|Not applied)|error\(s\)/;
/** "Request <id> (…) has started but is still Requested" / "was never confirmed": left out of pay. */
const REQUEST_LINE = /^Request (\S+) .*(has started but is still Requested|was never confirmed)/;
/** The Pacific hour from which each roster window must have run (the window's send hour + 1 or more). */
export const ROSTER_DUE_HOUR = { '4am': 7, '7am': 8, '8:30am': 10, 'friday-pm': 17 };

function result(id, key, status, detail) {
  return { id, key, status, detail };
}

/** 'MM/DD HH:MM' in San Francisco time. */
export function sfTime(t) {
  // real-moment: job runs, messages, sessions and status changes, never a booking's times
  return new Date(t).toLocaleString('en-US', {
    timeZone: 'America/Los_Angeles', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}

/**
 * The roster windows that must have run by `now` today (Pacific).
 * @param {Date} now
 * @returns {{ date: string, windows: string[] }}
 */
export function rosterWindowsDue(now) {
  const clock = pacificClock(now);
  if (!isWeekday(clock)) return { date: clock.date, windows: [] };
  const windows = Object.keys(ROSTER_DUE_HOUR).filter((w) =>
    clock.hour >= ROSTER_DUE_HOUR[w] && (w !== 'friday-pm' || clock.weekday === 'Fri'));
  return { date: clock.date, windows };
}

/**
 * The last weekday before `now`'s Pacific date, and its windows (Friday pm on a Friday).
 * @param {Date} now
 * @returns {{ date: string, windows: string[] }}
 */
export function previousWorkday(now) {
  for (let k = 1; ; k++) {
    const clock = pacificClock(new Date(now.getTime() - k * 24 * HOUR_MS));
    if (isWeekday(clock)) {
      return { date: clock.date, windows: clock.weekday === 'Fri' ? ['4am', '7am', '8:30am', 'friday-pm'] : ['4am', '7am', '8:30am'] };
    }
  }
}

function rosterResult(cronRows, w, date, alsoOk) {
  const claim = cronRows[CLAIM_ROWS[w]];
  const ran = claim?.result?.date;
  if (ran !== date && ran !== alsoOk) return result('roster', w, 'fail', `The ${w} roster didn't run on ${date}`);
  if (claim.status !== 'success') return result('roster', w, 'fail', `The ${w} roster ${claim.status} on ${ran}: ${claim.result.error ?? 'no error recorded'}`);
  return result('roster', w, 'pass', `${w}: ${claim.result.outcome} at ${sfTime(claim.result.at)}`);
}

/**
 * One result per roster window: each window due today must show today's run; every other window
 * of the previous weekday must show that day's run (or today's, if it already ran early). A claim
 * row keeps only its latest run, so a window is judged on one day only. A missed or failed one is a fail.
 */
export function checkRosters(cronRows, now) {
  const due = rosterWindowsDue(now);
  const prev = previousWorkday(now);
  return [
    ...due.windows.map((w) => rosterResult(cronRows, w, due.date, null)),
    ...prev.windows.filter((w) => !due.windows.includes(w)).map((w) => rosterResult(cronRows, w, prev.date, due.date)),
  ];
}

/** Each nightly sync job succeeded within NIGHTLY_MAX_AGE_MS. */
export function checkNightly(cronRows, now) {
  return NIGHTLY_CRONS.map((name) => {
    const row = cronRows[name];
    if (!row?.last_ran_at) return result('nightly', name, 'fail', `${name} has never run`);
    const age = now.getTime() - new Date(row.last_ran_at).getTime();
    if (age > NIGHTLY_MAX_AGE_MS) return result('nightly', name, 'fail', `${name} last ran ${sfTime(row.last_ran_at)}, more than 26 h ago`);
    if (row.status !== 'success') return result('nightly', name, 'fail', `${name} ${row.status} at ${sfTime(row.last_ran_at)}`);
    return result('nightly', name, 'pass', `${name} success at ${sfTime(row.last_ran_at)}`);
  });
}

/** The database backup (#392): its newest run succeeded within this long (10:23 UTC nightly, GitHub may start it late). */
export const BACKUP_MAX_AGE_MS = 30 * HOUR_MS;
/** The restore drill (#393): monthly, on the 1st. */
export const DRILL_MAX_AGE_MS = 35 * 24 * HOUR_MS;

/**
 * The database backup and restore drill (REQ-665), from their cron_health rows (the newest run).
 * Backup: a failed run or none within 30 h is a fail (no fresh copy of the pay data); never run is a
 * warn (it ages to a fail). Drill: a failed run is a fail; older than 35 days or never run is a warn.
 */
export function checkBackupRows(cronRows, now) {
  const age = (row) => now.getTime() - new Date(row.last_ran_at).getTime();
  const backup = cronRows['db-backup'];
  const drill = cronRows['db-restore-drill'];
  const out = [];
  if (!backup?.last_ran_at) out.push(result('backup', 'db-backup', 'warn', 'The database backup has never run'));
  else if (backup.status !== 'success') out.push(result('backup', 'db-backup', 'fail', `Database backup ${backup.status} at ${sfTime(backup.last_ran_at)}: ${backup.error_msg || 'no error recorded'}`));
  else if (age(backup) > BACKUP_MAX_AGE_MS) out.push(result('backup', 'db-backup', 'fail', `Database backup last ran ${sfTime(backup.last_ran_at)}, more than 30 h ago`));
  else out.push(result('backup', 'db-backup', 'pass', `Database backup success at ${sfTime(backup.last_ran_at)}`));
  if (!drill?.last_ran_at) out.push(result('backup', 'db-restore-drill', 'warn', 'The restore drill has never run'));
  else if (drill.status !== 'success') out.push(result('backup', 'db-restore-drill', 'fail', `Restore drill ${drill.status} at ${sfTime(drill.last_ran_at)}: ${drill.error_msg || 'no error recorded'}`));
  else if (age(drill) > DRILL_MAX_AGE_MS) out.push(result('backup', 'db-restore-drill', 'warn', `Restore drill last passed ${sfTime(drill.last_ran_at)}, more than 35 days ago`));
  else out.push(result('backup', 'db-restore-drill', 'pass', `Restore drill passed at ${sfTime(drill.last_ran_at)}`));
  return out;
}

/**
 * The schedule run did its work: a run that stopped early (an `action` such as site_blocked),
 * found no bookings, skipped reconcile or recorded no status guard is a warn; a tripped guard or
 * reconcile errors are a fail.
 */
export function checkScheduleRun(scheduleRow) {
  const r = scheduleRow?.result;
  if (!r) return [result('schedule', 'result', 'warn', 'No schedule result recorded')];
  const out = [];
  if (r.action) out.push(result('schedule', 'action', 'warn', `The schedule run ended early: ${r.action}`));
  if (r.found === 0) out.push(result('schedule', 'found', 'warn', 'The schedule run found no bookings'));
  if (r.reconcile?.skipped) out.push(result('schedule', 'reconcile-skipped', 'warn', r.reconcile.skipped));
  if (r.statusGuardTripped === true) out.push(result('schedule', 'status-guard', 'fail', 'The status guard tripped: status changes were not applied'));
  else if (r.statusGuardTripped !== false && !r.action) out.push(result('schedule', 'status-guard', 'warn', 'No status guard result: booking statuses may not have been read'));
  const errors = r.reconcile?.errors ?? 0;
  if (errors > 0) out.push(result('schedule', 'reconcile-errors', 'fail', `Reconcile had ${errors} error(s)`));
  if (out.length === 0) out.push(result('schedule', 'guards', 'pass', `${r.statusChanges ?? 0} status change(s), guard not tripped`));
  return out;
}

/** The booking-site session: blocked = fail, expired = warn. */
export function checkSiteAccess(row, now) {
  if (!row) return [result('site-access', 'session', 'fail', 'No site_access row')];
  if (row.blocked_at && !row.cleared_at) return [result('site-access', 'session', 'fail', `Blocked since ${sfTime(row.blocked_at)}: ${row.blocked_reason ?? 'no reason'}`)];
  if (!row.session_expires_at || new Date(row.session_expires_at) <= now) {
    return [result('site-access', 'session', 'warn', 'The session has expired (the nightly auth job refreshes it)')];
  }
  return [result('site-access', 'session', 'pass', `Not blocked, session good until ${sfTime(row.session_expires_at)}`)];
}

/** The detail queue: failed jobs = fail, jobs still waiting = warn. */
export function checkQueue({ pending, processing, failed }) {
  if (failed > 0) return [result('queue', 'failed', 'fail', `${failed} failed job(s)`)];
  if (pending + processing > 0) return [result('queue', 'waiting', 'warn', `${pending} pending, ${processing} processing`)];
  return [result('queue', 'depth', 'pass', 'Queue empty')];
}

/** The bullet lines of a message ("• …"), trimmed. */
export function bulletLines(content) {
  // Stryker disable next-line StringLiteral: any non-bullet stand-in for a missing message gives no lines
  return String(content ?? '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('•')).map((l) => l.slice(1).trim());
}

/**
 * The latest Integration Check: none within NIGHTLY_MAX_AGE_MS = fail; passed = pass; otherwise
 * one warn per issue line (keyed by the line, so the same issue ages).
 * A run that passes on run 2 or 3 sends no message, so its cron_health row (`beat`, #422) counts
 * too: a passing row within the window and newer than the last message = pass. Any other row
 * leaves the message to decide (an issue or failure always sends one).
 * @param {Array<{job_name: string, sent_at: string, content: string}>} messages
 * @param {Date} now
 * @param {{ last_ran_at: string, status: string, result: object | null } | undefined} [beat]  cron_health 'integration-check'
 */
export function checkIntegration(messages, now, beat) {
  const runs = messages.filter((m) => m.job_name === 'integration-check').sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  const last = runs.at(-1);
  const fresh = (iso) => now.getTime() - new Date(iso).getTime() <= NIGHTLY_MAX_AGE_MS;
  if (beat?.status === 'success' && beat.result?.passed === true && fresh(beat.last_ran_at)
    && (!last || new Date(beat.last_ran_at) > new Date(last.sent_at))) {
    return [result('integration', 'latest', 'pass', `Passed at ${sfTime(beat.last_ran_at)}`)];
  }
  if (!last || !fresh(last.sent_at)) {
    return [result('integration', 'ran', 'fail', 'No Integration Check result in the last 26 h')];
  }
  if (String(last.content).startsWith('✅')) return [result('integration', 'latest', 'pass', `Passed at ${sfTime(last.sent_at)}`)];
  const issues = bulletLines(last.content);
  if (issues.length === 0) return [result('integration', 'latest', 'warn', `Issues at ${sfTime(last.sent_at)}: ${String(last.content).slice(0, 160)}`)];
  return issues.map((line) => result('integration', line, 'warn', `${line} (at ${sfTime(last.sent_at)})`));
}

/**
 * sync-reconcile reports: each booking "missing … but their page still opens" is a warn keyed by
 * its ID (so it ages); a request left out of pay after it started is a warn keyed by its ID; a
 * problem line (RECONCILE_PROBLEM) is a warn keyed by its text with digits ignored; anything else
 * is info (an action the sync took).
 */
export function checkReconcile(messages) {
  const out = [];
  const seen = new Set();
  for (const m of messages.filter((x) => x.job_name === 'sync-reconcile')) {
    for (const line of bulletLines(m.content)) {
      if (line.includes('page still opens')) {
        const ids = line.slice(line.lastIndexOf(':') + 1).split(',').map((s) => s.trim()).filter(Boolean);
        for (const id of ids) {
          if (seen.has(`still-opens:${id}`)) continue;
          seen.add(`still-opens:${id}`);
          out.push(result('still-opens', id, 'warn', `${id} is missing from the schedule but its page still opens`));
        }
      } else if (REQUEST_LINE.test(line)) {
        const id = line.match(REQUEST_LINE)[1];
        if (seen.has(`request-out:${id}`)) continue;
        seen.add(`request-out:${id}`);
        out.push(result('request-out', id, 'warn', line));
      } else if (RECONCILE_PROBLEM.test(line)) {
        out.push(result('reconcile', line.replace(/\d+/g, '#'), 'warn', line));
      } else {
        out.push(result('reconcile', `${m.sent_at}:${line}`, 'info', line));
      }
    }
  }
  return out;
}

/** Alerts to Kate in the window, one warn per job and text (digits ignored, so a daily repeat ages). */
export function checkAlerts(messages) {
  return messages.filter((m) => ALERT_JOBS.includes(m.job_name)).map((m) => {
    const text = bulletLines(m.content).join(' / ') || String(m.content ?? '').split('\n')[0];
    const key = `${m.job_name}:${text.replace(/\d+/g, '#')}`;
    return result('alert', key, 'warn', `${m.job_name} at ${sfTime(m.sent_at)}: ${text.slice(0, 200)}`);
  });
}

/** A booking that may count: counted now, or a request (it counts once the site confirms it). Declined and canceled never count. */
export function mayCount(b) {
  return countsForPay(b.booking_status) || b.booking_status === 'pending';
}

/** Same-dog overlaps among live boardings that may count = fail, one per pair. */
export function checkOverlaps(all) {
  const boardings = all.filter(mayCount);
  const out = [];
  // Stryker disable next-line EqualityOperator: i = length finds no pair (the inner loop doesn't run)
  for (let i = 0; i < boardings.length; i++) {
    for (let j = i + 1; j < boardings.length; j++) {
      const a = boardings[i];
      const b = boardings[j];
      if (a.dog_id === b.dog_id && a.arrival_datetime < b.departure_datetime && b.arrival_datetime < a.departure_datetime) {
        out.push(result('overlap', `${a.external_id}+${b.external_id}`, 'fail', `${a.external_id} and ${b.external_id} overlap for the same dog`));
      }
    }
  }
  return out.length ? out : [result('overlap', 'none', 'pass', `${boardings.length} live boardings, no same-dog overlap`)];
}

/**
 * The rate pay counts a snapshot row's nights at (#312): pay's own `nightRate`, on the row mapped
 * the way the app maps it (useBoardings: a missing booking price stays null; useDogs: parseFloat).
 * @param {{ night_rate: number|string|null, dog_night_rate: number|string|null }} b
 */
export function payRate(b) {
  return nightRate({ nightRate: b.night_rate != null ? parseFloat(b.night_rate) : null }, { nightRate: parseFloat(b.dog_night_rate) });
}

/**
 * A live boarding that may count, not yet over, whose nights pay would count at $0 or less = fail
 * (#312). The rule is pay's (`payRate`), so the check can't pass a night pay counts at $0: a
 * booking price of 0 is used even when the dog has a rate, and says so.
 */
export function checkRates(all, now) {
  const today = pacificClock(now).date;
  const boardings = all.filter(mayCount);
  // Stryker disable next-line MethodExpression: a full timestamp compares to the date the same way as its first 10 characters
  const missing = boardings.filter((b) => String(b.departure_datetime).slice(0, 10) >= today && !(payRate(b) > 0));
  return missing.length
    ? missing.map((b) => result('rate', b.external_id, 'fail', parseFloat(b.dog_night_rate) > 0
      ? `${b.external_id} has a night rate of 0 on the booking: pay counts $0 (the dog's rate is not used)`
      : `${b.external_id} has no night rate`))
    : [result('rate', 'all', 'pass', 'Every current and upcoming boarding has a rate')];
}

/**
 * Live requests (booking_status 'pending'): out of pay until the site moves them. One that has
 * arrived while still a request = warn (it may be boarding: read its page); later ones = info.
 */
export function checkRequests(boardings, now) {
  const today = pacificClock(now).date;
  return boardings.filter((b) => b.booking_status === 'pending').map((b) => {
    const arrival = String(b.arrival_datetime).slice(0, 10);
    return arrival <= today
      ? result('request', b.external_id, 'warn', `${b.external_id} arrived ${arrival} and is still a request`)
      : result('request', b.external_id, 'info', `${b.external_id} is a request, arrives ${arrival}`);
  });
}

/** A live boarding not yet over whose site status couldn't be mapped ('unknown') is out of pay: warn. */
export function checkUnknownStatus(boardings, now) {
  const today = pacificClock(now).date;
  // Stryker disable next-line MethodExpression: a full timestamp compares to the date the same way as its first 10 characters
  return boardings.filter((b) => b.booking_status === 'unknown' && String(b.departure_datetime).slice(0, 10) >= today)
    .map((b) => result('unknown-status', b.external_id, 'warn', `${b.external_id} has an unknown status on the booking site: not counted in pay`));
}

/** Booking status changes since the last run, and live payments: info only. */
export function checkChanges(statusChanges, livePayments) {
  const out = statusChanges.map((c) => result('status-change', `${c.external_id}:${c.seen_at}`, 'info',
    `${c.external_id} ${c.old_status} → ${c.new_status} (${c.source}, ${sfTime(c.seen_at)})`));
  out.push(result('payments', 'live', 'info', `${livePayments} live payment(s)`));
  return out;
}

/**
 * Every check on one snapshot.
 * @param {object} s  { cronRows, siteAccess, queue, messages, boardings, statusChanges, livePayments }
 * @param {Date} now
 */
export function evaluate(s, now) {
  return [
    ...checkRosters(s.cronRows, now),
    ...checkNightly(s.cronRows, now),
    ...checkBackupRows(s.cronRows, now),
    ...checkScheduleRun(s.cronRows.schedule),
    ...checkSiteAccess(s.siteAccess, now),
    ...checkQueue(s.queue),
    ...checkIntegration(s.messages, now, s.cronRows['integration-check']),
    ...checkReconcile(s.messages),
    ...checkAlerts(s.messages),
    ...checkOverlaps(s.boardings),
    ...checkRates(s.boardings, now),
    ...checkRequests(s.boardings, now),
    ...checkUnknownStatus(s.boardings, now),
    ...checkChanges(s.statusChanges, s.livePayments),
  ];
}

const identity = (r) => `${r.id}:${r.key}`;

/**
 * Age warnings against the previous run. A warn or fail keeps the first time it was seen (from
 * the previous run when it was a warn or fail there too, else now). A warn whose first sighting is
 * WARN_AGE_LIMIT_MS or more before `now` becomes a fail. pass and info carry no first sighting.
 * @param {object[]} results  from evaluate
 * @param {{ results: object[] } | null} previous  the last history entry
 * @param {Date} now
 */
export function ageResults(results, previous, now) {
  // Stryker disable next-line MethodExpression,ArrayDeclaration: an entry without firstSeen maps to undefined, the same as no entry
  const before = new Map((previous?.results ?? []).filter((r) => r.firstSeen).map((r) => [identity(r), r.firstSeen]));
  return results.map((r) => {
    if (r.status !== 'warn' && r.status !== 'fail') return r;
    const firstSeen = before.get(identity(r)) ?? now.toISOString();
    if (r.status === 'warn' && now.getTime() - new Date(firstSeen).getTime() >= WARN_AGE_LIMIT_MS) {
      return { ...r, status: 'fail', aged: true, firstSeen, detail: `${r.detail} (warning open since ${sfTime(firstSeen)}, 48 h or more)` };
    }
    return { ...r, firstSeen };
  });
}

/** Counts by status, and the exit code: 1 when anything failed. */
export function summarize(results) {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, results.filter((r) => r.status === s).length]));
  return { counts, exitCode: counts.fail > 0 ? 1 : 0 };
}

// ---- Scheduled runs (#413) ----

/** The check's exit codes: 0 nothing failed, 1 something failed, 2 the check itself crashed. */
export const EXIT = { ok: 0, fail: 1, crash: 2 };
/** Fail lines in one alert, and the most characters per line. */
export const ALERT_LINES = 5;
export const ALERT_LINE_CHARS = 200;

/**
 * The newest run in the history: the entry with the latest `at`, not the last line (a union merge
 * of two writers doesn't keep lines in time order). Blank lines are skipped.
 * @param {string} text  history.jsonl
 * @returns {object | null}
 * @throws naming the line that isn't valid JSON or has no `at`
 */
export function latestEntry(text) {
  let latest = null;
  text.replace(/\r/g, '').split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let entry;
    try { entry = JSON.parse(line); } catch (err) { throw new Error(`history line ${i + 1} isn't valid JSON (${err.message}): fix or remove it`, { cause: err }); }
    if (typeof entry?.at !== 'string' || !Number.isFinite(Date.parse(entry.at))) throw new Error(`history line ${i + 1} has no valid "at"`);
    if (!latest || Date.parse(entry.at) > Date.parse(latest.at)) latest = entry;
  });
  return latest;
}

/**
 * A check skipped this run (e.g. 'mutation' in scheduled runs) keeps its previous results, with
 * their firstSeen, marked `carried`: its warnings keep aging and the next full run sees them.
 * @param {object[]} results  this run's results (without the skipped ids)
 * @param {object | null} previous  latestEntry
 * @param {string[]} skippedIds
 * @returns {object[]}
 */
export function carryForward(results, previous, skippedIds) {
  // Stryker disable next-line ArrayDeclaration: any stand-in element has no id, so nothing is carried either way
  const carried = (previous?.results ?? []).filter((r) => skippedIds.includes(r.id)).map((r) => ({ ...r, carried: true }));
  return [...results, ...carried];
}

/**
 * The fails that weren't fails in the previous run: new problems, and warnings that just aged.
 * Kate's rule (2026-12-03): while a fail stays open, alert only when a new one appears.
 * A previous scheduled run whose alert wasn't delivered (`alerted: false`) told no one, so its
 * fails count as new again: the alert is retried until it gets through.
 * @param {object[]} results  aged results
 * @param {object | null} previous
 * @returns {object[]}
 */
export function newFails(results, previous) {
  // Stryker disable next-line ArrayDeclaration: any stand-in element has no status, so it's never a previous fail
  const told = previous?.alerted === false ? [] : (previous?.results ?? []);
  const before = new Set(told.filter((r) => r.status === 'fail').map(identity));
  return results.filter((r) => r.status === 'fail' && !before.has(identity(r)));
}

/**
 * The Telegram alert for a scheduled run, or null when there's nothing new to say: the count of
 * fails, how many are new, and the first ALERT_LINES new ones, each cut to ALERT_LINE_CHARS.
 * @param {object[]} results
 * @param {object | null} previous
 * @returns {string | null}
 */
export function scheduledAlert(results, previous) {
  const fresh = newFails(results, previous);
  if (!fresh.length) return null;
  const total = results.filter((r) => r.status === 'fail').length;
  const cut = (t) => (t.length > ALERT_LINE_CHARS ? `${t.slice(0, ALERT_LINE_CHARS - 1)}…` : t);
  const lines = fresh.slice(0, ALERT_LINES).map((r) => `- ${cut(`${r.id} ${r.key}: ${r.detail}`)}`);
  const more = fresh.length > ALERT_LINES ? [`- …and ${fresh.length - ALERT_LINES} more`] : [];
  return [`Daily check: ${total} fail (${fresh.length} new)`, ...lines, ...more, 'Details: notes/checks/history.jsonl'].join('\n');
}

/**
 * The heartbeat row a scheduled run writes (cron_health 'check-daily'): success when the check
 * finished and any alert was delivered (its fails are in result), failure on a crash or an alert
 * that wasn't delivered. ops-watch reads it.
 * `result.event` records how the run was started (GitHub's event name: 'schedule' or
 * 'workflow_dispatch'), so ops-watch can judge the schedule by scheduled runs alone (#413).
 * @param {{ crashed?: string | null, counts?: object | null, alerted?: boolean | null, event?: string | null }} run
 *   alerted: null = no alert needed, true = delivered, false = not delivered
 * @returns {{ status: 'success'|'failure', result: object | null, error: string | null }}
 */
export function heartbeat({ crashed = null, counts = null, alerted = null, event = null }) {
  if (crashed) return { status: 'failure', result: { event }, error: `check:daily crashed: ${crashed}` };
  const result = { counts, alerted, event };
  if (alerted === false) return { status: 'failure', result, error: 'check:daily alert not delivered' };
  return { status: 'success', result, error: null };
}

/**
 * How the run was started, for the heartbeat (#413): GitHub's event name ('schedule',
 * 'workflow_dispatch') in Actions, 'local' outside it. Never null, so a null event in the log
 * only ever means a run from before events were recorded.
 * @param {Record<string, string|undefined>} env
 */
export function runEvent(env) {
  return env.GITHUB_EVENT_NAME || 'local';
}

/**
 * How a run ends (#413): its exit code, and whether it writes the heartbeat. Only scheduled runs
 * write it, so a session run can't hide a dead schedule. A crash exits 2. A scheduled run that
 * finished exits 0, or 1 when its alert wasn't delivered: an open fail alerted once, and a red run
 * (GitHub's email) every day would repeat it (Kate, 2026-12-03). A session run exits 1 on any fail.
 * @param {{ scheduled: boolean, exitCode?: number, counts?: object | null, alerted?: boolean | null, crashed?: string | null, event?: string | null }} run
 *   event: how the run was started (`runEvent`), recorded in the heartbeat
 * @returns {{ exit: number, writeHeartbeat: boolean, beat: ReturnType<typeof heartbeat> | null }}
 */
export function finishRun({ scheduled, exitCode = EXIT.ok, counts = null, alerted = null, crashed = null, event = null }) {
  if (crashed) return { exit: EXIT.crash, writeHeartbeat: scheduled, beat: scheduled ? heartbeat({ crashed, event }) : null };
  if (!scheduled) return { exit: exitCode, writeHeartbeat: false, beat: null };
  return { exit: alerted === false ? EXIT.fail : EXIT.ok, writeHeartbeat: true, beat: heartbeat({ counts, alerted, event }) };
}
