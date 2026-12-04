/**
 * The plan check (#430, REQ-662): the private sprint plan is the only ranked order, so work outside
 * it, dates about to pass and a stale re-plan are each a `check:daily` warning (warnings age to
 * fail after 48 h, like every other check).
 *
 * The plan is markdown. What counts:
 * - Status lines (blockquotes, `>`) are history: they place nothing and date nothing.
 * - An open issue is placed when any other line names it (`#N`).
 * - A due date is `by <weekday> M-DD` on a line, for the issues named between the previous date on
 *   that line (or its start) and this one, so "#1 (by Fri 12-11), #2 (by Wed 12-16)" dates each
 *   issue on its own. An issue dated on several lines is due on the latest of them (a re-dated item
 *   keeps its old line). Other date shapes ("due Fri 12-11", "12/11") date nothing.
 * - "Placed" is looser than "in the ranked list or the inbox": any non-status line naming the issue
 *   places it (January, February and backlog lines place work too).
 * - `Last re-plan: YYYY-MM-DD` records the last re-plan.
 * Every date is San Francisco's; the year is the one that puts M-DD nearest today.
 */

export const REPLAN_MAX_DAYS = 3;
export const DUE_SOON_DAYS = 2;
const DAY_MS = 24 * 3600e3;

function result(key, status, detail) {
  return { id: 'plan', key, status, detail };
}

/** The plan's lines that can place or date work: every line except status blockquotes. */
export function planLines(md) {
  return String(md).split(/\r?\n/).filter((line) => !/^\s*>/.test(line));
}

