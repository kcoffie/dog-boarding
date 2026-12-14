/**
 * Daily health check. Expected values come from REQ-662's acceptance criteria.
 * @requirements REQ-662, REQ-665
 *
 * Production is the boundary: the snapshot rows are the shapes the runner reads (cron_health,
 * site_access, message_log, boardings, booking_status_changes). Names and IDs are synthetic.
 * December is PST (UTC-8): 15:00Z is 7:00 in San Francisco. 2026-12-02 is a Wednesday.
 */
import { describe, it, expect } from 'vitest';
import {
  rosterWindowsDue, checkRosters, checkNightly, checkScheduleRun, checkSiteAccess, checkQueue,
  checkIntegration, checkReconcile, checkAlerts, checkOverlaps, checkRates, checkRequests,
  checkChanges, checkBackupRows, evaluate, ageResults, summarize, bulletLines, checkUnknownStatus, previousWorkday, payRate,
} from '../lib/dailyCheck.js';
import { nightRate as payNightRate } from '../utils/calculations.js';
import { nightRate as sharedNightRate } from '../utils/nightRate.js';

const at = (iso) => new Date(iso);
const WED_NOON = at('2026-12-02T20:00:00Z'); // Wed 12:00 PT
const claim = (date, status = 'success', extra = {}) => ({ status, last_ran_at: '2026-12-02T12:28:00Z', result: { date, outcome: 'sent', at: '2026-12-02T12:28:00Z', ...extra } });
const allClaims = (date) => ({
  'notify-4am-claim': claim(date), 'notify-7am-claim': claim(date), 'notify-830am-claim': claim(date), 'notify-friday-pm-claim': claim(date),
});
const msg = (job_name, sent_at, content) => ({ job_name, sent_at, content });
const boarding = (external_id, dog_id, arrival, departure, extra = {}) => ({
  external_id, dog_id, arrival_datetime: `${arrival}T18:00:00+00:00`, departure_datetime: `${departure}T18:00:00+00:00`,
  booking_status: 'confirmed', night_rate: 60, dog_night_rate: 60, ...extra,
});

describe('roster windows due (Pacific, Mon–Fri)', () => {
  it('none is due before 7:00', () => {
    expect(rosterWindowsDue(at('2026-12-02T14:59:00Z')).windows).toEqual([]);
  });
  it('the 4am roster is due from 7:00', () => {
    expect(rosterWindowsDue(at('2026-12-02T15:00:00Z'))).toEqual({ date: '2026-12-02', windows: ['4am'] });
  });
  it('the 7am roster is due from 8:00', () => {
    expect(rosterWindowsDue(at('2026-12-02T16:00:00Z')).windows).toEqual(['4am', '7am']);
  });
  it('the 8:30am roster is not due at 9:59', () => {
    expect(rosterWindowsDue(at('2026-12-02T17:59:00Z')).windows).toEqual(['4am', '7am']);
  });
  it('the 8:30am roster is due from 10:00', () => {
    expect(rosterWindowsDue(at('2026-12-02T18:00:00Z')).windows).toEqual(['4am', '7am', '8:30am']);
  });
  it('the Friday pm roster is never due on a Wednesday', () => {
    expect(rosterWindowsDue(at('2026-12-03T02:00:00Z')).windows).toEqual(['4am', '7am', '8:30am']);
  });
  it('the Friday pm roster is not due at 16:59 on a Friday', () => {
    expect(rosterWindowsDue(at('2026-12-05T00:59:00Z')).windows).toEqual(['4am', '7am', '8:30am']);
  });
  it('the Friday pm roster is due from 17:00 on a Friday', () => {
    expect(rosterWindowsDue(at('2026-12-05T01:00:00Z'))).toEqual({ date: '2026-12-04', windows: ['4am', '7am', '8:30am', 'friday-pm'] });
  });
  it('no roster is due on a weekend', () => {
    expect(rosterWindowsDue(at('2026-12-05T20:00:00Z'))).toEqual({ date: '2026-12-05', windows: [] });
  });
});

describe('roster checks', () => {
  it('a due window whose claim shows another date is a fail', () => {
    const rows = { ...allClaims('2026-12-02'), 'notify-7am-claim': claim('2026-12-01') };
    const r = checkRosters(rows, WED_NOON).find((x) => x.key === '7am');
    expect(r).toEqual({ id: 'roster', key: '7am', status: 'fail', detail: "The 7am roster didn't run on 2026-12-02" });
  });
  it('a due window that failed is a fail with its error', () => {
    const rows = { ...allClaims('2026-12-02'), 'notify-830am-claim': claim('2026-12-02', 'failure', { error: 'channel down' }) };
    expect(checkRosters(rows, WED_NOON).find((x) => x.key === '8:30am')).toEqual(
      { id: 'roster', key: '8:30am', status: 'fail', detail: 'The 8:30am roster failure on 2026-12-02: channel down' });
  });
  it('a missing claim row is a fail', () => {
    expect(checkRosters({}, WED_NOON).map((x) => x.status)).toEqual(['fail', 'fail', 'fail']);
  });
  it('each due window that ran today passes, naming the window', () => {
    const out = checkRosters(allClaims('2026-12-02'), WED_NOON);
    expect(out.map((x) => [x.key, x.status])).toEqual([['4am', 'pass'], ['7am', 'pass'], ['8:30am', 'pass']]);
    expect(out[0]).toEqual({ id: 'roster', key: '4am', status: 'pass', detail: '4am: sent at 12/02, 04:28' });
  });
  it("before 7:00 the previous weekday's windows are checked", () => {
    expect(checkRosters(allClaims('2026-12-01'), at('2026-12-02T14:00:00Z')).map((x) => [x.key, x.status])).toEqual(
      [['4am', 'pass'], ['7am', 'pass'], ['8:30am', 'pass']]);
  });
  it("a previous-weekday window that already ran today (early 4am) passes", () => {
    const rows = { ...allClaims('2026-12-01'), 'notify-4am-claim': claim('2026-12-02') };
    expect(checkRosters(rows, at('2026-12-02T13:00:00Z')).find((x) => x.key === '4am').status).toBe('pass');
  });
  it('a missed Friday pm roster shows on Saturday', () => {
    const rows = { ...allClaims('2026-12-04'), 'notify-friday-pm-claim': claim('2026-11-27') };
    expect(checkRosters(rows, at('2026-12-05T20:00:00Z')).find((x) => x.key === 'friday-pm')).toEqual(
      { id: 'roster', key: 'friday-pm', status: 'fail', detail: "The friday-pm roster didn't run on 2026-12-04" });
  });
  it("on Monday before 7:00, Friday's four windows are checked", () => {
    expect(checkRosters(allClaims('2026-12-04'), at('2026-11-30T14:00:00Z')).map((x) => x.key)).toEqual(['4am', '7am', '8:30am', 'friday-pm']);
  });
  it("on Monday after 10:00 Friday pm is still checked against Friday", () => {
    const rows = { ...allClaims('2026-11-30'), 'notify-friday-pm-claim': claim('2026-11-27') };
    expect(checkRosters(rows, at('2026-11-30T20:00:00Z')).map((x) => [x.key, x.status])).toEqual(
      [['4am', 'pass'], ['7am', 'pass'], ['8:30am', 'pass'], ['friday-pm', 'pass']]);
  });
  it('on Tuesday Friday pm is not checked', () => {
    expect(checkRosters(allClaims('2026-12-01'), at('2026-12-01T20:00:00Z')).map((x) => x.key)).toEqual(['4am', '7am', '8:30am']);
  });
});

