/**
 * #445: tests run in plain Node by default; a test that renders or needs the DOM must start with
 * `// @vitest-environment jsdom`. Without it, `render` fails loudly, but code that branches on
 * `typeof window` or `localStorage` would quietly take its Node path. Reads files with fs, not git,
 * so it also works in Stryker's untracked sandbox.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOM_SIGNS = [/@testing-library\/(react|user-event|dom)/, /\bdocument\./, /\bwindow\./, /\blocalStorage\b/];
const JSDOM = /^\/\/ @vitest-environment jsdom\s*$/m;

function testFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return testFiles(p);
    return /\.test\.jsx?$/.test(e.name) ? [p] : [];
  });
}

/** A file needs jsdom when it is .jsx or uses any DOM sign outside comments. */
export function needsJsdom(name, text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return name.endsWith('.jsx') || DOM_SIGNS.some((re) => re.test(code));
}

describe('#445: DOM tests declare the jsdom environment', () => {
  it('flags .jsx files and DOM use, ignoring comments', () => {
    expect(needsJsdom('a.test.jsx', '')).toBe(true);
    expect(needsJsdom('a.test.js', "import { render } from '@testing-library/react';")).toBe(true);
    expect(needsJsdom('a.test.js', 'window.localStorage.clear();')).toBe(true);
    expect(needsJsdom('a.test.js', '// no window. here\nconst x = 1;')).toBe(false);
    expect(needsJsdom('a.test.js', 'const x = 1;')).toBe(false);
  });

  it('every test file that needs the DOM starts with the jsdom docblock', () => {
    const files = testFiles(SRC);
    expect(files.length).toBeGreaterThan(100);
    const missing = files
      .filter((f) => path.basename(f) !== 'testEnvironment.test.js') // its own examples are strings
      .filter((f) => { const t = fs.readFileSync(f, 'utf8'); return needsJsdom(f, t) && !JSDOM.test(t); })
      .map((f) => path.relative(SRC, f));
    expect(missing).toEqual([]);
  });
});
