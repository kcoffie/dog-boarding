/**
 * The daily check on a schedule (#413). Expected values come from REQ-662's "Scheduled runs"
 * acceptance criteria and Kate's decisions in docs/specs/413-scheduled-daily-check-design-note.md.
 * @requirements REQ-662
 *
 * The history file's text and the previous run are the boundaries; names and IDs are synthetic.
 */
import { describe, it, expect } from 'vitest';
import {
  latestEntry, carryForward, newFails, scheduledAlert, heartbeat, finishRun, runEvent, ageResults, checkAlerts, EXIT, ALERT_LINES, ALERT_LINE_CHARS,
} from '../lib/dailyCheck.js';

const r = (id, key, status, detail = `${id} ${key}`, extra = {}) => ({ id, key, status, detail, ...extra });
const entry = (at, results = []) => ({ at, counts: {}, results, metrics: { mutation: null } });
const line = (e) => JSON.stringify(e);

describe('the newest run in the history', () => {
  it('is the latest "at", not the last line (a union merge can put an older run last)', () => {
    const text = [line(entry('2026-12-03T17:37:00Z')), line(entry('2026-12-04T17:37:00Z')), line(entry('2026-12-03T19:00:00Z'))].join('\n');
    expect(latestEntry(text).at).toBe('2026-12-04T17:37:00Z');
  });
  it('blank lines and Windows line ends are skipped', () => {
    expect(latestEntry(`\r\n${line(entry('2026-12-03T17:37:00Z'))}\r\n  \r\n\t\n`).at).toBe('2026-12-03T17:37:00Z');
  });
  it('an empty history = no previous run', () => {
    expect(latestEntry('')).toBeNull();
    expect(latestEntry('\n\n')).toBeNull();
  });
  it('a line that is not JSON stops the check, naming the line', () => {
    let err;
    try { latestEntry(`${line(entry('2026-12-03T17:37:00Z'))}\n{broken`); } catch (e) { err = e; }
    expect(err.message).toMatch(/^history line 2 isn't valid JSON \(.+\): fix or remove it$/);
    expect(err.cause).toBeInstanceOf(SyntaxError);
  });
  it('a line with no valid "at" stops the check, naming the line', () => {
    for (const bad of ['{}', '{"at":5}', '{"at":"never"}', 'null']) {
      expect(() => latestEntry(`${line(entry('2026-12-03T17:37:00Z'))}\n${bad}`)).toThrow('history line 2 has no valid "at"');
    }
  });
  it('two runs at the same time: the first one read is kept', () => {
    const a = { ...entry('2026-12-03T17:37:00Z'), tag: 'a' };
    const b = { ...entry('2026-12-03T17:37:00Z'), tag: 'b' };
    expect(latestEntry(`${line(a)}\n${line(b)}`).tag).toBe('a');
  });
});

describe('a check skipped this run keeps its previous results', () => {
  const previous = entry('2026-12-03T17:37:00Z', [
    r('mutation', 'drop', 'warn', 'score fell', { firstSeen: '2026-12-02T18:00:00Z' }),
    r('roster', '4am', 'pass'),
  ]);
  it('the skipped check\'s results come along, marked carried, with their firstSeen', () => {
    expect(carryForward([r('roster', '4am', 'pass')], previous, ['mutation'])).toEqual([
      r('roster', '4am', 'pass'),
      r('mutation', 'drop', 'warn', 'score fell', { firstSeen: '2026-12-02T18:00:00Z', carried: true }),
    ]);
  });
  it('so a carried warning keeps aging: 48 h after it was first seen it fails', () => {
    const aged = ageResults(carryForward([], previous, ['mutation']), previous, new Date('2026-12-04T18:00:00Z'));
    expect(aged.map((x) => [x.key, x.status, x.firstSeen])).toEqual([['drop', 'fail', '2026-12-02T18:00:00Z']]);
  });
  it('checks that ran are not carried, and no previous run = nothing carried', () => {
    expect(carryForward([], previous, ['other'])).toEqual([]);
    expect(carryForward([r('a', 'b', 'pass')], null, ['mutation'])).toEqual([r('a', 'b', 'pass')]);
  });
});

describe('alert only when a new fail appears (Kate, 2026-12-03)', () => {
  const previous = entry('2026-12-03T17:37:00Z', [r('roster', '4am', 'fail'), r('queue', 'depth', 'warn')]);
  it('a fail that was already a fail is not new; a new fail and a warning that just aged are', () => {
    const now = [r('roster', '4am', 'fail'), r('queue', 'depth', 'fail'), r('nightly', 'auth', 'fail'), r('rates', 'x', 'warn')];
    expect(newFails(now, previous).map((x) => `${x.id}:${x.key}`)).toEqual(['queue:depth', 'nightly:auth']);
  });
  it('a previous run whose alert was not delivered told no one: its fails are new again (the alert is retried)', () => {
    const undelivered = { ...previous, alerted: false };
    expect(newFails([r('roster', '4am', 'fail')], undelivered)).toEqual([r('roster', '4am', 'fail')]);
  });
  it('a previous run whose alert was delivered, or that needed none, or a session run: its fails are not new', () => {
    for (const alerted of [true, null, undefined]) expect(newFails([r('roster', '4am', 'fail')], { ...previous, alerted })).toEqual([]);
  });
  it('no previous run: every fail is new', () => {
    expect(newFails([r('roster', '4am', 'fail')], null)).toEqual([r('roster', '4am', 'fail')]);
  });
  it('the same open fail the next day = no alert', () => {
    expect(scheduledAlert([r('roster', '4am', 'fail'), r('rates', 'x', 'warn')], previous)).toBeNull();
  });
  it('the alert counts every fail, says how many are new, and lists the new ones', () => {
    expect(scheduledAlert([r('roster', '4am', 'fail'), r('rates', 'x', 'warn'), r('roster', '7am', 'pass'), r('nightly', 'auth', 'fail', 'auth failure at 12/04, 16:37')], previous)).toBe(
      'Daily check: 2 fail (1 new)\n- nightly auth: auth failure at 12/04, 16:37\nDetails: notes/checks/history.jsonl');
  });
  it(`at most ${ALERT_LINES} lines, then how many more`, () => {
    const fails = Array.from({ length: 7 }, (_, i) => r('x', `k${i}`, 'fail', 'd'));
    expect(scheduledAlert(fails, null).split('\n')).toEqual([
      'Daily check: 7 fail (7 new)', '- x k0: d', '- x k1: d', '- x k2: d', '- x k3: d', '- x k4: d', '- …and 2 more', 'Details: notes/checks/history.jsonl']);
  });
  it(`exactly ${ALERT_LINES} new fails: no "more" line`, () => {
    const fails = Array.from({ length: 5 }, (_, i) => r('x', `k${i}`, 'fail', 'd'));
    expect(scheduledAlert(fails, null).split('\n')).toHaveLength(7);
  });
  it(`each line is cut to ${ALERT_LINE_CHARS} characters, ending in …`, () => {
    const exact = 'x k: ' + 'a'.repeat(ALERT_LINE_CHARS - 5); // 200 characters as "id key: detail"
    const long = 'x k: ' + 'a'.repeat(ALERT_LINE_CHARS);
    expect(scheduledAlert([r('x', 'k', 'fail', exact.slice(5))], null).split('\n')[1]).toBe(`- ${exact}`);
    expect(scheduledAlert([r('x', 'k', 'fail', long.slice(5))], null).split('\n')[1]).toBe(`- ${long.slice(0, ALERT_LINE_CHARS - 1)}…`);
  });
});

describe('the heartbeat row ops-watch reads', () => {
  const counts = { pass: 10, info: 2, warn: 1, fail: 1 };
  it('the check finished, no alert needed = success, with the counts', () => {
    expect(heartbeat({ counts, alerted: null })).toEqual({ status: 'success', result: { counts, alerted: null, event: null }, error: null });
  });
  it('the check finished and its alert was delivered = success (the fails are in result)', () => {
    expect(heartbeat({ counts, alerted: true })).toEqual({ status: 'success', result: { counts, alerted: true, event: null }, error: null });
  });
  it('an alert that was not delivered = failure', () => {
    expect(heartbeat({ counts, alerted: false })).toEqual({ status: 'failure', result: { counts, alerted: false, event: null }, error: 'check:daily alert not delivered' });
  });
  it('a crash = failure naming the error', () => {
    expect(heartbeat({ crashed: 'history line 3 has no valid "at"' })).toEqual({ status: 'failure', result: { event: null }, error: 'check:daily crashed: history line 3 has no valid "at"' });
  });
  it('nothing given = success with empty counts', () => {
    expect(heartbeat({})).toEqual({ status: 'success', result: { counts: null, alerted: null, event: null }, error: null });
  });
  it('#413: a run records how it was started, so ops-watch can ignore manual runs', () => {
    expect(heartbeat({ counts, alerted: null, event: 'schedule' }).result.event).toBe('schedule');
    expect(heartbeat({ counts, alerted: null, event: 'workflow_dispatch' }).result.event).toBe('workflow_dispatch');
  });
  it('#413: a crash records how the run was started too', () => {
    expect(heartbeat({ crashed: 'boom', event: 'workflow_dispatch' }).result).toEqual({ event: 'workflow_dispatch' });
  });
});

describe('#413: how the run was started', () => {
  it('in Actions it is GitHub\'s event name', () => {
    expect(runEvent({ GITHUB_EVENT_NAME: 'schedule' })).toBe('schedule');
    expect(runEvent({ GITHUB_EVENT_NAME: 'workflow_dispatch' })).toBe('workflow_dispatch');
  });
  it('outside Actions it is local, never null (null means a run from before events were recorded)', () => {
    expect(runEvent({})).toBe('local');
    expect(runEvent({ GITHUB_EVENT_NAME: '' })).toBe('local');
  });
});

describe('how a run ends (exit code, heartbeat)', () => {
  const counts = { pass: 9, info: 0, warn: 0, fail: 1 };
  it('a session run never writes the heartbeat and exits as the check decided (1 on any fail)', () => {
    expect(finishRun({ scheduled: false, exitCode: 1, counts, alerted: null })).toEqual({ exit: 1, writeHeartbeat: false, beat: null });
    expect(finishRun({ scheduled: false, exitCode: 0, counts })).toEqual({ exit: 0, writeHeartbeat: false, beat: null });
  });
  it('a scheduled run that finished with fails and no new alert exits 0 and writes a success heartbeat', () => {
    expect(finishRun({ scheduled: true, exitCode: 1, counts, alerted: null })).toEqual(
      { exit: 0, writeHeartbeat: true, beat: { status: 'success', result: { counts, alerted: null, event: null }, error: null } });
  });
  it('a scheduled run whose alert was delivered exits 0', () => {
    expect(finishRun({ scheduled: true, exitCode: 1, counts, alerted: true }).exit).toBe(0);
  });
  it('a scheduled run whose alert was not delivered exits 1 and writes a failure heartbeat', () => {
    expect(finishRun({ scheduled: true, exitCode: 1, counts, alerted: false })).toEqual(
      { exit: 1, writeHeartbeat: true, beat: { status: 'failure', result: { counts, alerted: false, event: null }, error: 'check:daily alert not delivered' } });
  });
  it('a scheduled crash exits 2 and writes a failure heartbeat naming the error', () => {
    expect(finishRun({ scheduled: true, crashed: 'boom' })).toEqual(
      { exit: 2, writeHeartbeat: true, beat: { status: 'failure', result: { event: null }, error: 'check:daily crashed: boom' } });
  });
  it('#413: a scheduled run passes how it was started into the heartbeat (finished or crashed)', () => {
    expect(finishRun({ scheduled: true, counts, alerted: null, event: 'schedule' }).beat.result.event).toBe('schedule');
    expect(finishRun({ scheduled: true, crashed: 'boom', event: 'workflow_dispatch' }).beat.result.event).toBe('workflow_dispatch');
  });
  it('a session crash exits 2 and writes no heartbeat', () => {
    expect(finishRun({ scheduled: false, crashed: 'boom' })).toEqual({ exit: 2, writeHeartbeat: false, beat: null });
  });
  it('a session run given no exit code exits 0', () => {
    expect(finishRun({ scheduled: false })).toEqual({ exit: 0, writeHeartbeat: false, beat: null });
  });
});

describe('exit codes and the alert loop', () => {
  it('a crash exits 2, a fail 1, nothing failed 0', () => {
    expect(EXIT).toEqual({ ok: 0, fail: 1, crash: 2 });
  });
  it('yesterday\'s check-daily alert is never read as today\'s alert (no self-feeding loop)', () => {
    expect(checkAlerts([{ sent_at: '2026-12-03T17:40:00Z', job_name: 'check-daily', content: 'Daily check: 1 fail (1 new)' }])).toEqual([]);
  });
});
