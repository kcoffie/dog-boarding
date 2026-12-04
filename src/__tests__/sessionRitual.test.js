/**
 * Session start and end. Expected values come from REQ-664's acceptance criteria.
 * @requirements REQ-664
 *
 * Boundaries faked: the handoff's markdown, vitest's output, and `git status --porcelain=v1 --branch`.
 */
import { describe, it, expect } from 'vitest';
import { currentNextSession, baselineFrom, vitestSummary, compareSuite, gitState, openWork, pullPlan, startExit, repoOpenWork, endOpen, ageText, sfDate, sessionDays, handoffOpen, unreviewedMerges, reviewOpen, startMarker,
  handoffSections, sessionNumber, archiveFile, splitHandoff, addToArchive, archiveOpen, KEEP_SESSIONS } from '../lib/sessionRitual.js';
import { parseLedger } from '../lib/processMetrics.js';

const HANDOFF = [
  '# Handoff',
  '## ▶ START HERE (every session)',
  '1. Read this.',
  '',
  '## ▶ Next session (written end of session 65, 2026-12-03 ~4pm PT)',
  '**State:** main `abc1234`. Suite **3271 passed / 1 skipped**. Later: 10 passed / 2 skipped.',
  '1. Do the thing.',
  '',
  '## Session 65 (2026-12-03)',
  '1. Did things.',
  '## (superseded) ▶ Next session (written end of session 64)',
  'Suite 3188 passed / 1 skipped.',
].join('\n');

describe('the handoff\'s current plan', () => {
  it('is the first Next session section, up to the next ## heading', () => {
    expect(currentNextSession(HANDOFF)).toEqual({
      heading: '▶ Next session (written end of session 65, 2026-12-03 ~4pm PT)',
      body: '**State:** main `abc1234`. Suite **3271 passed / 1 skipped**. Later: 10 passed / 2 skipped.\n1. Do the thing.',
    });
  });
  it('a superseded section never matches, even when it comes first', () => {
    const md = '## (superseded) ▶ Next session (old)\nold\n## ▶ Next session (new)\nnew';
    expect(currentNextSession(md)).toEqual({ heading: '▶ Next session (new)', body: 'new' });
  });
  it('a section at the end of the file runs to the end, Windows line ends included', () => {
    expect(currentNextSession('# H\r\n## ▶ Next session (x)\r\nstep 1\r\nstep 2\r\n')).toEqual({ heading: '▶ Next session (x)', body: 'step 1\nstep 2' });
  });
  it('a ### heading inside the section does not end it', () => {
    expect(currentNextSession('## ▶ Next session\n### Detail\nmore\n## Next').body).toBe('### Detail\nmore');
  });
  it('no Next session heading = null', () => {
    expect(currentNextSession('# H\n## Session 1')).toBeNull();
  });
  it('"Next sessions" is not the heading', () => {
    expect(currentNextSession('## ▶ Next sessions\nx')).toBeNull();
  });
  it('a ### Next session heading is not the heading', () => {
    expect(currentNextSession('### ▶ Next session\nx')).toBeNull();
  });
});

describe('the suite baseline', () => {
  it('is the first "N passed / M skipped", bold marks ignored', () => {
    expect(baselineFrom(currentNextSession(HANDOFF).body)).toEqual({ passed: 3271, skipped: 1 });
  });
  it('none = null', () => {
    expect(baselineFrom('Suite green.')).toBeNull();
  });
});

describe('vitest summary', () => {
  it('reads passed and skipped, colour codes ignored', () => {
    expect(vitestSummary(' Test Files  120 passed (120)\n\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m3271 passed\x1b[39m | 1 skipped\x1b[22m (3272)\n')).toEqual({ passed: 3271, failed: 0, skipped: 1, fileFailed: 0, errors: 0 });
  });
  it('reads failed when any did, from the Tests line only (not Test Files)', () => {
    expect(vitestSummary(' Test Files  2 failed | 118 passed (120)\n      Tests  3 failed | 3268 passed | 1 skipped (3272)')).toEqual({ passed: 3268, failed: 3, skipped: 1, fileFailed: 2, errors: 0 });
  });
  it('no summary line = null', () => {
    expect(vitestSummary('Error: cannot find module')).toBeNull();
  });
});

