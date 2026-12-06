import { describe, it, expect } from 'vitest';
import { toCents, paidNightOwners, buildOutstanding } from '../../utils/payroll';

/**
 * #370: money in whole cents per night, a night paid once. Expected values worked out by hand.
 * @requirements REQ-041
 */
describe('REQ-041: payroll money rules (#370)', () => {
  describe('toCents rounds as the amount is shown', () => {
    it('rounds a half cent up', () => {
      expect(toCents(27.625)).toBe(2763);
      expect(toCents(8.125)).toBe(813);
    });

    it('agrees with the displayed amount where Math.round(x * 100) does not', () => {
      // 0.145 * 100 is 14.499999999999998 in binary; the page shows $0.15.
      expect(Math.round(0.145 * 100)).toBe(14);
      expect(toCents(0.145)).toBe(15);
      expect(toCents(1.005)).toBe(101);
    });

    it('absorbs float noise from a net calculation', () => {
      expect(toCents(139.74999999999997)).toBe(13975);
      expect(toCents(178.75)).toBe(17875);
    });

    it('keeps the sign and treats a non-number as zero', () => {
      expect(toCents(-0.145)).toBe(-15);
      expect(toCents(0)).toBe(0);
      expect(toCents(NaN)).toBe(0);
      expect(toCents(Infinity)).toBe(0);
    });

    it('returns a whole number of cents', () => {
      for (const x of [0.1 + 0.2, 33.333, 1234.565, 99.995]) {
        expect(Number.isInteger(toCents(x))).toBe(true);
      }
    });
  });

  describe('paidNightOwners', () => {
    it('maps each night to whoever was paid, across every payment', () => {
      expect(paidNightOwners([
        { employeeName: 'Kate', dates: ['2026-10-16', '2026-10-17'] },
        { employeeName: 'Nick', dates: ['2026-10-18'] },
      ])).toEqual({ '2026-10-16': 'Kate', '2026-10-17': 'Kate', '2026-10-18': 'Nick' });
    });

    it('keeps a night paid to a removed employee as paid', () => {
      expect(paidNightOwners([{ employeeName: undefined, dates: ['2026-10-16'] }]))
        .toEqual({ '2026-10-16': '' });
    });

    it('copes with no payments or a payment with no dates', () => {
      expect(paidNightOwners(undefined)).toEqual({});
      expect(paidNightOwners([{ employeeName: 'Kate' }])).toEqual({});
    });
  });

  describe('buildOutstanding', () => {
    const FRI = '2026-10-16';
    const SAT = '2026-10-17';
    const SUN = '2026-10-18';
    const base = {
      dates: [FRI, SAT, SUN],
      assigneeFor: () => 'Kate',
      nightNet: (d) => ({ [FRI]: 139.75, [SAT]: 178.75, [SUN]: 42.5 * 0.65 })[d],
      daytimeNet: (d) => (d === SUN ? 12.5 * 0.65 : 0),
      payments: [],
    };

    it('rounds night pay and daytime credit separately, then adds (Q2)', () => {
      const { outstanding } = buildOutstanding({ ...base, dates: [SUN] });
      // $27.625 → $27.63, $8.125 → $8.13: $35.76 (rounded together it would be $35.75)
      expect(outstanding.Kate.nightCents).toEqual({ [SUN]: 3576 });
      expect(outstanding.Kate.daytimeCents).toBe(813);
      expect(outstanding.Kate.amount).toBe(35.76);
      expect(outstanding.Kate.daytimeAmount).toBe(8.13);
    });

    it('the total is the sum of the nights in cents', () => {
      const { outstanding } = buildOutstanding(base);
      expect(outstanding.Kate.amountCents).toBe(13975 + 17875 + 3576);
      expect(outstanding.Kate.amount).toBe(354.26);
      expect(outstanding.Kate.nights).toBe(3);
      expect(outstanding.Kate.dates).toEqual([FRI, SAT, SUN]);
    });

    it('leaves out a night paid to the same person, with no notice', () => {
      const { outstanding, notices } = buildOutstanding({
        ...base,
        payments: [{ employeeName: 'Kate', dates: [FRI] }],
      });
      expect(outstanding.Kate.dates).toEqual([SAT, SUN]);
      expect(notices).toEqual([]);
    });

    it('leaves out a night paid to someone else and reports it (Q1)', () => {
      const { outstanding, notices } = buildOutstanding({
        ...base,
        assigneeFor: (d) => (d === FRI ? 'Nick' : 'Kate'),
        payments: [{ employeeName: 'Kate', dates: [FRI] }],
      });
      expect(outstanding.Nick).toBeUndefined();
      expect(outstanding.Kate.dates).toEqual([SAT, SUN]);
      expect(notices).toEqual([{ kind: 'paid-elsewhere', night: FRI, assignedTo: 'Nick', paidTo: 'Kate' }]);
    });

    it('a night paid to a removed employee stays paid', () => {
      const { outstanding, notices } = buildOutstanding({
        ...base,
        dates: [FRI],
        payments: [{ employeeName: '', dates: [FRI] }],
      });
      expect(outstanding).toEqual({});
      expect(notices).toEqual([{ kind: 'paid-elsewhere', night: FRI, assignedTo: 'Kate', paidTo: '' }]);
    });

    it('a night whose amount is not a number (a dog with no rate) is never payable as $0', () => {
      const { outstanding, notices } = buildOutstanding({
        ...base,
        nightNet: (d) => (d === SAT ? NaN : base.nightNet(d)),
      });
      expect(outstanding.Kate.dates).toEqual([FRI, SUN]);
      expect(outstanding.Kate.amountCents).toBe(13975 + 3576);
      expect(notices).toEqual([{ kind: 'no-amount', night: SAT, assignedTo: 'Kate' }]);
    });

    it('a daytime credit that is not a number blocks the night too', () => {
      const { outstanding, notices } = buildOutstanding({
        ...base,
        dates: [SUN],
        daytimeNet: () => NaN,
      });
      expect(outstanding).toEqual({});
      expect(notices).toEqual([{ kind: 'no-amount', night: SUN, assignedTo: 'Kate' }]);
    });

    it('skips nights with no one assigned or N/A', () => {
      const { outstanding } = buildOutstanding({
        ...base,
        assigneeFor: (d) => ({ [FRI]: '', [SAT]: 'N/A', [SUN]: 'Kate' })[d],
      });
      expect(Object.keys(outstanding)).toEqual(['Kate']);
      expect(outstanding.Kate.dates).toEqual([SUN]);
    });

    it('keeps each employee separate', () => {
      const { outstanding } = buildOutstanding({
        ...base,
        assigneeFor: (d) => (d === SAT ? 'Nick' : 'Kate'),
      });
      expect(outstanding.Kate.amountCents).toBe(13975 + 3576);
      expect(outstanding.Nick.amountCents).toBe(17875);
    });
  });
});

