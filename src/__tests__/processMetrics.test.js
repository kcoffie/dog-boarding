/**
 * Process metrics. Expected values come from REQ-663's acceptance criteria.
 * @requirements REQ-663
 *
 * Boundaries faked: the Stryker job log (text in the shape CI prints, with its colour codes),
 * the GitHub run list (as the runner maps it), the reviewer's output and the ledger's markdown.
 * IDs are synthetic. December is PST (UTC-8).
 */
import { describe, it, expect } from 'vitest';
import {
  parseMutationLog, checkMutation, parseReviewSummary, parseLedger, summarizeLedger, reviewRow, appendReviewRow,
  MUTATION_MAX_AGE_MS, MUTATION_DROP_POINTS, mutationRunRecord, mergeMutationRuns, historyEntry, reviewDate, isRepeatReview,
} from '../lib/processMetrics.js';

const at = (iso) => new Date(iso);
const NOW = at('2026-12-03T20:00:00Z'); // Thu 12:00 PT
const run = (id, iso, score, extra = {}) => ({ id, at: iso, event: 'push', conclusion: 'success', score, ...extra });

describe('mutation score from a Stryker log', () => {
  const LOG = [
    '2026-12-02T21:22:24.2457807Z                             | % Mutation score |          |           |            |          |          |',
    '2026-12-02T21:22:24.2458892Z All files                   |  69.76 |   78.90 |     8014 |        20 |       2148 |     1334 |        6 |',
    '2026-12-02T21:22:24.2478710Z \x1b[32m21:22:23 (2629) INFO MutationTestReportHelper\x1b[39m Final mutation score of 69.76 is greater than or equal to break threshold 50',
  ].join('\n');

  it('reads the score and threshold from the final line, colour codes ignored', () => {
    const m = parseMutationLog(LOG);
    expect(m.score).toBe(69.76);
    expect(m.threshold).toBe(50);
  });
  it('reads killed, timeout, survived and no-coverage from the All files row', () => {
    expect(parseMutationLog(LOG)).toEqual({ score: 69.76, threshold: 50, killed: 8014, timeout: 20, survived: 2148, noCoverage: 1334 });
  });
  it('counts are null when the All files row is missing', () => {
    expect(parseMutationLog('Final mutation score of 61.5 is lower than break threshold 62')).toEqual({
      score: 61.5, threshold: 62, killed: null, timeout: null, survived: null, noCoverage: null,
    });
  });
  it('the threshold is null when the final line names none', () => {
    expect(parseMutationLog('Final mutation score of 70').threshold).toBeNull();
  });
  it('a log with no final score has no score', () => {
    expect(parseMutationLog(LOG.split('\n').slice(0, 2).join('\n'))).toBeNull();
  });
});

