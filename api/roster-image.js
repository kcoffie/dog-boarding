/**
 * Roster image generator — returns a PNG of the daily worker schedule.
 *
 * GET /api/roster-image?date=YYYY-MM-DD&token=SECRET
 *
 * Twilio fetches this URL when delivering the WhatsApp message, so the
 * endpoint must be publicly reachable (token-gated, not network-gated).
 *
 * Image pipeline: getPictureOfDay → satori (JSX-like objects → SVG) →
 * @resvg/resvg-js (SVG → PNG buffer) → HTTP response.
 *
 * Font: Inter TTF files are bundled in api/_fonts/ and loaded at module
 * init (once per Lambda warm instance). No network calls for fonts at
 * render time.
 *
 * Runs on Node.js runtime (NOT edge) — fs, path, and native bindings
 * for @resvg/resvg-js all require Node.js.
 *
 * @requirements REQ-v4.1
 */

import { timingSafeEqual } from 'crypto';
import { createClient } from '@supabase/supabase-js';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { getPictureOfDay, parseDateParam } from '../src/lib/pictureOfDay.js';
import { decodeEntities } from '../src/lib/htmlUtils.js';
import { formatSiteDate, bookingTime, timeStatus, siteNow } from '../src/utils/siteClock.js';
import { countsForPay } from '../src/utils/bookingStatus.js';
import { handlePayBreakdown, IMAGE_WIDTH as PAY_IMAGE_WIDTH } from '../src/lib/payBreakdown.js';

export const config = { runtime: 'nodejs' };

// ---------------------------------------------------------------------------
// Module-level singletons — initialized once per Lambda warm instance.
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dir = dirname(__filename);

// Load Inter font files at module init. readFileSync throws if files are
// missing — this is intentional: fail fast at startup, not at render time.
const FONT_REGULAR = readFileSync(join(__dir, '_fonts/inter-400.ttf'));
const FONT_BOLD = readFileSync(join(__dir, '_fonts/inter-700.ttf'));

const FONTS = [
  { name: 'Inter', data: FONT_REGULAR, weight: 400, style: 'normal' },
  { name: 'Inter', data: FONT_BOLD, weight: 700, style: 'normal' },
];

// ---------------------------------------------------------------------------
// Supabase factory
// ---------------------------------------------------------------------------

function getSupabase() {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supabase env vars not configured');
  return createClient(url, key);
}

// ---------------------------------------------------------------------------
// Layout constants
// ---------------------------------------------------------------------------

const IMAGE_WIDTH = 800;
const COL_GAP = 12;     // px between worker columns
const ROW_GAP = 12;     // px between worker rows
const H_PADDING = 20;   // horizontal padding inside worker cards
const V_PADDING = 16;   // vertical padding inside worker cards
const DOG_ROW_H = 24;   // height of one dog row (px)
const WORKER_NAME_H = 28; // height of worker name row
const HEADER_H = 64;
const OUTER_PAD = 20;

// Color palette — AGYD brand colors
// Forest Green #4A773C (header bg), Sage Green #78A354 (headings),
// Deep Charcoal #333333 (body), Pure White #FFFFFF (bg), Medium Gray #777777 (secondary)
const COLORS = {
  bg: '#ffffff',
  headerBg: '#4A773C',       // Forest Green — main brand color
  headerText: '#FFFFFF',     // Pure white on green
  workerBg: '#FFFFFF',       // Pure white cards
  workerBorder: '#d0e8c2',   // Light sage green border
  workerName: '#78A354',     // Sage Green — headings
  dogCount: '#777777',       // Medium Gray — secondary text
  added: '#16a34a',          // green-600 — functional indicator, keep
  removed: '#dc2626',        // red-600 — functional indicator, keep
  unchanged: '#333333',      // Deep Charcoal — body text
  intraday: '#2563eb',       // blue-600 — dog changed since previous send
  clientName: '#6b7280',     // gray-500
  updated: '#ea580c',        // orange-600 — functional indicator, keep
};

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------

// decodeEntities imported from src/lib/htmlUtils.js

/**
 * Build a satori element (plain object, no JSX).
 * Children can be a string, a single element, or an array.
 *
 * @param {string} type       - HTML tag name ('div', 'span', etc.)
 * @param {object} style      - CSS-in-JS style object
 * @param {...*} children     - String(s) or nested elements
 * @returns {object}
 */
function h(type, style, ...children) {
  const flat = children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false);
  return {
    type,
    props: {
      style,
      children: flat.length === 0 ? undefined : flat.length === 1 ? flat[0] : flat,
    },
  };
}

/**
 * Extract the last name from a full name string (e.g. "Kate Coffie" → "Coffie").
 * Falls back to the full string if there is no space.
 *
 * @param {string} fullName
 * @returns {string}
 */