describe('suite against the baseline', () => {
  const base = { passed: 3271, skipped: 1 };
  it('no summary = fail', () => {
    expect(compareSuite(null, base)).toEqual({ status: 'fail', detail: 'No test summary (the suite did not finish)' });
  });
  it('any failure = fail, whatever the baseline', () => {
    expect(compareSuite({ passed: 3300, failed: 1, skipped: 1 }, base)).toEqual({ status: 'fail', detail: '3300 passed / 1 skipped / 1 failed: tests fail' });
  });
  it('one fewer passing than the baseline = fail', () => {
    expect(compareSuite({ passed: 3270, failed: 0, skipped: 1 }, base)).toEqual({ status: 'fail', detail: '3270 passed / 1 skipped: fewer than the baseline 3271 / 1' });
  });
  it('the same as the baseline = pass', () => {
    expect(compareSuite({ passed: 3271, failed: 0, skipped: 1 }, base)).toEqual({ status: 'pass', detail: '3271 passed / 1 skipped (baseline 3271 / 1)' });
  });
  it('more than the baseline (new tests) = pass', () => {
    expect(compareSuite({ passed: 3290, failed: 0, skipped: 1 }, base).status).toBe('pass');
  });
  it('no baseline = info', () => {
    expect(compareSuite({ passed: 5, failed: 0, skipped: 0 }, null)).toEqual({ status: 'info', detail: '5 passed / 0 skipped (no baseline in the handoff)' });
  });
});

describe('git state and open work', () => {
  it('a clean branch level with its upstream: nothing open', () => {
    const s = gitState('## main...origin/main\n');
    expect(s).toEqual({ branch: 'main', upstream: true, ahead: 0, behind: 0, changed: [] });
    expect(openWork('repo', s)).toEqual([]);
  });
  it('ahead and behind are read', () => {
    expect(gitState('## main...origin/main [ahead 2, behind 3]')).toMatchObject({ ahead: 2, behind: 3 });
  });
  it('commits ahead are open work; behind alone is not', () => {
    expect(openWork('notes', gitState('## main...origin/main [ahead 2]'))).toEqual(['notes: 2 commit(s) on main not pushed']);
    expect(openWork('notes', gitState('## main...origin/main [behind 4]'))).toEqual([]);
  });
  it('a branch with no upstream is open work', () => {
    expect(openWork('repo', gitState('## feat/409-x'))).toEqual(['repo: branch feat/409-x has no upstream (not pushed)']);
  });
  it('a new repo\'s branch is read without the "No commits yet" words', () => {
    expect(gitState('## No commits yet on main').branch).toBe('main');
  });
  it('a detached HEAD is not "no upstream"', () => {
    expect(openWork('repo', gitState('## HEAD (no branch)'))).toEqual([]);
  });
  it('uncommitted files: counted, the first 5 named', () => {
    const porcelain = ['## main...origin/main', ' M a.js', '?? b.js', 'M  c.js', ' D d.js', 'A  e.js', '?? f.js', ''].join('\n');
    expect(openWork('repo', gitState(porcelain))).toEqual(['repo: 6 uncommitted (a.js, b.js, c.js, d.js, e.js, …)']);
  });
  it('exactly 5 uncommitted files: all named, no ellipsis', () => {
    const porcelain = ['## main...origin/main', ' M a.js', ' M b.js', ' M c.js', ' M d.js', ' M e.js'].join('\r\n');
    expect(openWork('repo', gitState(porcelain))).toEqual(['repo: 5 uncommitted (a.js, b.js, c.js, d.js, e.js)']);
  });
  it('empty output: no branch, nothing open', () => {
    expect(gitState('')).toEqual({ branch: '', upstream: false, ahead: 0, behind: 0, changed: [] });
    expect(openWork('repo', gitState(''))).toEqual([]);
  });
});

describe('as tools and people really write it', () => {
  it('extra spaces in the heading are allowed and trimmed from it', () => {
    expect(currentNextSession('##  ▶  Next session (x)\nbody')).toEqual({ heading: '▶  Next session (x)', body: 'body' });
  });
  it('the baseline reads with bold numbers, no spaces around "/", wide spaces and a two-digit skip count', () => {
    expect(baselineFrom('Suite **3271** passed/**12** skipped')).toEqual({ passed: 3271, skipped: 12 });
    expect(baselineFrom('3271  passed  /  1  skipped')).toEqual({ passed: 3271, skipped: 1 });
  });
  it('a test name holding "Tests  N passed" is not the summary', () => {
    expect(vitestSummary(' ✓ Unit Tests  12 passed (fake)\n      Tests  3271 passed | 1 skipped (3272)')).toEqual({ passed: 3271, failed: 0, skipped: 1, fileFailed: 0, errors: 0 });
  });
  it('the branch name reads without the Windows line end; a blank line is not a changed file', () => {
    const s = gitState('## main...origin/main\r\n M a.js\r\n   \r\n');
    expect(s.branch).toBe('main');
    expect(s.changed).toEqual(['a.js']);
  });
});

