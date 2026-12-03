/**
 * Process metrics (#407, REQ-663): the rules for collecting how the development process is doing,
 * so the numbers are recorded as they happen instead of rebuilt by hand from CI logs and PR comments.
 *
 * - The repo-wide mutation score, read from the `Mutation` workflow's log (checkMutation is a
 *   daily-check result; the runner caches each run's score).
 * - The reviewer agent's summary block (parseReviewSummary), appended to the ledger as a row.
 * - The ledger's markdown tables as data (parseLedger, summarizeLedger).
 *
 * No I/O here: scripts/check-daily.js, scripts/record-review.js and scripts/ledger-data.js read
 * and write; this file only parses and decides.
 *
 * @requirements REQ-663
 */
import { sfTime, HOUR_MS } from './dailyCheck.js';

/** No finished Mutation run in this long = warn. */
export const MUTATION_MAX_AGE_MS = 8 * 24 * HOUR_MS;
/** A drop of at least this many points versus the previous scored run = warn (smaller = info). */
export const MUTATION_DROP_POINTS = 1;

// Stryker disable next-line Regex: the score line and the "All files" row are found without anchors, so codes left in the text change nothing read
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;

/**
 * The repo-wide score from a Stryker log: "Final mutation score of X …threshold Y" and the
 * "All files" row of the score table (total, covered, killed, timeout, survived, no cov, errors).
 * @param {string} text  the job log
 * @returns {{ score: number, threshold: number|null, killed: number|null, timeout: number|null,
 *   survived: number|null, noCoverage: number|null } | null}  null when the log has no final score
 */
export function parseMutationLog(text) {
  const clean = text.replace(ANSI, '');
  const final = clean.match(/Final mutation score of (\d+(?:\.\d+)?)(?:.*?threshold (\d+(?:\.\d+)?))?/);
  if (!final) return null;
  const row = clean.match(/All files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|/);
  return {
    score: Number(final[1]),
    threshold: final[2] == null ? null : Number(final[2]),
    killed: row ? Number(row[3]) : null,
    timeout: row ? Number(row[4]) : null,
    survived: row ? Number(row[5]) : null,
    noCoverage: row ? Number(row[6]) : null,
  };
}

/**
 * The daily-check result for the mutation score.
 * @param {Array<{ id: number, at: string, event: string, conclusion: string, score: number|null }>} runs
 *   finished Mutation runs on main, any order
 * @param {Date} now
 * @param {string|null} [readError]  why the runs couldn't be read, if they couldn't
 * @returns {{ results: object[], metric: object|null }}
 */
export function checkMutation(runs, now, readError = null) {
  const r = (key, status, detail) => ({ id: 'mutation', key, status, detail });
  if (readError) return { results: [r('read', 'warn', `Mutation runs couldn't be read: ${readError}`)], metric: null };
  const sorted = [...runs].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  if (!sorted.length) return { results: [r('none', 'warn', 'No finished Mutation run found')], metric: null };

  const results = [];
  const latest = sorted[0];
  if (now.getTime() - Date.parse(latest.at) > MUTATION_MAX_AGE_MS) {
    results.push(r('age', 'warn', `No Mutation run in 8 days (last ${sfTime(latest.at)})`));
  }
  if (latest.conclusion !== 'success') {
    results.push(r(`run:${latest.id}`, 'warn', `Mutation run ${latest.id} at ${sfTime(latest.at)} ended ${latest.conclusion}${latest.score == null ? '' : ` (score ${latest.score}%)`}`));
  }
  const scored = sorted.filter((x) => x.score != null);
  if (!scored.length) {
    results.push(r('score', 'warn', 'No Mutation run has a score in its log'));
    return { results, metric: null };
  }
  const [cur, prev] = scored;
  const metric = { score: cur.score, at: cur.at, runId: cur.id, event: cur.event, previous: prev ? prev.score : null };
  const tail = prev ? ` (previous ${prev.score}% at ${sfTime(prev.at)})` : '';
  const drop = prev ? Math.round((prev.score - cur.score) * 100) / 100 : 0;
  if (drop >= MUTATION_DROP_POINTS) {
    results.push(r(`drop:${cur.id}`, 'warn', `Mutation score dropped ${drop} points to ${cur.score}% at ${sfTime(cur.at)}${tail}`));
  } else if (drop > 0) {
    results.push(r('score', 'info', `Mutation score ${cur.score}% at ${sfTime(cur.at)}, down ${drop}${tail}`));
  } else {
    results.push(r('score', 'pass', `Mutation score ${cur.score}% at ${sfTime(cur.at)}${tail}`));
  }
  return { results, metric };
}