describe('mutation check', () => {
  it('a run that could not be read is a warn naming why', () => {
    const { results, metric } = checkMutation([], NOW, 'gh: not logged in');
    expect(results).toEqual([{ id: 'mutation', key: 'read', status: 'warn', detail: "Mutation runs couldn't be read: gh: not logged in" }]);
    expect(metric).toBeNull();
  });
  it('no finished run is a warn', () => {
    expect(checkMutation([], NOW).results).toEqual([{ id: 'mutation', key: 'none', status: 'warn', detail: 'No finished Mutation run found' }]);
  });
  it('the same score as the previous run passes and is recorded with it', () => {
    const { results, metric } = checkMutation([run(1, '2026-12-01T23:48:40Z', 68.21), run(2, '2026-12-02T21:15:39Z', 68.21)], NOW);
    expect(results).toEqual([{ id: 'mutation', key: 'score', status: 'pass', detail: 'Mutation score 68.21% at 12/02, 13:15 (previous 68.21% at 12/01, 15:48)' }]);
    expect(metric).toEqual({ score: 68.21, at: '2026-12-02T21:15:39Z', runId: 2, event: 'push', previous: 68.21 });
  });
  it('a higher score passes', () => {
    expect(checkMutation([run(2, '2026-12-02T21:15:39Z', 69.76), run(1, '2026-12-01T23:48:40Z', 68.21)], NOW).results[0].status).toBe('pass');
  });
  it('a single scored run passes with no previous score', () => {
    const { results, metric } = checkMutation([run(2, '2026-12-02T21:15:39Z', 69.76)], NOW);
    expect(results[0].detail).toBe('Mutation score 69.76% at 12/02, 13:15');
    expect(metric.previous).toBeNull();
  });
  it('a drop of exactly 1 point is a warn keyed by the run', () => {
    expect(MUTATION_DROP_POINTS).toBe(1);
    const { results } = checkMutation([run(1, '2026-12-01T23:48:40Z', 69.5), run(2, '2026-12-02T21:15:39Z', 68.5)], NOW);
    expect(results).toEqual([{ id: 'mutation', key: 'drop:2', status: 'warn', detail: 'Mutation score dropped 1 points to 68.5% at 12/02, 13:15 (previous 69.5% at 12/01, 15:48)' }]);
  });
  it('a drop under 1 point is info', () => {
    const { results } = checkMutation([run(1, '2026-12-01T23:48:40Z', 69.5), run(2, '2026-12-02T21:15:39Z', 68.51)], NOW);
    expect(results).toEqual([{ id: 'mutation', key: 'score', status: 'info', detail: 'Mutation score 68.51% at 12/02, 13:15, down 0.99 (previous 69.5% at 12/01, 15:48)' }]);
  });
  it('the newest run older than 8 days is a warn', () => {
    expect(MUTATION_MAX_AGE_MS).toBe(8 * 24 * 3600e3);
    const old = new Date(NOW.getTime() - MUTATION_MAX_AGE_MS - 1).toISOString();
    expect(checkMutation([run(1, old, 70)], NOW).results[0]).toEqual({ id: 'mutation', key: 'age', status: 'warn', detail: 'No Mutation run in 8 days (last 11/25, 11:59)' });
  });
  it('a run exactly 8 days old is not late', () => {
    const edge = new Date(NOW.getTime() - MUTATION_MAX_AGE_MS).toISOString();
    expect(checkMutation([run(1, edge, 70)], NOW).results.map((r) => r.key)).toEqual(['score']);
  });
  it('the newest run not success is a warn naming it, and the score still compares', () => {
    const { results } = checkMutation([run(1, '2026-12-01T23:48:40Z', 66), run(2, '2026-12-02T21:15:39Z', 49, { conclusion: 'failure' })], NOW);
    expect(results).toEqual([
      { id: 'mutation', key: 'run:2', status: 'warn', detail: 'Mutation run 2 at 12/02, 13:15 ended failure (score 49%)' },
      { id: 'mutation', key: 'drop:2', status: 'warn', detail: 'Mutation score dropped 17 points to 49% at 12/02, 13:15 (previous 66% at 12/01, 15:48)' },
    ]);
  });
  it('a cancelled newest run with no score compares the two scored runs before it', () => {
    const { results, metric } = checkMutation([
      run(1, '2026-11-30T20:00:00Z', 68), run(2, '2026-12-01T20:00:00Z', 69), run(3, '2026-12-02T20:00:00Z', null, { conclusion: 'cancelled' }),
    ], NOW);
    expect(results[0]).toEqual({ id: 'mutation', key: 'run:3', status: 'warn', detail: 'Mutation run 3 at 12/02, 12:00 ended cancelled' });
    expect(results[1].status).toBe('pass');
    expect(metric.runId).toBe(2);
    expect(metric.previous).toBe(68);
  });
  it('no run with a score is a warn and records nothing', () => {
    const { results, metric } = checkMutation([run(1, '2026-12-02T20:00:00Z', null)], NOW);
    expect(results).toEqual([{ id: 'mutation', key: 'score', status: 'warn', detail: 'No Mutation run has a score in its log' }]);
    expect(metric).toBeNull();
  });
});

