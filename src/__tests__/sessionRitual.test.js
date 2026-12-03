/**
 * Session start and end. Expected values come from REQ-664's acceptance criteria.
 * @requirements REQ-664
 *
 * Boundaries faked: the handoff's markdown, vitest's output, and `git status --porcelain=v1 --branch`.
 */
import { describe, it, expect } from 'vitest';
import { currentNextSession, baselineFrom, vitestSummary, compareSuite, gitState, openWork, pullPlan, startExit, repoOpenWork, endOpen, ageText } from '../lib/sessionRitual.js';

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

