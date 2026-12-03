/* global process */
/**
 * Record a reviewer summary in the process ledger (#407, REQ-663): `npm run ledger:review -- <file>`
 * (or the review on stdin). Reads the REVIEW-SUMMARY block the reviewer agent ends with
 * (.claude/agents/reviewer.md) and adds one row to the ledger's Reviews table.
 *
 * The ledger names bookings, so it lives outside the public repo: notes/LEDGER.md when the private
 * notes are cloned at notes/, else out/LEDGER.md (both git-ignored).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ROOT, privatePath } from './privatePath.js';
import { parseReviewSummary, reviewRow, appendReviewRow, parseLedger, reviewDate, isRepeatReview } from '../src/lib/processMetrics.js';

const LEDGER = privatePath('LEDGER.md', 'LEDGER.md');

try {
  const file = process.argv[2];
  const text = readFileSync(file && file !== '-' ? file : 0, 'utf8');
  const summary = parseReviewSummary(text);
  const before = existsSync(LEDGER) ? readFileSync(LEDGER, 'utf8') : '# Ledger\n';
  const row = reviewRow(summary, reviewDate(new Date()));
  if (existsSync(LEDGER) && isRepeatReview(before, row)) {
    console.error(`[ledger:review] the last review row is already this one: not added again (${row})`);
    process.exit(1);
  }
  const after = appendReviewRow(before, row);
  if (existsSync(LEDGER)) parseLedger(after); // a broken ledger is never written
  mkdirSync(dirname(LEDGER), { recursive: true });
  writeFileSync(LEDGER, after);
  console.log(`[ledger:review] ${summary.ref}: ${summary.verdict}, must ${summary.must}, should ${summary.should}, nit ${summary.nit}, roster/pay ${summary.rosterPay ? 'yes' : 'no'} → ${LEDGER.slice(ROOT.length + 1)}`);
} catch (err) {
  console.error(`[ledger:review] ${err.message}`);
  process.exit(1);
}
