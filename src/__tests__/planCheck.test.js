/**
 * The plan check (#430). Expected values come from REQ-662's "Plan" criteria, worked by hand.
 * The plan text is a synthetic excerpt in the real plan's shapes (status blockquotes, ranked list,
 * inbox, `by <weekday> M-DD`, `Last re-plan:`). Today is Fri 2026-12-04 unless a test says otherwise.
 * @requirements REQ-662
 */
import { describe, it, expect } from 'vitest';
import { checkPlan, dueDates, nearestDate, lastReplan, issueRefs, planLines, daysBetween, scheduledCarry, planUnreadable, parseOpenIssues, openIssuesText } from '../lib/planCheck.js';
import { carryForward, ageResults } from '../lib/dailyCheck.js';

const TODAY = '2026-12-04';
const PLAN = [
  '# Plan',
  '> **Status 2026-12-04:** shipped #413; filed #427 and #499.',
  '## Inbox',
  '**Last re-plan: 2026-12-04 (session 69).**',
  '- **#432**: each calculation in one place. Suggested: February.',
  '## Sprint 4',
  '1. ~~**#396**~~ (high, by Fri 12-11): shipped.',
  '2. **#312** (high, by Fri 12-11): step 1.',
  '3. **#314** (high, **by Fri 12-18**): pay picture.',
  '5. **#392 + #393** (high): backup + drill. **By Wed 12-23.**',
  '## Sprint 3',
  '14. **#392** backup (high): fixed by Fri 11-20.',
  '## January',
  '- #326 (high, by Fri 1-08): flag past boardings (with #401).',
].join('\n');
const issue = (number) => ({ number, title: `Issue ${number}` });
const replannedOn = (date) => PLAN.replace('Last re-plan: 2026-12-04', `Last re-plan: ${date}`);

describe('plan: what the plan text says', () => {
  it('status blockquotes are not plan lines', () => {
    expect(planLines('> Status: #1\n- #2\n  > also status #3')).toEqual(['- #2']);
  });
  it('issue refs are read in order; #N followed by letters is not one', () => {
    expect(issueRefs('**#392 + #393** (#12x, #7)')).toEqual([392, 393, 7]);
  });
  it('days between two dates, across a month and a DST change', () => {
    expect(daysBetween('2026-10-30', '2026-11-03')).toBe(4);
    expect(daysBetween('2026-12-04', '2026-12-01')).toBe(-3);
  });
  it('M-DD takes the year nearest today: January after December is next year', () => {
    expect(nearestDate(1, 8, '2026-12-04')).toBe('2027-01-08');
    expect(nearestDate(11, 20, '2026-12-04')).toBe('2026-11-20');
    expect(nearestDate(12, 23, '2027-01-02')).toBe('2026-12-23');
  });
  it('a tie between two years (183 days each way across a Feb 29) picks the earlier year', () => {
    expect(nearestDate(3, 1, '2027-08-31')).toBe('2027-03-01');
  });
  it('the last re-plan date, or null', () => {
    expect(lastReplan(PLAN)).toBe('2026-12-04');
    expect(lastReplan('# no date')).toBe(null);
  });
  it('a due date applies to the issues named before it on its line', () => {
    const due = dueDates(PLAN, TODAY);
    expect(due.get(312)).toBe('2026-12-11');
    expect(due.get(314)).toBe('2026-12-18');
    expect(due.get(393)).toBe('2026-12-23');
    expect(due.get(326)).toBe('2027-01-08');
  });
  it('an issue named after the date on its line gets no date from it', () => {
    expect(dueDates(PLAN, TODAY).has(401)).toBe(false);
  });
  it('an issue dated on two lines is due on the latest (a re-dated item keeps its old line)', () => {
    expect(dueDates(PLAN, TODAY).get(392)).toBe('2026-12-23');
  });
  it('the latest date wins when the older line comes first too', () => {
    expect(dueDates('- #9 (by Fri 11-20)\n- #9 (by Wed 12-23)', TODAY).get(9)).toBe('2026-12-23');
  });
  it('extra spaces in "by Fri 12-11" still read', () => {
    expect(dueDates('- #9 (by  Fri   12-11)', TODAY).get(9)).toBe('2026-12-11');
  });
  it('a ">" inside a plan line does not make it a status line', () => {
    expect(planLines('- #7 (cost > benefit)')).toEqual(['- #7 (cost > benefit)']);
  });
  it('"Last re-plan:" with no space before the date still reads', () => {
    expect(lastReplan('Last re-plan:2026-12-01')).toBe('2026-12-01');
  });
  it('each item in a list with its own date gets its own date', () => {
    const due = dueDates('- #1 (by Fri 12-11), #2 (by Wed 12-16), #3 (by Fri 1-08)', TODAY);
    expect([due.get(1), due.get(2), due.get(3)]).toEqual(['2026-12-11', '2026-12-16', '2027-01-08']);
  });
  it('other date shapes date nothing ("due Fri 12-11", a date with no weekday)', () => {
    expect(dueDates('- #1 (step 1 was due Fri 12-11)\n- #2 (by 12-11)', TODAY).size).toBe(0);
  });
  it('a "Last re-plan" in a status line is not the plan\'s re-plan date', () => {
    expect(lastReplan('> Last re-plan: 2026-11-01\nLast re-plan: 2026-12-03')).toBe('2026-12-03');
    expect(lastReplan('> Last re-plan: 2026-11-01')).toBe(null);
  });
  it('a date in a status line dates nothing', () => {
    expect(dueDates('> #5 (by Fri 12-04)\n- #5', TODAY).has(5)).toBe(false);
  });
});

