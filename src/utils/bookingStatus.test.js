/**
 * A booking's status on the booking site, and which statuses count in pay (#399).
 * Expected values from the design note's table: calendar code 1 Scheduled, 2 Requested, 5 In progress,
 * 6 Completed (pages read 2026-12-01); page texts "Requested", "Completed", "Declined", "Request canceled".
 * @requirements REQ-111
 */
import { describe, it, expect } from 'vitest';
import {
  BOOKING_STATUSES,
  statusFromCode,
  statusFromPageText,
  countsForPay,
  countedBoardings,
} from './bookingStatus';

describe('statusFromCode: the calendar link\'s data-status', () => {
  it('1 (Scheduled) is a confirmed booking', () => expect(statusFromCode(1)).toBe('confirmed'));
  it('2 (Requested) is a request', () => expect(statusFromCode(2)).toBe('pending'));
  it('5 is in progress', () => expect(statusFromCode(5)).toBe('in_progress'));
  it('6 is completed', () => expect(statusFromCode(6)).toBe('completed'));
  it('a code nobody has seen (3) is unknown, not confirmed', () => expect(statusFromCode(3)).toBe('unknown'));
  it('a code above the known ones (7) is unknown', () => expect(statusFromCode(7)).toBe('unknown'));
  it('0 (what the parser stores for a missing attribute) says nothing', () => expect(statusFromCode(0)).toBeNull());
  it('a missing code says nothing', () => {
    expect(statusFromCode(null)).toBeNull();
    expect(statusFromCode(undefined)).toBeNull();
  });
  it('a code that isn\'t a number says nothing', () => expect(statusFromCode(Number.NaN)).toBeNull());
  it('the code as text ("6") reads the same as the number', () => expect(statusFromCode('6')).toBe('completed'));
});

describe('statusFromPageText: the booking page\'s .event-status text', () => {
  it('no status block is a normal confirmed booking', () => {
    expect(statusFromPageText(null)).toBe('confirmed');
    expect(statusFromPageText(undefined)).toBe('confirmed');
  });
  it('"Request canceled" is canceled (cancel wins over request)', () => expect(statusFromPageText('Request canceled')).toBe('canceled'));
  it('"Declined" is declined', () => expect(statusFromPageText('Declined')).toBe('declined'));
  it('"Completed" is completed', () => expect(statusFromPageText('Completed')).toBe('completed'));
  it('"In progress" is in progress', () => expect(statusFromPageText('In progress')).toBe('in_progress'));
  it('"Requested" is a request', () => expect(statusFromPageText('Requested')).toBe('pending'));
  it('"Request" (the older fixture\'s wording) is a request', () => expect(statusFromPageText('Request')).toBe('pending'));
  it('case doesn\'t matter', () => expect(statusFromPageText('DECLINED')).toBe('declined'));
  it('text nobody has seen is unknown, not confirmed', () => expect(statusFromPageText('On hold')).toBe('unknown'));
  it('an empty status block is unknown', () => expect(statusFromPageText('')).toBe('unknown'));
});

describe('countsForPay', () => {
  it('confirmed, in progress and completed stays count', () => {
    expect(countsForPay('confirmed')).toBe(true);
    expect(countsForPay('in_progress')).toBe(true);
    expect(countsForPay('completed')).toBe(true);
  });
  it('a request does not count', () => expect(countsForPay('pending')).toBe(false));
  it('a declined request does not count', () => expect(countsForPay('declined')).toBe(false));
  it('a cancelled request does not count', () => expect(countsForPay('canceled')).toBe(false));
  it('an unknown status does not count', () => expect(countsForPay('unknown')).toBe(false));
  it('an old row with no status reads as confirmed and counts', () => {
    expect(countsForPay(null)).toBe(true);
    expect(countsForPay(undefined)).toBe(true);
  });
  it('the seven statuses are exactly these', () => {
    expect([...BOOKING_STATUSES].sort()).toEqual(['canceled', 'completed', 'confirmed', 'declined', 'in_progress', 'pending', 'unknown']);
  });
});

describe('countedBoardings: the one pay filter', () => {
  const b = (id, bookingStatus, cancelledAt = null) => ({ id, bookingStatus, cancelledAt });
  it('keeps live countable stays and drops requests, declined, unknown and cancelled ones', () => {
    const rows = [
      b('confirmed', 'confirmed'),
      b('progress', 'in_progress'),
      b('done', 'completed'),
      b('old', undefined),
      b('request', 'pending'),
      b('declined', 'declined'),
      b('unknown', 'unknown'),
      b('cancelled', 'confirmed', '2026-11-25T16:15:00Z'),
    ];
    expect(countedBoardings(rows).map((r) => r.id)).toEqual(['confirmed', 'progress', 'done', 'old']);
  });
});
