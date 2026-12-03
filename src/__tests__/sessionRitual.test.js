/**
 * Session start and end. Expected values come from REQ-664's acceptance criteria.
 * @requirements REQ-664
 *
 * Boundaries faked: the handoff's markdown, vitest's output, and `git status --porcelain=v1 --branch`.
 */
import { describe, it, expect } from 'vitest';
import { currentNextSession, baselineFrom, vitestSummary, compareSuite, gitState, openWork } from '../lib/sessionRitual.js';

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
  it('none = null; "Next sessions" or a ### heading is not it', () => {
    expect(currentNextSession('# H\n## Session 1')).toBeNull();
    expect(currentNextSession('## ▶ Next sessions\nx')).toBeNull();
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
    expect(vitestSummary(' Test Files  120 passed (120)\n\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m3271 passed\x1b[39m | 1 skipped\x1b[22m (3272)\n')).toEqual({ passed: 3271, failed: 0, skipped: 1 });
  });
  it('reads failed when any did, from the Tests line only (not Test Files)', () => {
    expect(vitestSummary(' Test Files  2 failed | 118 passed (120)\n      Tests  3 failed | 3268 passed | 1 skipped (3272)')).toEqual({ passed: 3268, failed: 3, skipped: 1 });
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
    expect(vitestSummary(' ✓ Unit Tests  12 passed (fake)\n      Tests  3271 passed | 1 skipped (3272)')).toEqual({ passed: 3271, failed: 0, skipped: 1 });
  });
  it('the branch name reads without the Windows line end; a blank line is not a changed file', () => {
    const s = gitState('## main...origin/main\r\n M a.js\r\n   \r\n');
    expect(s.branch).toBe('main');
    expect(s.changed).toEqual(['a.js']);
  });
});

