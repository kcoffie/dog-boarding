/* global process */
/**
 * Session end (#409, REQ-664): `npm run session:end`. What is still open before a working session
 * ends: uncommitted or unpushed work in the repo and the private notes, open PRs, a ledger that
 * doesn't parse, and how old the last daily check is. Exits 1 when anything is open.
 * Writing the handoff and the next prompt is the `session-end` skill.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, privatePath } from './privatePath.js';
import { gitState, openWork } from '../src/lib/sessionRitual.js';

const NOTES = join(ROOT, 'notes');
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

const open = [];
const repo = gitState(run('git', ['status', '--porcelain=v1', '--branch']).out);
open.push(...openWork('repo', repo));
if (existsSync(NOTES)) open.push(...openWork('notes', gitState(run('git', ['-C', NOTES, 'status', '--porcelain=v1', '--branch']).out)));

const prs = run('gh', ['pr', 'list', '--state', 'open', '--json', 'number,title,headRefName', '-q', '.[] | "#\\(.number) \\(.headRefName): \\(.title)"']);
const ledger = run('npm', ['run', '-s', 'ledger:data']);
if (ledger.code) open.push(`ledger: ${ledger.out.split('\n')[0]}`);

const history = privatePath('checks/history.jsonl', 'check-daily-history.jsonl');
let lastCheck = 'never';
if (existsSync(history)) {
  const last = readFileSync(history, 'utf8').trim().split('\n').at(-1);
  // real-moment: when the last daily check ran
  try { lastCheck = new Date(JSON.parse(last).at).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }) + ' PT'; } catch { lastCheck = 'unreadable'; }
}

console.log(`[session:end] repo on ${repo.branch}; last check:daily ${lastCheck}`);
console.log(`[session:end] open PRs: ${prs.code ? `couldn't list (${prs.out.split('\n')[0]})` : prs.out || 'none'}`);
if (!ledger.code) console.log(ledger.out.split('\n').slice(0, 2).join('\n'));
if (open.length) {
  console.log('[session:end] still open:');
  for (const o of open) console.log(`  - ${o}`);
} else {
  console.log('[session:end] nothing uncommitted or unpushed');
}
process.exit(open.length ? 1 : 0);