describe('reviewer summary block', () => {
  const block = (lines) => `Findings…\n\nREVIEW-SUMMARY\n${lines.join('\n')}\n`;
  const GOOD = ['ref: PR #404', 'verdict: changes-requested', 'must: 3', 'should: 5', 'nit: 0', 'roster_pay: yes'];

  it('reads every field', () => {
    expect(parseReviewSummary(block(GOOD))).toEqual({ ref: 'PR #404', verdict: 'changes-requested', must: 3, should: 5, nit: 0, rosterPay: true });
  });
  it('reads a block inside a code fence and stops at the fence', () => {
    const text = '```\nREVIEW-SUMMARY\nref: feat/x\nverdict: approve\nmust: 0\nshould: 1\nnit: 2\nroster_pay: no\n```\nafter: ignored';
    expect(parseReviewSummary(text)).toEqual({ ref: 'feat/x', verdict: 'approve', must: 0, should: 1, nit: 2, rosterPay: false });
  });
  it('no block is an error', () => {
    expect(() => parseReviewSummary('Nothing worth flagging.')).toThrow('no REVIEW-SUMMARY block');
  });
  it('two blocks are an error', () => {
    expect(() => parseReviewSummary(block(GOOD) + block(GOOD))).toThrow('more than one REVIEW-SUMMARY block');
  });
  it.each(['ref', 'verdict', 'must', 'should', 'nit', 'roster_pay'])('a missing %s is an error', (key) => {
    expect(() => parseReviewSummary(block(GOOD.filter((l) => !l.startsWith(`${key}:`))))).toThrow(`summary has no ${key}`);
  });
  it('a verdict other than approve or changes-requested is an error', () => {
    expect(() => parseReviewSummary(block(GOOD.map((l) => (l.startsWith('verdict') ? 'verdict: lgtm' : l))))).toThrow('verdict must be approve or changes-requested, not lgtm');
  });
  it('a count that is not a whole number is an error', () => {
    expect(() => parseReviewSummary(block(GOOD.map((l) => (l.startsWith('must') ? 'must: 1.5' : l))))).toThrow('must must be a whole number, not 1.5');
  });
  it('roster_pay other than yes or no is an error', () => {
    expect(() => parseReviewSummary(block(GOOD.map((l) => (l.startsWith('roster_pay') ? 'roster_pay: maybe' : l))))).toThrow('roster_pay must be yes or no, not maybe');
  });
  it('approve with a must is an error', () => {
    expect(() => parseReviewSummary(block(GOOD.map((l) => (l.startsWith('verdict') ? 'verdict: approve' : l))))).toThrow('verdict approve with must-fix findings');
  });
  it('approve with no must is accepted', () => {
    expect(parseReviewSummary(block(['ref: PR #1', 'verdict: approve', 'must: 0', 'should: 0', 'nit: 0', 'roster_pay: no'])).verdict).toBe('approve');
  });
  it('a line that is not key: value is an error', () => {
    expect(() => parseReviewSummary(block([...GOOD.slice(0, 2), 'two musts', ...GOOD.slice(2)]))).toThrow('summary line isn\'t "key: value": two musts');
  });
});

const LEDGER = `# Ledger

Intro text | with a pipe that isn't a table.

## Defects
| Found | Ref | What | Caught by | Should have been caught by | Roster/pay | Open for |
|---|---|---|---|---|---|---|
| 10-26 | PR #1 | Boundary dropped | reviewer | test | roster yes | before merge |
| 11-10 | #2 | Looks saved | reviewer (on #3) | test | pay yes | open (due 12-11) |
| 12-02 | — | Daytime row missing | IC | — | roster? (daytime) | open; recheck |
| 12-01 | #4 | False alarm | check | test | no (false alarm) | open (low) |

## Promises (dated high-priority work)
| Ref | Due | Shipped | On time |
|---|---|---|---|
| #5 | 11-06 | 11-05 | yes |
| #6 | 11-20 → 12-11 | open | no (moved) |
| #7 | 12-23 | open | |

**Running score:** written by hand.
`;

