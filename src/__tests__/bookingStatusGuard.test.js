/**
 * #399 guards. (1) One status writer: only src/lib/scraper/bookingStatus.js updates
 * `boardings.booking_status` (so every change is logged); a new boarding may still be inserted with it.
 * (2) One pay filter: a file that prices nights (`nightRate(`) also reads boardings through
 * `countedBoardings(`, so a request or an unknown status never adds money.
 * Walks src/, api/ and scripts/ with fs (not git: Stryker's sandbox is untracked). Test files are skipped.
 * @requirements REQ-111
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync, existsSync } from 'fs';
import { join, relative } from 'path';

const ROOT = join(__dirname, '..', '..');
const WRITER = 'src/lib/scraper/bookingStatus.js';

function sourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue;
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(js|jsx|mjs|cjs)$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

const files = ['src', 'api', 'scripts'].flatMap((d) => sourceFiles(join(ROOT, d)))
  .map((path) => ({ rel: relative(ROOT, path), text: readFileSync(path, 'utf8') }));

// Code without its comments, so a comment that names the column doesn't count
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// An update that sets booking_status: `.update({ … booking_status … })` or `x.booking_status = …`
function writesStatus(text) {
  const c = code(text);
  return /\.update\(\s*\{[^}]*\bbooking_status\b/.test(c) || /\.booking_status\s*=(?!=)/.test(c);
}

// Prices nights without the pay filter
function pricesWithoutFilter(text) {
  const c = code(text);
  return /\bnightRate\(/.test(c) && !/\bcountedBoardings\(/.test(c);
}

describe('REQ-111: one booking-status writer', () => {
  it('the check catches both ways of writing it, and not an insert or a comparison', () => {
    expect(writesStatus("db.from('boardings').update({ booking_status: s }).eq('id', 1)")).toBe(true);
    expect(writesStatus('updateFields.booking_status = data.booking_status;')).toBe(true);
    expect(writesStatus("db.from('boardings').insert({ booking_status: s })")).toBe(false);
    expect(writesStatus("if (row.booking_status === 'pending') x();")).toBe(false);
    expect(writesStatus('// updateFields.booking_status = old')).toBe(false);
  });

  it(`only ${WRITER} updates booking_status`, () => {
    expect(files.length).toBeGreaterThan(50);
    const writers = files.filter((f) => writesStatus(f.text)).map((f) => f.rel);
    expect(writers).toEqual([WRITER]);
  });
});

describe('REQ-111: one pay filter', () => {
  it('the check catches pricing without the filter', () => {
    expect(pricesWithoutFilter('const r = nightRate(b, dog);')).toBe(true);
    expect(pricesWithoutFilter('countedBoardings(all).map((b) => nightRate(b, dog))')).toBe(false);
  });

  // Call nightRate( without adding money (#312), each with its reason
  const NOT_PRICING = {
    // where nightRate is defined (the function itself)
    'src/utils/nightRate.js': 'definition',
    // check:daily's rate rule: checks that a boarding that may count (requests included, so a
    // missing rate is heard before a request is confirmed) would not be priced at $0; adds no money
    'src/lib/dailyCheck.js': 'rate check',
  };

  it('every file that prices nights reads boardings through countedBoardings', () => {
    const pricing = files.filter((f) => /\bnightRate\(/.test(code(f.text)) && !(f.rel in NOT_PRICING)).map((f) => f.rel).sort();
    expect(pricing).toEqual(['src/components/BoardingMatrix.jsx', 'src/components/RevenueView.jsx', 'src/pages/DogsPage.jsx', 'src/utils/calculations.js']);
    expect(files.filter((f) => !(f.rel in NOT_PRICING) && pricesWithoutFilter(f.text)).map((f) => f.rel)).toEqual([]);
  });

  it('the files exempt from the pay filter are exactly the two that call nightRate without pricing', () => {
    const calling = files.filter((f) => /\bnightRate\(/.test(code(f.text)) && f.rel in NOT_PRICING).map((f) => f.rel).sort();
    expect(calling).toEqual(Object.keys(NOT_PRICING).sort());
  });
});
