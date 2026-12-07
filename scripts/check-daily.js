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
 * Scheduled runs (#413): `--scheduled` is the daily workflow in the private notes repo. It skips
 * the mutation check (its previous results are carried forward), sends one Telegram alert when a
 * new fail appears, and writes the cron_health 'check-daily' heartbeat (with how the run was started),
 * which ops-watch (Vercel) reports when its newest scheduled run is missing, older than 30 h, or failed.
 * Sessions never write the heartbeat, so a session run can't hide a dead schedule.
 * Exit codes (EXIT): 0 nothing failed, 1 something failed, 2 the check crashed. A scheduled run
 * that finished exits 0, or 1 when its alert wasn't delivered (exitCodeAfterAlert).
 *
 * Env (from .env.local or the workflow): VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY; scheduled
 * runs also TELEGRAM_BOT_TOKEN, TELEGRAM_ALERT_CHAT_ID.
 */
import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT, privatePath } from './privatePath.js';
import { evaluate, ageResults, summarize, NIGHTLY_MAX_AGE_MS, latestEntry, carryForward, scheduledAlert, finishRun, runEvent, EXIT } from '../src/lib/dailyCheck.js';
import { alertAndLog } from '../src/lib/alertKate.js';
import { writeCronHealth } from '../api/_cronHealth.js';
import { checkMutation, mutationRunRecord, mergeMutationRuns, historyEntry } from '../src/lib/processMetrics.js';
import { checkPlan, scheduledCarry, planUnreadable, parseOpenIssues, openIssuesText } from '../src/lib/planCheck.js';
import { pacificClock } from '../src/lib/rosterTrigger.js';
import { fetchAllRows } from '../src/lib/fetchAllRows.js';

const url = process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('[check-daily] Missing VITE_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (run from the repo root with .env.local present)');
  process.exit(EXIT.crash);
}
const db = createClient(url, key);
const showAll = process.argv.includes('--all');
const scheduled = process.argv.includes('--scheduled');
const HISTORY = privatePath('checks/history.jsonl', 'check-daily-history.jsonl');
const MUTATION_CACHE = join(dirname(HISTORY), 'mutation-runs.json');
// The private sprint plan (#430). The scheduled run's checkout includes it (root files come with the
// `checks` sparse checkout); without it (a public clone) the plan check is one info line
const PLAN = join(ROOT, 'notes', 'SPRINT_PLAN.md');
/** Finished Mutation runs looked at (each new one costs one log download, ~3 MB). */
const MUTATION_RUNS = 10;

function must({ data, error, count }, what) {
  if (error) throw new Error(`${what}: ${error.message}`);
  return count ?? data;
}