describe('REQ-665: database backup and restore drill', () => {
  const now = WED_NOON; // Wed 12-02 20:00 UTC = 12:00 PT
  const row = (last_ran_at, status = 'success', error_msg = null) => ({ last_ran_at, status, error_msg });
  const good = { 'db-backup': row('2026-12-02T10:30:00Z'), 'db-restore-drill': row('2026-12-01T11:50:00Z') };

  it("last night's backup and this month's drill pass", () => {
    expect(checkBackupRows(good, now)).toEqual([
      { id: 'backup', key: 'db-backup', status: 'pass', detail: 'Database backup success at 12/02, 02:30' },
      { id: 'backup', key: 'db-restore-drill', status: 'pass', detail: 'Restore drill passed at 12/01, 03:50' },
    ]);
  });
  it('a backup exactly 30 h old passes; 30 h and 1 s old fails', () => {
    expect(checkBackupRows({ ...good, 'db-backup': row('2026-12-01T14:00:00Z') }, now)[0].status).toBe('pass');
    expect(checkBackupRows({ ...good, 'db-backup': row('2026-12-01T13:59:59Z') }, now)[0])
      .toEqual({ id: 'backup', key: 'db-backup', status: 'fail', detail: 'Database backup last ran 12/01, 05:59, more than 30 h ago' });
  });
  it('a failed backup is a fail naming its error', () => {
    expect(checkBackupRows({ ...good, 'db-backup': row('2026-12-02T10:30:00Z', 'failure', 'public.payments: 3 rows at the last backup, 2 now') }, now)[0])
      .toEqual({ id: 'backup', key: 'db-backup', status: 'fail', detail: 'Database backup failure at 12/02, 02:30: public.payments: 3 rows at the last backup, 2 now' });
  });
  it('a failed backup with no error text says so', () => {
    expect(checkBackupRows({ ...good, 'db-backup': row('2026-12-02T10:30:00Z', 'failure') }, now)[0].detail)
      .toBe('Database backup failure at 12/02, 02:30: no error recorded');
  });
  it('a backup that never ran is a warn (it ages to a fail)', () => {
    expect(checkBackupRows({ 'db-restore-drill': good['db-restore-drill'] }, now)[0])
      .toEqual({ id: 'backup', key: 'db-backup', status: 'warn', detail: 'The database backup has never run' });
  });
  it('a drill exactly 35 days old passes; older is a warn', () => {
    expect(checkBackupRows({ ...good, 'db-restore-drill': row('2026-10-28T20:00:00Z') }, now)[1].status).toBe('pass');
    expect(checkBackupRows({ ...good, 'db-restore-drill': row('2026-10-28T19:59:59Z') }, now)[1])
      .toEqual({ id: 'backup', key: 'db-restore-drill', status: 'warn', detail: 'Restore drill last passed 10/28, 12:59, more than 35 days ago' });
  });
  it('a failed drill is a fail; one with no error text says so', () => {
    expect(checkBackupRows({ ...good, 'db-restore-drill': row('2026-12-01T11:50:00Z', 'failure') }, now)[1])
      .toEqual({ id: 'backup', key: 'db-restore-drill', status: 'fail', detail: 'Restore drill failure at 12/01, 03:50: no error recorded' });
  });
  it('a drill that never ran is a warn', () => {
    expect(checkBackupRows({ 'db-backup': good['db-backup'] }, now)[1])
      .toEqual({ id: 'backup', key: 'db-restore-drill', status: 'warn', detail: 'The restore drill has never run' });
  });
});

describe('nightly jobs', () => {
  const row = (last_ran_at, status = 'success') => ({ last_ran_at, status });
  const now = at('2026-12-03T02:00:00Z');
  it('a job that last ran exactly 26 h ago passes', () => {
    const out = checkNightly({ auth: row('2026-12-02T00:00:00Z'), schedule: row('2026-12-02T00:00:00Z'), detail: row('2026-12-02T00:00:00Z') }, now);
    expect(out.map((x) => x.status)).toEqual(['pass', 'pass', 'pass']);
  });
  it('a job that last ran more than 26 h ago is a fail', () => {
    const out = checkNightly({ auth: row('2026-12-01T23:59:59Z') }, now);
    expect(out[0]).toEqual({ id: 'nightly', key: 'auth', status: 'fail', detail: 'auth last ran 12/01, 15:59, more than 26 h ago' });
  });
  it('a job whose last run was not a success is a fail', () => {
    expect(checkNightly({ schedule: row('2026-12-02T20:00:00Z', 'failure') }, now)[1]).toEqual(
      { id: 'nightly', key: 'schedule', status: 'fail', detail: 'schedule failure at 12/02, 12:00' });
  });
  it('a job that never ran is a fail', () => {
    expect(checkNightly({}, now)[2]).toEqual({ id: 'nightly', key: 'detail', status: 'fail', detail: 'detail has never run' });
  });
});

describe('schedule run guards', () => {
  it('a tripped status guard is a fail', () => {
    expect(checkScheduleRun({ result: { statusGuardTripped: true, reconcile: { errors: 0 } } }).map((x) => [x.key, x.status])).toEqual([['status-guard', 'fail']]);
  });
  it('reconcile errors are a fail', () => {
    expect(checkScheduleRun({ result: { statusGuardTripped: false, reconcile: { errors: 2 } } })).toEqual(
      [{ id: 'schedule', key: 'reconcile-errors', status: 'fail', detail: 'Reconcile had 2 error(s)' }]);
  });
  it('no guard tripped and no errors passes', () => {
    expect(checkScheduleRun({ result: { statusGuardTripped: false, statusChanges: 5, reconcile: { errors: 0 } } })[0].status).toBe('pass');
  });
  it('no recorded result is a warn', () => {
    expect(checkScheduleRun(undefined)[0].status).toBe('warn');
  });
});