function lastName(fullName) {
  if (!fullName) return '';
  const parts = fullName.trim().split(/\s+/);
  return parts[parts.length - 1];
}

/**
 * Format a dog row's primary label.
 * Joins multiple pet names with ' + '; appends last name in parens.
 * Applies decodeEntities on each name — handles stale DB rows with
 * literal &quot; or &amp; sequences stored before PR #40.
 *
 * @param {string[]} petNames
 * @param {string} clientName
 * @returns {string}
 */
function dogLabel(petNames, clientName) {
  const pets = (petNames || []).map(decodeEntities).join(' + ') || '(unknown)';
  const client = lastName(decodeEntities(clientName));
  return client ? `${pets} (${client})` : pets;
}

/**
 * Format the header date string: "Thursday, March 5"
 * Never uses toISOString (UTC trap) — constructs local Date from parts.
 *
 * @param {string} dateStr - YYYY-MM-DD
 * @returns {string}
 */
function formatDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d); // real-moment: a calendar date, not a booking time
  return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }); // real-moment: a calendar date, not a booking time
}

/**
 * Format an ISO timestamp as "6:04 PM, Mon 3/16" in PST/PDT (America/Los_Angeles).
 * Used for the "as of" line in the roster image header. Exported for unit testing.
 *
 * Returns null if isoStr is null/undefined or resolves to an invalid Date so
 * callers can gate display (no "as of" line rendered when timestamp is absent).
 *
 * @param {string|null|undefined} isoStr - ISO 8601 timestamp
 * @returns {string|null}
 */
export function formatAsOf(isoStr) {
  if (!isoStr) return null;
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return null;
  const time = d.toLocaleTimeString('en-US', { // real-moment: the "as of" time is when the data was read, a real moment
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'America/Los_Angeles',
  });
  const weekday = d.toLocaleDateString('en-US', { // real-moment: the "as of" time is when the data was read, a real moment
    weekday: 'short',
    timeZone: 'America/Los_Angeles',
  });
  const monthDay = d.toLocaleDateString('en-US', { // real-moment: the "as of" time is when the data was read, a real moment
    month: 'numeric',
    day: 'numeric',
    timeZone: 'America/Los_Angeles',
  });
  return `${time}, ${weekday} ${monthDay}`; // "6:04 PM, Mon 3/16"
}

// ---------------------------------------------------------------------------
// Intra-day change detection
// ---------------------------------------------------------------------------

/**
 * Build a Set of dog keys that changed between the previous send (lastSnapshot)
 * and the current workers state.
 *
 * A dog is "changed" if it appeared, disappeared (now isRemoved), or flipped
 * isAdded/isRemoved state since the last send. Blue takes priority in workerCard.
 *
 * Key format: `${workerId}:${series_id}` (or `${workerId}:${pet_names[0]}` when
 * series_id is null — conservative fallback matching by first pet name).
 *
 * @param {Array|null} lastSnapshot - workers array from the previous send, or null
 * @param {Array} currentWorkers    - current data.workers from getPictureOfDay
 * @returns {Set<string>}
 */
export function buildChangedDogs(lastSnapshot, currentWorkers) {
  const changedDogs = new Set();
  if (!lastSnapshot || !Array.isArray(lastSnapshot)) return changedDogs;

  // Build snapshot map: key → { isAdded, isRemoved }
  const snapshotMap = new Map();
  for (const worker of lastSnapshot) {
    if (!Array.isArray(worker.dogs)) continue;
    for (const dog of worker.dogs) {
      const key = dog.series_id != null
        ? `${worker.workerId}:${dog.series_id}`
        : `${worker.workerId}:${dog.pet_names?.[0]}`;
      snapshotMap.set(key, { isAdded: dog.isAdded, isRemoved: dog.isRemoved });
    }
  }

  // For each currently rendered dog, mark as changed if new or state flipped
  for (const worker of currentWorkers) {
    for (const dog of worker.dogs) {
      const key = dog.series_id != null
        ? `${worker.workerId}:${dog.series_id}`
        : `${worker.workerId}:${dog.pet_names?.[0]}`;
      const prev = snapshotMap.get(key);
      if (!prev || prev.isAdded !== dog.isAdded || prev.isRemoved !== dog.isRemoved) {
        changedDogs.add(key);
      }
    }
  }

  return changedDogs;
}

// ---------------------------------------------------------------------------
// Per-worker card
// ---------------------------------------------------------------------------

/**
 * Render one worker's card as a satori element.
 *
 * Layout: worker name + dog count header, then one row per dog with a
 * color-coded prefix indicator. Removed dogs get a strikethrough via
 * text-decoration (satori supports this).
 *
 * Blue (COLORS.intraday) takes priority over green/red when the dog's key
 * is present in changedDogs — indicating a change since the previous send.
 *
 * @param {object} worker       - From getPictureOfDay result
 * @param {number} colWidth     - Pixel width of this column
 * @param {Set<string>} changedDogs - Keys of dogs that changed since last send
 * @returns {object}
 */