describe('plan: the check', () => {
  it('a placed, undated or far-off plan passes', () => {
    expect(checkPlan(PLAN, [issue(312), issue(314), issue(432)], TODAY)).toEqual([
      { id: 'plan', key: 'plan', status: 'pass', detail: 'Every open issue is in the plan; nothing due within 2 days; re-planned 2026-12-04' },
    ]);
  });
  it('an open issue named only in a status line is not placed', () => {
    expect(checkPlan(PLAN, [issue(499)], TODAY)).toEqual([
      { id: 'plan', key: 'unplaced:499', status: 'warn', detail: '#499 is not in the plan or its inbox: Issue 499' },
    ]);
  });
  it('an inbox line places an issue', () => {
    expect(checkPlan(PLAN, [issue(432)], TODAY)[0].status).toBe('pass');
  });
  it('an open issue past its date is a warn naming the date and the days', () => {
    expect(checkPlan(PLAN, [issue(312)], '2026-12-14')).toContainEqual(
      { id: 'plan', key: 'due:312', status: 'warn', detail: '#312 was due 2026-12-11 (3 days ago) and is still open' });
  });
  it('due in 2 days is a warn; in 3 days is not', () => {
    expect(checkPlan(replannedOn('2026-12-08'), [issue(312)], '2026-12-09')).toEqual([
      { id: 'plan', key: 'due:312', status: 'warn', detail: '#312 is due 2026-12-11 (in 2 days)' },
    ]);
    expect(checkPlan(replannedOn('2026-12-08'), [issue(312)], '2026-12-08')[0].status).toBe('pass');
  });
  it('due tomorrow and due today say so', () => {
    expect(checkPlan(PLAN, [issue(312)], '2026-12-10').find((r) => r.key === 'due:312').detail).toBe('#312 is due 2026-12-11 (in 1 day)');
    expect(checkPlan(PLAN, [issue(312)], '2026-12-11').find((r) => r.key === 'due:312').detail).toBe('#312 is due 2026-12-11 (today)');
  });
  it('a closed issue with a past date is not checked (only open issues are)', () => {
    expect(checkPlan(PLAN, [], '2026-12-30').some((r) => r.key.startsWith('due:'))).toBe(false);
  });
  it('a re-plan 3 days old is fine; 4 days old is a warn', () => {
    expect(checkPlan(PLAN, [], '2026-12-07')[0].status).toBe('pass');
    expect(checkPlan(PLAN, [], '2026-12-08')).toEqual([
      { id: 'plan', key: 'replan', status: 'warn', detail: 'Last re-plan 2026-12-04, 4 days ago (re-plan at least every 3 days)' },
    ]);
  });
  it('no re-plan date is a warn', () => {
    expect(checkPlan('- #1', [issue(1)], TODAY)).toEqual([
      { id: 'plan', key: 'replan', status: 'warn', detail: 'The plan records no "Last re-plan" date' },
    ]);
  });
  it('open issues that could not be read are a warn, and the re-plan is still checked', () => {
    expect(checkPlan('# no date', null, TODAY, 'gh: not logged in')).toEqual([
      { id: 'plan', key: 'replan', status: 'warn', detail: 'The plan records no "Last re-plan" date' },
      { id: 'plan', key: 'issues', status: 'warn', detail: 'Open issues not read: gh: not logged in' },
    ]);
  });
  it('no plan here (the scheduled run without it) is one info line, nothing checked', () => {
    expect(checkPlan(null, null, TODAY)).toEqual([
      { id: 'plan', key: 'plan', status: 'info', detail: 'The sprint plan is not here: plan not checked' },
    ]);
  });
  it('issues are reported in number order, each keyed by number so it ages on its own', () => {
    expect(checkPlan(PLAN, [issue(600), issue(312), issue(599)], '2026-12-11').map((r) => r.key)).toEqual(
      ['replan', 'due:312', 'unplaced:599', 'unplaced:600']);
  });
});