describe('booking-site session', () => {
  const now = WED_NOON;
  it('no row is a fail', () => { expect(checkSiteAccess(null, now)[0].status).toBe('fail'); });
  it('blocked and not cleared is a fail', () => {
    expect(checkSiteAccess({ blocked_at: '2026-12-02T01:00:00Z', blocked_reason: 'login page', cleared_at: null, session_expires_at: '2026-12-03T00:00:00Z' }, now)[0]).toEqual(
      { id: 'site-access', key: 'session', status: 'fail', detail: 'Blocked since 12/01, 17:00: login page' });
  });
  it('blocked then cleared, with a live session, passes', () => {
    expect(checkSiteAccess({ blocked_at: '2026-12-01T01:00:00Z', cleared_at: '2026-12-01T02:00:00Z', session_expires_at: '2026-12-03T00:00:00Z' }, now)[0].status).toBe('pass');
  });
  it('a session expiring exactly now is a warn', () => {
    expect(checkSiteAccess({ session_expires_at: now.toISOString() }, now)[0].status).toBe('warn');
  });
  it('no expiry is a warn', () => { expect(checkSiteAccess({}, now)[0].status).toBe('warn'); });
});

describe('detail queue', () => {
  it('a failed job is a fail, whatever else waits', () => {
    expect(checkQueue({ pending: 3, processing: 0, failed: 1 })).toEqual([{ id: 'queue', key: 'failed', status: 'fail', detail: '1 failed job(s)' }]);
  });
  it('a job still processing is a warn', () => {
    expect(checkQueue({ pending: 0, processing: 1, failed: 0 })[0].status).toBe('warn');
  });
  it('an empty queue passes', () => { expect(checkQueue({ pending: 0, processing: 0, failed: 0 })[0].status).toBe('pass'); });
});

describe('integration check', () => {
  const now = WED_NOON;
  it('no result in the last 26 h is a fail', () => {
    expect(checkIntegration([msg('integration-check', '2026-12-01T17:59:00Z', '✅ passed')], now)[0]).toEqual(
      { id: 'integration', key: 'ran', status: 'fail', detail: 'No Integration Check result in the last 26 h' });
  });
  it('only the latest result counts, whatever order the rows come in', () => {
    const out = checkIntegration([msg('integration-check', '2026-12-02T19:00:00Z', '✅ passed'), msg('integration-check', '2026-12-02T08:00:00Z', '⚠️ issues\n• one')], now);
    expect(out).toEqual([{ id: 'integration', key: 'latest', status: 'pass', detail: 'Passed at 12/02, 11:00' }]);
  });
  it('each issue line of a failed check is its own warn, keyed by the line', () => {
    const out = checkIntegration([msg('integration-check', '2026-12-02T19:00:00Z', '⚠️ issues (12/2)\nDaytime:\n• Daytime missing from DB: Rex (A1)\n• Unknown dog name in DB: B2')], now);
    expect(out.map((x) => [x.key, x.status])).toEqual([['Daytime missing from DB: Rex (A1)', 'warn'], ['Unknown dog name in DB: B2', 'warn']]);
  });
  it('a failed check with no issue lines is one warn', () => {
    expect(checkIntegration([msg('integration-check', '2026-12-02T19:00:00Z', '⚠️ broke')], now).map((x) => x.status)).toEqual(['warn']);
  });
});

describe('rates: the check uses pay\'s rule (#312)', () => {
  const upcoming = (extra) => boarding('A1', 'd1', '2026-12-10', '2026-12-12', extra);
  it('a booking price of 0 fails even when the dog has a rate, because pay counts $0', () => {
    expect(checkRates([upcoming({ night_rate: 0, dog_night_rate: 55 })], WED_NOON)).toEqual(
      [{ id: 'rate', key: 'A1', status: 'fail', detail: "A1 has a night rate of 0 on the booking: pay counts $0 (the dog's rate is not used)" }]);
  });
  it('no booking price and a dog rate passes: pay uses the dog\'s rate', () => {
    expect(checkRates([upcoming({ night_rate: null, dog_night_rate: 55 })], WED_NOON)[0].status).toBe('pass');
  });
  it('a booking price of 0 and no dog rate is "no night rate"', () => {
    expect(checkRates([upcoming({ night_rate: 0, dog_night_rate: 0 })], WED_NOON)[0].detail).toBe('A1 has no night rate');
  });
  it('no booking price and a dog rate of 0 is "no night rate"', () => {
    expect(checkRates([upcoming({ night_rate: null, dog_night_rate: 0 })], WED_NOON)[0].detail).toBe('A1 has no night rate');
  });
  it('a booking price wins over a dog rate of 0', () => {
    expect(checkRates([upcoming({ night_rate: 45, dog_night_rate: 0 })], WED_NOON)[0].status).toBe('pass');
  });
  it('a numeric rate read back as text counts the same', () => {
    expect(checkRates([upcoming({ night_rate: '0.00', dog_night_rate: '55.00' })], WED_NOON)[0].status).toBe('fail');
    expect(checkRates([upcoming({ night_rate: '60.00', dog_night_rate: null })], WED_NOON)[0].status).toBe('pass');
  });
  it('payRate: the booking price, else the dog rate, else 0', () => {
    expect(payRate({ night_rate: 70, dog_night_rate: 55 })).toBe(70);
    expect(payRate({ night_rate: 0, dog_night_rate: 55 })).toBe(0);
    expect(payRate({ night_rate: null, dog_night_rate: 55 })).toBe(55);
    expect(payRate({ night_rate: undefined, dog_night_rate: 55 })).toBe(55);
  });
  it('pay and the check share one nightRate function, so the rule can\'t drift', () => {
    expect(payNightRate).toBe(sharedNightRate);
  });
});