function workerCard(worker, colWidth, changedDogs = new Set()) {
  const todayDogCount = worker.dogs.filter(d => !d.isRemoved).length;

  const dogRows = worker.dogs.map(dog => {
    const label = dogLabel(dog.pet_names, dog.client_name);
    const dogKey = dog.series_id != null
      ? `${worker.workerId}:${dog.series_id}`
      : `${worker.workerId}:${dog.pet_names?.[0]}`;
    const isChanged = changedDogs.has(dogKey);
    const color = isChanged ? COLORS.intraday : dog.isAdded ? COLORS.added : dog.isRemoved ? COLORS.removed : COLORS.unchanged;
    const prefix = dog.isAdded ? '+' : dog.isRemoved ? '−' : ' ';
    const decoration = dog.isRemoved ? 'line-through' : 'none';

    return h('div', {
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      height: DOG_ROW_H,
      paddingLeft: H_PADDING,
      paddingRight: H_PADDING,
    },
      // Prefix indicator (+/−/space)
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 700,
        fontSize: 13,
        color,
        width: 14,
        flexShrink: 0,
        marginRight: 4,
      }, prefix),
      // Dog name + client
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 400,
        fontSize: 13,
        color,
        textDecoration: decoration,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }, label),
    );
  });

  return h('div', {
    display: 'flex',
    flexDirection: 'column',
    width: colWidth,
    backgroundColor: COLORS.workerBg,
    border: `1px solid ${COLORS.workerBorder}`,
    borderRadius: 8,
    overflow: 'hidden',
    marginBottom: ROW_GAP,
  },
    // Worker name header row
    h('div', {
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      height: WORKER_NAME_H + V_PADDING,
      paddingLeft: H_PADDING,
      paddingRight: H_PADDING,
      borderBottom: `1px solid ${COLORS.workerBorder}`,
    },
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 700,
        fontSize: 14,
        color: COLORS.workerName,
        flex: 1,
      }, worker.name),
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 400,
        fontSize: 12,
        color: COLORS.dogCount,
      }, `${todayDogCount} dog${todayDogCount !== 1 ? 's' : ''}`),
    ),
    // Dog rows
    h('div', {
      display: 'flex',
      flexDirection: 'column',
      paddingTop: 6,
      paddingBottom: 6,
    }, ...dogRows),
  );
}

// ---------------------------------------------------------------------------
// Q Boarding card
// ---------------------------------------------------------------------------

/**
 * Format a compact date range for the Q Boarding card: "4/29–5/2"
 * Booking times are site clock values (ADR-009): their UTC date is the San Francisco date.
 *
 * @param {string} arrivalIso
 * @param {string} departureIso
 * @returns {string}
 */
export function formatCompactDateRange(arrivalIso, departureIso) {
  const fmt = (iso) => formatSiteDate(iso, { month: 'numeric', day: 'numeric' }) ?? '?';
  return `${fmt(arrivalIso)}–${fmt(departureIso)}`; // en dash
}

/**
 * Render the "Q Boarding" card for the 6th slot in the daily roster grid.
 *
 * Shows all overnight boarders for the day (all workers combined), sorted
 * alphabetically. Heading is Forest Green (#4A773C) to distinguish it from
 * worker cards (which use Sage Green). No diff indicators — boarders have
 * no yesterday baseline.
 *
 * Exported for unit testing.
 *
 * @param {Array<{name: string, arrival_datetime: string, departure_datetime: string}>} boarders
 * @param {number} colWidth   - Pixel width of this column
 * @returns {object}
 */