describe('ledger as data', () => {
  it('reads every table row with its columns and the defect gate', () => {
    const l = parseLedger(LEDGER);
    expect(l.defects).toHaveLength(4);
    expect(l.defects[1]).toEqual({
      Found: '11-10', Ref: '#2', What: 'Looks saved', 'Caught by': 'reviewer (on #3)', 'Should have been caught by': 'test',
      'Roster/pay': 'pay yes', 'Open for': 'open (due 12-11)', gate: 'reviewer',
    });
    expect(l.promises.map((p) => p.Ref)).toEqual(['#5', '#6', '#7']);
    expect(l.reviews).toEqual([]);
  });
  it('a wrong header is an error naming the section and line', () => {
    expect(() => parseLedger(LEDGER.replace('| Found | Ref |', '| When | Ref |'))).toThrow('defects, line 6: header must be | Found | Ref | What | Caught by | Should have been caught by | Roster/pay | Open for |');
  });
  it('a row with the wrong number of cells is an error', () => {
    expect(() => parseLedger(LEDGER.replace('| #5 | 11-06 | 11-05 | yes |', '| #5 | 11-06 | yes |'))).toThrow('promises, line 16: 3 cells, the header has 4');
  });
  it('a defect caught by something that is not a gate is an error', () => {
    expect(() => parseLedger(LEDGER.replace('| IC | — |', '| luck | — |'))).toThrow('defects, line 10: "Caught by" must start with one of test, mutation, reviewer, architect, build, check, IC, alert, Kate, prod, not "luck"');
  });
  it('no Defects rows is an error', () => {
    expect(() => parseLedger('# Ledger\n## Promises (dated high-priority work)\n| Ref | Due | Shipped | On time |\n')).toThrow('no Defects rows found');
  });
  it('tables under other headings are ignored', () => {
    expect(parseLedger(`${LEDGER}\n## Notes\n| anything | at all |\n`).defects).toHaveLength(4);
  });
  it('totals: by gate, roster/pay yes, open, on time of decided, reviews with a must', () => {
    const withReviews = appendReviewRow(appendReviewRow(LEDGER, '| 12-03 | PR #8 | changes-requested | 2 | 1 | 0 | yes |'), '| 12-03 | PR #9 | approve | 0 | 3 | 1 | no |');
    const totals = summarizeLedger(parseLedger(withReviews));
    expect(totals).toEqual({
      defects: 4,
      byGate: { test: 0, mutation: 0, reviewer: 2, architect: 0, build: 0, check: 1, IC: 1, alert: 0, Kate: 0, prod: 0 },
      rosterPay: 2,
      openDefects: 3,
      promises: 3,
      onTime: 1,
      decided: 2,
      reviews: 2,
      reviewsWithMust: 1,
    });
  });
});

describe('recording a review in the ledger', () => {
  it('the row holds date, ref, verdict, counts and roster/pay', () => {
    expect(reviewRow({ ref: 'PR #404', verdict: 'changes-requested', must: 3, should: 5, nit: 0, rosterPay: true }, '12-02'))
      .toBe('| 12-02 | PR #404 | changes-requested | 3 | 5 | 0 | yes |');
  });
  it('a pipe in the ref cannot break the table', () => {
    expect(reviewRow({ ref: 'a|b', verdict: 'approve', must: 0, should: 0, nit: 0, rosterPay: false }, '12-03'))
      .toBe('| 12-03 | a/b | approve | 0 | 0 | 0 | no |');
  });
  it('with no Reviews table, one is created before Promises', () => {
    const md = appendReviewRow(LEDGER, '| 12-03 | PR #8 | approve | 0 | 0 | 0 | no |');
    const lines = md.split('\n');
    const reviews = lines.indexOf('## Reviews');
    expect(lines.slice(reviews, reviews + 4)).toEqual(['## Reviews', '| Date | Ref | Verdict | Must | Should | Nit | Roster/pay |', '|---|---|---|---|---|---|---|', '| 12-03 | PR #8 | approve | 0 | 0 | 0 | no |']);
    expect(lines[reviews + 5]).toBe('## Promises (dated high-priority work)');
    expect(parseLedger(md).reviews).toHaveLength(1);
  });
  it('with no Promises heading either, the table goes at the end', () => {
    const md = appendReviewRow('# Ledger\n', '| 12-03 | PR #8 | approve | 0 | 0 | 0 | no |');
    expect(md.split('\n').slice(-5)).toEqual(['## Reviews', '| Date | Ref | Verdict | Must | Should | Nit | Roster/pay |', '|---|---|---|---|---|---|---|', '| 12-03 | PR #8 | approve | 0 | 0 | 0 | no |', '']);
  });
  it('a later row goes after the last row of the Reviews table, not after the next section', () => {
    const once = appendReviewRow(LEDGER, '| 12-03 | PR #8 | approve | 0 | 0 | 0 | no |');
    const twice = appendReviewRow(once, '| 12-04 | PR #9 | approve | 0 | 1 | 0 | no |');
    expect(parseLedger(twice).reviews.map((r) => r.Ref)).toEqual(['PR #8', 'PR #9']);
    expect(parseLedger(twice).promises).toHaveLength(3);
  });
  it('a Reviews heading with no table is an error', () => {
    expect(() => appendReviewRow('# L\n## Reviews\n\n## Promises\n', '| x |')).toThrow('the Reviews section has no table header');
  });
});

