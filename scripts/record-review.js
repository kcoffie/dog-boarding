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
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReviewSummary, reviewRow, appendReviewRow, parseLedger } from '../src/lib/processMetrics.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = existsSync(join(ROOT, 'notes')) ? join(ROOT, 'notes/LEDGER.md') : join(ROOT, 'out/LEDGER.md');

try {
  const file = process.argv[2];
  const text = readFileSync(file && file !== '-' ? file : 0, 'utf8');
  const summary = parseReviewSummary(text);
  // The date the review is recorded, in San Francisco
  const date = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }).slice(5);
  const before = existsSync(LEDGER) ? readFileSync(LEDGER, 'utf8') : '# Ledger\n';
  const after = appendReviewRow(before, reviewRow(summary, date));
  if (existsSync(LEDGER)) parseLedger(after); // a broken ledger is never written
  mkdirSync(dirname(LEDGER), { recursive: true });
  writeFileSync(LEDGER, after);
  console.log(`[ledger:review] ${summary.ref}: ${summary.verdict}, must ${summary.must}, should ${summary.should}, nit ${summary.nit}, roster/pay ${summary.rosterPay ? 'yes' : 'no'} → ${LEDGER.slice(ROOT.length + 1)}`);
} catch (err) {
  console.error(`[ledger:review] ${err.message}`);
  process.exit(1);
}
