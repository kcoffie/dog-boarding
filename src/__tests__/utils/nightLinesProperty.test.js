import { describe, it, expect } from 'vitest';
import { nightLines } from '../../utils/calculations';
import { buildOutstanding } from '../../utils/payroll';

/**
 * #314: the lines the Payroll page builds always meet what migration 034's trigger requires, for
 * many random nights (fixed seed, so a failure is repeatable). Money is compared in whole cents,
 * as the database's exact decimals would: rates are whole cents, as booking-site prices are.
 * @requirements REQ-045
 */
describe('REQ-045: every payment the page builds passes the database check (034)', () => {
  let seed = 314;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const cents = () => pick([Math.floor(rnd() * 25000), 10, 20, 3333, 4250, 0, 1]);
  const NIGHT = '2099-07-01';

  const cases = Array.from({ length: 500 }, () => {
    const n = Math.floor(rnd() * 7);
    const dogs = Array.from({ length: n }, (_, j) => ({ id: `d${j}`, name: `zz-${j}`, nightRate: cents() / 100, dayRate: cents() / 100 }));
    const boardings = dogs.map((d, j) => ({
      id: `b${j}`, dogId: d.id, arrivalDateTime: '2099-07-01T15:00:00Z', departureDateTime: '2099-07-03T10:00:00Z',
      nightRate: rnd() < 0.5 ? null : cents() / 100,
    }));
    return { dogs, boardings, pct: pick([65, 62.5, 70, 33.3, 50, 61.75, 100, 0, 12.345]), following: rnd() < 0.5 };
  });

  const build = ({ dogs, boardings, pct, following }) => {
    const linesFor = (d) => nightLines(dogs, boardings, d, pct, following);
    const { outstanding } = buildOutstanding({
      dates: [NIGHT], assigneeFor: () => 'zz-employee', payments: [], linesFor,
      nightNet: (d) => linesFor(d).share, daytimeNet: (d) => linesFor(d).credit,
    });
    const row = outstanding['zz-employee'];
    return { lines: row.nightLines[NIGHT], nightCents: row.nightCents[NIGHT] };
  };
  const toC = (dollars) => Math.round(dollars * 100);
  const sumCents = (list) => list.reduce((t, d) => t + toC(d.rate), 0);

  it('gross and dayGross are the sums of the rates, to the cent', () => {
    for (const c of cases) {
      const { lines } = build(c);
      // Exactly, as the JSON number the database reads: 0.1 + 0.2 must arrive as 0.3.
      expect(lines.gross).toBe(sumCents(lines.dogs) / 100);
      expect(lines.dayGross).toBe(sumCents(lines.dayDogs) / 100);
    }
  });

  it('share and credit are within half a cent of gross × % and dayGross × %', () => {
    for (const c of cases) {
      const { lines } = build(c);
      // In cents: |share − gross × pct / 100| ≤ 0.501 (the trigger's 0.00501 dollars).
      expect(Math.abs(toC(lines.share) - (sumCents(lines.dogs) * lines.percentage) / 100)).toBeLessThanOrEqual(0.501);
      expect(Math.abs(toC(lines.credit) - (sumCents(lines.dayDogs) * lines.percentage) / 100)).toBeLessThanOrEqual(0.501);
    }
  });

  it('share and credit are whole cents and add up to exactly the night\'s amount', () => {
    for (const c of cases) {
      const { lines, nightCents } = build(c);
      expect(lines.share).toBe(toC(lines.share) / 100);
      expect(lines.credit).toBe(toC(lines.credit) / 100);
      expect(toC(lines.share) + toC(lines.credit)).toBe(nightCents);
    }
  });

  it('no day dogs and no credit without "worked following day"; names are never blank', () => {
    for (const c of cases) {
      const { lines } = build(c);
      if (!c.following) {
        expect(lines.dayDogs).toEqual([]);
        expect(lines.credit).toBe(0);
      }
      for (const d of [...lines.dogs, ...lines.dayDogs]) expect(d.name.trim()).not.toBe('');
      expect(typeof lines.percentage).toBe('number');
    }
  });

  it('the generated nights include the hard cases: half cents, empty nights and credits', () => {
    const built = cases.map((c) => ({ c, ...build(c) }));
    expect(built.some(({ lines }) => lines.dogs.length === 0)).toBe(true);
    expect(built.some(({ lines }) => lines.credit > 0)).toBe(true);
    // gross × pct lands exactly on half a cent, where JS and SQL rounding may differ.
    expect(built.some(({ lines }) => (sumCents(lines.dogs) * lines.percentage) % 100 === 50)).toBe(true);
  });
});