export function qBoardingCard(boarders, colWidth) {
  const sorted = [...boarders].sort((a, b) =>
    decodeEntities(a.name).toLowerCase().localeCompare(decodeEntities(b.name).toLowerCase())
  );

  console.log(`[RosterImage] Q Boarding: ${sorted.length} boarders (${sorted.map(b => b.name).join(', ') || 'none'})`);

  const dogRows = sorted.length > 0
    ? sorted.map(boarding => {
        const label = `${decodeEntities(boarding.name)} (${formatCompactDateRange(boarding.arrival_datetime, boarding.departure_datetime)})`;
        return h('div', {
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          height: DOG_ROW_H,
          paddingLeft: H_PADDING,
          paddingRight: H_PADDING,
        },
          h('span', {
            fontFamily: 'Inter',
            fontWeight: 400,
            fontSize: 13,
            color: COLORS.unchanged,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }, label),
        );
      })
    : [h('div', {
        display: 'flex',
        alignItems: 'center',
        height: DOG_ROW_H,
        paddingLeft: H_PADDING,
        fontFamily: 'Inter',
        fontWeight: 400,
        fontSize: 13,
        color: COLORS.dogCount,
        fontStyle: 'italic',
      }, '(none tonight)')];

  return h('div', {
    display: 'flex',
    flexDirection: 'column',
    width: colWidth,
    backgroundColor: COLORS.workerBg,
    border: `1px solid ${COLORS.workerBorder}`,
    borderRadius: 8,
    overflow: 'hidden',
    marginBottom: ROW_GAP,
  },
    h('div', {
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      height: WORKER_NAME_H + V_PADDING,
      paddingLeft: H_PADDING,
      paddingRight: H_PADDING,
      borderBottom: `1px solid ${COLORS.workerBorder}`,
    },
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 700,
        fontSize: 14,
        color: COLORS.headerBg, // Forest Green #4A773C — per spec
        flex: 1,
      }, 'Q Boarding'),
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 400,
        fontSize: 12,
        color: COLORS.dogCount,
      }, `${sorted.length} dog${sorted.length !== 1 ? 's' : ''}`),
    ),
    h('div', {
      display: 'flex',
      flexDirection: 'column',
      paddingTop: 6,
      paddingBottom: 6,
    }, ...dogRows),
  );
}

// ---------------------------------------------------------------------------
// Full image layout
// ---------------------------------------------------------------------------

/**
 * Compute the number of worker columns per row based on total worker count.
 * ≤2 workers → 2 columns; 3–6 workers → 3 columns.
 *
 * @param {number} count
 * @returns {number}
 */
function columnsPerRow(count) {
  return count <= 2 ? 2 : 3;
}

/**
 * Estimate the pixel height of a single worker card (for image height calc).
 * name_header + (dogCount * DOG_ROW_H) + top/bottom padding
 *
 * @param {object} worker
 * @returns {number}
 */
function cardHeight(worker) {
  return WORKER_NAME_H + V_PADDING + 12 + worker.dogs.length * DOG_ROW_H;
}

/**
 * Estimate the pixel height of the Q Boarding card.
 * Math.max(boarders.length, 1) reserves one row for the "(none tonight)" empty state.
 *
 * @param {string[]} boarders
 * @returns {number}
 */
function qBoardingCardHeight(boarders) {
  return WORKER_NAME_H + V_PADDING + 12 + Math.max(boarders.length, 1) * DOG_ROW_H;
}

/**
 * Compute the total image height dynamically based on content.
 * Treats Q Boarding as the (N+1)th slot after all worker cards.
 *
 * @param {object} data - getPictureOfDay result
 * @returns {number}
 */
export function computeImageHeight(data) {
  const cols = columnsPerRow(data.workers.length);
  const allHeights = [...data.workers.map(cardHeight), qBoardingCardHeight(data.boarders)];
  let gridH = 0;

  for (let i = 0; i < allHeights.length; i += cols) {
    const rowHeights = allHeights.slice(i, i + cols);
    gridH += Math.max(...rowHeights) + ROW_GAP;
  }

  return HEADER_H + gridH + OUTER_PAD * 3;
}

/**
 * Build the full satori element tree for the roster image.
 *
 * Structure:
 *   [Header: "Thursday, March 5 (as of 6:04 PM, Mon 3/16)"  ·  Daily Roster  ·  UPDATED!]
 *   [Worker grid: N columns, each worker gets a card]
 *
 * data.boarders is rendered as the "Q Boarding" 6th box (bottom-right slot).
 *
 * @param {object} data            - getPictureOfDay result
 * @param {string|null} asOfStr    - Pre-formatted "as of" string, or null
 * @param {string} sendWindow      - '4am' | '7am' | '8:30am' | '' — controls badge display
 * @param {Set<string>} changedDogs - Keys of dogs changed since last send (blue overlay)
 * @returns {object} Satori element tree
 */
