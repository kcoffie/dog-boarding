/* global process */
/**
 * Pay breakdown image for one payment (#314, REQ-046): drawn only from the lines stored with the
 * payment (migration 034), so it never changes and always matches what was paid. No pricing here.
 *
 * Served by api/roster-image.js with `?kind=pay&payment=<uuid>` (no new Vercel function: Hobby
 * allows 12). The caller must be signed in; the payment is read with the caller's own token, so
 * the image shows nothing the Payroll page doesn't already. Never cached.
 * @requirements REQ-046
 */
import { createClient } from '@supabase/supabase-js';
import { verifyUser } from './verifyUser.js';

export const IMAGE_WIDTH = 800;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COLORS = {
  text: '#1f2937',
  muted: '#6b7280',
  rule: '#d1d5db',
  band: '#f3f4f6',
  accent: '#111827',
};

const MONEY = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** @param {number} dollars */
export const money = (dollars) => MONEY.format(dollars);

/** A rate as it was charged: whole dollars without cents ("$55"), otherwise to the cent ("$42.50"). */
export const rate = (dollars) => (Number.isInteger(dollars) ? `$${dollars}` : money(dollars));

/** 65 → "65%", 62.5 → "62.5%". */
export const percent = (p) => `${Number(p)}%`;

/** A night as a short date, read as written (no time zone shift): "2099-06-15" → "Mon, Jun 15". */
export function nightLabel(night) {
  return new Date(`${night}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
  });
}

/** "2099-06-15" → "Jun 15, 2099". */
export function dayLabel(day) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

/** "Rover $55 · Scout $50", or "No dogs" for a night with none. */
export function dogsText(dogs) {
  return dogs.length === 0 ? 'No dogs' : dogs.map((d) => `${d.name} ${rate(d.rate)}`).join(' · ');
}

/**
 * What the image says, from a stored payment. Nights in date order; the total is the payment's
 * amount (the database guarantees the nights add up to it).
 * @param {{ dates: string[], amount: number, paid_date: string, night_lines: Record<string, object> }} payment
 * @param {string} employeeName
 */
export function breakdownModel(payment, employeeName) {
  const nights = [...payment.dates].sort();
  const first = nights[0];
  const last = nights[nights.length - 1];
  return {
    title: `Pay breakdown: ${employeeName}`,
    period: first === last ? dayLabel(first) : `${dayLabel(first)} – ${dayLabel(last)}`,
    rows: nights.map((night) => {
      const l = payment.night_lines[night];
      return {
        night: nightLabel(night),
        dogs: dogsText(l.dogs),
        sum: `${money(l.gross)} × ${percent(l.percentage)} = ${money(l.share)}`,
        dayLine: l.dayDogs.length > 0 || l.credit > 0
          ? `+ worked the next day: ${dogsText(l.dayDogs)} = ${money(l.dayGross)} × ${percent(l.percentage)} = ${money(l.credit)}`
          : null,
      };
    }),
    count: `${nights.length} ${nights.length === 1 ? 'night' : 'nights'}`,
    total: `Total ${money(Number(payment.amount))}`,
    paid: `Paid ${dayLabel(payment.paid_date)}`,
  };
}

// A satori element (plain object, no JSX), as in roster-image.js.
function h(type, style, ...children) {
  const flat = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false);
  return { type, props: { style, children: flat.length === 0 ? undefined : flat.length === 1 ? flat[0] : flat } };
}

// Stryker disable StringLiteral,ObjectLiteral,ConditionalExpression,ArithmeticOperator,EqualityOperator: layout and
// styles only (tags, colours, spacing, row stripes). What is drawn is tested as text; the look is checked by eye on
// real renders. Logic in this function (the day line, the rows) is covered by the structure tests above these marks.
/** The image's element tree. Its height comes from the content (satori computes it). */
export function buildPayBreakdownLayout(model) {
  const row = (r, i) => h('div', {
    display: 'flex', flexDirection: 'column', padding: '10px 24px',
    backgroundColor: i % 2 === 0 ? '#ffffff' : COLORS.band, borderBottom: `1px solid ${COLORS.rule}`,
  },
  h('div', { display: 'flex', flexDirection: 'row', alignItems: 'flex-start' },
    h('div', { display: 'flex', width: 130, flexShrink: 0, fontWeight: 700, fontSize: 18, color: COLORS.text }, r.night),
    h('div', { display: 'flex', flex: 1, minWidth: 0, flexWrap: 'wrap', fontSize: 18, color: COLORS.text, paddingRight: 12 }, r.dogs),
    h('div', { display: 'flex', flexShrink: 0, fontSize: 18, color: COLORS.text }, r.sum)),
  r.dayLine && h('div', { display: 'flex', paddingLeft: 130, paddingTop: 4, fontSize: 16, color: COLORS.muted }, r.dayLine));

  return h('div', {
    display: 'flex', flexDirection: 'column', width: IMAGE_WIDTH, backgroundColor: '#ffffff', fontFamily: 'Inter',
  },
  h('div', { display: 'flex', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', padding: '24px 24px 16px', borderBottom: `2px solid ${COLORS.accent}` },
    h('div', { display: 'flex', flex: 1, minWidth: 0, flexWrap: 'wrap', fontSize: 28, fontWeight: 700, color: COLORS.accent, paddingRight: 16 }, model.title),
    h('div', { display: 'flex', flexShrink: 0, fontSize: 18, color: COLORS.muted }, model.period)),
  model.rows.map(row),
  h('div', { display: 'flex', flexDirection: 'row', justifyContent: 'space-between', padding: '16px 24px 4px' },
    h('div', { display: 'flex', fontSize: 20, color: COLORS.text }, model.count),
    h('div', { display: 'flex', fontSize: 24, fontWeight: 700, color: COLORS.accent }, model.total)),
  h('div', { display: 'flex', padding: '0 24px 24px', fontSize: 16, color: COLORS.muted }, model.paid));
}
// Stryker restore all

/** A Supabase client that reads as the signed-in caller (RLS applies), never the service role. */
export function callerDb(jwt, env = process.env) {
  return createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * GET ?kind=pay&payment=<uuid> with the caller's `Authorization: Bearer <jwt>`.
 * 401/503 sign-in, 400 not a UUID, 404 no such live payment or none stored, 500 read or render failed.
 * Errors never echo the ID back.
 * @param {object} req
 * @param {object} res
 * @param {{ render: (element: object) => Promise<Buffer>, verify?: typeof verifyUser,
 *   db?: (jwt: string) => object }} deps
 */
export async function handlePayBreakdown(req, res, { render, verify = verifyUser, db = callerDb }) {
  res.setHeader('Cache-Control', 'private, no-store');

  const auth = await verify(req.headers?.authorization);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

  const id = String(req.query.payment ?? '');
  if (!UUID.test(id)) return res.status(400).json({ error: 'Not a payment ID' });

  // verify accepted the header, but read the token strictly: anything but "Bearer <token>" is refused.
  const jwt = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (!jwt) return res.status(401).json({ error: 'Unauthorized' });
  const client = db(jwt);

  let payment;
  try {
    const { data, error } = await client.from('payments')
      .select('id, employee_id, dates, amount, paid_date, night_lines, deleted_at')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    payment = data;
  } catch (err) {
    console.error('[PayBreakdown] payment read failed:', err?.message);
    return res.status(500).json({ error: 'The payment could not be read' });
  }
  if (!payment || payment.deleted_at) return res.status(404).json({ error: 'No such payment (or it was deleted)' });
  if (!payment.night_lines) {
    return res.status(404).json({ error: 'This payment was made before breakdowns were saved, so it has none' });
  }

  let employeeName = 'Removed employee';
  try {
    const { data, error } = await client.from('employees').select('name').eq('id', payment.employee_id).maybeSingle();
    if (error) throw error;
    if (data?.name) employeeName = data.name;
  } catch (err) {
    console.error('[PayBreakdown] employee read failed:', err?.message);
    return res.status(500).json({ error: 'The payment could not be read' });
  }

  try {
    const png = await render(buildPayBreakdownLayout(breakdownModel(payment, employeeName)));
    console.log(`[PayBreakdown] ${payment.dates.length} night(s), ${png.length} bytes`);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Length', png.length);
    return res.status(200).send(png);
  } catch (err) {
    console.error('[PayBreakdown] render failed:', err?.message);
    return res.status(500).json({ error: 'The image could not be made' });
  }
}
