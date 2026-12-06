// @vitest-environment node
/**
 * Pay breakdown image (#314): what it says, drawn from the stored lines only; the real render
 * (satori and resvg not mocked); and who may get it. Expected text worked out by hand.
 * @requirements REQ-046
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import handler, { renderPayBreakdown } from '../../api/roster-image.js';
import {
  breakdownModel, buildPayBreakdownLayout, handlePayBreakdown, nightLabel, dayLabel, rate, percent, dogsText,
} from '../lib/payBreakdown.js';

const ID = '3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f';
const line = (over = {}) => ({
  percentage: 65, dogs: [{ name: 'Rover', rate: 55 }, { name: 'Scout', rate: 50 }], gross: 105, share: 68.25,
  dayDogs: [], dayGross: 0, credit: 0, ...over,
});
// Two nights: $68.25, then $35.75 + a $22.75 credit = $58.50. Total $126.75.
const payment = (over = {}) => ({
  id: ID, employee_id: 'e1', paid_date: '2099-06-20', amount: 126.75, deleted_at: null,
  dates: ['2099-06-16', '2099-06-15'],
  night_lines: {
    '2099-06-15': line(),
    '2099-06-16': line({ dogs: [{ name: 'Rover', rate: 55 }], gross: 55, share: 35.75,
      dayDogs: [{ name: 'Rover', rate: 35 }], dayGross: 35, credit: 22.75 }),
  },
  ...over,
});

describe('REQ-046: what the breakdown says', () => {
  it('nights in date order, each with its dogs, rates and gross × % = share', () => {
    const m = breakdownModel(payment(), 'Alex');
    expect(m.rows.map((r) => r.night)).toEqual(['Mon, Jun 15', 'Tue, Jun 16']);
    expect(m.rows[0].dogs).toBe('Rover $55 · Scout $50');
    expect(m.rows[0].sum).toBe('$105.00 × 65% = $68.25');
  });

  it('a "worked the next day" night shows its day rates and credit; a night without one shows none', () => {
    const m = breakdownModel(payment(), 'Alex');
    expect(m.rows[0].dayLine).toBeNull();
    expect(m.rows[1].dayLine).toBe('+ worked the next day: Rover $35 = $35.00 × 65% = $22.75');
  });

  it('title, period, night count, total (the amount paid) and the day it was paid', () => {
    const m = breakdownModel(payment(), 'Alex');
    expect(m.title).toBe('Pay breakdown: Alex');
    expect(m.period).toBe('Jun 15, 2099 – Jun 16, 2099');
    expect(m.count).toBe('2 nights');
    expect(m.total).toBe('Total $126.75');
    expect(m.paid).toBe('Paid Jun 20, 2099');
  });

  it('one night: a single date and "1 night"', () => {
    const m = breakdownModel(payment({ dates: ['2099-06-15'], amount: 68.25 }), 'Alex');
    expect(m.period).toBe('Jun 15, 2099');
    expect(m.count).toBe('1 night');
  });

  it('dates read as written, whatever the server\'s time zone', () => {
    expect(nightLabel('2099-01-01')).toBe('Thu, Jan 1');
    expect(dayLabel('2099-12-31')).toBe('Dec 31, 2099');
  });

  it('rates show as charged: whole dollars bare, cents when there are some; percentages as stored', () => {
    expect(rate(55)).toBe('$55');
    expect(rate(42.5)).toBe('$42.50');
    expect(rate(1250)).toBe('$1250');
    expect(percent(62.5)).toBe('62.5%');
    expect(dogsText([])).toBe('No dogs');
  });

  it('the total is the payment\'s amount, with thousands separated', () => {
    expect(breakdownModel(payment({ amount: 1234.5 }), 'Alex').total).toBe('Total $1,234.50');
  });
});

describe('REQ-046: the picture carries every line of the breakdown', () => {
  // Every string in the element tree, as satori would draw it.
  const texts = (el) => (typeof el === 'string' ? [el]
    : el == null || typeof el !== 'object' ? []
      : [].concat(el.props?.children ?? []).flatMap(texts));

  it('title, period, each night with its dogs and sum, the next-day line, count, total and paid date', () => {
    const drawn = texts(buildPayBreakdownLayout(breakdownModel(payment(), 'Alex')));
    for (const expected of [
      'Pay breakdown: Alex', 'Jun 15, 2099 – Jun 16, 2099',
      'Mon, Jun 15', 'Rover $55 · Scout $50', '$105.00 × 65% = $68.25',
      'Tue, Jun 16', 'Rover $55', '$55.00 × 65% = $35.75',
      '+ worked the next day: Rover $35 = $35.00 × 65% = $22.75',
      '2 nights', 'Total $126.75', 'Paid Jun 20, 2099',
    ]) expect(drawn).toContain(expected);
  });

  it('shows the share and credit as stored, never recomputed: $42.50 × 65% stored as $27.62 shows $27.62', () => {
    // 034 accepts a share within half a cent of gross × % ($27.625); recomputing would show $27.63.
    const stored = payment({
      dates: ['2099-06-15'], amount: 27.62,
      night_lines: { '2099-06-15': line({ dogs: [{ name: 'Rover', rate: 42.5 }], gross: 42.5, share: 27.62 }) },
    });
    const drawn = texts(buildPayBreakdownLayout(breakdownModel(stored, 'Alex')));
    expect(drawn).toContain('$42.50 × 65% = $27.62');
    expect(drawn).toContain('Total $27.62');
  });
});

describe('REQ-046: the picture\'s structure', () => {
  const walk = (el, out = []) => {
    out.push(el);
    if (el && typeof el === 'object') [].concat(el.props?.children ?? []).forEach((c) => walk(c, out));
    return out;
  };

  it('a night with "worked the next day" at 0% still shows its day line, with a $0.00 credit', () => {
    const m = breakdownModel(payment({
      dates: ['2099-06-15'], amount: 0,
      night_lines: { '2099-06-15': line({ percentage: 0, share: 0, dayDogs: [{ name: 'Rover', rate: 35 }], dayGross: 35, credit: 0 }) },
    }), 'Alex');
    expect(m.rows[0].dayLine).toBe('+ worked the next day: Rover $35 = $35.00 × 0% = $0.00');
  });

  it('nothing empty is left in the element tree (no null or false children for satori)', () => {
    const all = walk(buildPayBreakdownLayout(breakdownModel(payment(), 'Alex')));
    expect(all.some((el) => el === null || el === undefined || el === false || el === true)).toBe(false);
  });

  it('a night without a day line is one line; with one, two', () => {
    const root = buildPayBreakdownLayout(breakdownModel(payment(), 'Alex'));
    const [, mon, tue] = root.props.children;
    expect(Array.isArray(mon.props.children)).toBe(false);
    expect(tue.props.children).toHaveLength(2);
    expect(tue.props.children[1].props.children).toBe('+ worked the next day: Rover $35 = $35.00 × 65% = $22.75');
  });
});

describe('REQ-046: the image renders for real', () => {
  const pngWidth = (png) => png.readUInt32BE(16);
  const pngHeight = (png) => png.readUInt32BE(20);

  it('is an 800 px wide PNG whose height grows with the nights', async () => {
    const one = await renderPayBreakdown(buildPayBreakdownLayout(breakdownModel(payment({ dates: ['2099-06-15'] }), 'Alex')));
    const two = await renderPayBreakdown(buildPayBreakdownLayout(breakdownModel(payment(), 'Alex')));
    expect([...one.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(pngWidth(two)).toBe(800);
    expect(pngHeight(two)).toBeGreaterThan(pngHeight(one));
  });

  it('a name holding markup characters renders without breaking the image', async () => {
    const hostile = payment({ night_lines: { ...payment().night_lines, '2099-06-15': line({ dogs: [{ name: 'Bo </svg><b>&"', rate: 105 }] }) } });
    const png = await renderPayBreakdown(buildPayBreakdownLayout(breakdownModel(hostile, '<Alex & "Co">')));
    expect(pngWidth(png)).toBe(800);
  });
});

describe('REQ-046: who gets the image', () => {
  const res = () => {
    const r = { headers: {}, statusCode: null, body: null };
    r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
    r.status = (c) => { r.statusCode = c; return r; };
    r.json = (b) => { r.body = b; return r; };
    r.send = (b) => { r.body = b; return r; };
    return r;
  };
  const signedIn = vi.fn(async () => ({ ok: true, user: { id: 'u1', email: null } }));
  // A fake Supabase client: the rows each table returns.
  // Records every query as "table | columns | column = value".
  const fakeDb = (rows) => {
    const queries = [];
    const db = vi.fn(() => ({
      from: (table) => ({
        select: (cols) => ({ eq: (col, val) => {
          queries.push(`${table} | ${cols} | ${col} = ${val}`);
          return { maybeSingle: async () => rows[table] };
        } }),
      }),
    }));
    db.queries = queries;
    return db;
  };
  const render = vi.fn(async () => Buffer.from('png-bytes'));
  const req = (over = {}) => ({ method: 'GET', headers: { authorization: 'Bearer jwt-abc' }, query: { kind: 'pay', payment: ID }, ...over });

  beforeEach(() => { render.mockClear(); signedIn.mockClear(); });

  it('a signed-in user gets the PNG, never cached, read with their own token', async () => {
    const db = fakeDb({ payments: { data: payment(), error: null }, employees: { data: { name: 'Alex' }, error: null } });
    const r = res();
    await handlePayBreakdown(req(), r, { render, verify: signedIn, db });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.headers['content-length']).toBe(9);
    expect(db).toHaveBeenCalledWith('jwt-abc');
    expect(signedIn).toHaveBeenCalledWith('Bearer jwt-abc');
  });

  it('reads exactly this payment\'s columns by its ID, then its employee\'s name by the employee ID', async () => {
    const db = fakeDb({ payments: { data: payment(), error: null }, employees: { data: { name: 'Alex' }, error: null } });
    await handlePayBreakdown(req(), res(), { render, verify: signedIn, db });
    expect(db.queries).toEqual([
      `payments | id, employee_id, dates, amount, paid_date, night_lines, deleted_at | id = ${ID}`,
      `employees | name | id = ${payment().employee_id}`,
    ]);
  });

  it('a header that isn\'t exactly "Bearer <token>" is 401, nothing read', async () => {
    for (const authorization of ['Bearer jwt-abc extra', 'xBearer jwt-abc', 'Bearer ']) {
      const db = fakeDb({});
      const r = res();
      await handlePayBreakdown(req({ headers: { authorization } }), r, { render, verify: signedIn, db });
      expect(r.statusCode).toBe(401);
      expect(r.body).toEqual({ error: 'Unauthorized' });
      expect(db).not.toHaveBeenCalled();
    }
  });

  it('an ID with anything before or after a UUID is 400', async () => {
    for (const payment of [`x${ID}`, `${ID}x`]) {
      const db = fakeDb({});
      const r = res();
      await handlePayBreakdown(req({ query: { kind: 'pay', payment } }), r, { render, verify: signedIn, db });
      expect(r.statusCode).toBe(400);
      expect(r.body).toEqual({ error: 'Not a payment ID' });
      expect(db).not.toHaveBeenCalled();
    }
  });

  it('draws the stored lines with the employee\'s name', async () => {
    const db = fakeDb({ payments: { data: payment(), error: null }, employees: { data: { name: 'Alex' }, error: null } });
    await handlePayBreakdown(req(), res(), { render, verify: signedIn, db });
    expect(render).toHaveBeenCalledWith(buildPayBreakdownLayout(breakdownModel(payment(), 'Alex')));
  });

  it('an employee no longer readable is "Removed employee"', async () => {
    const db = fakeDb({ payments: { data: payment(), error: null }, employees: { data: null, error: null } });
    await handlePayBreakdown(req(), res(), { render, verify: signedIn, db });
    expect(render).toHaveBeenCalledWith(buildPayBreakdownLayout(breakdownModel(payment(), 'Removed employee')));
  });

  it('not signed in: the sign-in check\'s status, nothing read, still not cached', async () => {
    const db = fakeDb({});
    const r = res();
    await handlePayBreakdown(req(), r, { render, verify: async () => ({ ok: false, status: 401, error: 'Unauthorized' }), db });
    expect(r.statusCode).toBe(401);
    expect(r.body).toEqual({ error: 'Unauthorized' });
    expect(db).not.toHaveBeenCalled();
    expect(r.headers['cache-control']).toBe('private, no-store');
  });

  it('an ID that isn\'t a UUID is 400, before any read', async () => {
    const db = fakeDb({});
    const r = res();
    await handlePayBreakdown(req({ query: { kind: 'pay', payment: "1' or '1'='1" } }), r, { render, verify: signedIn, db });
    expect(r.statusCode).toBe(400);
    expect(db).not.toHaveBeenCalled();
  });

  it('a request with no payment ID is 400, before any read', async () => {
    const db = fakeDb({});
    const r = res();
    await handlePayBreakdown(req({ query: { kind: 'pay' } }), r, { render, verify: signedIn, db });
    expect(r.statusCode).toBe(400);
    expect(db).not.toHaveBeenCalled();
  });

  it('no such payment, or a deleted one, is 404', async () => {
    for (const data of [null, payment({ deleted_at: '2099-06-21T00:00:00Z' })]) {
      const r = res();
      await handlePayBreakdown(req(), r, { render, verify: signedIn, db: fakeDb({ payments: { data, error: null } }) });
      expect(r.statusCode).toBe(404);
      expect(r.body).toEqual({ error: 'No such payment (or it was deleted)' });
    }
    expect(render).not.toHaveBeenCalled();
  });

  it('a payment from before breakdowns were stored is 404, saying so', async () => {
    const r = res();
    await handlePayBreakdown(req(), r, { render, verify: signedIn, db: fakeDb({ payments: { data: payment({ night_lines: null }), error: null } }) });
    expect(r.statusCode).toBe(404);
    expect(r.body.error).toBe('This payment was made before breakdowns were saved, so it has none');
  });

  it('a read or render failure is 500, and the error never echoes the ID', async () => {
    const failing = [
      fakeDb({ payments: { data: null, error: { message: `boom ${ID}` } } }),
      fakeDb({ payments: { data: payment(), error: null }, employees: { data: null, error: { message: 'boom' } } }),
    ];
    for (const db of failing) {
      const r = res();
      await handlePayBreakdown(req(), r, { render, verify: signedIn, db });
      expect(r.statusCode).toBe(500);
      expect(r.body).toEqual({ error: 'The payment could not be read' });
    }
    const r = res();
    const db = fakeDb({ payments: { data: payment(), error: null }, employees: { data: { name: 'Alex' }, error: null } });
    await handlePayBreakdown(req(), r, { render: async () => { throw new Error(ID); }, verify: signedIn, db });
    expect(r.statusCode).toBe(500);
    expect(r.body).toEqual({ error: 'The image could not be made' });
  });

  describe('through api/roster-image.js', () => {
    const saved = { ...process.env };
    beforeEach(() => {
      process.env.INTERNAL_API_TOKEN = 'internal-token-123';
      process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
      process.env.VITE_SUPABASE_ANON_KEY = 'anon-key';
    });
    afterEach(() => { process.env = { ...saved }; vi.unstubAllGlobals(); });

    it('the internal token does not open a breakdown: with no signed-in user it is 401', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const r = res();
      await handler({ method: 'GET', headers: {}, query: { kind: 'pay', payment: ID, token: 'internal-token-123' } }, r);
      expect(r.statusCode).toBe(401);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(r.headers['cache-control']).toBe('private, no-store');
    });

    it('without kind=pay, the roster still needs the internal token', async () => {
      const r = res();
      await handler({ method: 'GET', headers: { authorization: 'Bearer jwt-abc' }, query: { date: '2099-06-15' } }, r);
      expect(r.statusCode).toBe(401);
      expect(r.body).toEqual({ error: 'Unauthorized' });
    });
  });
});
