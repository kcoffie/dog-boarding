// @vitest-environment node
/**
 * The roster, weekend and intraday images rendered for real: satori and resvg are NOT mocked (#416).
 * @requirements REQ-610, REQ-630
 *
 * The other image tests mock satori, so a satori upgrade that breaks rendering, or text that
 * escapes into SVG markup, would pass them. Here every layout goes through the real pipeline
 * (element → SVG → PNG), and a name holding markup characters must come out as written.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { buildLayout, computeImageHeight, buildWeekendLayout, computeWeekendImageHeight } from '../../api/roster-image.js';
import { buildIntradayLayout, computeIntradayImageHeight } from '../../api/intraday-image.js';

const FONTS = [400, 700].map((weight) => ({
  name: 'Inter',
  data: readFileSync(new URL(`../../api/_fonts/inter-${weight}.ttf`, import.meta.url)),
  weight,
  style: 'normal',
}));
const WIDTH = 800;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// Short enough that no card truncates it with "…"
const HOSTILE = 'Bo </svg><b>&"';

const dog = (name, extra = {}) => ({
  pet_names: [name], client_name: 'Sample Client', series_id: null, isAdded: false, isRemoved: false, title: 'DC:FT', ...extra,
});
const daily = (name) => ({
  date: '2026-03-05',
  hasUpdates: true,
  lastSyncedAt: null,
  workers: [
    { workerId: 1, name: 'Worker A', dogs: [dog(name), dog('Pepper', { isAdded: true }), dog('Moss', { isRemoved: true })], addedCount: 1, removedCount: 1 },
    { workerId: 2, name: 'Worker B', dogs: [], addedCount: 0, removedCount: 0 },
  ],
  boarders: [{ name, arrival_datetime: '2026-03-04T17:00:00Z', departure_datetime: '2026-03-07T18:00:00Z' }],
});
const weekendRows = (name) => [
  { dog_name: name, client_name: 'Sample', arrival_datetime: '2026-03-06T17:00:00Z', departure_datetime: '2026-03-09T18:00:00Z', booking_status: 'confirmed' },
];
const FRI = new Date('2026-03-06T20:00:00Z');
const MON = new Date('2026-03-09T20:00:00Z');
const intraday = (name) => ({
  date: '2026-03-05',
  added: [{ name, arrival_datetime: '2026-03-05T17:00:00Z', departure_datetime: '2026-03-07T18:00:00Z' }],
  cancelled: [],
  asOfStr: '2:00 PM',
});

// Each image kind: its element tree and the height its handler would pass to satori
const LAYOUTS = {
  'daily roster (4am)': (name) => [buildLayout(daily(name), null, '4am'), computeImageHeight(daily(name))],
  'daily roster (7am, a changed dog)': (name) =>
    [buildLayout(daily(name), '7:00 AM', '7am', new Set(['1:Pepper'])), computeImageHeight(daily(name))],
  'weekend roster': (name) =>
    [buildWeekendLayout(weekendRows(name), [], FRI, MON), computeWeekendImageHeight(weekendRows(name), [])],
  'intraday changes': (name) => [buildIntradayLayout(intraday(name)), computeIntradayImageHeight(intraday(name))],
};

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };
/** The SVG's text, run by run, joined and unescaped: what a viewer reads. */
const svgText = (svg) =>
  [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join('').replace(/&(lt|gt|quot|#39|amp);/g, (e) => ENTITIES[e]);

describe('REQ-610: every image renders through the real satori and resvg (#416)', () => {
  for (const [kind, layout] of Object.entries(LAYOUTS)) {
    it(`${kind}: a PNG of the computed size`, async () => {
      const [element, height] = layout('Benny');
      const svg = await satori(element, { width: WIDTH, height, fonts: FONTS });
      const png = new Resvg(svg, { fitTo: { mode: 'width', value: WIDTH } }).render();
      expect([...png.asPng().subarray(0, 8)]).toEqual(PNG_SIGNATURE);
      expect([png.width, png.height]).toEqual([WIDTH, height]);
    });

    it(`${kind}: a name holding markup shows as written and adds no markup`, async () => {
      const [element, height] = layout(HOSTILE);
      // embedFont: false keeps the text as <text> runs, so what the image says can be read back
      const svg = await satori(element, { width: WIDTH, height, fonts: FONTS, embedFont: false });
      expect(svgText(svg)).toContain(HOSTILE);
      expect(svg.match(/<svg/g)).toHaveLength(1);
      expect(svg.indexOf('</svg>')).toBe(svg.length - '</svg>'.length);
      expect(svg).not.toContain('<b>');
      // And the shipped form (glyphs as paths) still renders
      const shipped = await satori(element, { width: WIDTH, height, fonts: FONTS });
      expect(new Resvg(shipped, { fitTo: { mode: 'width', value: WIDTH } }).render().height).toBe(height);
    });
  }
});

describe('REQ-610: satori stays pinned to a patched release that runs on Vercel (#416, #246)', () => {
  // Below 0.33.5: the unescaped-SVG advisory. 0.35 and up: the image functions crashed on Vercel.
  const ALLOWED = /^0\.(33\.([5-9]|\d{2,})|34\.\d+)$/;
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'));

  it('package.json pins an exact version in the allowed range', () => {
    expect(pkg.dependencies.satori).toMatch(ALLOWED);
  });

  it('the lock file installs that same version', () => {
    expect(lock.packages['node_modules/satori'].version).toBe(pkg.dependencies.satori);
  });

  it('the range rule itself: 0.33.5 and 0.34.x pass; 0.33.4, 0.35.0, ^0.33.5 and 0.26.0 fail', () => {
    expect(['0.33.5', '0.33.10', '0.34.0', '0.34.1'].filter((v) => ALLOWED.test(v))).toHaveLength(4);
    expect(['0.33.4', '0.35.0', '^0.33.5', '~0.34.1', '0.26.0', '0.3.5'].filter((v) => ALLOWED.test(v))).toEqual([]);
  });
});

describe('REQ-610: Vercel bundles harfbuzz\'s wasm with each image function (#416)', () => {
  // satori 0.33+ loads harfbuzzjs's hb.wasm from a path built at run time, which Vercel's bundler
  // can't follow; without includeFiles both functions crash at load (preview 12-04, as in #246).
  const vercel = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));

  it.each(['api/roster-image.js', 'api/intraday-image.js'])('%s includes node_modules/harfbuzzjs/hb.wasm', (fn) => {
    expect(vercel.functions[fn]?.includeFiles).toBe('node_modules/harfbuzzjs/hb.wasm');
  });

  it('the file it names exists in the installed package', () => {
    expect(readFileSync(new URL('../../node_modules/harfbuzzjs/hb.wasm', import.meta.url)).length).toBeGreaterThan(0);
  });
});
