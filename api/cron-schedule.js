/**
 * Cron handler: scan schedule pages and queue new appointments.
 *
 * Hobby plan schedule (vercel.json): "5 0 * * *" — once per day at 12:05am UTC
 * Pro plan schedule (upgrade path):  "0 * * * *" — every hour
 *
 * Strategy: fetch THREE pages per call —
 *   1. Current week (always) — catches active long-stay boardings
 *   2. Next week (always) — eliminates 1-week discovery blind spot
 *   3. Cursor week (rotating, weeks 2–8) — advances +7d each call, wraps at today+56d
 *
 * This ensures bookings in the next 2 weeks are seen every night, and bookings
 * 2–8 weeks out appear within 6 nights (one full cursor cycle over weeks 2–7).
 *
 * Core logic lives in src/lib/scraper/syncRunner.js — this is a thin Vercel
 * handler wrapper responsible only for auth gating and health tracking.
 *
 * Runs on Node.js runtime (NOT edge) so process.env is available.
 *
 * @requirements REQ-109, REQ-657, REQ-111
 */

import { createClient } from '@supabase/supabase-js';
import { runScheduleSync } from '../src/lib/scraper/syncRunner.js';
import { writeCronHealth } from './_cronHealth.js';

export const config = { runtime: 'nodejs' };

function getSupabase() {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supabase env vars not configured');
  return createClient(url, key);
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const supabase = getSupabase();

    // Write 'started' immediately so the health checker can detect hard crashes.
    await writeCronHealth(supabase, 'schedule', 'started', { action: 'running' }, null);

    // Only this nightly run reconciles removed bookings (#316)
    const result = await runScheduleSync(supabase, { reconcile: true });

    if (result.action === 'session_failed') {
      await writeCronHealth(supabase, 'schedule', 'failure', { action: 'session_failed' }, result.error?.slice(0, 500));
      return res.status(200).json({ ok: true, ...result });
    }

    // Not a cron failure: the breaker alerted when it tripped, and ops-watch reports it daily (#324)
    if (result.action === 'site_blocked') {
      await writeCronHealth(supabase, 'schedule', 'success', { action: 'site_blocked' }, null);
      return res.status(200).json({ ok: true, ...result });
    }

    if (result.action === 'session_cleared') {
      await writeCronHealth(supabase, 'schedule', 'success', { action: 'session_cleared', reason: result.reason }, null);
      return res.status(200).json({ ok: true, ...result });
    }

    // A scan whose enqueues failed is red, with the same counts so ops-watch can read `found` (#275).
    // So is one whose removed-bookings alert wasn't delivered: never silent (REQ-652, #316).
    const rec = result.reconcile;
    const alertLost = rec?.alertDelivered === false;
    const failed = result.action === 'enqueue_failed';
    // #387: a failed daytime save or a held day is never silent (ops-watch reports a failed scan)
    const errors = [
      failed ? `${result.failedEnqueues} enqueue(s) failed` : null,
      alertLost ? 'the removed-bookings alert was not delivered' : null,
      result.daytimeErrors > 0 ? `${result.daytimeErrors} daytime page save(s) failed` : null,
      result.daytimeHeld?.length > 0 ? `daytime visits not marked on ${result.daytimeHeld.join(', ')}: 2 or more would go, more than half (check the schedule page)` : null,
      result.daytimeUnjudged > 0 ? `${result.daytimeUnjudged} schedule page(s) judged no day (redirected, or visits the parser couldn't read)` : null,
    ].filter(Boolean);
    await writeCronHealth(supabase, 'schedule', errors.length > 0 ? 'failure' : 'success', {
      ...(failed ? { action: 'enqueue_failed', failedEnqueues: result.failedEnqueues, failedEnqueueIds: result.failedEnqueueIds } : {}),
      pagesScanned: result.pagesScanned,
      found: result.found,
      skipped: result.skipped,
      queued: result.queued,
      requeuedEdited: result.requeuedEdited,
      urlChangesIgnored: result.urlChangesIgnored,
      cursorAdvancedTo: result.cursorAdvancedTo,
      queueDepth: result.queueDepth,
      daytimeUpserted: result.daytimeUpserted,
      daytimeGone: result.daytimeGone,
      daytimeHeld: result.daytimeHeld,
      daytimeErrors: result.daytimeErrors,
      daytimeUnjudged: result.daytimeUnjudged,
      ...(rec ? {
        reconcile: {
          mode: rec.mode,
          candidates: rec.candidates,
          present: rec.present.length,
          gone: rec.gone.length,
          archived: rec.archived,
          restores: rec.restores.length,
          skipped: rec.skipped,
          errors: rec.errors,
          alertDelivered: rec.alertDelivered,
        },
        // #399: what the status steps did (counts only)
        ...(rec.status ? {
          statusChanges: rec.status.changes.length,
          sweepOpened: rec.status.sweep.opened.length,
          statusGuardTripped: rec.status.guard !== null,
        } : {}),
      } : {}),
    }, errors.length > 0 ? errors.join('; ') : null);

    // The response carries counts only, not the removed bookings' names
    const { reconcile: _rec, ...counts } = result;
    return res.status(200).json({ ok: true, ...counts, ...(rec ? { reconcile: { mode: rec.mode, gone: rec.gone.length, archived: rec.archived } } : {}) });
  } catch (err) {
    console.error('[CronSchedule] ❌ Unhandled error:', err.message, err.stack);
    try {
      const supabase = getSupabase();
      await writeCronHealth(supabase, 'schedule', 'failure', null, err.message.slice(0, 500));
    } catch { /* ignore */ }
    return res.status(500).json({ error: err.message });
  }
}
