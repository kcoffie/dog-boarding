import { describe, it, expect } from 'vitest';
import { nightLines, calculateGross, calculateDaytimeGross, calculateNet } from '../../utils/calculations';

/**
 * How one night is priced, as a payment stores it (#314). Expected values are worked out by hand.
 * @requirements REQ-045
 */
describe('REQ-045: nightLines, how a night is priced', () => {
  const NIGHT = '2099-06-15';
  // Rover: no booking price, so the dog's $55. Scout: booked at $50, under the dog's $60.
  const dogs = [
    { id: 'd1', name: 'Rover', nightRate: 55, dayRate: 35 },
    { id: 'd2', name: 'Scout', nightRate: 60, dayRate: 30 },
    { id: 'd3', name: 'Pixel', nightRate: 70, dayRate: 40 },
  ];
  const stay = (id, dogId, extra = {}) => ({
    id, dogId, arrivalDateTime: '2099-06-15T15:00:00Z', departureDateTime: '2099-06-17T10:00:00Z', nightRate: null, ...extra,
  });
  const boardings = [stay('b1', 'd1'), stay('b2', 'd2', { nightRate: 50 })];

  it('lists each dog that stayed with the rate pay used: the booking price over the dog\'s rate', () => {
    const lines = nightLines(dogs, boardings, NIGHT, 65, false);
    expect(lines.dogs).toEqual([{ name: 'Rover', rate: 55 }, { name: 'Scout', rate: 50 }]);
  });

  it('gross is the sum of the rates and share is gross × percentage: $105 × 65% = $68.25', () => {
    const lines = nightLines(dogs, boardings, NIGHT, 65, false);
    expect(lines.gross).toBe(105);
    expect(lines.percentage).toBe(65);
    expect(lines.share).toBe(68.25);
  });

  it('no daytime lines and no credit without "worked following day"', () => {
    const lines = nightLines(dogs, boardings, NIGHT, 65, false);
    expect(lines.dayDogs).toEqual([]);
    expect(lines.dayGross).toBe(0);
    expect(lines.credit).toBe(0);
  });

  it('with "worked following day": the day rates of that night\'s dogs, $65 × 65% = $42.25', () => {
    const lines = nightLines(dogs, boardings, NIGHT, 65, true);
    expect(lines.dayDogs).toEqual([{ name: 'Rover', rate: 35 }, { name: 'Scout', rate: 30 }]);
    expect(lines.dayGross).toBe(65);
    expect(lines.credit).toBe(42.25);
  });

  it('a request is not a night\'s dog (it does not count for pay)', () => {
    const withRequest = [...boardings, stay('b3', 'd3', { bookingStatus: 'pending' })];
    const lines = nightLines(dogs, withRequest, NIGHT, 65, false);
    expect(lines.dogs.map((d) => d.name)).toEqual(['Rover', 'Scout']);
    expect(lines.gross).toBe(105);
  });

  it('the departure day is not a night: no dogs, nothing earned', () => {
    const lines = nightLines(dogs, boardings, '2099-06-17', 65, true);
    expect(lines.dogs).toEqual([]);
    expect(lines.gross).toBe(0);
    expect(lines.share).toBe(0);
    expect(lines.credit).toBe(0);
  });

  it('a dog with a spaces-only name is listed as "Unnamed dog" (the database refuses a blank name)', () => {
    const lines = nightLines([{ id: 'd1', name: '   ', nightRate: 55, dayRate: 35 }], [stay('b1', 'd1')], NIGHT, 50, false);
    expect(lines.dogs).toEqual([{ name: 'Unnamed dog', rate: 55 }]);
  });

  it('a dog with no name field at all is listed as "Unnamed dog"', () => {
    const lines = nightLines([{ id: 'd1', nightRate: 55, dayRate: 35 }], [stay('b1', 'd1')], NIGHT, 50, false);
    expect(lines.dogs).toEqual([{ name: 'Unnamed dog', rate: 55 }]);
  });

  it('the percentage is stored as a number even if the setting held text', () => {
    const lines = nightLines(dogs, boardings, NIGHT, '65', false);
    expect(lines.percentage).toBe(65);
  });

  it('a dog with no name is still listed, as "Unnamed dog"', () => {
    const lines = nightLines([{ id: 'd1', name: '', nightRate: 55, dayRate: 35 }], [stay('b1', 'd1')], NIGHT, 50, true);
    expect(lines.dogs).toEqual([{ name: 'Unnamed dog', rate: 55 }]);
    expect(lines.dayDogs).toEqual([{ name: 'Unnamed dog', rate: 35 }]);
  });

  it('a dog object with no day rate at all counts $0, as calculateDaytimeGross does (the page reads a blank rate as NaN instead, which blocks the night)', () => {
    const lines = nightLines([{ id: 'd1', name: 'Rover', nightRate: 55 }], [stay('b1', 'd1')], NIGHT, 65, true);
    expect(lines.dayDogs).toEqual([{ name: 'Rover', rate: 0 }]);
    expect(lines.credit).toBe(0);
  });

  it('share and credit are exactly what the existing pay rules give (one calculation, #342)', () => {
    const lines = nightLines(dogs, boardings, NIGHT, 62.5, true);
    expect(lines.share).toBe(calculateNet(calculateGross(dogs, boardings, NIGHT), 62.5));
    expect(lines.credit).toBe(calculateNet(calculateDaytimeGross(dogs, boardings, NIGHT), 62.5));
  });
});