export function buildLayout(data, asOfStr, sendWindow = '', changedDogs = new Set()) {
  const cols = columnsPerRow(data.workers.length);
  const availableWidth = IMAGE_WIDTH - OUTER_PAD * 2;
  const colWidth = Math.floor((availableWidth - COL_GAP * (cols - 1)) / cols);

  // Worker grid — fill rows left to right.
  // Q Boarding is appended as the (N+1)th item, placing it in the empty slot
  // bottom-right when 5 workers are active (the typical case). With 6 workers
  // it flows into a new third row at position col 1 — acceptable.
  const Q_BOARDING = Symbol('qBoarding');
  const allItems = [...data.workers, Q_BOARDING];
  const rows = [];
  for (let i = 0; i < allItems.length; i += cols) {
    const rowItems = allItems.slice(i, i + cols);
    // Pad short rows with null so flex layout stays consistent.
    while (rowItems.length < cols) rowItems.push(null);

    rows.push(
      h('div', {
        display: 'flex',
        flexDirection: 'row',
        gap: COL_GAP,
        marginBottom: ROW_GAP,
        width: availableWidth,
      },
        ...rowItems.map(item =>
          item === Q_BOARDING
            ? qBoardingCard(data.boarders, colWidth)
            : item
            ? workerCard(item, colWidth, changedDogs)
            : h('div', { width: colWidth, flexShrink: 0 }) // empty spacer
        ),
      )
    );
  }

  // "UPDATED!" badge — shown when there are diffs vs. yesterday, but never on
  // the 4am send (no prior send exists to compare against; badge is meaningless).
  const updatedBadge = data.hasUpdates && sendWindow !== '4am'
    ? h('span', {
        fontFamily: 'Inter',
        fontWeight: 700,
        fontSize: 13,
        color: COLORS.updated,
        marginLeft: 12,
        backgroundColor: '#fff7ed',
        paddingLeft: 8,
        paddingRight: 8,
        paddingTop: 2,
        paddingBottom: 2,
        borderRadius: 4,
      }, 'UPDATED!')
    : null;

  // "as of [time], [day] [M/D]" suffix — present when a timestamp was supplied by
  // the caller (e.g. notify.js job run time or lastSyncedAt fallback).
  // null asOfStr means no timestamp was available; omit rather than show stale/wrong time.
  const dateLabel = asOfStr
    ? `${formatDate(data.date)} (as of ${asOfStr})`
    : formatDate(data.date);

  return h('div', {
    display: 'flex',
    flexDirection: 'column',
    width: IMAGE_WIDTH,
    backgroundColor: COLORS.bg,
    fontFamily: 'Inter',
  },
    // Header bar
    h('div', {
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      width: IMAGE_WIDTH,
      height: HEADER_H,
      backgroundColor: COLORS.headerBg,
      paddingLeft: OUTER_PAD,
      paddingRight: OUTER_PAD,
    },
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 700,
        fontSize: 18,
        color: COLORS.headerText,
        flex: 1,
      }, dateLabel),
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 400,
        fontSize: 13,
        color: '#94a3b8', // slate-400
      }, 'Daily Roster'),
      updatedBadge,
    ),

    // Worker grid
    h('div', {
      display: 'flex',
      flexDirection: 'column',
      padding: OUTER_PAD,
    },
      ...rows,
    ),
  );
}

// ---------------------------------------------------------------------------
// Weekend image — data + layout
// ---------------------------------------------------------------------------

const WEEKEND_SECTION_HEADER_H = 36;
const WEEKEND_BOARDING_ROW_H = 30;
const WEEKEND_SECTION_MARGIN = 20;

/**
 * Return { start, end } for the "this weekend" query window, in site clock values
 * (booking times are San Francisco clock times written as UTC, ADR-009).
 * start = San Francisco's now, rounded down to the hour, so a run at 3:00:05pm still
 *   lists a 3:00pm booking, and Friday-afternoon arrivals and departures are in (#353).
 * end = Monday noon San Francisco, so Monday-morning pick-ups are listed (Kate, Q4).
 *
 * San Francisco's Fri: +3 days to Monday. Sat: +2. Sun: +1.
 * Falls back to +3 for any other day (manual trigger on non-weekend day).
 * Header: displayFri is the real now; displayMon is Monday 12:00Z, still Monday in Pacific.
 *
 * @param {Date} [now] - Injectable for testing; defaults to current time.
 */
export function getWeekendWindowISO(now = new Date()) {
  const start = new Date(siteNow(now));
  start.setUTCMinutes(0, 0, 0);
  const siteDay = start.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const daysToMonday = siteDay === 6 ? 2 : siteDay === 0 ? 1 : 3;
  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + daysToMonday);
  end.setUTCHours(12, 0, 0, 0);
  return { start: start.toISOString(), end: end.toISOString(), displayFri: now, displayMon: end };
}

/**
 * Query boardings that arrive OR depart within the weekend window.
 * Returns { arriving, departing } — a boarding can appear in both if it
 * arrives and departs within the window (e.g. Fri arrival, Sun departure).
 *
 * Note: client_name is NOT on the boardings table (it lives on sync_appointments).
 * Dog name comes from the dogs join. Client last name is not shown on the weekend image.
 */