describe('input as people and tools really write it', () => {
  it('a log with Windows line ends and multi-part colour codes still parses', () => {
    const log = '\x1b[1;32mAll files\x1b[0m|69.76|78.90|8014|20|2148|1334|6|\r\n\x1b[32mINFO\x1b[39m Final mutation score of 69.76 is greater than or equal to break threshold 62.5\r\n';
    expect(parseMutationLog(log)).toEqual({ score: 69.76, threshold: 62.5, killed: 8014, timeout: 20, survived: 2148, noCoverage: 1334 });
  });
  it('the All files row reads with wide padding', () => {
    expect(parseMutationLog('All files   |   69.76   |   78.90   |   8014   |   20   |   2148   |   1334   |   6   |\nFinal mutation score of 69.76').killed).toBe(8014);
  });
  it('a summary with Windows line ends, an indented marker and a fence that opens the next block', () => {
    const text = '  REVIEW-SUMMARY  \r\nref: PR #1\r\nverdict : approve\r\nmust:0\r\nshould: 12\r\nnit: 0\r\nroster_pay: no\r\n  ```text\r\nlater: x\r\n';
    expect(parseReviewSummary(text)).toEqual({ ref: 'PR #1', verdict: 'approve', must: 0, should: 12, nit: 0, rosterPay: false });
  });
  it('a key in capitals is not a key', () => {
    expect(() => parseReviewSummary('REVIEW-SUMMARY\nref: PR #1\nverdict: approve\nMust: 0\n')).toThrow('summary line isn\'t "key: value": Must: 0');
  });
  it('an empty value is a missing field', () => {
    expect(() => parseReviewSummary('REVIEW-SUMMARY\nref:\nverdict: approve\nmust: 0\nshould: 0\nnit: 0\nroster_pay: no\n')).toThrow('summary has no ref');
  });
  const L = [
    '# Ledger',
    '## Defects',
    'Rows below | read by the script |',
    '  | Found | Ref | What | Caught by | Should have been caught by | Roster/pay | Open for |',
    '| :--- | --- | --- | --- | --- | --- | ---: |',
    '| 12-01 | - | A dash ref | check | test | no | closed, was open 2 days |',
    '### Defects',
    '| not | a | header |',
    '##  Promises (dated high-priority work)',
    '| Ref | Due | Shipped | On time |',
    '|---|---|---|---|',
    '| #1 | 12-01 | 12-01 | yes |',
    '| #2 | 12-02 | open | moved (no new date) |',
    '| #3 | 12-03 | 12-05 | no (yes was promised) |',
  ].join('\r\n');
  it('a ledger with Windows line ends, indented rows, aligned separators, a "-" cell and a ### subheading', () => {
    const l = parseLedger(L);
    expect(l.defects.map((d) => d.Ref)).toEqual(['-']);
    expect(l.promises.map((p) => p.Ref)).toEqual(['#1', '#2', '#3']);
  });
  it('"open" inside the cell, "yes" not first, or no yes/no at the start do not count', () => {
    const t = summarizeLedger(parseLedger(L));
    expect([t.openDefects, t.decided, t.onTime]).toEqual([0, 2, 1]);
  });
  it('reviews with a must count each review with one or more', () => {
    let md = L;
    for (const row of ['| 12-03 | PR #8 | changes-requested | 2 | 0 | 0 | yes |', '| 12-03 | PR #9 | changes-requested | 1 | 0 | 0 | no |', '| 12-03 | PR #10 | approve | 0 | 0 | 0 | no |']) md = appendReviewRow(md, row);
    expect(summarizeLedger(parseLedger(md)).reviewsWithMust).toBe(2);
  });
  it('a Reviews table at the end of the file takes later rows, indented rows and prose included', () => {
    const md = '# L\n## Defects\n| Found | Ref | What | Caught by | Should have been caught by | Roster/pay | Open for |\n|---|---|---|---|---|---|---|\n| 1 | 2 | 3 | check | 5 | no | 7 |\n##  Reviews\n  | Date | Ref | Verdict | Must | Should | Nit | Roster/pay |\n|---|---|---|---|---|---|---|\n  | 12-01 | PR ## 1 | approve | 0 | 0 | 0 | no |\nTotals | below |';
    const out = appendReviewRow(md, '| 12-03 | PR #8 | approve | 0 | 0 | 0 | no |');
    expect(out.split('\n').slice(-2)).toEqual(['| 12-03 | PR #8 | approve | 0 | 0 | 0 | no |', 'Totals | below |']);
  });
  it('a ### Reviews subheading or "## Reviews old" is not the Reviews section', () => {
    for (const h of ['### Reviews', '## Reviews old']) {
      const md = appendReviewRow(`# L\n${h}\n| a |\n## Promises x\n`, '| r |');
      expect(md.split('\n').filter((l) => l === '## Reviews')).toHaveLength(1);
    }
  });
  it('with no Promises heading, the new table follows one blank line', () => {
    expect(appendReviewRow('# Ledger', '| r |')).toBe('# Ledger\n\n## Reviews\n| Date | Ref | Verdict | Must | Should | Nit | Roster/pay |\n|---|---|---|---|---|---|---|\n| r |\n');
  });
  it('"##Promises" with no space is not the Promises heading', () => {
    expect(appendReviewRow('# L\n##Promises', '| r |').endsWith('| r |\n')).toBe(true);
  });
  it('a two-decimal threshold reads whole', () => {
    expect(parseMutationLog('Final mutation score of 70 is lower than break threshold 62.55').threshold).toBe(62.55);
  });
  it('a line of spaces ends the summary block', () => {
    const text = 'REVIEW-SUMMARY\nref: PR #1\nverdict: approve\nmust: 0\nshould: 0\nnit: 0\nroster_pay: no\n   \nNot a key line';
    expect(parseReviewSummary(text).ref).toBe('PR #1');
  });
  it('a row with "# " inside a cell stays a row, not a heading', () => {
    const md = '## Defects\n| Found | Ref | What | Caught by | Should have been caught by | Roster/pay | Open for |\n|---|---|---|---|---|---|---|\n| 1 | issue # 5 | x | check | y | no | z |\n| 2 | b | x | check | y | no | z |';
    expect(parseLedger(md).defects.map((d) => d.Found)).toEqual(['1', '2']);
  });
  it('"## Reviewsold" is not the Reviews heading', () => {
    expect(appendReviewRow('# L\n## Reviewsold\n| a |', '| r |').split('\n').filter((l) => l === '## Reviews')).toHaveLength(1);
  });
  it('"##  Promises" (two spaces) is the Promises heading; "### Promises" is not', () => {
    expect(appendReviewRow('# L\n##  Promises\n', '| r |').indexOf('## Reviews')).toBeLessThan(appendReviewRow('# L\n##  Promises\n', '| r |').indexOf('##  Promises'));
    const sub = appendReviewRow('# L\n### Promises\n', '| r |');
    expect(sub.indexOf('## Reviews')).toBeGreaterThan(sub.indexOf('### Promises'));
  });
});

