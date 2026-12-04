/* global process */
/**
 * Move old handoff sections to the notes' archive (#429, REQ-664): `npm run handoff:archive`.
 * Keeps the preamble, START HERE, the current "Next session", reference sections and the last
 * KEEP_SESSIONS session records; moves superseded "Next session" blocks and older session records
 * to notes/archive/handoff-YYYY-QN.md (newest first). Rules in src/lib/sessionRitual.js. The notes
 * are private: run it before committing them at session end.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT } from './privatePath.js';
import { splitHandoff, addToArchive, sfDate } from '../src/lib/sessionRitual.js';

const NOTES = join(ROOT, 'notes');
const HANDOFF = join(NOTES, 'SESSION_HANDOFF.md');

if (!existsSync(HANDOFF)) {
  console.error('[handoff:archive] notes/SESSION_HANDOFF.md not found (clone the private notes at notes/)');
  process.exit(1);
}
const before = readFileSync(HANDOFF, 'utf8');
const { kept, moved } = splitHandoff(before, sfDate(new Date()));
const files = Object.entries(moved);
if (files.length === 0) {
  console.log('[handoff:archive] nothing to move');
  process.exit(0);
}
for (const [file, sections] of files) {
  const path = join(NOTES, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, addToArchive(existsSync(path) ? readFileSync(path, 'utf8') : null, file, sections));
  console.log(`[handoff:archive] ${sections.length} section(s) → notes/${file}`);
}
writeFileSync(HANDOFF, kept);
console.log(`[handoff:archive] handoff ${before.length} → ${kept.length} characters`);