export async function getWeekendBoardings(supabase, start, end) {
  console.log(`[RosterImage/Weekend] Querying boardings from ${start} to ${end}`);
  const { data, error } = await supabase
    .from('boardings')
    .select('external_id, arrival_datetime, departure_datetime, arrival_ampm, departure_ampm, booking_status, cancelled_at, dogs(name)')
    .or(`and(arrival_datetime.gte.${start},arrival_datetime.lte.${end}),and(departure_datetime.gte.${start},departure_datetime.lte.${end})`)
    .order('arrival_datetime', { ascending: true });

  if (error) throw error;

  // cancelled_at: reconciliation found it gone from the booking site (#322)
  const rows = (data || []).filter(b => !b.cancelled_at).map(b => ({
    external_id: b.external_id,
    arrival_datetime: b.arrival_datetime,
    departure_datetime: b.departure_datetime,
    arrival_ampm: b.arrival_ampm ?? null,
    departure_ampm: b.departure_ampm ?? null,
    booking_status: b.booking_status ?? 'confirmed',
    dog_name: b.dogs?.name ?? 'Unknown',
  }));

  // As numbers, never as text: Supabase returns "…T15:00:00+00:00" and start is "…T15:00:00.000Z",
  // and '+' sorts before '.', so a booking exactly at the start hour would drop off (#353)
  const from = Date.parse(start);
  const to = Date.parse(end);
  const inWindow = (iso) => { const t = Date.parse(iso); return t >= from && t <= to; };
  const byTime = (field) => (a, b) => Date.parse(a[field]) - Date.parse(b[field]);

  const arriving = rows.filter(b => inWindow(b.arrival_datetime)).sort(byTime('arrival_datetime'));
  const departing = rows.filter(b => inWindow(b.departure_datetime)).sort(byTime('departure_datetime'));

  console.log(`[RosterImage/Weekend] ${arriving.length} arriving, ${departing.length} departing`);
  return { arriving, departing };
}

/**
 * Format a booking time (a site clock value, ADR-009) as "Fri 3:00 PM PT".
 * With only a date known (title-only, or an AM/PM label that contradicts the time), just "Fri".
 */
export function formatWeekendDatetime(isoStr, ampm = null) {
  const weekday = formatSiteDate(isoStr, { weekday: 'short' });
  if (!weekday) return '—';
  const status = timeStatus(isoStr, ampm);
  if (status === 'contradicts') {
    console.warn(`[RosterImage/Weekend] AM/PM label "${ampm}" contradicts ${isoStr}: showing the day only`);
  }
  const time = bookingTime(isoStr, ampm);
  return time ? `${weekday} ${time}` : weekday;
}

/**
 * Format the weekend header date range: "Fri Mar 17 – Mon Mar 20"
 */
export function formatWeekendHeaderDates(displayFri, displayMon) {
  const fmt = (d) => d
    .toLocaleDateString('en-US', { // real-moment: the header shows the real now and Monday, in Pacific
      timeZone: 'America/Los_Angeles',
      weekday: 'short', month: 'short', day: 'numeric',
    })
    .replace(',', '');
  return `${fmt(displayFri)} – ${fmt(displayMon)}`;
}

/**
 * Render one boarding row for the weekend image.
 * datetime is arrival_datetime (for arriving section) or departure_datetime (for departing).
 */
/**
 * The time a weekend row shows: its own column's time with its own AM/PM label.
 * Exported for unit testing.
 */
export function weekendRowTime(boarding, datetimeField) {
  const ampmField = datetimeField === 'arrival_datetime' ? 'arrival_ampm' : 'departure_ampm';
  return formatWeekendDatetime(boarding[datetimeField], boarding[ampmField]);
}

/**
 * A weekend roster row is marked "(?)" when its stay doesn't count in pay: a request, or a status the
 * app doesn't know (#399). Requests stay on the roster (Kate, 2026-12-01): one can become a real stay.
 * @requirements REQ-111
 */
export function isUnconfirmedRow(boarding) {
  return !countsForPay(boarding.booking_status);
}

function weekendBoardingRow(boarding, datetimeField) {
  const nightCount = Math.round(
    Math.abs(new Date(boarding.departure_datetime) - new Date(boarding.arrival_datetime))
    / (1000 * 60 * 60 * 24)
  );
  const nameStr = decodeEntities(boarding.dog_name);
  const clientStr = lastName(decodeEntities(boarding.client_name));
  const label = clientStr ? `${nameStr} (${clientStr})` : nameStr;
  const isPending = isUnconfirmedRow(boarding);
  const labelSuffix = isPending ? ' (?)' : '';
  const textColor = isPending ? '#6366f1' : COLORS.unchanged; // indigo for pending

  return h('div', {
    display: 'flex',
    flexDirection: 'row',
    alignItems: 'center',
    height: WEEKEND_BOARDING_ROW_H,
    paddingLeft: H_PADDING,
    paddingRight: H_PADDING,
    borderBottom: `1px solid #f3f4f6`,
  },
    // Dog name + client
    h('span', {
      fontFamily: 'Inter',
      fontWeight: 400,
      fontSize: 13,
      color: textColor,
      flex: 1,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    }, label + labelSuffix),
    // Datetime
    h('span', {
      fontFamily: 'Inter',
      fontWeight: 400,
      fontSize: 13,
      color: COLORS.unchanged,
      width: 130,
      textAlign: 'right',
      flexShrink: 0,
    }, weekendRowTime(boarding, datetimeField)),
    // Night count
    h('span', {
      fontFamily: 'Inter',
      fontWeight: 400,
      fontSize: 12,
      color: COLORS.dogCount,
      width: 60,
      textAlign: 'right',
      flexShrink: 0,
    }, `${nightCount}n`),
  );
}