describe('review follow-ups: failures the Tests line does not show', () => {
  const clean = { passed: 3271, failed: 0, skipped: 1, fileFailed: 0, errors: 0 };
  const base = { passed: 3271, skipped: 1 };
  it('a test file that failed to load is read from the Test Files line', () => {
    const out = ' Test Files  1 failed | 2 passed (3)\n      Tests  2 passed (2)\n';
    expect(vitestSummary(out)).toEqual({ passed: 2, failed: 0, skipped: 0, fileFailed: 1, errors: 0 });
  });
  it('unhandled errors are read from the Errors line, one or many', () => {
    expect(vitestSummary('      Tests  2 passed (2)\n     Errors  1 error\n').errors).toBe(1);
    expect(vitestSummary('      Tests  2 passed (2)\n     Errors  3 errors\n').errors).toBe(3);
  });
  it('"Errors" inside a test name is not the Errors line', () => {
    expect(vitestSummary(' ✓ reports Errors  4 errors\n      Tests  2 passed (2)').errors).toBe(0);
  });
  it('a single space after "Tests" still reads', () => {
    expect(vitestSummary('Tests 7 passed (7)').passed).toBe(7);
  });
  it('a failed file = fail even when passed is above the baseline', () => {
    expect(compareSuite({ ...clean, passed: 3300, fileFailed: 1 }, base)).toEqual({ status: 'fail', detail: '3300 passed / 1 skipped / 1 file(s) failed: tests fail' });
  });
  it('an unhandled error = fail, with no baseline too', () => {
    expect(compareSuite({ ...clean, errors: 2 }, null)).toEqual({ status: 'fail', detail: '3271 passed / 1 skipped / 2 error(s): tests fail' });
  });
  it('a non-zero exit with a clean summary = fail', () => {
    expect(compareSuite(clean, base, 1)).toEqual({ status: 'fail', detail: '3271 passed / 1 skipped: the suite exited 1' });
  });
  it('exit 0 with a clean summary = pass', () => {
    expect(compareSuite(clean, base, 0).status).toBe('pass');
  });
});

describe('review follow-ups: the runners\' rules', () => {
  it('main checked out = pull; any other branch = fetch only', () => {
    expect(pullPlan('main')).toBe('pull');
    expect(pullPlan('feat/409-x')).toBe('fetch');
    expect(pullPlan('')).toBe('fetch');
  });
  it('session:start exits 1 when any step failed', () => {
    expect(startExit([{ status: 'pass' }, { status: 'fail' }, { status: 'info' }])).toBe(1);
  });
  it('session:start exits 0 when every step is pass or info', () => {
    expect(startExit([{ status: 'pass' }, { status: 'info' }])).toBe(0);
  });
  it('a git status that failed is open work naming the error, not clean', () => {
    expect(repoOpenWork('notes', { code: 128, stdout: '', stderr: 'fatal: not a git repository\nmore' })).toEqual(['notes: git status failed (fatal: not a git repository)']);
  });
  it('a failed git status with no message names its exit code', () => {
    expect(repoOpenWork('notes', { code: 128, stdout: '', stderr: '' })).toEqual(['notes: git status failed (exit 128)']);
  });
  it('git status is read from stdout only: a warning on stderr is not a changed file', () => {
    expect(repoOpenWork('repo', { code: 0, stdout: '## main...origin/main\n', stderr: 'warning: something\n' })).toEqual([]);
  });
  it('session:end: open work from every repo, and a ledger that does not parse, by its first line', () => {
    expect(endOpen([['repo: a'], ['notes: b']], { code: 1, out: '[ledger:data] defects, line 9: bad\nnext' })).toEqual(['repo: a', 'notes: b', 'ledger: [ledger:data] defects, line 9: bad']);
  });
  it('session:end: a ledger failing with no message names its exit code', () => {
    expect(endOpen([[]], { code: 2, out: '' })).toEqual(['ledger: exit 2']);
  });
  it('session:end: nothing open when the repos are clean and the ledger parses', () => {
    expect(endOpen([[], []], { code: 0, out: 'fine' })).toEqual([]);
  });
  it('the last check\'s age: hours under 2 days, then days', () => {
    const now = new Date('2026-12-03T20:00:00Z');
    expect(ageText('2026-12-03T16:59:00Z', now)).toBe('3 h ago');
    expect(ageText('2026-12-01T20:00:01Z', now)).toBe('47 h ago');
    expect(ageText('2026-12-01T20:00:00Z', now)).toBe('2 d ago');
    expect(ageText('not a time', now)).toBe('unknown');
  });
});