describe('integration check: runs that send no message (#422)', () => {
  // cron_health 'integration-check', written after the run's report (if any)
  const beat = (last_ran_at, passed, status = 'success') => ({ last_ran_at, status, result: { passed, issues: passed ? 0 : 1, reported: !passed } });
  it('a passing run that sent nothing counts as a pass', () => {
    expect(checkIntegration([], WED_NOON, beat('2026-12-02T16:30:00Z', true))).toEqual(
      [{ id: 'integration', key: 'latest', status: 'pass', detail: 'Passed at 12/02, 08:30' }]);
  });
  it('a silent pass after a stale message still counts as a pass', () => {
    const m = [msg('integration-check', '2026-12-01T08:00:00Z', '⚠️ issues\n• old')];
    expect(checkIntegration(m, WED_NOON, beat('2026-12-02T16:30:00Z', true))[0].status).toBe('pass');
  });
  it('a silent pass newer than an issues report: the latest run passed', () => {
    const m = [msg('integration-check', '2026-12-02T08:00:00Z', '⚠️ issues\n• Unknown dog name in DB: B2')];
    expect(checkIntegration(m, WED_NOON, beat('2026-12-02T16:30:00Z', true))).toEqual(
      [{ id: 'integration', key: 'latest', status: 'pass', detail: 'Passed at 12/02, 08:30' }]);
  });
  it('an issues report newer than a passing run: the issues stand', () => {
    const m = [msg('integration-check', '2026-12-02T19:00:00Z', '⚠️ issues\n• Unknown dog name in DB: B2')];
    expect(checkIntegration(m, WED_NOON, beat('2026-12-02T16:30:00Z', true))).toEqual(
      [{ id: 'integration', key: 'Unknown dog name in DB: B2', status: 'warn', detail: 'Unknown dog name in DB: B2 (at 12/02, 11:00)' }]);
  });
  it('a passing run at the same moment as an issues report is not newer: the issues stand', () => {
    const m = [msg('integration-check', '2026-12-02T16:30:00Z', '⚠️ issues\n• x')];
    expect(checkIntegration(m, WED_NOON, beat('2026-12-02T16:30:00Z', true))[0].status).toBe('warn');
  });
  it('a run that found issues is decided by its report, not its row', () => {
    const m = [msg('integration-check', '2026-12-02T16:29:00Z', '⚠️ issues\n• Daytime missing from DB: Rex (A1)')];
    expect(checkIntegration(m, WED_NOON, beat('2026-12-02T16:30:00Z', false))).toEqual(
      [{ id: 'integration', key: 'Daytime missing from DB: Rex (A1)', status: 'warn', detail: 'Daytime missing from DB: Rex (A1) (at 12/02, 08:29)' }]);
  });
  it('a passing run more than 26 h old is no result', () => {
    expect(checkIntegration([], WED_NOON, beat('2026-12-01T17:59:00Z', true))).toEqual(
      [{ id: 'integration', key: 'ran', status: 'fail', detail: 'No Integration Check result in the last 26 h' }]);
  });
  it('a passing run exactly 26 h old still counts', () => {
    expect(checkIntegration([], WED_NOON, beat('2026-12-01T18:00:00Z', true))[0].status).toBe('pass');
  });
  it('a failed run row is not a pass', () => {
    expect(checkIntegration([], WED_NOON, beat('2026-12-02T16:30:00Z', true, 'failure'))[0].status).toBe('fail');
  });
  it('a row with no result is not a pass', () => {
    expect(checkIntegration([], WED_NOON, { last_ran_at: '2026-12-02T16:30:00Z', status: 'success', result: null })[0].status).toBe('fail');
  });
  it('no row and no message is a fail, as before', () => {
    expect(checkIntegration([], WED_NOON, undefined)[0].status).toBe('fail');
  });
  it('the whole check reads the integration-check cron_health row', () => {
    const snap = {
      cronRows: { 'integration-check': beat('2026-12-02T16:30:00Z', true) },
      siteAccess: null, queue: { pending: 0, processing: 0, failed: 0 },
      messages: [], boardings: [], statusChanges: [], livePayments: 0,
    };
    expect(evaluate(snap, WED_NOON).filter((r) => r.id === 'integration')).toEqual(
      [{ id: 'integration', key: 'latest', status: 'pass', detail: 'Passed at 12/02, 08:30' }]);
  });
});

describe('sync reconcile reports', () => {
  const stillOpens = (ids) => `🗑️ removed bookings\n• ${ids.length} booking(s) missing from this week's and next week's pages, but their page still opens (not cancelled; the schedule reader may be missing bookings): ${ids.join(', ')}`;
  it('each booking whose page still opens is a warn keyed by its ID', () => {
    expect(checkReconcile([msg('sync-reconcile', '2026-12-02T00:15:00Z', stillOpens(['AAA11111', 'BBB22222']))])).toEqual([
      { id: 'still-opens', key: 'AAA11111', status: 'warn', detail: 'AAA11111 is missing from the schedule but its page still opens' },
      { id: 'still-opens', key: 'BBB22222', status: 'warn', detail: 'BBB22222 is missing from the schedule but its page still opens' },
    ]);
  });
  it('the same booking in two messages counts once', () => {
    const m = [msg('sync-reconcile', '2026-12-01T00:15:00Z', stillOpens(['AAA11111'])), msg('sync-reconcile', '2026-12-02T00:15:00Z', stillOpens(['AAA11111']))];
    expect(checkReconcile(m)).toHaveLength(1);
  });
  it('a "Not applied" line is a warn', () => {
    expect(checkReconcile([msg('sync-reconcile', '2026-12-02T00:15:00Z', 'x\n• Not applied: 4 bookings would leave pay')])[0].status).toBe('warn');
  });
  it('any other line is info', () => {
    expect(checkReconcile([msg('sync-reconcile', '2026-12-02T00:15:00Z', 'x\n• Cancelled AAA11111: declined on the booking site')])[0].status).toBe('info');
  });
  it('other jobs are not reconcile reports', () => {
    expect(checkReconcile([msg('ops-watch', '2026-12-02T00:15:00Z', stillOpens(['AAA11111']))])).toEqual([]);
  });
});