// ---- Reviewer summary block ----

export const VERDICTS = ['approve', 'changes-requested'];

/**
 * The reviewer's summary block: a line `REVIEW-SUMMARY`, then `key: value` lines up to a blank line
 * or the end. Required: ref, verdict, must, should, nit (counts), roster_pay (yes/no).
 * @param {string} text  the reviewer's output
 * @returns {{ ref: string, verdict: string, must: number, should: number, nit: number, rosterPay: boolean }}
 * @throws when the block is missing, appears twice, or a field is missing or malformed
 */
export function parseReviewSummary(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const starts = lines.flatMap((l, i) => (l.trim() === 'REVIEW-SUMMARY' ? [i] : []));
  if (starts.length === 0) throw new Error('no REVIEW-SUMMARY block');
  if (starts.length > 1) throw new Error('more than one REVIEW-SUMMARY block');
  const fields = {};
  for (const line of lines.slice(starts[0] + 1)) {
    if (line.trim() === '' || line.trim().startsWith('```')) break;
    const m = line.match(/^\s*([a-z_]+)\s*:\s*(.*?)\s*$/);
    if (!m) throw new Error(`summary line isn't "key: value": ${line}`);
    fields[m[1]] = m[2];
  }
  for (const k of ['ref', 'verdict', 'must', 'should', 'nit', 'roster_pay']) {
    if (fields[k] == null || fields[k] === '') throw new Error(`summary has no ${k}`);
  }
  if (!VERDICTS.includes(fields.verdict)) throw new Error(`verdict must be ${VERDICTS.join(' or ')}, not ${fields.verdict}`);
  const count = (k) => {
    if (!/^\d+$/.test(fields[k])) throw new Error(`${k} must be a whole number, not ${fields[k]}`);
    return Number(fields[k]);
  };
  if (!['yes', 'no'].includes(fields.roster_pay)) throw new Error(`roster_pay must be yes or no, not ${fields.roster_pay}`);
  const summary = { ref: fields.ref, verdict: fields.verdict, must: count('must'), should: count('should'), nit: count('nit'), rosterPay: fields.roster_pay === 'yes' };
  if (summary.verdict === 'approve' && summary.must > 0) throw new Error('verdict approve with must-fix findings');
  return summary;
}

// ---- Ledger ----

/** The gates a defect can be caught by (first word of "Caught by"). */
export const GATES = ['test', 'mutation', 'reviewer', 'architect', 'build', 'check', 'IC', 'alert', 'Kate', 'prod'];

export const LEDGER_COLUMNS = {
  defects: ['Found', 'Ref', 'What', 'Caught by', 'Should have been caught by', 'Roster/pay', 'Open for'],
  promises: ['Ref', 'Due', 'Shipped', 'On time'],
  reviews: ['Date', 'Ref', 'Verdict', 'Must', 'Should', 'Nit', 'Roster/pay'],
};
const SECTIONS = { Defects: 'defects', 'Promises (dated high-priority work)': 'promises', Reviews: 'reviews' };

// Stryker disable next-line Regex: every table line starts with "|" (checked before), so dropping the first "|" anywhere = dropping the leading one
const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

/**
 * The ledger's tables (Defects, Promises, Reviews) as rows, each under its `##` heading (any other
 * heading ends the table). The header must match LEDGER_COLUMNS,
 * every row must have that many cells, and a defect's "Caught by" must start with a gate.
 * @param {string} md
 * @returns {{ defects: object[], promises: object[], reviews: object[] }}
 * @throws naming the section and line of the first problem
 */
