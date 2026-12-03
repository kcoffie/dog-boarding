/**
 * Session start and end (#409, REQ-664): the rules behind `npm run session:start` and
 * `npm run session:end`. No I/O here: scripts/session-start.js and scripts/session-end.js run the
 * commands; this file reads their output and the handoff.
 *
 * @requirements REQ-664
 */

const NEXT = /^##\s+▶\s*Next session\b/;

/**
 * The handoff's current "Next session" section: the first `## ▶ Next session` heading (a superseded
 * one is headed `## (superseded) ▶ …`, so it never matches), up to the next `## ` heading.
 * @param {string} md  the handoff
 * @returns {{ heading: string, body: string } | null}
 */
export function currentNextSession(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  const start = lines.findIndex((l) => NEXT.test(l));
  if (start === -1) return null;
  let end = start + 1;
  // Stryker disable next-line EqualityOperator: one step past the end reads undefined, which no heading matches, and slice stops at the end anyway
  while (end < lines.length && !/^##\s/.test(lines[end])) end++;
  return { heading: lines[start].replace(/^##\s+/, ''), body: lines.slice(start + 1, end).join('\n').trim() };
}

/**
 * The suite baseline the handoff recorded: the first "N passed / M skipped" in the section.
 * @param {string} text
 * @returns {{ passed: number, skipped: number } | null}
 */
export function baselineFrom(text) {
  const m = text.replace(/\*/g, '').match(/(\d+)\s+passed\s*\/\s*(\d+)\s+skipped/);
  return m ? { passed: Number(m[1]), skipped: Number(m[2]) } : null;
}

/**
 * Vitest's summary line: "Tests  3271 passed | 1 skipped (3272)", with "N failed" when any did.
 * @param {string} output  vitest's output (colour codes allowed)
 * @returns {{ passed: number, failed: number, skipped: number } | null}  null when there is no summary
 */
export function vitestSummary(output) {
  // eslint-disable-next-line no-control-regex
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  const SUMMARY = /^\s*Tests\s+\d/;
  const line = lines.find((l) => SUMMARY.test(l));
  if (!line) return null;
  const n = (word) => Number((line.match(new RegExp(`(\\d+) ${word}`)) ?? [0, 0])[1]);
  return { passed: n('passed'), failed: n('failed'), skipped: n('skipped') };
}

/**
 * The suite against the baseline: any failure, no summary, or fewer passing tests than the
 * baseline = fail; more = pass (new tests); same = pass; no baseline = info.
 * @param {{ passed: number, failed: number, skipped: number } | null} now
 * @param {{ passed: number, skipped: number } | null} baseline
 * @returns {{ status: 'pass'|'info'|'fail', detail: string }}
 */
export function compareSuite(now, baseline) {
  if (!now) return { status: 'fail', detail: 'No test summary (the suite did not finish)' };
  const got = `${now.passed} passed / ${now.skipped} skipped${now.failed ? ` / ${now.failed} failed` : ''}`;
  if (now.failed > 0) return { status: 'fail', detail: `${got}: tests fail` };
  if (!baseline) return { status: 'info', detail: `${got} (no baseline in the handoff)` };
  const want = `${baseline.passed} / ${baseline.skipped}`;
  if (now.passed < baseline.passed) return { status: 'fail', detail: `${got}: fewer than the baseline ${want}` };
  return { status: 'pass', detail: `${got} (baseline ${want})` };
}

/**
 * `git status --porcelain=v1 --branch` read: branch, ahead/behind its upstream, changed files.
 * @param {string} porcelain
 * @returns {{ branch: string, upstream: boolean, ahead: number, behind: number, changed: string[] }}
 */
export function gitState(porcelain) {
  // Stryker disable next-line StringLiteral: split always returns at least one element, so the default never applies
  const [head = '', ...rest] = porcelain.replace(/\r/g, '').split('\n');
  const m = head.match(/^## (.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/);
  // Stryker disable next-line Regex: "No commits yet on" only ever starts git's line
  const branch = m ? m[1].replace(/^No commits yet on /, '') : '';
  // Stryker disable next-line StringLiteral: with no match there are no counts; any text without "ahead N" reads 0
  const counts = m?.[3] ?? '';
  const num = (word) => Number((counts.match(new RegExp(`${word} (\\d+)`)) ?? [0, 0])[1]);
  return { branch, upstream: Boolean(m?.[2]), ahead: num('ahead'), behind: num('behind'), changed: rest.filter((l) => l.trim()).map((l) => l.slice(3)) };
}

/**
 * What a repo still owes before the session ends: changed files, commits not pushed, a branch with
 * no upstream. Each is one line; none = clean.
 * @param {string} name  'repo' or 'notes'
 * @param {ReturnType<typeof gitState>} s
 * @returns {string[]}
 */
export function openWork(name, s) {
  const out = [];
  if (s.changed.length) out.push(`${name}: ${s.changed.length} uncommitted (${s.changed.slice(0, 5).join(', ')}${s.changed.length > 5 ? ', …' : ''})`);
  if (!s.upstream && s.branch && s.branch !== 'HEAD (no branch)') out.push(`${name}: branch ${s.branch} has no upstream (not pushed)`);
  if (s.ahead) out.push(`${name}: ${s.ahead} commit(s) on ${s.branch} not pushed`);
  return out;
}
