/**
 * Session start and end (#409, REQ-664): the rules behind `npm run session:start` and
 * `npm run session:end`. No I/O here: scripts/session-start.js and scripts/session-end.js run the
 * commands; this file reads their output and the handoff.
 *
 * @requirements REQ-664
 */

const NEXT = /^##\s+▶\s*Next session\b/;

/**
 * The handoff's current "Next session" section: the first `## ▶ Next session` heading not marked
 * `(superseded)` (at its start, as the skill writes it, or anywhere: the archive's rule, #429), up to
 * the next `## ` heading.
 * @param {string} md  the handoff
 * @returns {{ heading: string, body: string } | null}
 */
export function currentNextSession(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  const start = lines.findIndex((l) => NEXT.test(l) && !/\(superseded\)/i.test(l));
  if (start === -1) return null;
  let end = start + 1;
  // Stryker disable next-line EqualityOperator: one step past the end reads undefined, which no heading matches, and slice stops at the end anyway
  while (end < lines.length && !/^##\s/.test(lines[end])) end++;
  return { heading: lines[start].replace(/^##\s+/, ''), body: lines.slice(start + 1, end).join('\n').trim() };
}

/**
 * The suite baseline the handoff recorded: the first "N passed / M skipped" in the section.
 * @param {string} text
 * @returns {{ passed: number, skipped: number } | null}
 */
export function baselineFrom(text) {
  const m = text.replace(/\*/g, '').match(/(\d+)\s+passed\s*\/\s*(\d+)\s+skipped/);
  return m ? { passed: Number(m[1]), skipped: Number(m[2]) } : null;
}

/**
 * Vitest's summary: the "Tests" line ("Tests  3271 passed | 1 skipped (3272)", "N failed" when any
 * did), plus failed test files ("Test Files  1 failed | …", a file that couldn't load) and unhandled
 * errors ("Errors  1 error"), which the Tests line doesn't count.
 * @param {string} output  vitest's output (colour codes allowed)
 * @returns {{ passed: number, failed: number, skipped: number, fileFailed: number, errors: number } | null}  null when there is no Tests line
 */
export function vitestSummary(output) {
  // eslint-disable-next-line no-control-regex
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  const SUMMARY = /^\s*Tests\s+\d/;
  const line = lines.find((l) => SUMMARY.test(l));
  if (!line) return null;
  const n = (text, word) => Number((text.match(new RegExp(`(\\d+) ${word}`)) ?? [0, 0])[1]);
  const files = lines.find((l) => /^\s*Test Files\s+\d/.test(l)) ?? '';
  const errors = lines.find((l) => /^\s*Errors\s+\d/.test(l)) ?? '';
  return { passed: n(line, 'passed'), failed: n(line, 'failed'), skipped: n(line, 'skipped'), fileFailed: n(files, 'failed'), errors: n(errors, 'errors?') };
}

/**
 * The suite against the baseline: no summary, a failed test, a failed test file, an unhandled
 * error, a non-zero exit, or fewer passing tests than the baseline = fail; no baseline = info;
 * else pass. The baseline is main's suite after the last merge (the handoff records it).
 * @param {ReturnType<typeof vitestSummary>} now
 * @param {{ passed: number, skipped: number } | null} baseline
 * @param {number} [exitCode]  vitest's exit code
 * @returns {{ status: 'pass'|'info'|'fail', detail: string }}
 */
export function compareSuite(now, baseline, exitCode = 0) {
  if (!now) return { status: 'fail', detail: 'No test summary (the suite did not finish)' };
  const extra = [now.failed && `${now.failed} failed`, now.fileFailed && `${now.fileFailed} file(s) failed`, now.errors && `${now.errors} error(s)`].filter(Boolean);
  const got = `${now.passed} passed / ${now.skipped} skipped${extra.map((e) => ` / ${e}`).join('')}`;
  if (extra.length) return { status: 'fail', detail: `${got}: tests fail` };
  if (exitCode !== 0) return { status: 'fail', detail: `${got}: the suite exited ${exitCode}` };
  if (!baseline) return { status: 'info', detail: `${got} (no baseline in the handoff)` };
  const want = `${baseline.passed} / ${baseline.skipped}`;
  if (now.passed < baseline.passed) return { status: 'fail', detail: `${got}: fewer than the baseline ${want}` };
  return { status: 'pass', detail: `${got} (baseline ${want})` };
}

/**
 * `git status --porcelain=v1 --branch` read: branch, ahead/behind its upstream, changed files.
 * @param {string} porcelain
 * @returns {{ branch: string, upstream: boolean, ahead: number, behind: number, changed: string[] }}
 */
export function gitState(porcelain) {
  // Stryker disable next-line StringLiteral: split always returns at least one element, so the default never applies
  const [head = '', ...rest] = porcelain.replace(/\r/g, '').split('\n');
  const m = head.match(/^## (.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/);
  // Stryker disable next-line Regex: "No commits yet on" only ever starts git's line
  const branch = m ? m[1].replace(/^No commits yet on /, '') : '';
  // Stryker disable next-line StringLiteral: with no match there are no counts; any text without "ahead N" reads 0
  const counts = m?.[3] ?? '';
  const num = (word) => Number((counts.match(new RegExp(`${word} (\\d+)`)) ?? [0, 0])[1]);
  return { branch, upstream: Boolean(m?.[2]), ahead: num('ahead'), behind: num('behind'), changed: rest.filter((l) => l.trim()).map((l) => l.slice(3)) };
}

/**
 * What a repo still owes before the session ends: changed files, commits not pushed, a branch with
 * no upstream. Each is one line; none = clean.
 * @param {string} name  'repo' or 'notes'
 * @param {ReturnType<typeof gitState>} s
 * @returns {string[]}
 */
export function openWork(name, s) {
  const out = [];
  if (s.changed.length) out.push(`${name}: ${s.changed.length} uncommitted (${s.changed.slice(0, 5).join(', ')}${s.changed.length > 5 ? ', …' : ''})`);
  if (!s.upstream && s.branch && s.branch !== 'HEAD (no branch)') out.push(`${name}: branch ${s.branch} has no upstream (not pushed)`);
  if (s.ahead) out.push(`${name}: ${s.ahead} commit(s) on ${s.branch} not pushed`);
  return out;
}

/**
 * How to bring `main` up to date: pull only when it's the branch checked out, else fetch.
 * @param {string} branch
 * @returns {'pull'|'fetch'}
 */
export function pullPlan(branch) {
  return branch === 'main' ? 'pull' : 'fetch';
}

/** session:start's exit code: 1 when any step failed (info and pass don't). */
export function startExit(steps) {
  return steps.some((s) => s.status === 'fail') ? 1 : 0;
}

/**
 * One repo's open work from its `git status --porcelain=v1 --branch` run: a failed run is open
 * work naming the error (never read as clean); else openWork on its stdout.
 * @param {string} name
 * @param {{ code: number, stdout: string, stderr: string }} run
 */
export function repoOpenWork(name, run) {
  if (run.code !== 0) return [`${name}: git status failed (${(run.stderr || run.stdout).trim().split('\n')[0] || `exit ${run.code}`})`];
  return openWork(name, gitState(run.stdout));
}

/**
 * Everything session:end reports as open (exit 1 when any): open work in each repo and a ledger
 * that doesn't parse. Open PRs are listed, not counted: dependency PRs are always open.
 * @param {string[][]} repos  repoOpenWork for each repo
 * @param {{ code: number, out: string }} ledger  `ledger:data --check`
 */
export function endOpen(repos, ledger) {
  const open = repos.flat();
  if (ledger.code !== 0) open.push(`ledger: ${ledger.out.trim().split('\n')[0] || `exit ${ledger.code}`}`);
  return open;
}

/** How long ago, in hours (under 2 days) or days, e.g. "3 h ago", "2 d ago". */
export function ageText(fromIso, now) {
  const hours = (now.getTime() - Date.parse(fromIso)) / 3600e3;
  if (!Number.isFinite(hours)) return 'unknown';
  return hours < 48 ? `${Math.floor(hours)} h ago` : `${Math.floor(hours / 24)} d ago`;
}


/** Today's date in San Francisco, as YYYY-MM-DD (every date in this project is SF time). */
export function sfDate(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/**
 * The session's days (#414): the day session:start ran and today (SF), so a session that runs past
 * midnight still checks the day it started. No start marker, or one older than 36 hours (a session
 * that skipped session:start finds an earlier session's marker), = today only.
 * @param {string | null} startAt  the marker's ISO time, or null
 * @param {Date} now
 * @returns {string[]}  YYYY-MM-DD, oldest first, no repeats
 */
const SESSION_MAX_MS = 36 * 3600e3;
export function sessionDays(startAt, now) {
  const today = sfDate(now);
  const age = now.getTime() - Date.parse(startAt);
  const start = age < SESSION_MAX_MS ? sfDate(new Date(startAt)) : today;
  return start < today ? [start, today] : [today];
}

/**
 * Is the handoff's plan new (#414)? Its current "Next session" heading must name one of the
 * session's days (SF) and differ from the heading session:start printed: two sessions on one day
 * would otherwise pass with the earlier session's plan. No recorded start heading = only the date
 * is checked.
 * @param {string | null} md  the handoff, or null when the file isn't there
 * @param {string[]} days  sessionDays
 * @param {string | null} startHeading  the heading at session start, or null
 * @returns {string[]}  open items (none = current)
 */
export function handoffOpen(md, days, startHeading) {
  if (md == null) return ['handoff: notes/SESSION_HANDOFF.md not found'];
  const next = currentNextSession(md);
  if (!next) return ['handoff: no "▶ Next session" section'];
  const out = [];
  if (!days.some((d) => next.heading.includes(d))) out.push(`handoff: "Next session" is not dated ${days.join(' or ')}: ${next.heading}`);
  if (startHeading && next.heading === startHeading) out.push('handoff: "Next session" is the one this session started with (not rewritten)');
  return out;
}

const DEPENDABOT = /dependabot/i;
// Stryker disable next-line StringLiteral: with no author, any default that isn't "dependabot" reads the same
const login = (pr) => pr.author?.login ?? '';

/**
 * PRs merged on the session's days (SF) with no recorded review (#414). A review row matches by
 * its Ref: the PR's branch, "#N" or "PR #N"; any verdict counts (a changes-requested review is
 * followed by its fixes, not a second review). Dependabot PRs get no reviewer run, so they're skipped.
 * @param {{ number: number, headRefName: string, mergedAt: string, author?: { login?: string } }[]} merged
 * @param {{ Ref: string }[]} reviews  the ledger's Reviews rows
 * @param {string[]} days  sessionDays
 * @returns {string[]}  open items
 */
export function unreviewedMerges(merged, reviews, days) {
  const refs = new Set(reviews.map((r) => String(r.Ref).trim()));
  return merged
    .filter((pr) => days.includes(sfDate(new Date(pr.mergedAt))) && !DEPENDABOT.test(login(pr)) && !DEPENDABOT.test(pr.headRefName))
    .filter((pr) => ![pr.headRefName, `#${pr.number}`, `PR #${pr.number}`].some((ref) => refs.has(ref)))
    .map((pr) => `review: PR #${pr.number} (${pr.headRefName}) merged this session with no recorded review (npm run ledger:review)`);
}

/**
 * The review check from its raw inputs (#414), so no rule lives in the runner: a failed or
 * unreadable `gh pr list` is open (never read as "none merged"); a missing or broken ledger counts
 * as no reviews (ledger:data reports a broken one separately).
 * @param {{ code: number, stdout: string, out: string }} ghRun  `gh pr list --state merged --json number,headRefName,mergedAt,author`
 * @param {string | null} ledgerMd
 * @param {string[]} days  sessionDays
 * @param {(md: string) => { reviews: { Ref: string }[] }} parseLedger
 */
export function reviewOpen(ghRun, ledgerMd, days, parseLedger) {
  if (ghRun.code !== 0) return [`review: couldn't list this session's merged PRs (${ghRun.out.trim().split('\n')[0] || `exit ${ghRun.code}`})`];
  let merged;
  try { merged = JSON.parse(ghRun.stdout); } catch { return ['review: this session\'s merged PRs could not be read (gh output is not JSON)']; }
  if (!Array.isArray(merged)) return ['review: this session\'s merged PRs could not be read (gh output is not a list)'];
  // Stryker disable next-line all: a missing ledger throws in parseLedger and lands in the catch; any non-row array element has no Ref, so matches no branch
  let reviews = [];
  // Stryker disable next-line all: same as above (no ledger and a broken ledger both end with no rows)
  try { if (ledgerMd != null) reviews = parseLedger(ledgerMd).reviews; } catch { reviews = []; }
  return unreviewedMerges(merged, reviews, days);
}

/**
 * The heading session:start recorded (out/session-start.json), from the file's text.
 * @param {string | null} text  null when the file is missing
 * @returns {{ heading: string | null, at: string | null, open: string[] }}
 */
export function startMarker(text) {
  if (text == null) return { heading: null, at: null, open: [] };
  try {
    const { heading: h, at } = JSON.parse(text);
    const when = typeof at === 'string' ? at : null;
    return typeof h === 'string' && h ? { heading: h, at: when, open: [] } : { heading: null, at: when, open: ['handoff: out/session-start.json has no heading'] };
  } catch { return { heading: null, at: null, open: ['handoff: out/session-start.json is unreadable'] }; }
}

/** How many `## Session N` records the handoff keeps (#429); older ones move to the archive. */
export const KEEP_SESSIONS = 3;

// Headings are always "## " plus text, so each pattern is written once and matched on the heading line
// Stryker disable next-line Regex: the ^ anchor is equivalent (only heading lines, which start with ##, are matched)
const SESSION_N = /^##\s+Session\s+(\d+)/i;
// Stryker disable next-line Regex: the ^ anchor is equivalent (only heading lines are matched)
const OLDER_RECORD = /^##\s+(?:Previous|Earlier) sessions?\b/i;
// "(superseded)" anywhere in the heading: the skill says only to mark the heading
const SUPERSEDED = /\(superseded\)/i;
// Stryker disable next-line Regex: only the year and month are used, so a shorter day match picks the same quarter
const DATE = /\d{4}-\d{2}-\d{2}/;

const headingOf = (section) => section.split('\n')[0];

/**
 * The handoff cut at its `## ` headings (outside code fences): the preamble (before the first
 * one, all of it when there is none), then each section with its heading line and body, in file order.
 * @param {string} md
 * @returns {{ preamble: string, sections: string[] }}
 */
export function handoffSections(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  // A "## " line inside a ``` code fence is text, not a heading
  let fenced = false;
  const starts = lines.flatMap((l, i) => {
    if (/^\s*```/.test(l)) fenced = !fenced;
    return !fenced && /^##\s/.test(l) ? [i] : [];
  });
  const sections = starts.map((s, k) => lines.slice(s, starts[k + 1] ?? lines.length).join('\n'));
  return { preamble: lines.slice(0, starts[0]).join('\n'), sections };
}

/** A `## Session N` heading's number; any other heading = -1. */
export function sessionNumber(heading) {
  const m = heading.match(SESSION_N);
  return m ? Number(m[1]) : -1;
}

/**
 * The archive file (under notes/) a section goes to: the quarter of its first date (the heading's,
 * when it has one, since it comes first), else of `today`.
 */
export function archiveFile(section, today) {
  const date = (section.match(DATE) ?? [today])[0];
  return `archive/handoff-${date.slice(0, 4)}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}.md`;
}

/**
 * What `handoff:archive` moves (#429): every superseded "Next session" block and every session
 * record (`## Session N`, `## Previous/Earlier session(s)`) except the KEEP_SESSIONS
 * highest-numbered `## Session N`. Everything else stays: the preamble, START HERE, the current
 * Next session, reference sections.
 * @param {string} md
 * @param {string} today  'YYYY-MM-DD' (SF), the quarter for a section with no date
 * @returns {{ kept: string, moved: Record<string, string[]> }}  moved: archive file → sections, file order
 */
export function splitHandoff(md, today) {
  const { preamble, sections } = handoffSections(md);
  const numberOf = (s) => sessionNumber(headingOf(s));
  // Stryker disable next-line EqualityOperator: there is no session 0, so >= 0 and > 0 pick the same records
  const keep = new Set(sections.map(numberOf).filter((n) => n >= 0).sort((a, b) => b - a).slice(0, KEEP_SESSIONS));
  const kept = [];
  const moved = {};
  for (const s of sections) {
    const heading = headingOf(s);
    // Stryker disable next-line EqualityOperator: there is no session 0
    const record = numberOf(s) >= 0 || OLDER_RECORD.test(heading);
    if (!SUPERSEDED.test(heading) && !(record && !keep.has(numberOf(s)))) { kept.push(s); continue; }
    (moved[archiveFile(s, today)] ??= []).push(s);
  }
  return { kept: [...(preamble ? [preamble] : []), ...kept].join('\n'), moved };
}

/**
 * An archive file with newly moved sections on top (newest first, as in the handoff). A new file
 * gets a title for its quarter.
 * @param {string | null} existing
 * @param {string} file  e.g. 'archive/handoff-2026-Q4.md'
 * @param {string[]} sections
 */
export function addToArchive(existing, file, sections) {
  const quarter = file.match(/handoff-(\d{4}-Q\d)/)[1];
  const added = sections.map((s) => s.replace(/\n+$/, '')).join('\n\n');
  if (existing == null) {
    return `# Session handoff archive, ${quarter}\n\nOlder sections of \`SESSION_HANDOFF.md\`, moved by \`npm run handoff:archive\` (#429). Newest first.\n\n${added}\n`;
  }
  const { preamble, sections: old } = handoffSections(existing);
  return [preamble.replace(/\n+$/, ''), '', added, ...(old.length ? ['', old.join('\n').replace(/\n+$/, '')] : [])].join('\n') + '\n';
}

/**
 * session:end's archive check (#429): sections the handoff should no longer hold.
 * @param {string | null} md
 * @returns {string[]}  open items
 */
export function archiveOpen(md) {
  if (md == null) return [];
  // Stryker disable next-line StringLiteral: the date only names archive files, which a count doesn't use
  const count = Object.values(splitHandoff(md, '2000-01-01').moved).flat().length;
  return count ? [`handoff: ${count} old section(s) to archive: run \`npm run handoff:archive\`, then commit the notes`] : [];
}