describe('review follow-ups: edge cases', () => {
  it('the Test Files line reads with no indent; one inside a test name does not count', () => {
    expect(vitestSummary(' ✓ checks Test Files  5 failed\nTest Files  1 failed | 2 passed (3)\nTests  2 passed (2)').fileFailed).toBe(1);
  });
  it('several kinds of failure are all named in the detail', () => {
    expect(compareSuite({ passed: 10, failed: 1, skipped: 0, fileFailed: 2, errors: 3 }, null).detail).toBe('10 passed / 0 skipped / 1 failed / 2 file(s) failed / 3 error(s): tests fail');
  });
  it('a git error after blank lines is still named', () => {
    expect(repoOpenWork('notes', { code: 128, stdout: '', stderr: '\n  fatal: bad\n' })).toEqual(['notes: git status failed (fatal: bad)']);
  });
  it('a ledger error after blank lines is still named', () => {
    expect(endOpen([[]], { code: 1, out: '\n\n[ledger:data] bad row\n' })).toEqual(['ledger: [ledger:data] bad row']);
  });
});


describe('today in San Francisco (#414)', () => {
  it('an evening in SF is still that day, though UTC has moved on', () => {
    expect(sfDate(new Date('2026-12-04T03:30:00Z'))).toBe('2026-12-03');
  });
  it('just after SF midnight is the new day', () => {
    expect(sfDate(new Date('2026-12-04T08:05:00Z'))).toBe('2026-12-04');
  });
  it('summer time is one hour different', () => {
    expect(sfDate(new Date('2026-07-01T06:59:00Z'))).toBe('2026-06-30');
    expect(sfDate(new Date('2026-07-01T07:00:00Z'))).toBe('2026-07-01');
  });
});

describe('session end: the session\'s days (#414)', () => {
  const NOW = new Date('2026-12-04T08:20:00Z'); // 00:20 SF on 12-04
  it('a session that ran past SF midnight checks the day it started and today', () => {
    expect(sessionDays('2026-12-04T03:00:00Z', NOW)).toEqual(['2026-12-03', '2026-12-04']); // started 7pm SF 12-03
  });
  it('started and ending the same SF day = that day only', () => {
    expect(sessionDays('2026-12-04T08:05:00Z', NOW)).toEqual(['2026-12-04']);
  });
  it('no marker, or an unreadable time = today only', () => {
    expect(sessionDays(null, NOW)).toEqual(['2026-12-04']);
    expect(sessionDays('not a time', NOW)).toEqual(['2026-12-04']);
  });
  it('a marker 36 hours old or more is an earlier session\'s = today only; just under counts', () => {
    expect(sessionDays('2026-12-02T20:20:00Z', NOW)).toEqual(['2026-12-04']);
    expect(sessionDays('2026-12-02T20:21:00Z', NOW)).toEqual(['2026-12-02', '2026-12-04']);
  });
  it('a marker in the future (a later SF day) = today only', () => {
    expect(sessionDays('2026-12-05T20:00:00Z', NOW)).toEqual(['2026-12-04']);
  });
});

describe('session end: the handoff was rewritten this session (#414)', () => {
  const md = (heading) => `# H\n## ▶ Next session (${heading})\n1. step\n## Session 66\n`;
  const TODAY = ['2026-12-03'];
  it('dated today and new since the start = nothing open', () => {
    expect(handoffOpen(md('written end of session 66, 2026-12-03 ~7pm PT'), TODAY, '▶ Next session (written end of session 65, 2026-12-03 ~4pm PT)')).toEqual([]);
  });
  it('dated another day = open, naming the day and the heading', () => {
    expect(handoffOpen(md('written end of session 65, 2026-12-02 ~4pm PT'), TODAY, null)).toEqual([
      'handoff: "Next session" is not dated 2026-12-03: ▶ Next session (written end of session 65, 2026-12-02 ~4pm PT)',
    ]);
  });
  it('after midnight, a plan dated the day the session started counts; the message names both days', () => {
    const days = ['2026-12-03', '2026-12-04'];
    expect(handoffOpen(md('written end of session 66, 2026-12-03 ~11:50pm PT'), days, null)).toEqual([]);
    expect(handoffOpen(md('2026-12-02'), days, null)).toEqual(['handoff: "Next session" is not dated 2026-12-03 or 2026-12-04: ▶ Next session (2026-12-02)']);
  });
  it('a second session on the same day that kept the first one\'s plan = open', () => {
    const h = 'written end of session 65, 2026-12-03 ~4pm PT';
    expect(handoffOpen(md(h), TODAY, `▶ Next session (${h})`)).toEqual(['handoff: "Next session" is the one this session started with (not rewritten)']);
  });
  it('both wrong = both listed', () => {
    const h = 'written end of session 64, 2026-12-02';
    expect(handoffOpen(md(h), TODAY, `▶ Next session (${h})`)).toEqual([
      'handoff: "Next session" is not dated 2026-12-03: ▶ Next session (written end of session 64, 2026-12-02)',
      'handoff: "Next session" is the one this session started with (not rewritten)',
    ]);
  });
  it('no recorded start heading = only the date is checked', () => {
    expect(handoffOpen(md('2026-12-03'), TODAY, null)).toEqual([]);
  });
  it('no Next session section = open', () => {
    expect(handoffOpen('# H\n## Session 66\n', TODAY, null)).toEqual(['handoff: no "▶ Next session" section']);
  });
  it('no handoff file = open, naming it', () => {
    expect(handoffOpen(null, TODAY, null)).toEqual(['handoff: notes/SESSION_HANDOFF.md not found']);
  });
  it('a superseded section dated today does not count', () => {
    const text = '## ▶ Next session (2026-12-01)\nx\n## (superseded) ▶ Next session (2026-12-03)\ny';
    expect(handoffOpen(text, TODAY, null)).toEqual(['handoff: "Next session" is not dated 2026-12-03: ▶ Next session (2026-12-01)']);
  });
});