describe('alerts to Kate', () => {
  it('an alert is a warn keyed by job and text with digits ignored', () => {
    const a = checkAlerts([msg('ops-watch', '2026-12-01T17:36:00Z', '⚠️ ops watch\n• Workflow gmail-monitor: last success 9h ago (limit 3h)')]);
    const b = checkAlerts([msg('ops-watch', '2026-12-02T17:36:00Z', '⚠️ ops watch\n• Workflow gmail-monitor: last success 11h ago (limit 3h)')]);
    expect(a[0].status).toBe('warn');
    expect(a[0].key).toBe('ops-watch:Workflow gmail-monitor: last success #h ago (limit #h)');
    expect(b[0].key).toBe(a[0].key);
  });
  it('a roster send is not an alert', () => {
    expect(checkAlerts([msg('notify-4am', '2026-12-02T12:28:00Z', '')])).toEqual([]);
  });
  it('an alert with no bullet lines is keyed by its first line', () => {
    expect(checkAlerts([msg('cron-health-check', '2026-12-02T08:25:00Z', "The 7am roster didn't run on 2026-11-30\nmore")])[0].key)
      .toBe("cron-health-check:The #am roster didn't run on #-#-#");
  });
});

describe('same-dog overlaps', () => {
  it('two live boardings of one dog that overlap are a fail', () => {
    expect(checkOverlaps([boarding('A1', 'd1', '2026-12-01', '2026-12-05'), boarding('A2', 'd1', '2026-12-04', '2026-12-08')])).toEqual(
      [{ id: 'overlap', key: 'A1+A2', status: 'fail', detail: 'A1 and A2 overlap for the same dog' }]);
  });
  it('one leaving as the next arrives is not an overlap', () => {
    expect(checkOverlaps([boarding('A1', 'd1', '2026-12-01', '2026-12-05'), boarding('A2', 'd1', '2026-12-05', '2026-12-08')])[0].status).toBe('pass');
  });
  it('different dogs on the same dates are not an overlap', () => {
    expect(checkOverlaps([boarding('A1', 'd1', '2026-12-01', '2026-12-05'), boarding('A2', 'd2', '2026-12-01', '2026-12-05')])[0]).toEqual(
      { id: 'overlap', key: 'none', status: 'pass', detail: '2 live boardings, no same-dog overlap' });
  });
});

describe('rates', () => {
  it('a boarding departing today with no rate anywhere is a fail', () => {
    expect(checkRates([boarding('A1', 'd1', '2026-11-30', '2026-12-02', { night_rate: null, dog_night_rate: null })], WED_NOON)).toEqual(
      [{ id: 'rate', key: 'A1', status: 'fail', detail: 'A1 has no night rate' }]);
  });
  it('a zero booking rate with no dog rate is a fail', () => {
    expect(checkRates([boarding('A1', 'd1', '2026-12-10', '2026-12-12', { night_rate: 0, dog_night_rate: null })], WED_NOON)[0].status).toBe('fail');
  });
  it('a rate on the dog alone is enough', () => {
    expect(checkRates([boarding('A1', 'd1', '2026-12-10', '2026-12-12', { night_rate: null, dog_night_rate: 55 })], WED_NOON)[0].status).toBe('pass');
  });
  it('a boarding that departed yesterday is not checked', () => {
    expect(checkRates([boarding('A1', 'd1', '2026-11-28', '2026-12-01', { night_rate: null, dog_night_rate: null })], WED_NOON)[0].status).toBe('pass');
  });
});

describe('requests', () => {
  it('a request arriving today is a warn', () => {
    expect(checkRequests([boarding('R1', 'd1', '2026-12-02', '2026-12-04', { booking_status: 'pending' })], WED_NOON)).toEqual(
      [{ id: 'request', key: 'R1', status: 'warn', detail: 'R1 arrived 2026-12-02 and is still a request' }]);
  });
  it('tomorrow is San Francisco tomorrow: 21:00 PT on 12-02 a 12-03 arrival is still upcoming', () => {
    expect(checkRequests([boarding('R1', 'd1', '2026-12-03', '2026-12-04', { booking_status: 'pending' })], at('2026-12-03T05:00:00Z'))[0].status).toBe('info');
  });
  it('a confirmed booking is not a request', () => {
    expect(checkRequests([boarding('A1', 'd1', '2026-12-01', '2026-12-04')], WED_NOON)).toEqual([]);
  });
});

describe('changes and payments', () => {
  it('each status change and the live payment count are info', () => {
    const out = checkChanges([{ external_id: 'A1', old_status: 'pending', new_status: 'declined', source: 'sweep', seen_at: '2026-12-02T00:15:00Z' }], 2);
    expect(out).toEqual([
      { id: 'status-change', key: 'A1:2026-12-02T00:15:00Z', status: 'info', detail: 'A1 pending → declined (sweep, 12/01, 16:15)' },
      { id: 'payments', key: 'live', status: 'info', detail: '2 live payment(s)' },
    ]);
  });
});

describe('aging warnings', () => {
  const warn = { id: 'still-opens', key: 'A1', status: 'warn', detail: 'A1 still opens' };
  const prev = (firstSeen, status = 'warn') => ({ results: [{ ...warn, status, firstSeen }] });
  it('a new warning is first seen now', () => {
    expect(ageResults([warn], null, WED_NOON)).toEqual([{ ...warn, firstSeen: '2026-12-02T20:00:00.000Z' }]);
  });
  it('a warning first seen 47 h 59 m ago stays a warn and keeps its first sighting', () => {
    expect(ageResults([warn], prev('2026-11-30T20:01:00.000Z'), WED_NOON)).toEqual([{ ...warn, firstSeen: '2026-11-30T20:01:00.000Z' }]);
  });
  it('a warning first seen 48 h ago becomes a fail that says since when', () => {
    expect(ageResults([warn], prev('2026-11-30T20:00:00.000Z'), WED_NOON)).toEqual([{
      ...warn, status: 'fail', aged: true, firstSeen: '2026-11-30T20:00:00.000Z',
      detail: 'A1 still opens (warning open since 11/30, 12:00, 48 h or more)',
    }]);
  });
  it('a warning that was a fail last run keeps that first sighting', () => {
    expect(ageResults([warn], prev('2026-11-25T00:00:00.000Z', 'fail'), WED_NOON)[0].status).toBe('fail');
  });
  it('a warning that passed last run starts again now', () => {
    expect(ageResults([warn], { results: [{ ...warn, status: 'pass' }] }, WED_NOON)[0].firstSeen).toBe('2026-12-02T20:00:00.000Z');
  });
  it('a warning about another key does not carry over', () => {
    expect(ageResults([warn], { results: [{ ...warn, key: 'B2', firstSeen: '2026-11-01T00:00:00.000Z' }] }, WED_NOON)[0].status).toBe('warn');
  });
  it('a fail keeps its first sighting but is not changed', () => {
    const fail = { id: 'queue', key: 'failed', status: 'fail', detail: '1 failed job(s)' };
    expect(ageResults([fail], { results: [{ ...fail, firstSeen: '2026-11-01T00:00:00.000Z' }] }, WED_NOON)).toEqual([{ ...fail, firstSeen: '2026-11-01T00:00:00.000Z' }]);
  });
  it('pass and info carry no first sighting', () => {
    const pass = { id: 'queue', key: 'depth', status: 'pass', detail: 'Queue empty' };
    const info = { id: 'payments', key: 'live', status: 'info', detail: '0' };
    expect(ageResults([pass, info], null, WED_NOON)).toEqual([pass, info]);
  });
});

