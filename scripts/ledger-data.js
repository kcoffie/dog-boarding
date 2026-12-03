/* global process */
/**
 * The process ledger as data (#407, REQ-663): `npm run ledger:data`. Parses the ledger's tables
 * (Defects, Promises, Reviews), fails on a malformed row, computes the running totals and writes
 * both to ledger.json next to the ledger, for the dashboards.
 *
 * Ledger: notes/LEDGER.md when the private notes are cloned at notes/, else out/LEDGER.md.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLedger, summarizeLedger } from '../src/lib/processMetrics.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = existsSync(join(ROOT, 'notes')) ? join(ROOT, 'notes/LEDGER.md') : join(ROOT, 'out/LEDGER.md');

try {
  const ledger = parseLedger(readFileSync(LEDGER, 'utf8'));
  const totals = summarizeLedger(ledger);
  const out = join(dirname(LEDGER), 'ledger.json');
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), totals, ...ledger }, null, 1) + '\n');
  const gates = Object.entries(totals.byGate).filter(([, n]) => n).map(([g, n]) => `${g} ${n}`).join(', ');
  console.log(`[ledger:data] ${totals.defects} defects (${gates}); roster/pay ${totals.rosterPay}; open ${totals.openDefects}`);
  console.log(`[ledger:data] promises on time ${totals.onTime} of ${totals.decided} decided (${totals.promises} listed); reviews ${totals.reviews}, ${totals.reviewsWithMust} with a must`);
  console.log(`[ledger:data] → ${out.slice(ROOT.length + 1)}`);
} catch (err) {
  console.error(`[ledger:data] ${err.message}`);
  process.exit(1);
}