export function parseLedger(md) {
  const out = { defects: [], promises: [], reviews: [] };
  const lines = md.replace(/\r/g, '').split('\n');
  let section = null;
  let header = null;
  lines.forEach((line, i) => {
    // Any heading ends the table above it; only a level-2 heading starts a ledger section
    const heading = line.match(/^(#+)\s+(.*?)\s*$/);
    if (heading) {
      section = heading[1] === '##' ? SECTIONS[heading[2]] ?? null : null;
      header = null;
      return;
    }
    if (!section || !line.trim().startsWith('|')) return;
    const row = cells(line);
    const where = `${section}, line ${i + 1}`;
    if (!header) {
      const want = LEDGER_COLUMNS[section];
      if (row.join('|') !== want.join('|')) throw new Error(`${where}: header must be | ${want.join(' | ')} |`);
      header = row;
      return;
    }
    // Stryker disable next-line Regex: a data row whose every cell starts (or ends) with "-" and isn't all dashes doesn't occur in a ledger
    if (row.every((c) => /^:?-+:?$/.test(c))) return;
    if (row.length !== header.length) throw new Error(`${where}: ${row.length} cells, the header has ${header.length}`);
    const obj = Object.fromEntries(header.map((h, j) => [h, row[j]]));
    if (section === 'defects') {
      const gate = obj['Caught by'].split(/[\s(]/)[0];
      if (!GATES.includes(gate)) throw new Error(`${where}: "Caught by" must start with one of ${GATES.join(', ')}, not "${obj['Caught by']}"`);
      obj.gate = gate;
    }
    out[section].push(obj);
  });
  if (!out.defects.length) throw new Error('no Defects rows found');
  return out;
}

/**
 * The running totals, computed from the rows so they're never written by hand.
 * @param {{ defects: object[], promises: object[], reviews: object[] }} ledger
 */
export function summarizeLedger({ defects, promises, reviews }) {
  const byGate = Object.fromEntries(GATES.map((g) => [g, defects.filter((d) => d.gate === g).length]));
  const decided = promises.filter((p) => /^(yes|no)\b/i.test(p['On time']));
  return {
    defects: defects.length,
    byGate,
    rosterPay: defects.filter((d) => /\byes\b/i.test(d['Roster/pay'])).length,
    openDefects: defects.filter((d) => /^open\b/i.test(d['Open for'])).length,
    promises: promises.length,
    onTime: decided.filter((p) => /^yes\b/i.test(p['On time'])).length,
    decided: decided.length,
    reviews: reviews.length,
    reviewsWithMust: reviews.filter((r) => Number(r.Must) > 0).length,
  };
}

/**
 * The ledger row for a review summary.
 * @param {{ ref: string, verdict: string, must: number, should: number, nit: number, rosterPay: boolean }} s
 * @param {string} date  'MM-DD' (San Francisco)
 */
export function reviewRow(s, date) {
  return `| ${date} | ${s.ref.replace(/\|/g, '/')} | ${s.verdict} | ${s.must} | ${s.should} | ${s.nit} | ${s.rosterPay ? 'yes' : 'no'} |`;
}

/**
 * The ledger with a review row added at the end of the Reviews table (the section is created
 * before "## Promises" when missing).
 * @param {string} md
 * @param {string} row
 */
export function appendReviewRow(md, row) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => /^##\s+Reviews\s*$/.test(l));
  if (start === -1) {
    const promises = lines.findIndex((l) => /^##\s+Promises/.test(l));
    const block = ['## Reviews', `| ${LEDGER_COLUMNS.reviews.join(' | ')} |`, `|${LEDGER_COLUMNS.reviews.map(() => '---').join('|')}|`, row, ''];
    if (promises === -1) return [...lines, '', ...block].join('\n');
    return [...lines.slice(0, promises), ...block, ...lines.slice(promises)].join('\n');
  }
  let last = start;
  // Stryker disable next-line Regex: "#" followed by a non-space is not a line a ledger has
  for (let i = start + 1; i < lines.length && !/^#+\s/.test(lines[i]); i++) {
    if (lines[i].trim().startsWith('|')) last = i;
  }
  if (last === start) throw new Error('the Reviews section has no table header');
  return [...lines.slice(0, last + 1), row, ...lines.slice(last + 1)].join('\n');
}
