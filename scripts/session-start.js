/* global process */
/**
 * Session start (#409, REQ-664): `npm run session:start`. The mechanical start of a working
 * session as one command: pull the private notes and main, run the suite against the handoff's
 * baseline, the daily check, the deploy check and the ledger, then print the handoff's current
 * "Next session" steps. A failing step doesn't stop the others; the summary lists each.
 * The judgment part (what to dig into, what to ask) is the `session-start` skill.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './privatePath.js';
import { currentNextSession, baselineFrom, vitestSummary, compareSuite, gitState, pullPlan, startExit } from '../src/lib/sessionRitual.js';

const NOTES = join(ROOT, 'notes');
const HANDOFF = join(NOTES, 'SESSION_HANDOFF.md');
const summary = [];

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}
function step(name, status, detail) {
  summary.push({ name, status, detail });
  console.log(`\n[session:start] ${name}: ${status} ${detail}`);
}

// 1. Pull: notes always; main only when it's the branch checked out
if (existsSync(NOTES)) {
  // Rebase, not fast-forward only: the scheduled daily check commits to the notes every day (#413)
  const r = run('git', ['-C', NOTES, 'pull', '--rebase', '--autostash', '-q']);
  step('notes pull', r.code ? 'fail' : 'pass', r.code ? r.out.split('\n')[0] : '');
} else {
  step('notes pull', 'info', 'no notes/ (private notes not cloned)');
}
const repo = gitState(run('git', ['status', '--porcelain=v1', '--branch']).out);
if (pullPlan(repo.branch) === 'pull') {
  const r = run('git', ['pull', '--ff-only', '-q']);
  step('main pull', r.code ? 'fail' : 'pass', r.code ? r.out.split('\n')[0] : run('git', ['log', '--oneline', '-1']).out);
} else {
  const r = run('git', ['fetch', '-q']);
  const uncommitted = repo.changed.length ? `; ${repo.changed.length} uncommitted` : '';
  step('main pull', r.code ? 'fail' : 'info', r.code ? `on ${repo.branch}: fetch failed (${r.out.split('\n')[0]})` : `on ${repo.branch}, not main: fetched only${uncommitted}`);
}

// 2. Suite against the baseline the handoff recorded
const next = existsSync(HANDOFF) ? currentNextSession(readFileSync(HANDOFF, 'utf8')) : null;
const suite = run('npx', ['vitest', 'run']);
const verdict = compareSuite(vitestSummary(suite.out), next ? baselineFrom(next.body) : null, suite.code);
step('tests', verdict.status, verdict.detail);

// 3. Production checks and the ledger (their own output is printed as is)
for (const [name, args] of [['check:daily', ['run', '-s', 'check:daily']], ['check:deploy', ['run', '-s', 'check:deploy']], ['ledger:data', ['run', '-s', 'ledger:data']]]) {
  const r = run('npm', args);
  console.log(`\n${r.out}`);
  step(name, r.code ? 'fail' : 'pass', '');
}

// 4. The plan; its heading is recorded (out/, git-ignored) so session:end can tell it was rewritten (#414)
if (next) {
  mkdirSync(join(ROOT, 'out'), { recursive: true });
  writeFileSync(join(ROOT, 'out', 'session-start.json'), `${JSON.stringify({ at: new Date().toISOString(), heading: next.heading })}\n`);
}
if (next) console.log(`\n=== ${next.heading} ===\n${next.body}`);
else console.log('\n[session:start] no "▶ Next session" section found in notes/SESSION_HANDOFF.md');

console.log('\n[session:start] summary');
for (const s of summary) console.log(`  ${s.status.padEnd(4)} ${s.name}${s.detail ? `: ${s.detail}` : ''}`);
process.exit(startExit(summary));
