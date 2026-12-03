/**
 * Where private output goes (#403, #407): under the private notes when they're cloned at notes/,
 * else under out/ (both git-ignored). Shared by the check and ledger runners so they can't drift.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string} inNotes  path under notes/ (e.g. 'checks/history.jsonl')
 * @param {string} inOut  path under out/ when notes/ is missing
 */
export function privatePath(inNotes, inOut) {
  return existsSync(join(ROOT, 'notes')) ? join(ROOT, 'notes', inNotes) : join(ROOT, 'out', inOut);
}