describe('session end: the start marker (#414)', () => {
  it('missing file = no heading, nothing open', () => {
    expect(startMarker(null)).toEqual({ heading: null, at: null, open: [] });
  });
  it('reads the heading and the start time', () => {
    expect(startMarker('{"at":"2026-12-03T02:00:00Z","heading":"▶ Next session (x)"}\n')).toEqual({ heading: '▶ Next session (x)', at: '2026-12-03T02:00:00Z', open: [] });
  });
  it('broken JSON = open, never silently skipped', () => {
    expect(startMarker('{nope')).toEqual({ heading: null, at: null, open: ['handoff: out/session-start.json is unreadable'] });
  });
  it('no heading, or an empty or non-text one = open (the time is still read)', () => {
    for (const t of ['{}', '{"heading":""}', '{"heading":3}']) expect(startMarker(t)).toEqual({ heading: null, at: null, open: ['handoff: out/session-start.json has no heading'] });
    expect(startMarker('{"at":"2026-12-03T02:00:00Z"}').at).toBe('2026-12-03T02:00:00Z');
  });
  it('a start time that isn\'t text is dropped', () => {
    expect(startMarker('{"at":5,"heading":"h"}')).toEqual({ heading: 'h', at: null, open: [] });
  });
});

describe('session end: every PR merged this session has a recorded review (#414)', () => {
  const pr = (number, headRefName, mergedAt, login = 'someone') => ({ number, headRefName, mergedAt, author: { login } });
  const TODAY = ['2026-12-03'];
  const AM = '2026-12-03T19:00:00Z'; // 11am SF
  const missing = (n, branch) => `review: PR #${n} (${branch}) merged this session with no recorded review (npm run ledger:review)`;
  it('reviewed by branch name, "#N" or "PR #N" = nothing open', () => {
    const merged = [pr(1, 'fix/1-a', AM), pr(2, 'fix/2-b', AM), pr(3, 'fix/3-c', AM)];
    expect(unreviewedMerges(merged, [{ Ref: 'fix/1-a' }, { Ref: '#2' }, { Ref: ' PR #3 ' }], TODAY)).toEqual([]);
  });
  it('a PR merged this session with no review = open, naming it and the fix', () => {
    expect(unreviewedMerges([pr(7, 'feat/7-x', AM)], [{ Ref: 'feat/8-y' }, { Ref: '#70' }], TODAY)).toEqual([missing(7, 'feat/7-x')]);
  });
  it('merged in the SF evening (next day in UTC) still counts as that day', () => {
    expect(unreviewedMerges([pr(9, 'fix/9', '2026-12-04T03:00:00Z')], [], TODAY)).toEqual([missing(9, 'fix/9')]);
  });
  it('merged on a day outside the session = not checked', () => {
    expect(unreviewedMerges([pr(9, 'fix/9', '2026-12-02T19:00:00Z'), pr(10, 'fix/10', '2026-12-04T09:00:00Z')], [], TODAY)).toEqual([]);
  });
  it('a session past midnight checks merges on both days', () => {
    expect(unreviewedMerges([pr(9, 'fix/9', AM), pr(10, 'fix/10', '2026-12-04T09:00:00Z')], [], ['2026-12-03', '2026-12-04'])).toEqual([missing(9, 'fix/9'), missing(10, 'fix/10')]);
  });
  it('Dependabot PRs are skipped, by author or by branch', () => {
    expect(unreviewedMerges([pr(5, 'deps/x', AM, 'app/dependabot'), pr(6, 'dependabot/npm_and_yarn/x', AM, 'someone')], [], TODAY)).toEqual([]);
  });
  it('a PR with no author is checked, not skipped', () => {
    expect(unreviewedMerges([{ number: 4, headRefName: 'fix/4', mergedAt: AM }], [], TODAY)).toEqual([missing(4, 'fix/4')]);
  });

  const LEDGER = '# Ledger\n## Defects\n| Found | Ref | What | Caught by | Should have been caught by | Roster/pay | Open for |\n|---|---|---|---|---|---|---|\n| 12-03 | #1 | x | reviewer | test | no | before merge |\n## Reviews\n| Date | Ref | Verdict | Must | Should | Nit | Roster/pay |\n|---|---|---|---|---|---|---|\n| 12-03 | fix/1-a | changes-requested | 1 | 0 | 0 | no |\n';
  const ok = (merged) => ({ code: 0, stdout: JSON.stringify(merged), out: '' });
  it('reads the reviews from the real ledger format; any verdict counts', () => {
    expect(reviewOpen(ok([pr(1, 'fix/1-a', AM), pr(2, 'fix/2-b', AM)]), LEDGER, TODAY, parseLedger)).toEqual([missing(2, 'fix/2-b')]);
  });
  it('gh failing = open with its first line, never read as "none merged"', () => {
    expect(reviewOpen({ code: 1, stdout: '', out: '\n  gh: not logged in\nmore' }, LEDGER, TODAY, parseLedger)).toEqual(["review: couldn't list this session's merged PRs (gh: not logged in)"]);
    expect(reviewOpen({ code: 4, stdout: '', out: '' }, LEDGER, TODAY, parseLedger)).toEqual(["review: couldn't list this session's merged PRs (exit 4)"]);
  });
  it('gh output that is not a JSON list = open', () => {
    expect(reviewOpen({ code: 0, stdout: 'oops', out: '' }, LEDGER, TODAY, parseLedger)).toEqual(["review: this session's merged PRs could not be read (gh output is not JSON)"]);
    expect(reviewOpen({ code: 0, stdout: '{}', out: '' }, LEDGER, TODAY, parseLedger)).toEqual(["review: this session's merged PRs could not be read (gh output is not a list)"]);
  });
  it('no ledger, or a broken one, = no reviews, so a merge this session is open', () => {
    const broken = () => { throw new Error('bad'); };
    expect(reviewOpen(ok([pr(1, 'fix/1-a', AM)]), null, TODAY, parseLedger)).toEqual([missing(1, 'fix/1-a')]);
    expect(reviewOpen(ok([pr(1, 'fix/1-a', AM)]), LEDGER, TODAY, broken)).toEqual([missing(1, 'fix/1-a')]);
  });
  it('nothing merged = nothing open', () => {
    expect(reviewOpen(ok([]), LEDGER, TODAY, parseLedger)).toEqual([]);
  });
});