/** Issue numbers named on a line (`#N`), in order. */
export function issueRefs(text) {
  return [...String(text).matchAll(/#(\d+)\b/g)].map((m) => Number(m[1]));
}

/** Days from `a` to `b`, both 'YYYY-MM-DD' (b − a). */
export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** 'YYYY-MM-DD' for M-DD in the year (today's, the one before or after) nearest `today`. */
export function nearestDate(month, day, today) {
  const year = Number(today.slice(0, 4));
  const pad = (n) => String(n).padStart(2, '0');
  const candidates = [year - 1, year, year + 1].map((y) => `${y}-${pad(month)}-${pad(day)}`);
  // On a tie (exactly 183 days either way across a Feb 29) the earlier year wins: a plan date is never half a year out
  return candidates.reduce((best, c) => (Math.abs(daysBetween(today, c)) < Math.abs(daysBetween(today, best)) ? c : best));
}

/**
 * Each issue's due date: `by <weekday> M-DD` applies to the issues named since the previous date on
 * its line; the latest date wins.
 * @returns {Map<number, string>}
 */
export function dueDates(md, today) {
  const due = new Map();
  for (const line of planLines(md)) {
    let from = 0;
    for (const m of line.matchAll(/\bby\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(\d{1,2})-(\d{1,2})\b/gi)) {
      const date = nearestDate(Number(m[1]), Number(m[2]), today);
      const named = issueRefs(line.slice(from, m.index));
      from = m.index + m[0].length;
      for (const n of named) {
        // Stryker disable next-line EqualityOperator: replacing a date with the same date changes nothing
        if (!due.has(n) || due.get(n) < date) due.set(n, date);
      }
    }
  }
  return due;
}

/** The plan's `Last re-plan: YYYY-MM-DD`, or null. */
export function lastReplan(md) {
  // Stryker disable next-line StringLiteral: the date sits on the same line as its label, so the joiner can't change the match
  const m = planLines(md).join('\n').match(/Last re-plan:\s*(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

/**
 * The plan check's results.
 * @param {string | null} md  the plan; null = not readable here (nothing checked, one info line)
 * @param {Array<{ number: number, title: string }> | null} openIssues  null with `issuesError`
 * @param {string} today  San Francisco date, 'YYYY-MM-DD'
 * @param {string | null} [issuesError]  why the open issues couldn't be read
 */
export function checkPlan(md, openIssues, today, issuesError = null) {
  if (md == null) return [result('plan', 'info', 'The sprint plan is not here: plan not checked')];
  const out = [];

  const replan = lastReplan(md);
  if (!replan) out.push(result('replan', 'warn', 'The plan records no "Last re-plan" date'));
  else if (daysBetween(replan, today) > REPLAN_MAX_DAYS) {
    out.push(result('replan', 'warn', `Last re-plan ${replan}, ${daysBetween(replan, today)} days ago (re-plan at least every ${REPLAN_MAX_DAYS} days)`));
  }

  if (issuesError) {
    out.push(result('issues', 'warn', `Open issues not read: ${issuesError}`));
  } else {
    const placed = new Set(planLines(md).flatMap(issueRefs));
    const due = dueDates(md, today);
    for (const issue of [...openIssues].sort((a, b) => a.number - b.number)) {
      if (!placed.has(issue.number)) {
        out.push(result(`unplaced:${issue.number}`, 'warn', `#${issue.number} is not in the plan or its inbox: ${issue.title}`));
        continue;
      }
      const date = due.get(issue.number);
      // Stryker disable next-line ConditionalExpression: without it an undated issue reaches daysBetween(today, undefined) = NaN, which no branch below matches
      if (!date) continue;
      const left = daysBetween(today, date);
      if (left < 0) out.push(result(`due:${issue.number}`, 'warn', `#${issue.number} was due ${date} (${-left} days ago) and is still open`));
      else if (left <= DUE_SOON_DAYS) out.push(result(`due:${issue.number}`, 'warn', `#${issue.number} is due ${date} (${left === 0 ? 'today' : `in ${left} day${left === 1 ? '' : 's'}`})`));
    }
  }
  return out.length ? out : [result('plan', 'pass', `Every open issue is in the plan; nothing due within ${DUE_SOON_DAYS} days; re-planned ${replan}`)];
}

/**
 * The ids a scheduled run carries forward from the previous run instead of checking (#430): the
 * mutation check always, and the plan check when the plan isn't in its checkout. Carried results
 * keep their first-seen time, so a plan warning still ages to fail (48 h) and alerts.
 * @param {boolean} planHere
 */
export function scheduledCarry(planHere) {
  return planHere ? ['mutation'] : ['mutation', 'plan'];
}

/** The plan file exists but couldn't be read: one warn (the other checks still run). */
export function planUnreadable(message) {
  return [result('read', 'warn', `The sprint plan could not be read: ${message}`)];
}

/** What the scheduled workflow writes in place of the list when gh fails, before gh's first error line. */
export const GH_FAILED = 'not a list: ';

/**
 * The open-issue list as `gh issue list --json number,title` prints it (#430). The scheduled run
 * gets it from a file a separate workflow step wrote (`OPEN_ISSUES_FILE`), so the GitHub token
 * never reaches the app's code. Anything but a list of { number, title } throws: never read as
 * "no open issues".
 * @param {string} text
 * @returns {Array<{ number: number, title: string }>}
 */
export function parseOpenIssues(text) {
  // The workflow's failure line: carry gh's own error into the warn
  if (text.startsWith(GH_FAILED)) throw new Error(text.slice(GH_FAILED.length).trim() || 'gh failed');
  const list = JSON.parse(text);
  if (!Array.isArray(list) || !list.every((i) => Number.isInteger(i?.number) && typeof i.title === 'string')) {
    throw new Error('the open-issue list is not a list of { number, title }');
  }
  return list;
}

/**
 * Where the open-issue list comes from (#430): the file `OPEN_ISSUES_FILE` names when it's set (the
 * scheduled run: a separate step holding the token wrote it), else gh (a session, signed in).
 * @param {Record<string, string|undefined>} env
 * @param {(path: string) => string} readFile
 * @param {() => string} ghList
 * @returns {string}
 */
export function openIssuesText(env, readFile, ghList) {
  return env.OPEN_ISSUES_FILE ? readFile(env.OPEN_ISSUES_FILE) : ghList();
}
