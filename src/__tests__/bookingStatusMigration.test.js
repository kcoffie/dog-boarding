/**
 * Migration 033 (#399), read as text: there's no Postgres in CI, so these pin its rules. Kate runs
 * supabase/checks/033_booking_status_check.sql on production for the behaviour; both were also run
 * against a local WebAssembly Postgres while building (8 deliberately broken migrations each fail the
 * check). Skipped where supabase/ isn't present (Stryker's sandbox).
 * @requirements REQ-111
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION = resolve(process.cwd(), 'supabase/migrations/033_booking_status.sql');
const CHECK = resolve(process.cwd(), 'supabase/checks/033_booking_status_check.sql');

// The SQL with comments removed, whitespace collapsed, lower case.
const code = (path) => readFileSync(path, 'utf8')
  .split('\n').map((line) => line.replace(/--.*$/, '')).join(' ')
  .replace(/\s+/g, ' ').toLowerCase();

describe.skipIf(!existsSync(MIGRATION))('migration 033: booking status decides pay (#399)', () => {
  const sql = existsSync(MIGRATION) ? code(MIGRATION) : '';
  const check = existsSync(CHECK) ? code(CHECK) : '';

  it('runs in one transaction', () => {
    expect(sql.trim().startsWith('begin;')).toBe(true);
    expect(sql.trim().endsWith('commit;')).toBe(true);
  });

  it('the change log: who saw it is one of five sources, and only the service role can touch it', () => {
    expect(sql).toContain("source text not null check (source in ('calendar', 'page', 'sweep', 'detail', 'backfill'))");
    expect(sql).toContain('boarding_id uuid references boardings(id) on delete set null');
    expect(sql).toContain('alter table booking_status_changes enable row level security;');
    expect(sql).not.toContain('create policy');
  });

  it('the sweep\'s stamp column', () => {
    expect(sql).toContain('alter table sync_appointments add column status_checked_at timestamptz;');
  });

  it('the backfill reads only the latest scan, only live requests, and maps 1, 5 and 6 only when there is one code', () => {
    expect(sql).toContain('join latest l on l.external_id = d.external_id and d.updated_at = l.at');
    expect(sql).toContain("where b.cancelled_at is null and b.booking_status = 'pending'");
    expect(sql).toContain("when cardinality(c.codes) = 1 then case c.codes[1] when 1 then 'confirmed' when 5 then 'in_progress' when 6 then 'completed' end");
    expect(sql).toContain('filter (where d.status is not null and d.status <> 0)');
  });

  it('the backfill is logged as backfill, before the constraint is added', () => {
    const logged = sql.indexOf("select booking, boarding_id, 'pending', new_status, 'backfill', codes[1]::text");
    expect(logged).toBeGreaterThan(0);
    expect(logged).toBeLessThan(sql.indexOf('add constraint boardings_booking_status_check'));
  });

  it('only the seven statuses, or none, after it', () => {
    expect(sql).toContain("check (booking_status is null or booking_status in ('confirmed', 'in_progress', 'completed', 'pending', 'declined', 'canceled', 'unknown'))");
  });

  it('the check always ends in an error (rolled back) and fails on anything but PASS and INFO', () => {
    expect(check).toContain("raise exception e'check 033: % (rolled back)");
    expect(check).toContain("count(*) filter (where outcome not in ('pass', 'info'))");
    expect(check).not.toMatch(/\bbegin;/);
  });
});