describe('summary and exit code', () => {
  it('counts each status and exits 1 when anything failed', () => {
    expect(summarize([{ status: 'pass' }, { status: 'fail' }, { status: 'warn' }, { status: 'warn' }])).toEqual(
      { counts: { pass: 1, info: 0, warn: 2, fail: 1 }, exitCode: 1 });
  });
  it('exits 0 with warnings only', () => {
    expect(summarize([{ status: 'warn' }, { status: 'info' }]).exitCode).toBe(0);
  });
});

describe('bullet lines', () => {
  it('reads only lines starting with a bullet, trimmed', () => {
    expect(bulletLines('head\n  • one \nplain\n•two')).toEqual(['one', 'two']);
  });
  it('an empty message has none', () => { expect(bulletLines(null)).toEqual([]); });
});

describe('one snapshot, every check', () => {
  it('a healthy day has no fail and no warn', () => {
    const snap = {
      cronRows: {
        ...allClaims('2026-12-02'),
        auth: { last_ran_at: '2026-12-02T00:37:00Z', status: 'success' },
        schedule: { last_ran_at: '2026-12-02T00:15:00Z', status: 'success', result: { statusGuardTripped: false, statusChanges: 0, reconcile: { errors: 0 } } },
        detail: { last_ran_at: '2026-12-02T00:50:00Z', status: 'success' },
        'db-backup': { last_ran_at: '2026-12-02T10:30:00Z', status: 'success' },
        'db-restore-drill': { last_ran_at: '2026-12-01T11:50:00Z', status: 'success' },
      },
      siteAccess: { session_expires_at: '2026-12-03T06:00:00Z' },
      queue: { pending: 0, processing: 0, failed: 0 },
      messages: [msg('integration-check', '2026-12-02T19:00:00Z', '✅ passed'), msg('notify-4am', '2026-12-02T12:28:00Z', '')],
      boardings: [boarding('A1', 'd1', '2026-12-01', '2026-12-05')],
      statusChanges: [],
      livePayments: 0,
    };
    const { counts, exitCode } = summarize(evaluate(snap, WED_NOON));
    // 3 rosters + 3 nightly + backup + drill + schedule + session + queue + integration + overlap + rates = 14
    expect(counts).toEqual({ pass: 14, info: 1, warn: 0, fail: 0 });
    expect(exitCode).toBe(0);
  });
});

describe('gaps found by the mutation run', () => {
  it.each([['Mon', '2026-11-30'], ['Tue', '2026-12-01'], ['Thu', '2026-12-03'], ['Fri', '2026-12-04']])('the 4am roster is due on %s', (_day, date) => {
    expect(rosterWindowsDue(at(`${date}T16:00:00Z`)).windows).toEqual(['4am', '7am']);
  });
  it('a claim row with no result is a fail, not a crash', () => {
    expect(checkRosters({ 'notify-4am-claim': { status: 'success', result: null } }, at('2026-12-02T15:00:00Z'))[0].status).toBe('fail');
  });
  it('a schedule result without reconcile counts passes, with 0 changes when none recorded', () => {
    expect(checkScheduleRun({ result: { statusGuardTripped: false } })).toEqual(
      [{ id: 'schedule', key: 'guards', status: 'pass', detail: '0 status change(s), guard not tripped' }]);
  });
  it('an Integration Check exactly 26 h old still counts', () => {
    expect(checkIntegration([msg('integration-check', '2026-12-01T18:00:00Z', '✅ passed')], WED_NOON)[0].status).toBe('pass');
  });
  it('a newer message from another job is not an Integration Check result', () => {
    const m = [msg('integration-check', '2026-12-02T08:00:00Z', '✅ passed'), msg('ops-watch', '2026-12-02T19:00:00Z', '⚠️ ops\n• x')];
    expect(checkIntegration(m, WED_NOON)).toEqual([{ id: 'integration', key: 'latest', status: 'pass', detail: 'Passed at 12/02, 00:00' }]);
  });
  it('a failed check with no issue lines shows the start of its text', () => {
    expect(checkIntegration([msg('integration-check', '2026-12-02T19:00:00Z', '⚠️ broke')], WED_NOON)[0]).toEqual(
      { id: 'integration', key: 'latest', status: 'warn', detail: 'Issues at 12/02, 11:00: ⚠️ broke' });
  });
  it('a trailing comma in the ID list adds no empty booking', () => {
    const line = "x\n• 1 booking(s) missing from this week's and next week's pages, but their page still opens: AAA11111,";
    expect(checkReconcile([msg('sync-reconcile', '2026-12-02T00:15:00Z', line)]).map((r) => r.key)).toEqual(['AAA11111']);
  });
  it.each(['cron-health-check', 'ops-watch', 'notify-alert', 'notify-4am-alert', 'sync-detail', 'site-access'])('a %s message is an alert', (job) => {
    expect(checkAlerts([msg(job, '2026-12-02T08:25:00Z', 'something wrong')])).toEqual(
      [{ id: 'alert', key: `${job}:something wrong`, status: 'warn', detail: `${job} at 12/02, 00:25: something wrong` }]);
  });
  it('the earlier boarding listed second still overlaps', () => {
    expect(checkOverlaps([boarding('A2', 'd1', '2026-12-04', '2026-12-08'), boarding('A1', 'd1', '2026-12-01', '2026-12-05')])[0].key).toBe('A2+A1');
  });
  it('a boarding that arrives as the other leaves, listed first, is not an overlap', () => {
    expect(checkOverlaps([boarding('A2', 'd1', '2026-12-05', '2026-12-08'), boarding('A1', 'd1', '2026-12-01', '2026-12-05')])[0].status).toBe('pass');
  });
  it('a rate on the booking alone is enough', () => {
    expect(checkRates([boarding('A1', 'd1', '2026-12-10', '2026-12-12', { night_rate: 60, dog_night_rate: null })], WED_NOON)).toEqual(
      [{ id: 'rate', key: 'all', status: 'pass', detail: 'Every current and upcoming boarding has a rate' }]);
  });
});

