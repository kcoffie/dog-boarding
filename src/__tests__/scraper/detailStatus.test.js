/**
 * #399: every detail read (the detail cron, the Integration Check's drain and Sync Now all save through
 * mapAndSaveAppointment) writes the page's status through the one writer, so each change is logged.
 * A re-read that the filter skips (declined, cancelled) still tells the boardings already saved.
 * Pages: twoPetPages.js parsed by the real parser; the status block is the shape read 2026-12-01.
 * @requirements REQ-111
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../lib/scraper/auth.js', async (importOriginal) => ({ ...(await importOriginal()), setSession: vi.fn() }));
vi.mock('../../lib/scraper/siteAccess.js', async (importOriginal) => ({ ...(await importOriginal()), getSiteSession: vi.fn(async () => 'session=abc') }));
vi.mock('../../lib/scraper/syncQueue.js', async (importOriginal) => ({ ...(await importOriginal()), dequeueOne: vi.fn(), getQueueDepth: vi.fn(async () => 0) }));
vi.mock('../../lib/scraper/extraction.js', async (importOriginal) => ({ ...(await importOriginal()), fetchAppointmentDetails: vi.fn() }));

import { mapAndSaveAppointment } from '../../lib/scraper/mapping.js';
import { parseAppointmentPage, fetchAppointmentDetails } from '../../lib/scraper/extraction.js';
import { runDetailSync } from '../../lib/scraper/syncRunner.js';
import { dequeueOne } from '../../lib/scraper/syncQueue.js';
import { createFakeSupabase } from './fakeSupabase.js';
import { twoPetPage } from './twoPetPages.js';

const BOOKING = 'BK000001';
// A status block as the site draws it, put where the real page has it (before the appointment info)
const withStatus = (html, text) => (text == null ? html
  : html.replace('<div class="appt-info">', `<div class="event-status"><div class="field-value">${text}</div></div>\n<div class="appt-info">`));
const read = (text) => ({ ...parseAppointmentPage(withStatus(twoPetPage(), text), `/schedule/a/${BOOKING}/1793721600`), external_id: BOOKING });
const statuses = (db) => db._mockData.boardings.map((b) => b.booking_status);
const log = (db) => db._mockData.booking_status_changes;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-24T12:00:00Z'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('REQ-111: a detail read writes the page\'s status through the one writer', () => {
  it('the page shape: the status block is read from the two-pet page', () => {
    expect(read('Requested').booking_status).toBe('pending');
  });

  it('a new booking is saved with its status and no change row (nothing changed)', async () => {
    const db = createFakeSupabase();
    await mapAndSaveAppointment(read('Requested'), { supabase: db });
    expect(statuses(db)).toEqual(['pending', 'pending']);
    expect(log(db)).toEqual([]);
  });

  it('a request read again as Completed: both dogs completed, one change row each, source detail', async () => {
    const db = createFakeSupabase();
    await mapAndSaveAppointment(read('Requested'), { supabase: db });
    await mapAndSaveAppointment(read('Completed'), { supabase: db });
    expect(statuses(db)).toEqual(['completed', 'completed']);
    expect(log(db).map((c) => [c.external_id, c.old_status, c.new_status, c.source, c.site_value]))
      .toEqual([[BOOKING, 'pending', 'completed', 'detail', 'Completed'], [BOOKING, 'pending', 'completed', 'detail', 'Completed']]);
  });

  it('a completed stay read again with no status block stays completed', async () => {
    const db = createFakeSupabase();
    await mapAndSaveAppointment(read('Completed'), { supabase: db });
    await mapAndSaveAppointment(read(null), { supabase: db });
    expect(statuses(db)).toEqual(['completed', 'completed']);
    expect(log(db)).toEqual([]);
  });

  it('a request read again with no status block is confirmed', async () => {
    const db = createFakeSupabase();
    await mapAndSaveAppointment(read('Requested'), { supabase: db });
    await mapAndSaveAppointment(read(null), { supabase: db });
    expect(statuses(db)).toEqual(['confirmed', 'confirmed']);
  });
});

describe('REQ-111: the detail cron\'s re-read that the filter skips', () => {
  const URL = `https://agirlandyourdog.com/schedule/a/${BOOKING}/1793721600`;
  const setUp = async () => {
    const db = createFakeSupabase();
    await mapAndSaveAppointment(read('Requested'), { supabase: db });
    const item = db._addQueueItem({ external_id: BOOKING, source_url: URL, title: '11/3-12', status: 'processing', type: 'appointment', meta: {} });
    dequeueOne.mockResolvedValue({ ...item });
    return db;
  };

  it('a saved request now Declined: skipped as before, and both boardings learn it, logged as detail', async () => {
    const db = await setUp();
    fetchAppointmentDetails.mockResolvedValue(read('Declined'));
    const result = await runDetailSync(db, { runResetStuck: false });
    expect([result.action, result.reason]).toEqual(['skipped', 'booking_status: declined']);
    expect(statuses(db)).toEqual(['declined', 'declined']);
    expect(log(db).map((c) => [c.source, c.new_status, c.site_value])).toEqual([['detail', 'declined', 'Declined'], ['detail', 'declined', 'Declined']]);
  });

  it('a skip for another reason (a daycare page) writes no status', async () => {
    const db = await setUp();
    fetchAppointmentDetails.mockResolvedValue({ ...read(null), service_type: 'DC:FT' });
    const result = await runDetailSync(db, { runResetStuck: false });
    expect(result.action).toBe('skipped');
    expect(statuses(db)).toEqual(['pending', 'pending']);
  });
});

describe('REQ-111: mapping with writeStatus: false (Sync Now)', () => {
  it('a request read again as Completed keeps its status and logs nothing; a new booking still gets its status', async () => {
    const db = createFakeSupabase();
    await mapAndSaveAppointment(read('Requested'), { supabase: db, writeStatus: false });
    expect(statuses(db)).toEqual(['pending', 'pending']);
    await mapAndSaveAppointment(read('Completed'), { supabase: db, writeStatus: false });
    expect([statuses(db), log(db)]).toEqual([['pending', 'pending'], []]);
  });
});
