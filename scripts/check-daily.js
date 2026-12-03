/* global process */
/**
 * Daily health check (#403, REQ-662): `npm run check:daily [--all]`.
 * Reads production (read-only, service role), prints one result per check, appends the run to a
 * history file and exits 1 when anything failed. The rules live in src/lib/dailyCheck.js; this
 * file only reads the data and writes the history.
 *
 * History: one JSON line per run. It holds booking IDs and alert text, so it is written outside
 * the public repo: notes/checks/history.jsonl when the private notes are cloned at notes/, else
 * out/check-daily-history.jsonl (both git-ignored).
 *
 * Reads named columns only: sync_appointments.raw_data holds client contact details and is never read.
 *
 * Mutation score (#407, REQ-663): the newest finished runs of the `Mutation` workflow on main, read
 * with the GitHub CLI (`gh`, signed in: job logs need auth even on a public repo). Each run's
 * score is parsed from its log once and cached next to the history (mutation-runs.json), which is
 * also the score's trend over time.
 *
 * Env (from .env.local): VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 */
import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, ageResults, summarize, NIGHTLY_MAX_AGE_MS } from '../src/lib/dailyCheck.js';
import { parseMutationLog, checkMutation } from '../src/lib/processMetrics.js';

const url = process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('[check-daily] Missing VITE_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (run from the repo root with .env.local present)');
  process.exit(1);
}
const db = createClient(url, key);
const showAll = process.argv.includes('--all');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HISTORY = existsSync(join(ROOT, 'notes')) ? join(ROOT, 'notes/checks/history.jsonl') : join(ROOT, 'out/check-daily-history.jsonl');
const MUTATION_CACHE = join(dirname(HISTORY), 'mutation-runs.json');
const PAGE = 1000; // Supabase's most rows per answer
/** Finished Mutation runs looked at (each new one costs one log download, ~3 MB). */
const MUTATION_RUNS = 10;

function must({ data, error, count }, what) {
  if (error) throw new Error(`${what}: ${error.message}`);
  return count ?? data;
}

function lastRun() {
  if (!existsSync(HISTORY)) return null;
  const lines = readFileSync(HISTORY, 'utf8').trim().split('\n').filter(Boolean);
  if (!lines.length) return null;
  try {
    return JSON.parse(lines.at(-1));
  } catch (err) {
    throw new Error(`the last line of ${HISTORY} isn't valid JSON (${err.message}): fix or remove it`, { cause: err });
  }
}

async function snapshot(now, previous) {
  const since = new Date(now.getTime() - NIGHTLY_MAX_AGE_MS).toISOString();
  const changesSince = previous?.at && previous.at < since ? previous.at : since;
  const from = new Date(now.getTime() - 30 * 24 * 3600e3).toISOString().slice(0, 10);

  const cron = must(await db.from('cron_health').select('cron_name, last_ran_at, status, result'), 'cron_health');
  const site = must(await db.from('site_access').select('session_expires_at, blocked_at, blocked_reason, cleared_at').limit(1), 'site_access');
  const queue = {};
  for (const s of ['pending', 'processing', 'failed']) {
    queue[s] = must(await db.from('sync_queue').select('id', { count: 'exact', head: true }).eq('status', s), `sync_queue ${s}`);
  }
  const messages = must(await db.from('message_log').select('sent_at, job_name, content').gte('sent_at', since).order('sent_at'), 'message_log');
  // Every page, so a long list is never cut at Supabase's row limit
  const boardings = [];
  for (let start = 0; ; start += PAGE) {
    const page = must(await db.from('boardings')
      .select('external_id, dog_id, arrival_datetime, departure_datetime, booking_status, night_rate, dogs(night_rate)')
      .is('cancelled_at', null).gte('departure_datetime', from).order('id').range(start, start + PAGE - 1), 'boardings');
    boardings.push(...page);
    if (page.length < PAGE) break;
  }
  const statusChanges = must(await db.from('booking_status_changes')
    .select('external_id, old_status, new_status, source, seen_at').gt('seen_at', changesSince).order('seen_at'), 'booking_status_changes');
  const livePayments = must(await db.from('payments').select('id', { count: 'exact', head: true }).is('deleted_at', null), 'payments');

  return {
    cronRows: Object.fromEntries(cron.map((r) => [r.cron_name, r])),
    siteAccess: site[0] ?? null,
    queue,
    messages,
    boardings: boardings.map(({ dogs, ...b }) => ({ ...b, dog_night_rate: dogs?.night_rate ?? null })),
    statusChanges,
    livePayments,
  };
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The newest finished Mutation runs on main, each with its score (cached by run ID). */
function mutationRuns() {
  const cache = existsSync(MUTATION_CACHE) ? JSON.parse(readFileSync(MUTATION_CACHE, 'utf8')) : [];
  const known = new Map(cache.map((r) => [r.id, r]));
  const list = JSON.parse(gh(['api', `repos/{owner}/{repo}/actions/workflows/mutation.yml/runs?branch=main&status=completed&per_page=${MUTATION_RUNS}`]));
  const runs = [];
  for (const run of list.workflow_runs) {
    if (!known.has(run.id)) {
      const jobs = JSON.parse(gh(['api', `repos/{owner}/{repo}/actions/runs/${run.id}/jobs`])).jobs;
      // A cancelled run may have no job or an expired log: recorded with no score, not read again
      let parsed = null;
      if (jobs[0]) {
        try { parsed = parseMutationLog(gh(['api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${jobs[0].id}/logs`])); } catch { parsed = null; }
      }
      known.set(run.id, { id: run.id, at: run.created_at, event: run.event, conclusion: run.conclusion, sha: run.head_sha.slice(0, 7), score: null, ...parsed });
    }
    runs.push(known.get(run.id));
  }
  mkdirSync(dirname(MUTATION_CACHE), { recursive: true });
  writeFileSync(MUTATION_CACHE, JSON.stringify([...known.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), null, 1) + '\n');
  return runs;
}

function readMutation(now) {
  try {
    return checkMutation(mutationRuns(), now);
  } catch (err) {
    return checkMutation([], now, (err.stderr || err.message).toString().trim().split('\n')[0]);
  }
}

const ICON = { pass: '✓', info: '·', warn: '!', fail: '✗' };

(async () => {
  const now = new Date();
  const previous = lastRun();
  const mutation = readMutation(now);
  const results = ageResults([...evaluate(await snapshot(now, previous), now), ...mutation.results], previous, now);
  const { counts, exitCode } = summarize(results);

  for (const status of ['fail', 'warn', ...(showAll ? ['info', 'pass'] : [])]) {
    for (const r of results.filter((x) => x.status === status)) console.log(`${ICON[status]} ${status.padEnd(4)} ${r.id.padEnd(13)} ${r.detail}`);
  }
  // real-moment: the time this check ran
  console.log(`\n[check-daily] ${now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })} PT: ${counts.fail} fail, ${counts.warn} warn, ${counts.info} info, ${counts.pass} pass${showAll ? '' : ' (--all lists info and pass)'}`);

  mkdirSync(dirname(HISTORY), { recursive: true });
  appendFileSync(HISTORY, JSON.stringify({ at: now.toISOString(), counts, results, metrics: { mutation: mutation.metric } }) + '\n');
  console.log(`[check-daily] history: ${HISTORY.slice(ROOT.length + 1)}`);
  process.exit(exitCode);
})().catch((err) => {
  console.error(`[check-daily] ${err.message}`);
  process.exit(1);
});