describe('handoff archive (#429)', () => {
  // A handoff in the real file's shapes, newest first
  const HANDOFF = [
    '# Handoff',
    '**Last updated:** 2026-12-04.',
    '',
    '## ▶ START HERE (every session)',
    'rules',
    '',
    '## ▶ Next session (written end of session 68, 2026-12-04 ~11:25am PT)',
    'step 1',
    '',
    '## Session 68 (2026-12-04, ~10:25am PT)',
    's68',
    '',
    '## (superseded) ▶ Next session (written end of session 67, 2026-12-04 ~10:30am PT)',
    'old plan 67',
    '',
    '## Session 67 (2026-12-04, ~6:30am PT)',
    's67',
    '',
    '## Session 66 (2026-12-03)',
    's66',
    '',
    '## Session 65 (2026-12-03)',
    's65',
    '',
    '## Previous session (58)',
    'state at 2026-11-05',
    '',
    '## Earlier sessions (reference)',
    '### Session 48',
    'no date here',
    '',
    '## Key Facts',
    'facts',
    '',
  ].join('\n');
  const heads = (md) => handoffSections(md).sections.map((s) => s.split('\n')[0]);

  it('keeps 3 session records', () => { expect(KEEP_SESSIONS).toBe(3); });
  it('cuts the handoff at ## headings; ### stays inside its section', () => {
    const { preamble, sections } = handoffSections(HANDOFF);
    expect(preamble).toBe('# Handoff\n**Last updated:** 2026-12-04.\n');
    expect(sections).toHaveLength(10);
    expect(sections[8]).toBe('## Earlier sessions (reference)\n### Session 48\nno date here\n');
  });
  it('a handoff with no ## heading is all preamble', () => {
    expect(handoffSections('# only\ntext')).toEqual({ preamble: '# only\ntext', sections: [] });
  });
  it('a "## Session N" heading gives its number; any other heading = -1', () => {
    expect(sessionNumber('## Session 68 (2026-12-04)')).toBe(68);
    expect(sessionNumber('## Previous session (58)')).toBe(-1);
    expect(sessionNumber('## Key Facts')).toBe(-1);
  });
  it('a section goes to the quarter of the first date in its heading', () => {
    expect(archiveFile('## Session 61 (2026-12-01)\nsee 2026-07-01', '2027-02-01')).toBe('archive/handoff-2026-Q4.md');
  });
  it('no date in the heading: the first date in its body', () => {
    expect(archiveFile('## Previous session (58)\nstate at 2026-11-05, then 2026-01-02', '2027-02-01')).toBe('archive/handoff-2026-Q4.md');
    expect(archiveFile('## Previous session (30)\nat 2026-03-31', '2027-02-01')).toBe('archive/handoff-2026-Q1.md');
    expect(archiveFile('## Previous session (31)\nat 2026-04-01', '2027-02-01')).toBe('archive/handoff-2026-Q2.md');
  });
  it('no date at all: the quarter of today', () => {
    expect(archiveFile('## Earlier sessions (reference)\ntext', '2027-02-01')).toBe('archive/handoff-2027-Q1.md');
  });
  it('keeps the preamble, START HERE, the current Next session, the 3 newest Session records and reference sections', () => {
    const { kept } = splitHandoff(HANDOFF, '2026-12-04');
    expect(kept.startsWith('# Handoff\n**Last updated:** 2026-12-04.\n')).toBe(true);
    expect(heads(kept)).toEqual([
      '## ▶ START HERE (every session)',
      '## ▶ Next session (written end of session 68, 2026-12-04 ~11:25am PT)',
      '## Session 68 (2026-12-04, ~10:25am PT)',
      '## Session 67 (2026-12-04, ~6:30am PT)',
      '## Session 66 (2026-12-03)',
      '## Key Facts',
    ]);
  });
  it('moves superseded plans, older Session records and Previous/Earlier records, in file order, by quarter', () => {
    const { moved } = splitHandoff(HANDOFF, '2027-02-01');
    expect(Object.fromEntries(Object.entries(moved).map(([f, s]) => [f, s.map((x) => x.split('\n')[0])]))).toEqual({
      'archive/handoff-2026-Q4.md': [
        '## (superseded) ▶ Next session (written end of session 67, 2026-12-04 ~10:30am PT)',
        '## Session 65 (2026-12-03)',
        '## Previous session (58)',
      ],
      'archive/handoff-2027-Q1.md': ['## Earlier sessions (reference)'],
    });
  });
  it('the newest 3 are kept by number, not by position', () => {
    const md = '## Session 9 (2026-12-01)\na\n## Session 12 (2026-12-04)\nb\n## Session 10 (2026-12-02)\nc\n## Session 11 (2026-12-03)\nd\n';
    expect(heads(splitHandoff(md, '2026-12-04').kept)).toEqual(['## Session 12 (2026-12-04)', '## Session 10 (2026-12-02)', '## Session 11 (2026-12-03)']);
  });
  it('nothing moves from a handoff already archived, and the text is unchanged', () => {
    const { kept } = splitHandoff(HANDOFF, '2026-12-04');
    expect(splitHandoff(kept, '2026-12-04')).toEqual({ kept, moved: {} });
  });
  it('a new archive file gets a title for its quarter, then the sections', () => {
    expect(addToArchive(null, 'archive/handoff-2026-Q4.md', ['## Session 65 (2026-12-03)\ns65\n', '## Previous session (58)\nx\n'])).toBe(
      '# Session handoff archive, 2026-Q4\n\nOlder sections of `SESSION_HANDOFF.md`, moved by `npm run handoff:archive` (#429). Newest first.\n\n'
      + '## Session 65 (2026-12-03)\ns65\n\n## Previous session (58)\nx\n');
  });
  it('an existing archive gets the new sections above the older ones (newest first)', () => {
    const existing = '# Session handoff archive, 2026-Q4\n\nintro\n\n## Session 64 (2026-12-02)\ns64\n';
    expect(addToArchive(existing, 'archive/handoff-2026-Q4.md', ['## Session 65 (2026-12-03)\ns65\n'])).toBe(
      '# Session handoff archive, 2026-Q4\n\nintro\n\n## Session 65 (2026-12-03)\ns65\n\n## Session 64 (2026-12-02)\ns64\n');
  });
  it('an existing archive with no sections yet gets the new ones after its title', () => {
    expect(addToArchive('# Title\n\nintro\n', 'archive/handoff-2026-Q4.md', ['## Session 65\ns65'])).toBe('# Title\n\nintro\n\n## Session 65\ns65\n');
  });
  it('a singular "Earlier session (N)" record is archived too', () => {
    expect(splitHandoff('## Earlier session (49)\nold\n', '2026-12-04').moved).toEqual({ 'archive/handoff-2026-Q4.md': ['## Earlier session (49)\nold\n'] });
  });
  it('a "(superseded)" mark at the end of the heading is archived as well', () => {
    expect(Object.values(splitHandoff('## ▶ Next session (written 2026-12-03) (superseded)\nold\n', '2026-12-04').moved).flat()).toHaveLength(1);
  });
  it('only "## Session N" records take the 3 keep slots: a higher-numbered Previous session (N) never does', () => {
    const md = '## Session 5 (2026-12-01)\na\n## Previous session (9)\nat 2026-11-01\n';
    const { kept, moved } = splitHandoff(md, '2026-12-04');
    expect(heads(kept)).toEqual(['## Session 5 (2026-12-01)']);
    expect(moved).toEqual({ 'archive/handoff-2026-Q4.md': ['## Previous session (9)\nat 2026-11-01\n'] });
  });
  it('triple backticks inside a line, or after text, open no fence', () => {
    const md = '## Session 9 (2026-12-01)\na ``` b\n## Session 8 (2026-11-30)\nb\n';
    expect(handoffSections(md).sections.map((x) => x.split('\n')[0])).toEqual(['## Session 9 (2026-12-01)', '## Session 8 (2026-11-30)']);
  });
  it('an indented fence counts', () => {
    expect(handoffSections('## A\n  ```\n## B\n  ```\n').sections).toHaveLength(1);
  });
  it('a "## " line inside a code fence is not a heading', () => {
    const md = '## Session 9 (2026-12-01)\n```\n## Session 1 (2026-01-01)\n```\nend\n';
    expect(handoffSections(md).sections).toEqual([md]);
  });
  it('a CRLF handoff splits the same as an LF one', () => {
    expect(handoffSections(HANDOFF.replace(/\n/g, '\r\n'))).toEqual(handoffSections(HANDOFF));
  });
  it('extra spaces inside a session heading still read', () => {
    expect(sessionNumber('## Session  68')).toBe(68);
    expect(sessionNumber('##  Session 68')).toBe(68);
    expect(Object.values(splitHandoff('##  Previous session (58)\nx\n', '2026-12-04').moved).flat()).toHaveLength(1);
  });
  it('extra blank lines at the end of an existing archive are trimmed', () => {
    expect(addToArchive('# T\n\n## Old\nx\n\n\n', 'archive/handoff-2026-Q4.md', ['## New\ny'])).toBe('# T\n\n## New\ny\n\n## Old\nx\n');
  });
  it('a handoff that starts with ## gains no leading blank line', () => {
    expect(splitHandoff('## Session 9 (2026-12-01)\na\n## Session 1 (2026-01-01)\nb\n## Session 2 (2026-01-02)\nc\n## Session 3 (2026-01-03)\nd', '2026-12-04').kept)
      .toBe('## Session 9 (2026-12-01)\na\n## Session 2 (2026-01-02)\nc\n## Session 3 (2026-01-03)\nd');
  });
  it('the current plan skips a Next session heading marked (superseded) at its end', () => {
    const md = '## ▶ Next session (written 2026-12-03) (superseded)\nold\n## ▶ Next session (written 2026-12-04)\nnew\n';
    expect(currentNextSession(md)).toEqual({ heading: '▶ Next session (written 2026-12-04)', body: 'new' });
  });
  it('archiving keeps every section exactly once: kept plus moved holds the same sections', () => {
    const { kept, moved } = splitHandoff(HANDOFF, '2027-02-01');
    const all = [...handoffSections(kept).sections, ...Object.values(moved).flat()];
    expect(all.sort()).toEqual([...handoffSections(HANDOFF).sections].sort());
  });
  it('an existing archive with several sections keeps them all, apart and in order, below the new ones', () => {
    const existing = '# T\n\nintro\n\n## Session 64 (2026-12-02)\ns64\n\n## Session 63 (2026-12-02)\ns63\n';
    expect(addToArchive(existing, 'archive/handoff-2026-Q4.md', ['## Session 65 (2026-12-03)\ns65\n'])).toBe(
      '# T\n\nintro\n\n## Session 65 (2026-12-03)\ns65\n\n## Session 64 (2026-12-02)\ns64\n\n## Session 63 (2026-12-02)\ns63\n');
  });
  it('trailing blank lines collapse to one blank line between archived sections', () => {
    expect(addToArchive(null, 'archive/handoff-2026-Q4.md', ['## A\na\n\n\n', '## B\nb\n\n'])).toBe(
      '# Session handoff archive, 2026-Q4\n\nOlder sections of `SESSION_HANDOFF.md`, moved by `npm run handoff:archive` (#429). Newest first.\n\n## A\na\n\n## B\nb\n');
    expect(addToArchive('# T\n\n\n', 'archive/handoff-2026-Q4.md', ['## A\na'])).toBe('# T\n\n## A\na\n');
  });
  it('session:end lists a handoff with old sections, and how to fix it', () => {
    expect(archiveOpen(HANDOFF)).toEqual(['handoff: 4 old section(s) to archive: run `npm run handoff:archive`, then commit the notes']);
  });
  it('session:end: an archived handoff, or none, has nothing open here', () => {
    expect(archiveOpen(splitHandoff(HANDOFF, '2026-12-04').kept)).toEqual([]);
    expect(archiveOpen(null)).toEqual([]);
  });
});