describe('detail lines read right', () => {
  it.each([
    ['nightly pass', 'nightly', 'auth', () => checkNightly({ auth: { last_ran_at: '2026-12-02T00:37:00Z', status: 'success' } }, WED_NOON)[0], 'auth success at 12/01, 16:37'],
    ['schedule guard', 'schedule', 'status-guard', () => checkScheduleRun({ result: { statusGuardTripped: true } })[0], 'The status guard tripped: status changes were not applied'],
    ['no schedule result', 'schedule', 'result', () => checkScheduleRun(null)[0], 'No schedule result recorded'],
    ['no session row', 'site-access', 'session', () => checkSiteAccess(null, WED_NOON)[0], 'No site_access row'],
    ['blocked, no reason', 'site-access', 'session', () => checkSiteAccess({ blocked_at: '2026-12-02T01:00:00Z' }, WED_NOON)[0], 'Blocked since 12/01, 17:00: no reason'],
    ['expired session', 'site-access', 'session', () => checkSiteAccess({ session_expires_at: '2026-12-01T00:00:00Z' }, WED_NOON)[0], 'The session has expired (the nightly auth job refreshes it)'],
    ['live session', 'site-access', 'session', () => checkSiteAccess({ session_expires_at: '2026-12-03T06:37:00Z' }, WED_NOON)[0], 'Not blocked, session good until 12/02, 22:37'],
    ['queue waiting', 'queue', 'waiting', () => checkQueue({ pending: 2, processing: 1, failed: 0 })[0], '2 pending, 1 processing'],
    ['queue empty', 'queue', 'depth', () => checkQueue({ pending: 0, processing: 0, failed: 0 })[0], 'Queue empty'],
    ['integration issue', 'integration', 'Unknown dog name in DB: B2', () => checkIntegration([msg('integration-check', '2026-12-02T19:00:00Z', '⚠️\n• Unknown dog name in DB: B2')], WED_NOON)[0], 'Unknown dog name in DB: B2 (at 12/02, 11:00)'],
    ['not applied', 'reconcile', 'Not applied: # bookings would leave pay', () => checkReconcile([msg('sync-reconcile', '2026-12-02T00:15:00Z', 'x\n• Not applied: 4 bookings would leave pay')])[0], 'Not applied: 4 bookings would leave pay'],
    ['reconcile action', 'reconcile', '2026-12-02T00:15:00Z:Cancelled A1', () => checkReconcile([msg('sync-reconcile', '2026-12-02T00:15:00Z', 'x\n• Cancelled A1')])[0], 'Cancelled A1'],
    ['request upcoming', 'request', 'R1', () => checkRequests([boarding('R1', 'd1', '2026-12-24', '2026-12-27', { booking_status: 'pending' })], WED_NOON)[0], 'R1 is a request, arrives 2026-12-24'],
  ])('%s', (_name, id, key, run, detail) => {
    const r = run();
    expect([r.id, r.key, r.detail]).toEqual([id, key, detail]);
  });
  it('a failed roster with no recorded error says so', () => {
    const rows = { 'notify-4am-claim': claim('2026-12-02', 'failure') };
    expect(checkRosters(rows, at('2026-12-02T15:00:00Z')).find((x) => x.key === '4am')).toEqual(
      { id: 'roster', key: '4am', status: 'fail', detail: 'The 4am roster failure on 2026-12-02: no error recorded' });
  });
  it('a nightly job that failed within 26 h is keyed by its name', () => {
    const r = checkNightly({ auth: { last_ran_at: '2026-12-02T00:37:00Z', status: 'failure' } }, WED_NOON)[0];
    expect([r.id, r.key]).toEqual(['nightly', 'auth']);
  });
  it('an alert with no text is keyed by its job alone', () => {
    expect(checkAlerts([msg('ops-watch', '2026-12-02T17:36:00Z', null)])[0].key).toBe('ops-watch:');
  });
  it('a long failed check shows its first 160 characters', () => {
    const text = 'x'.repeat(300);
    expect(checkIntegration([msg('integration-check', '2026-12-02T19:00:00Z', text)], WED_NOON)[0].detail).toBe(`Issues at 12/02, 11:00: ${'x'.repeat(160)}`);
  });
  it('a long alert shows its first 200 characters', () => {
    expect(checkAlerts([msg('ops-watch', '2026-12-02T17:36:00Z', 'y'.repeat(300))])[0].detail).toBe(`ops-watch at 12/02, 09:36: ${'y'.repeat(200)}`);
  });
  it('a reconcile action is keyed by its message time and line', () => {
    expect(checkReconcile([msg('sync-reconcile', '2026-12-02T00:15:00Z', 'x\n• Cancelled A1')])[0].key).toBe('2026-12-02T00:15:00Z:Cancelled A1');
  });
  it('an alert with bullet lines joins them', () => {
    expect(checkAlerts([msg('ops-watch', '2026-12-02T17:36:00Z', 'head\n• one\n• two')])[0].key).toBe('ops-watch:one / two');
  });
});

describe('review fixes: problems the sync reports are not info', () => {
  const rec = (line) => checkReconcile([msg('sync-reconcile', '2026-12-02T00:15:00Z', `x\n• ${line}`)])[0];
  it.each([
    'Status unknown, not counted in pay until mapped: A1 (code 9)',
    'Two different calendar codes in one scan, status not changed: A1',
    'Reconciliation stopped: the bookings to check couldn\'t be read (timeout)',
    'Reconciliation skipped: 40 bookings missing from the schedule (more than 10), none opened',
    'Past-request check stopped: the requests to check couldn\'t be read (timeout)',
    '2 error(s) while checking: see the schedule cron\'s log',
    '1 error(s) reading booking statuses: see the schedule cron\'s log',
    '3 error(s) in the past-request check: see the schedule cron\'s log',
  ])('"%s" is a warn', (line) => {
    expect(rec(line).status).toBe('warn');
  });
  it('a problem line is keyed with numbers ignored, so it ages night to night', () => {
    expect(rec('2 error(s) while checking: see the log').key).toBe(rec('15 error(s) while checking: see the log').key);
  });
  it('a cancelled booking whose title holds problem words is info', () => {
    expect(rec('Cancelled A1 "Status unknown, Request R9 x was never confirmed" (Rex), 11/24 → 11/28, 1 dog(s): declined on the booking site').status).toBe('info');
  });
  it('a request that started but is still Requested is a warn keyed by its ID', () => {
    expect(rec('Request R1 (12/3 → 12/4) has started but is still Requested on the site: not counted in pay until the site shows it in progress or completed')).toMatchObject(
      { id: 'request-out', key: 'R1', status: 'warn' });
  });
  it('a request never confirmed is a warn keyed by its ID', () => {
    expect(rec('Request R2 (11/20 → 11/29) was never confirmed on the site: left out of pay. Fix it on the booking site if the dog stayed')).toMatchObject(
      { id: 'request-out', key: 'R2', status: 'warn' });
  });
  it('the same request in two messages counts once', () => {
    const line = 'x\n• Request R1 (12/3 → 12/4) has started but is still Requested on the site: not counted';
    expect(checkReconcile([msg('sync-reconcile', '2026-12-01T00:15:00Z', line), msg('sync-reconcile', '2026-12-02T00:15:00Z', line)])).toHaveLength(1);
  });
  it.each(['Now counted in pay: A1', 'No longer counted in pay: A1', "2 past request(s) wait for tomorrow's check"])('"%s" is info', (line) => {
    expect(rec(line).status).toBe('info');
  });
});

