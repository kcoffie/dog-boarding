/**
 * #387: a daytime visit the schedule no longer shows is marked `gone_at`, and every reader must leave
 * it out. A new read of `daytime_appointments` without the filter would bring stale visits back (to the
 * roster, for one). Reads files with fs, not git, so it also works in Stryker's untracked sandbox.
 * @requirements REQ-613
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const CODE_DIRS = ['src', 'api', 'scripts'];
// SQL written before #387 that reads the table once (a backfill and its check), and #387's own migrations and checks
const SQL_BEFORE_387 = new Set([
  'supabase/migrations/018_add_daytime_tables.sql',
  'supabase/migrations/019_add_daytime_updated_at.sql',
  'supabase/migrations/033_booking_status.sql',
  'supabase/checks/033_booking_status_check.sql',
  'supabase/migrations/035_daytime_gone.sql',
  'supabase/checks/035_daytime_gone_check.sql',
  // Exercises the function on synthetic rows; it reads no visit for a roster
  'supabase/checks/036_daytime_stop_check.sql',
]);

function files(dir, re) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === '__tests__' ? [] : files(p, re);
    return re.test(e.name) && !/\.test\.jsx?$/.test(e.name) ? [p] : [];
  });
}

/** Each `.from('daytime_appointments')` chain up to its end, with whether it filters gone rows. */
export function daytimeReads(text) {
  const reads = [];
  const re = /\.from\(\s*['"]daytime_appointments['"]\s*\)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const rest = text.slice(m.index);
    const end = rest.search(/;|\n\s*\n/);
    const chain = end === -1 ? rest : rest.slice(0, end);
    reads.push({ chain, filtersGone: /\.is\(\s*['"]gone_at['"]\s*,\s*null\s*\)/.test(chain) });
  }
  return reads;
}

describe('#387: every read of daytime_appointments leaves out gone visits', () => {
  it('recognises a chain with and without the filter', () => {
    expect(daytimeReads(".from('daytime_appointments').select('a').is('gone_at', null);")[0].filtersGone).toBe(true);
    expect(daytimeReads(".from('daytime_appointments').select('a').eq('d', x);")[0].filtersGone).toBe(false);
    expect(daytimeReads(".from('daytime_appointments').select('a');\nfoo.is('gone_at', null);")[0].filtersGone).toBe(false);
  });

  it('every code read filters gone_at', () => {
    const offenders = CODE_DIRS.flatMap((d) => files(path.join(ROOT, d), /\.(js|jsx)$/))
      .flatMap((f) => daytimeReads(fs.readFileSync(f, 'utf8')).filter((r) => !r.filtersGone).map(() => path.relative(ROOT, f)));
    expect(offenders).toEqual([]);
  });

  it('the roster and the Integration Check are among the readers checked', () => {
    const readers = CODE_DIRS.flatMap((d) => files(path.join(ROOT, d), /\.(js|jsx)$/))
      .filter((f) => daytimeReads(fs.readFileSync(f, 'utf8')).length > 0).map((f) => path.relative(ROOT, f)).sort();
    expect(readers).toEqual(['scripts/integration-check.js', 'src/lib/pictureOfDay.js']);
  });

  it.skipIf(!fs.existsSync(path.join(ROOT, 'supabase')))('new SQL that reads the table mentions gone_at', () => {
    const offenders = files(path.join(ROOT, 'supabase'), /\.sql$/)
      .map((f) => path.relative(ROOT, f))
      .filter((f) => !SQL_BEFORE_387.has(f))
      .filter((f) => { const t = fs.readFileSync(path.join(ROOT, f), 'utf8'); return /daytime_appointments/.test(t) && !/gone_at/.test(t); });
    expect(offenders).toEqual([]);
  });
});