/**
 * Render one section (Arriving / Departing) with a sage-green header and rows.
 */
function buildWeekendSection(title, boardings, datetimeField) {
  const rows = boardings.length > 0
    ? boardings.map(b => weekendBoardingRow(b, datetimeField))
    : [h('div', {
        display: 'flex',
        alignItems: 'center',
        height: WEEKEND_BOARDING_ROW_H,
        paddingLeft: H_PADDING,
        fontFamily: 'Inter',
        fontWeight: 400,
        fontSize: 13,
        color: COLORS.dogCount,
        fontStyle: 'italic',
      }, '(none this weekend)')];

  return h('div', { display: 'flex', flexDirection: 'column', marginBottom: WEEKEND_SECTION_MARGIN },
    // Section header
    h('div', {
      display: 'flex',
      alignItems: 'center',
      height: WEEKEND_SECTION_HEADER_H,
      paddingLeft: H_PADDING,
      paddingRight: H_PADDING,
      backgroundColor: COLORS.workerName, // Sage Green
      borderRadius: 4,
      marginBottom: 4,
    },
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 700,
        fontSize: 14,
        color: '#ffffff',
      }, title),
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 400,
        fontSize: 12,
        color: '#e5f5d8',
        marginLeft: 8,
      }, `${boardings.length} dog${boardings.length !== 1 ? 's' : ''}`),
    ),
    // Rows
    h('div', {
      display: 'flex',
      flexDirection: 'column',
      backgroundColor: COLORS.workerBg,
      border: `1px solid ${COLORS.workerBorder}`,
      borderRadius: 4,
    }, ...rows),
  );
}

/**
 * Compute total image height for the weekend layout.
 */
export function computeWeekendImageHeight(arriving, departing) {
  const sectionH = (count) =>
    WEEKEND_SECTION_HEADER_H + 4 + Math.max(count, 1) * WEEKEND_BOARDING_ROW_H + WEEKEND_SECTION_MARGIN;
  return HEADER_H + OUTER_PAD * 2 + sectionH(arriving.length) + sectionH(departing.length);
}

/**
 * Build the full satori element tree for the weekend roster image.
 */
export function buildWeekendLayout(arriving, departing, displayFri, displayMon) {
  const headerDates = formatWeekendHeaderDates(displayFri, displayMon);
  const availableWidth = IMAGE_WIDTH - OUTER_PAD * 2;

  return h('div', {
    display: 'flex',
    flexDirection: 'column',
    width: IMAGE_WIDTH,
    backgroundColor: COLORS.bg,
    fontFamily: 'Inter',
  },
    // Header bar
    h('div', {
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      width: IMAGE_WIDTH,
      height: HEADER_H,
      backgroundColor: COLORS.headerBg,
      paddingLeft: OUTER_PAD,
      paddingRight: OUTER_PAD,
    },
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 700,
        fontSize: 18,
        color: COLORS.headerText,
        flex: 1,
      }, 'Weekend Boarding'),
      h('span', {
        fontFamily: 'Inter',
        fontWeight: 400,
        fontSize: 13,
        color: '#94a3b8',
      }, headerDates),
    ),
    // Content
    h('div', {
      display: 'flex',
      flexDirection: 'column',
      width: availableWidth,
      padding: OUTER_PAD,
    },
      buildWeekendSection('Arriving this weekend', arriving, 'arrival_datetime'),
      buildWeekendSection('Departing this weekend', departing, 'departure_datetime'),
    ),
  );
}

/**
 * Render the pay breakdown's element to PNG. No height is given: satori sizes it to the content.
 * @param {object} element
 * @returns {Promise<Buffer>}
 */
export async function renderPayBreakdown(element) {
  const svg = await satori(element, { width: PAY_IMAGE_WIDTH, fonts: FONTS });
  return new Resvg(svg, { fitTo: { mode: 'width', value: PAY_IMAGE_WIDTH } }).render().asPng();
}