describe('mutation run cache (read each log once, retry what failed)', () => {
  const apiRun = (id, created_at, conclusion = 'success') => ({ id, created_at, event: 'push', conclusion, head_sha: 'abcdef1234567' });
  const LOG = 'All files | 69.76 | 78.90 | 8014 | 20 | 2148 | 1334 | 6 |\nFinal mutation score of 69.76 is greater than or equal to break threshold 50';

  it('a log with a score is cached with it', () => {
    expect(mutationRunRecord(apiRun(5, '2026-12-02T21:15:39Z'), { log: LOG })).toEqual({
      id: 5, at: '2026-12-02T21:15:39Z', event: 'push', conclusion: 'success', sha: 'abcdef1', score: 69.76, threshold: 50, killed: 8014, timeout: 20, survived: 2148, noCoverage: 1334,
    });
  });
  it('a run with no job is cached with no score', () => {
    expect(mutationRunRecord(apiRun(5, '2026-12-02T21:15:39Z', 'cancelled'), { noJob: true })).toEqual({
      id: 5, at: '2026-12-02T21:15:39Z', event: 'push', conclusion: 'cancelled', sha: 'abcdef1', score: null,
    });
  });
  it.each([404, 410])('a log that is gone (HTTP %i) is cached with no score', (httpStatus) => {
    expect(mutationRunRecord(apiRun(5, '2026-12-02T21:15:39Z'), { httpStatus }).score).toBeNull();
  });
  it.each([null, 500, 403, 429])('a log that failed to read (HTTP %s) is not cached', (httpStatus) => {
    expect(mutationRunRecord(apiRun(5, '2026-12-02T21:15:39Z'), { httpStatus })).toBeNull();
  });
  it('a finished log with no final score is cached with no score', () => {
    expect(mutationRunRecord(apiRun(5, '2026-12-02T21:15:39Z', 'cancelled'), { log: 'Stryker started' }).score).toBeNull();
  });
  it('a cached run is not read again; a new one is read and cached, oldest first', () => {
    const reads = [];
    const cached = { id: 1, at: '2026-12-01T00:00:00Z', score: 68 };
    const out = mergeMutationRuns([apiRun(2, '2026-12-02T00:00:00Z'), apiRun(1, '2026-12-01T00:00:00Z')], [cached], (run) => {
      reads.push(run.id);
      return { id: run.id, at: run.created_at, score: 70 };
    });
    expect(reads).toEqual([2]);
    expect(out.runs.map((r) => r.id)).toEqual([2, 1]);
    expect(out.cache.map((r) => r.id)).toEqual([1, 2]);
    expect(out.unread).toEqual([]);
  });
  it('the cache is written oldest first even when an older run is read after a newer cached one', () => {
    const out = mergeMutationRuns([apiRun(1, '2026-11-01T00:00:00Z')], [{ id: 3, at: '2026-12-03T00:00:00Z', score: 70 }, { id: 2, at: '2026-12-02T00:00:00Z', score: 69 }],
      (run) => ({ id: run.id, at: run.created_at, score: 66 }));
    expect(out.cache.map((r) => r.id)).toEqual([1, 2, 3]);
  });
  it('a run whose log failed is left out of the cache and the runs, and named as unread', () => {
    const out = mergeMutationRuns([apiRun(3, '2026-12-03T00:00:00Z'), apiRun(2, '2026-12-02T00:00:00Z')], [{ id: 2, at: '2026-12-02T00:00:00Z', score: 69 }], () => null);
    expect(out.unread).toEqual([3]);
    expect(out.runs.map((r) => r.id)).toEqual([2]);
    expect(out.cache.map((r) => r.id)).toEqual([2]);
  });
  it('cached runs no longer listed stay in the cache (the score over time)', () => {
    const out = mergeMutationRuns([], [{ id: 1, at: '2026-11-01T00:00:00Z', score: 66 }], () => null);
    expect(out.cache).toHaveLength(1);
    expect(out.runs).toEqual([]);
  });
  it('an unread run is a warn, and the scored runs still compare', () => {
    const { results } = checkMutation([run(2, '2026-12-02T21:15:39Z', 69.76)], NOW, null, [3]);
    expect(results).toEqual([
      { id: 'mutation', key: 'unread:3', status: 'warn', detail: "Mutation run 3's log couldn't be read (tried again next check)" },
      { id: 'mutation', key: 'score', status: 'pass', detail: 'Mutation score 69.76% at 12/02, 13:15' },
    ]);
  });
  it('an unread run with nothing else listed warns twice: unread, and no finished run', () => {
    expect(checkMutation([], NOW, null, [3]).results.map((r) => r.key)).toEqual(['unread:3', 'none']);
  });
  it('each history line carries the mutation metric with the time, counts and results', () => {
    expect(historyEntry(NOW, { pass: 1 }, [{ id: 'x' }], { score: 69.76 })).toEqual({
      at: '2026-12-03T20:00:00.000Z', counts: { pass: 1 }, results: [{ id: 'x' }], metrics: { mutation: { score: 69.76 } },
    });
  });
});

describe('review follow-ups', () => {
  it('the review date is the San Francisco day (07:30Z on 12-04 is still 12-03)', () => {
    expect(reviewDate(at('2026-12-04T07:30:00Z'))).toBe('12-03');
    expect(reviewDate(at('2026-12-04T08:00:00Z'))).toBe('12-04');
  });
  it('a repeated key in the summary is an error', () => {
    expect(() => parseReviewSummary('REVIEW-SUMMARY\nref: a\nref: b\n')).toThrow('summary repeats ref');
  });
  it('a known section under a shorter heading ("## Promises") is still read', () => {
    expect(parseLedger(LEDGER.replace('## Promises (dated high-priority work)', '## Promises')).promises).toHaveLength(3);
  });
  it('the same review row twice in a row is a repeat; other counts or no reviews are not', () => {
    const row = '| 12-03 | PR #8 | approve | 0 | 0 | 0 | no |';
    const once = appendReviewRow(LEDGER, row);
    expect(isRepeatReview(once, row)).toBe(true);
    expect(isRepeatReview(once, '| 12-03 | PR #8 | approve | 0 | 1 | 0 | no |')).toBe(false);
    expect(isRepeatReview(LEDGER, row)).toBe(false);
  });
});