describe('plan: scheduled runs and aging (#430)', () => {
  const warn = { id: 'plan', key: 'due:338', status: 'warn', detail: '#338 was due 2026-11-02 (32 days ago) and is still open' };
  it('a scheduled run without the plan carries the plan results; with it, only mutation is carried', () => {
    expect(scheduledCarry(false)).toEqual(['mutation', 'plan']);
    expect(scheduledCarry(true)).toEqual(['mutation']);
  });
  it('a plan warning survives a scheduled run without the plan and ages to fail after 48 h', () => {
    const t0 = new Date('2026-12-04T20:31:00Z');
    const run1 = ageResults([warn], null, t0);
    const scheduled = ageResults(carryForward([], { results: run1 }, scheduledCarry(false)), { results: run1 }, new Date('2026-12-05T17:37:00Z'));
    expect(scheduled.map((r) => [r.key, r.status, r.firstSeen])).toEqual([['due:338', 'warn', '2026-12-04T20:31:00.000Z']]);
    const later = ageResults([warn], { results: scheduled }, new Date('2026-12-06T20:31:00Z'));
    expect(later.map((r) => [r.key, r.status])).toEqual([['due:338', 'fail']]);
  });
  it('a plan file that can\'t be read is one warn', () => {
    expect(planUnreadable('EACCES')).toEqual([{ id: 'plan', key: 'read', status: 'warn', detail: 'The sprint plan could not be read: EACCES' }]);
  });
});

describe('plan: the open-issue list (#430)', () => {
  it('reads gh\'s JSON list of number and title', () => {
    expect(parseOpenIssues('[{"number":312,"title":"Rates"},{"number":430,"title":"Plan"}]')).toEqual([{ number: 312, title: 'Rates' }, { number: 430, title: 'Plan' }]);
  });
  it('an empty list is no open issues', () => {
    expect(parseOpenIssues('[]')).toEqual([]);
  });
  it('anything but a list of { number, title } throws, never "no open issues"', () => {
    for (const bad of ['{"message":"Bad credentials"}', '[{"number":"312","title":"x"}]', '[{"number":1.5,"title":"x"}]', '[{"number":3}]', '[null]', '"x"']) {
      expect(() => parseOpenIssues(bad), bad).toThrow('the open-issue list is not a list of { number, title }');
    }
  });
  it('the workflow\'s failure line throws gh\'s own error, and the plan warn carries it', () => {
    expect(() => parseOpenIssues('not a list: gh failed: HTTP 401: Bad credentials\n')).toThrow(/^gh failed: HTTP 401: Bad credentials$/);
    let msg;
    try { parseOpenIssues('not a list: gh failed: HTTP 401: Bad credentials'); } catch (err) { msg = err.message; }
    expect(checkPlan('Last re-plan: 2026-12-04\n', null, '2026-12-04', msg)).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'issues', detail: expect.stringContaining('HTTP 401: Bad credentials') })]));
  });
  it('a failure line with no error text still says gh failed', () => {
    expect(() => parseOpenIssues('not a list: ')).toThrow(/^gh failed$/);
  });
  it('the scheduled run reads OPEN_ISSUES_FILE and never calls gh', () => {
    const calls = [];
    const text = openIssuesText({ OPEN_ISSUES_FILE: '/tmp/x/open-issues.json' }, (p) => { calls.push(`read ${p}`); return '[]'; }, () => { calls.push('gh'); return 'gh'; });
    expect([text, calls]).toEqual(['[]', ['read /tmp/x/open-issues.json']]);
  });
  it('a session (no OPEN_ISSUES_FILE, or an empty one) asks gh', () => {
    for (const env of [{}, { OPEN_ISSUES_FILE: '' }]) {
      const calls = [];
      expect(openIssuesText(env, () => { calls.push('read'); return 'file'; }, () => { calls.push('gh'); return '[1]'; })).toBe('[1]');
      expect(calls).toEqual(['gh']);
    }
  });
});