// ---------------------------------------------------------------------------
// HTTP handler
// ---------------------------------------------------------------------------

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Pay breakdown (#314, REQ-046): a signed-in user's request, checked before and instead of the
  // internal token (the browser never holds that token, REQ-656). Served here so it needs no new
  // Vercel function, and it shares this function's fonts and hb.wasm.
  if (req.query.kind === 'pay') {
    return handlePayBreakdown(req, res, { render: renderPayBreakdown });
  }

  // Token auth — timingSafeEqual prevents timing attacks on the token value.
  // Different lengths → reject immediately (token length is not secret).
  const providedToken = req.query.token ?? '';
  const expectedToken = process.env.INTERNAL_API_TOKEN ?? '';
  const tokenValid =
    expectedToken.length > 0 &&
    providedToken.length === expectedToken.length &&
    timingSafeEqual(Buffer.from(providedToken), Buffer.from(expectedToken));
  if (!tokenValid) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const imageType = req.query.type || 'daily';

  // --- Weekend roster path ---
  if (imageType === 'weekend') {
    console.log('[RosterImage] Generating weekend roster image');
    try {
      const supabase = getSupabase();
      const { start, end, displayFri, displayMon } = getWeekendWindowISO();
      const { arriving, departing } = await getWeekendBoardings(supabase, start, end);

      const element = buildWeekendLayout(arriving, departing, displayFri, displayMon);
      const height = computeWeekendImageHeight(arriving, departing);
      console.log(`[RosterImage/Weekend] ${arriving.length} arriving, ${departing.length} departing, height: ${height}px`);

      const svg = await satori(element, { width: IMAGE_WIDTH, height, fonts: FONTS });
      const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: IMAGE_WIDTH } });
      const pngBuffer = resvg.render().asPng();

      console.log(`[RosterImage/Weekend] PNG: ${pngBuffer.length} bytes`);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Length', pngBuffer.length);
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(200).send(pngBuffer);
    } catch (err) {
      console.error('[RosterImage/Weekend] ❌ Error:', err.message, err.stack);
      return res.status(500).json({ error: err.message });
    }
  }

  // --- Input validation: date param ---
  let date;
  try {
    date = parseDateParam(req.query.date || '');
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  console.log(`[RosterImage] Generating image for ${req.query.date}`);

  try {
    const supabase = getSupabase();

    // Fetch picture data
    const data = await getPictureOfDay(supabase, date);
    console.log(`[RosterImage] Data: ${data.workers.length} workers, hasUpdates: ${data.hasUpdates}, lastSyncedAt: ${data.lastSyncedAt ?? 'none'}`);

    // Resolve "as of" timestamp.
    // ts param: set by notify.js at job run time — most meaningful (reflects when the
    //   notification was dispatched, not when the DB was last written).
    // lastSyncedAt fallback: max(updated_at) across today's daytime_appointments rows.
    //   Used when roster-image is hit directly (e.g. manual URL visit) without notify.js.
    // null: no "as of" line rendered (header shows date only).
    const tsParam = req.query.ts || null;
    const asOfIso = tsParam || data.lastSyncedAt;
    const asOfStr = formatAsOf(asOfIso);
    const asOfSource = tsParam ? 'ts param (notify job)' : data.lastSyncedAt ? 'lastSyncedAt (DB)' : 'none';
    console.log(`[RosterImage] as-of: "${asOfStr ?? 'none'}" (source: ${asOfSource})`);

    // Parse sendWindow for badge suppression (4am → no UPDATED! badge).
    const sendWindow = req.query.sendWindow || '';

    // Parse lastSnapshot for the blue intra-day overlay (7am/8:30am only).
    // Graceful fallback: malformed or missing param → no blue overlay, green/red only.
    let lastSnapshot = null;
    const rawSnapshot = req.query.lastSnapshot;
    if (rawSnapshot) {
      try {
        lastSnapshot = JSON.parse(Buffer.from(rawSnapshot, 'base64').toString('utf8'));
      } catch {
        console.warn('[RosterImage] lastSnapshot param is malformed — rendering green/red only');
      }
    }

    const changedDogs = buildChangedDogs(lastSnapshot, data.workers);
    if (changedDogs.size > 0) {
      console.log(`[RosterImage] intra-day blue overlay: ${changedDogs.size} changed dog(s): [${[...changedDogs].join(', ')}]`);
    }

    const element = buildLayout(data, asOfStr, sendWindow, changedDogs);
    const height = computeImageHeight(data);
    console.log(`[RosterImage] Computed dimensions: ${IMAGE_WIDTH}x${height}`);

    // Render SVG via satori
    const svg = await satori(element, {
      width: IMAGE_WIDTH,
      height,
      fonts: FONTS,
    });

    // Convert SVG → PNG via resvg
    const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: IMAGE_WIDTH } });
    const pngData = resvg.render();
    const pngBuffer = pngData.asPng();

    console.log(`[RosterImage] PNG generated — ${pngBuffer.length} bytes`);

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Length', pngBuffer.length);
    // Allow Twilio to cache for 5 minutes; revalidate after.
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(200).send(pngBuffer);

  } catch (err) {
    console.error('[RosterImage] ❌ Error:', err.message, err.stack);
    return res.status(500).json({ error: err.message });
  }
}