describe('review fixes: alert jobs follow ops-watch', () => {
  it('the daytime refresh alert is an alert', () => {
    expect(checkAlerts([msg('notify-refresh-alert', '2026-12-02T12:05:00Z', 'refresh failed')])[0].status).toBe('warn');
  });
  it.each(['integration-check', 'sync-reconcile', 'gmail-monitor', 'send-question'])('%s is not read as an alert', (job) => {
    expect(checkAlerts([msg(job, '2026-12-02T12:05:00Z', 'x')])).toEqual([]);
  });
});

describe('review fixes: a schedule run that did not do its work', () => {
  it('a run that stopped at a blocked site is a warn, not a pass', () => {
    expect(checkScheduleRun({ result: { action: 'site_blocked' } })).toEqual(
      [{ id: 'schedule', key: 'action', status: 'warn', detail: 'The schedule run ended early: site_blocked' }]);
  });
  it('a run that found no bookings is a warn', () => {
    expect(checkScheduleRun({ result: { found: 0, statusGuardTripped: false } })).toEqual(
      [{ id: 'schedule', key: 'found', status: 'warn', detail: 'The schedule run found no bookings' }]);
  });
  it('a skipped reconcile is a warn with its reason', () => {
    expect(checkScheduleRun({ result: { found: 5, statusGuardTripped: false, reconcile: { skipped: 'Reconciliation skipped: too many' } } })).toEqual(
      [{ id: 'schedule', key: 'reconcile-skipped', status: 'warn', detail: 'Reconciliation skipped: too many' }]);
  });
  it('no status guard result is a warn', () => {
    expect(checkScheduleRun({ result: { found: 5 } })).toEqual(
      [{ id: 'schedule', key: 'status-guard', status: 'warn', detail: 'No status guard result: booking statuses may not have been read' }]);
  });
});

describe('review fixes: statuses that never count', () => {
  it('a declined boarding is not an overlap', () => {
    expect(checkOverlaps([boarding('A1', 'd1', '2026-12-01', '2026-12-05'), boarding('A2', 'd1', '2026-12-02', '2026-12-04', { booking_status: 'declined' })])[0].status).toBe('pass');
  });
  it('a canceled boarding needs no rate', () => {
    expect(checkRates([boarding('A1', 'd1', '2026-12-10', '2026-12-12', { booking_status: 'canceled', night_rate: null, dog_night_rate: null })], WED_NOON)[0].status).toBe('pass');
  });
  it('two requests for the same dog and dates overlap (a duplicate request)', () => {
    const p = { booking_status: 'pending' };
    expect(checkOverlaps([boarding('A1', 'd1', '2026-11-24', '2026-11-28', p), boarding('A2', 'd1', '2026-11-24', '2026-11-28', p)])[0].status).toBe('fail');
  });
  it('a request with no rate is a fail (it counts once confirmed)', () => {
    expect(checkRates([boarding('A1', 'd1', '2026-12-10', '2026-12-12', { booking_status: 'pending', night_rate: null, dog_night_rate: null })], WED_NOON)[0].status).toBe('fail');
  });
  it('an upcoming boarding with an unknown status is a warn', () => {
    expect(checkUnknownStatus([boarding('U1', 'd1', '2026-12-10', '2026-12-12', { booking_status: 'unknown' })], WED_NOON)).toEqual(
      [{ id: 'unknown-status', key: 'U1', status: 'warn', detail: 'U1 has an unknown status on the booking site: not counted in pay' }]);
  });
  it('an unknown status on a stay that ended yesterday is not flagged', () => {
    expect(checkUnknownStatus([boarding('U1', 'd1', '2026-11-28', '2026-12-01', { booking_status: 'unknown' })], WED_NOON)).toEqual([]);
  });
  it('an unknown status ending today is flagged', () => {
    expect(checkUnknownStatus([boarding('U1', 'd1', '2026-11-28', '2026-12-02', { booking_status: 'unknown' })], WED_NOON)).toHaveLength(1);
  });
  it('a confirmed boarding is not an unknown status', () => {
    expect(checkUnknownStatus([boarding('A1', 'd1', '2026-12-10', '2026-12-12')], WED_NOON)).toEqual([]);
  });
});

describe('review fixes: aging', () => {
  it('a previous warn without a first sighting starts now', () => {
    const warn = { id: 'still-opens', key: 'A1', status: 'warn', detail: 'x' };
    expect(ageResults([warn], { results: [{ ...warn }] }, WED_NOON)[0].firstSeen).toBe('2026-12-02T20:00:00.000Z');
  });
});

describe('previous workday', () => {
  it("Monday's previous workday is Friday, with Friday pm", () => {
    expect(previousWorkday(at('2026-11-30T20:00:00Z'))).toEqual({ date: '2026-11-27', windows: ['4am', '7am', '8:30am', 'friday-pm'] });
  });
  it("Wednesday's previous workday is Tuesday", () => {
    expect(previousWorkday(WED_NOON)).toEqual({ date: '2026-12-01', windows: ['4am', '7am', '8:30am'] });
  });
  it('late evening San Francisco time is still that day: 23:30 PT Wednesday looks back to Tuesday', () => {
    expect(previousWorkday(at('2026-12-03T07:30:00Z')).date).toBe('2026-12-01');
  });
});
