/* global process */
/**
 * Session end (#409, REQ-664): `npm run session:end`, the last step of the `session-end` skill
 * (after the notes are committed and pushed). Reports open work in the repo and the private notes,
 * a ledger that doesn't parse, open PRs (listed, not counted) and how old the last daily check is.
 * Also (#414): the handoff's "Next session" is dated the session's day and rewritten since
 * session:start, and every PR merged this session has a recorded review. Exits 1 when anything is open. The rules are in src/lib/sessionRitual.js. Writes nothing.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, privatePath } from './privatePath.js';
import { gitState, repoOpenWork, endOpen, ageText, sessionDays, handoffOpen, reviewOpen, startMarker, archiveOpen } from '../src/lib/sessionRitual.js';
import { parseLedger } from '../src/lib/processMetrics.js';

const NOTES = join(ROOT, 'notes');
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

const ledger = run('npm', ['run', '-s', 'ledger:data', '--', '--check']);
const status = (dir) => run('git', ['-C', dir, 'status', '--porcelain=v1', '--branch']);
const repoRun = status(ROOT);
const repos = [repoOpenWork('repo', repoRun)];
if (existsSync(NOTES)) repos.push(repoOpenWork('notes', status(NOTES)));
const open = endOpen(repos, ledger);

// #414: the handoff was rewritten this session, and every PR merged this session was reviewed
const HANDOFF = join(NOTES, 'SESSION_HANDOFF.md');
const MARKER = join(ROOT, 'out', 'session-start.json');
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const marker = startMarker(read(MARKER));
open.push(...marker.open);
const days = sessionDays(marker.at, new Date());
open.push(...handoffOpen(read(HANDOFF), days, marker.heading));
open.push(...archiveOpen(read(HANDOFF)));
const merged = run('gh', ['pr', 'list', '--state', 'merged', '--limit', '100', '--search', `merged:>=${days[0]}`, '--json', 'number,headRefName,mergedAt,author']);
open.push(...reviewOpen(merged, read(privatePath('LEDGER.md', 'LEDGER.md')), days, parseLedger));

const prs = run('gh', ['pr', 'list', '--state', 'open', '--json', 'number,title,headRefName', '-q', '.[] | "#\\(.number) \\(.headRefName): \\(.title)"']);

const history = privatePath('checks/history.jsonl', 'check-daily-history.jsonl');
let lastCheck = 'never';
if (existsSync(history)) {
  try { lastCheck = ageText(JSON.parse(readFileSync(history, 'utf8').trim().split('\n').at(-1)).at, new Date()); } catch { lastCheck = 'unreadable'; }
}

console.log(`[session:end] repo on ${gitState(repoRun.stdout).branch || '?'}; last check:daily ${lastCheck}`);
console.log(`[session:end] open PRs (listed, not counted): ${prs.code ? `couldn't list (${prs.out.split('\n')[0]})` : prs.stdout.trim() || 'none'}`);
if (!ledger.code) console.log(ledger.stdout.trim().split('\n').slice(0, 2).join('\n'));
if (open.length) {
  console.log('[session:end] still open:');
  for (const o of open) console.log(`  - ${o}`);
} else {
  console.log('[session:end] nothing uncommitted or unpushed; ledger valid; handoff rewritten; every PR merged this session reviewed');
}
process.exit(open.length ? 1 : 0);