/**
 * #314: the lines stored with a payment. Share and credit are the cents counted for the night, so
 * they always add up to what is paid. Expected values worked out by hand.
 * @requirements REQ-045
 */
describe('REQ-045: buildOutstanding stores how each night was priced (#314)', () => {
  const SAT = '2099-06-13';
  const SUN = '2099-06-14';
  // SUN: one $42.50 dog at 65% = $27.625 → $27.63; worked the next day, a $12.50 day rate → $8.125 → $8.13.
  const lines = {
    [SAT]: { percentage: 65, dogs: [{ name: 'Rover', rate: 55 }, { name: 'Scout', rate: 50 }], gross: 105, dayDogs: [], dayGross: 0 },
    [SUN]: { percentage: 65, dogs: [{ name: 'Rover', rate: 42.5 }], gross: 42.5, dayDogs: [{ name: 'Rover', rate: 12.5 }], dayGross: 12.5 },
  };
  const input = {
    dates: [SAT, SUN],
    assigneeFor: () => 'Kate',
    nightNet: (d) => lines[d].gross * 0.65,
    daytimeNet: (d) => lines[d].dayGross * 0.65,
    linesFor: (d) => lines[d],
    payments: [],
  };

  it('share and credit are the rounded cents paid, and add up to the night\'s amount', () => {
    const { outstanding } = buildOutstanding(input);
    const sun = outstanding.Kate.nightLines[SUN];
    expect(sun.share).toBe(27.63);
    expect(sun.credit).toBe(8.13);
    expect(outstanding.Kate.nightCents[SUN]).toBe(3576);
    expect(Math.round((sun.share + sun.credit) * 100)).toBe(outstanding.Kate.nightCents[SUN]);
  });

  it('keeps the dogs, rates, percentage and sums as priced', () => {
    const { outstanding } = buildOutstanding(input);
    expect(outstanding.Kate.nightLines[SAT]).toEqual({
      percentage: 65,
      dogs: [{ name: 'Rover', rate: 55 }, { name: 'Scout', rate: 50 }],
      gross: 105,
      share: 68.25,
      dayDogs: [],
      dayGross: 0,
      credit: 0,
    });
    expect(outstanding.Kate.nightLines[SUN].dayDogs).toEqual([{ name: 'Rover', rate: 12.5 }]);
    expect(outstanding.Kate.nightLines[SUN].dayGross).toBe(12.5);
  });

  it('rounds the sums to the cent, as the database checks them: $0.10 + $0.20 is $0.30, not 0.30000000000000004', () => {
    const odd = { percentage: 50, dogs: [{ name: 'A', rate: 0.1 }, { name: 'B', rate: 0.2 }], gross: 0.1 + 0.2, dayDogs: [], dayGross: 0 };
    const { outstanding } = buildOutstanding({ ...input, dates: [SAT], linesFor: () => odd, nightNet: () => odd.gross * 0.5, daytimeNet: () => 0 });
    expect(outstanding.Kate.nightLines[SAT].gross).toBe(0.3);
  });

  it('a night that can\'t be paid (no rate) has no lines', () => {
    const { outstanding, notices } = buildOutstanding({ ...input, nightNet: (d) => (d === SAT ? NaN : 27.625) });
    expect(Object.keys(outstanding.Kate.nightLines)).toEqual([SUN]);
    expect(notices).toEqual([{ kind: 'no-amount', night: SAT, assignedTo: 'Kate' }]);
  });

  it('without linesFor nothing is stored (the field is empty, not missing)', () => {
    const { outstanding } = buildOutstanding({ ...input, linesFor: undefined });
    expect(outstanding.Kate.nightLines).toEqual({});
  });
});