function lastRun() {
  return existsSync(HISTORY) ? latestEntry(readFileSync(HISTORY, 'utf8')) : null;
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
  const boardings = await fetchAllRows((afterId, limit) => {
    const query = db.from('boardings')
      .select('id, external_id, dog_id, arrival_datetime, departure_datetime, booking_status, night_rate, dogs(night_rate)')
      .is('cancelled_at', null).gte('departure_datetime', from).order('id').limit(limit);
    return afterId === null ? query : query.gt('id', afterId);
  }).catch((err) => { throw new Error(`boardings: ${err.message}`); });
  const statusChanges = must(await db.from('booking_status_changes')
    .select('external_id, old_status, new_status, source, seen_at').gt('seen_at', changesSince).order('seen_at'), 'booking_status_changes');
  // Every boarding row, as the app loads them (useBoardings: all rows, cancelled included; #314)
  const boardingCount = must(await db.from('boardings').select('id', { count: 'exact', head: true }), 'boardings count');
  const livePayments = must(await db.from('payments').select('id', { count: 'exact', head: true }).is('deleted_at', null), 'payments');

  return {
    cronRows: Object.fromEntries(cron.map((r) => [r.cron_name, r])),
    siteAccess: site[0] ?? null,
    queue,
    messages,
    boardings: boardings.map(({ dogs, ...b }) => ({ ...b, dog_night_rate: dogs?.night_rate ?? null })),
    boardingCount,
    statusChanges,
    livePayments,
  };
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** How a failed `gh api` call ended: its HTTP status, if it printed one. */
function httpStatus(err) {
  const m = String(err.stderr ?? err.message).match(/HTTP (\d{3})/);
  return m ? Number(m[1]) : null;
}

/** One run's record from its log (rules in mutationRunRecord: what is cached and what is retried). */
function readRun(run) {
  const jobs = JSON.parse(gh(['api', `repos/{owner}/{repo}/actions/runs/${run.id}/jobs`])).jobs;
  if (!jobs[0]) return mutationRunRecord(run, { noJob: true });
  try {
    return mutationRunRecord(run, { log: gh(['api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${jobs[0].id}/logs`]) });
  } catch (err) {
    return mutationRunRecord(run, { httpStatus: httpStatus(err) });
  }
}

function readMutation(now) {
  try {
    const cache = existsSync(MUTATION_CACHE) ? JSON.parse(readFileSync(MUTATION_CACHE, 'utf8')) : [];
    const list = JSON.parse(gh(['api', `repos/{owner}/{repo}/actions/workflows/mutation.yml/runs?branch=main&status=completed&per_page=${MUTATION_RUNS}`]));
    const merged = mergeMutationRuns(list.workflow_runs, cache, readRun);
    mkdirSync(dirname(MUTATION_CACHE), { recursive: true });
    writeFileSync(MUTATION_CACHE, JSON.stringify(merged.cache, null, 1) + '\n');
    return checkMutation(merged.runs, now, null, merged.unread);
  } catch (err) {
    return checkMutation([], now, String(err.stderr || err.message).trim().split('\n')[0]);
  }
}

/** The plan check (#430): rules in planCheck.js; this reads the plan and the open issues. */
function readPlan(now) {
  const today = pacificClock(now).date;
  if (!existsSync(PLAN)) return checkPlan(null, null, today);
  let md;
  try {
    md = readFileSync(PLAN, 'utf8');
  } catch (err) {
    return planUnreadable(err.message);
  }
  try {
    const issues = parseOpenIssues(openIssuesText(process.env, (path) => readFileSync(path, 'utf8'),
      () => gh(['issue', 'list', '--state', 'open', '--limit', '1000', '--json', 'number,title'])));
    return checkPlan(md, issues, today);
  } catch (err) {
    return checkPlan(md, null, today, String(err.stderr || err.message).trim().split('\n')[0]);
  }
}

const ICON = { pass: '✓', info: '·', warn: '!', fail: '✗' };

(async () => {
  const now = new Date();
  const previous = lastRun();
  const mutation = scheduled ? { results: [], metric: previous?.metrics?.mutation ?? null } : readMutation(now);
  // A scheduled run without the plan (fallback) carries the last session's plan results, so they still age (#430)
  const planHere = existsSync(PLAN);
  const plan = planHere || !scheduled ? readPlan(now) : [];
  const fresh = [...evaluate(await snapshot(now, previous), now), ...mutation.results, ...plan];
  const results = ageResults(scheduled ? carryForward(fresh, previous, scheduledCarry(planHere)) : fresh, previous, now);
  const { counts, exitCode } = summarize(results);

  for (const status of ['fail', 'warn', ...(showAll ? ['info', 'pass'] : [])]) {
    for (const r of results.filter((x) => x.status === status)) console.log(`${ICON[status]} ${status.padEnd(4)} ${r.id.padEnd(13)} ${r.detail}`);
  }
  // real-moment: the time this check ran
  console.log(`\n[check-daily] ${now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })} PT: ${counts.fail} fail, ${counts.warn} warn, ${counts.info} info, ${counts.pass} pass${showAll ? '' : ' (--all lists info and pass)'}`);

  // A scheduled run alerts first, so the history line records whether the alert got through
  // (an undelivered alert is retried by the next run: newFails)
  let alerted = null;
  if (scheduled) {
    const text = scheduledAlert(results, previous);
    alerted = text ? await alertAndLog(db, 'check-daily', text) : null;
    console.log(`[check-daily] alert: ${text ? (alerted ? 'delivered' : 'NOT delivered') : 'no new fail'}`);
  }
  mkdirSync(dirname(HISTORY), { recursive: true });
  const entry = historyEntry(now, counts, results, mutation.metric);
  appendFileSync(HISTORY, JSON.stringify(scheduled ? { ...entry, alerted } : entry) + '\n');
  console.log(`[check-daily] history: ${HISTORY.slice(ROOT.length + 1)}`);
  await finish({ scheduled, exitCode, counts, alerted });
})().catch(async (err) => {
  console.error(`[check-daily] crashed: ${err.message}`);
  await finish({ scheduled, crashed: err.message });
});

/** End the run as finishRun decides (the rules and their tests are in dailyCheck.js). */
async function finish(run) {
  const { exit, writeHeartbeat, beat } = finishRun({ ...run, event: runEvent(process.env) });
  if (writeHeartbeat) await writeCronHealth(db, 'check-daily', beat.status, beat.result, beat.error);
  process.exit(exit);
}
