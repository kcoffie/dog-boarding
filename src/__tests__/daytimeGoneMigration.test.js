/**
 * Migration 035 (#387), read as text: there's no Postgres in CI, so these pin the rules. Kate runs
 * supabase/checks/035_daytime_gone_check.sql on production for the behaviour; both were run against a
 * local WebAssembly Postgres while building (ALL PASS; each rule below broken in turn made a case fail).
 * Skipped where supabase/ isn't present (Stryker's sandbox).
 * @requirements REQ-613
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION = resolve(process.cwd(), 'supabase/migrations/035_daytime_gone.sql');

// The SQL with comments removed, whitespace collapsed, lower case.
const code = (path) => readFileSync(path, 'utf8')
  .split('\n').map((line) => line.replace(/--.*$/, '')).join(' ')
  .replace(/\s+/g, ' ').toLowerCase();

describe.skipIf(!existsSync(MIGRATION))('migration 035: a visit the site no longer shows is marked gone (#387)', () => {
  const sql = existsSync(MIGRATION) ? code(MIGRATION) : '';

  it('runs in one transaction, then reloads the API schema', () => {
    expect(sql.trim().startsWith('begin;')).toBe(true);
    expect(sql.indexOf('commit;')).toBeLessThan(sql.indexOf("notify pgrst, 'reload schema';"));
  });

  it('existing rows start as seen when last synced and current; the code before the deploy keeps writing', () => {
    expect(sql).toContain('update daytime_appointments set seen_at = synced_at;');
    expect(sql).toContain('alter column seen_at set default now();');
    expect(sql).toContain('add column gone_at timestamptz;');
  });

  it('a row a newer read wrote, or marked gone, is never overwritten by an older read', () => {
    expect(sql).toContain('where t.seen_at <= excluded.seen_at and (t.gone_at is null or t.gone_at <= excluded.seen_at)');
  });

  it('only DC/PG rows of the dates the series stop let through, not on the page and last seen before this read, are marked', () => {
    expect(sql).toContain("update daytime_appointments t set gone_at = p_fetched_at where t.appointment_date = any (v_mark) and t.service_category in ('dc', 'pg') and t.gone_at is null and t.seen_at < p_fetched_at and not exists");
  });

  it('035: a date is held when more than half of its current series are not on the page (036 adds a minimum of 2)', () => {
    expect(sql).toContain('if v_leaving * 2 > v_current then v_held := v_held || d;');
    expect(sql).toContain('where i.appointment_date = d and coalesce(i.series_id,');
  });

  it('only the service role may run it', () => {
    expect(sql).toContain('revoke all on function sync_daytime_page(jsonb, date[], timestamptz) from public, anon, authenticated;');
    expect(sql).toContain('grant execute on function sync_daytime_page(jsonb, date[], timestamptz) to service_role;');
  });
});

const MIGRATION_036 = resolve(process.cwd(), 'supabase/migrations/036_daytime_stop_minimum.sql');

describe.skipIf(!existsSync(MIGRATION_036))('migration 036: the series stop needs at least 2 visits going (#387)', () => {
  const sql = existsSync(MIGRATION_036) ? code(MIGRATION_036) : '';
  const sql035 = existsSync(MIGRATION) ? code(MIGRATION) : '';

  it('a date is held only when at least 2 of its current series would go and that is more than half', () => {
    expect(sql).toContain('if v_leaving >= 2 and v_leaving * 2 > v_current then v_held := v_held || d;');
  });

  it("replaces 035's function and nothing else: the same body but for the stop", () => {
    const body = (s) => s.slice(s.indexOf('function sync_daytime_page'), s.indexOf('commit;'));
    expect(body(sql).replace('v_leaving >= 2 and ', '')).toBe(body(sql035));
    expect(sql).toContain('create or replace function sync_daytime_page(');
  });

  it('runs in one transaction, keeps the function service-role only, then reloads the API schema', () => {
    expect(sql.trim().startsWith('begin;')).toBe(true);
    expect(sql).toContain('revoke all on function sync_daytime_page(jsonb, date[], timestamptz) from public, anon, authenticated;');
    expect(sql).toContain('grant execute on function sync_daytime_page(jsonb, date[], timestamptz) to service_role;');
    expect(sql.indexOf('commit;')).toBeLessThan(sql.indexOf("notify pgrst, 'reload schema';"));
  });
});
