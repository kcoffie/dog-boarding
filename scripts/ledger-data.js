/* global process */
/**
 * The process ledger as data (#407, REQ-663): `npm run ledger:data`. Parses the ledger's tables
 * (Defects, Promises, Reviews), fails on a malformed row, computes the running totals and writes
 * both to ledger.json next to the ledger, for the dashboards. `--check` validates and prints only
 * (writes nothing), for session:end.
 *
 * Ledger: notes/LEDGER.md when the private notes are cloned at notes/, else out/LEDGER.md.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT, privatePath } from './privatePath.js';
import { parseLedger, summarizeLedger } from '../src/lib/processMetrics.js';

const LEDGER = privatePath('LEDGER.md', 'LEDGER.md');

try {
  const ledger = parseLedger(readFileSync(LEDGER, 'utf8'));
  const totals = summarizeLedger(ledger);
  const out = join(dirname(LEDGER), 'ledger.json');
  const checkOnly = process.argv.includes('--check');
  if (!checkOnly) writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), totals, ...ledger }, null, 1) + '\n');
  const gates = Object.entries(totals.byGate).filter(([, n]) => n).map(([g, n]) => `${g} ${n}`).join(', ');
  console.log(`[ledger:data] ${totals.defects} defects (${gates}); roster/pay ${totals.rosterPay}; open ${totals.openDefects}`);
  console.log(`[ledger:data] promises on time ${totals.onTime} of ${totals.decided} decided (${totals.promises} listed); reviews ${totals.reviews}, ${totals.reviewsWithMust} with a must`);
  console.log(checkOnly ? '[ledger:data] --check: valid, nothing written' : `[ledger:data] → ${out.slice(ROOT.length + 1)}`);
} catch (err) {
  console.error(`[ledger:data] ${err.message}`);
  process.exit(1);
}
