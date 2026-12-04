---
name: session-end
description: End a dog-boarding working session the same way every time. Use when the user says "end the session", "wrap up", "session end", types /session-end, or asks for the handoff and next prompt. Checks nothing is left uncommitted, updates the handoff, plan and ledger, and gives the next prompt.
---

# Session end (#409, REQ-664)

The routine that used to be pasted at the end of each session. The mechanical check is `npm run session:end`; this skill is the writing. If `notes/SESSION_RITUAL.md` exists, also follow its **End** section (private details live there; the repo is public).

## 1. Close the work
1. Every green chunk is committed and pushed on its branch (never on `main`; `type: description (#issue)`; no AI attribution).
2. A PR that's ready: the reviewer has run, its summary recorded (`npm run ledger:review -- <file>`), CI green. Merge only when the owner says so; after a merge, `npm run check:deploy`.
3. Anything left unfinished (a branch, an open PR) is written into the handoff as open, with why.

## 2. Update the private notes
- **Ledger** (`notes/LEDGER.md`): a row for every defect found this session and every dated fix shipped; `npm run ledger:data` must pass.
- **Sprint plan** (`notes/SPRINT_PLAN.md`): a dated status line at the top; tick milestones that were met.
- **Handoff** (`notes/SESSION_HANDOFF.md`):
  - Update "Last updated" at the top.
  - Mark the previous "▶ Next session" heading `(superseded)`.
  - Write a new `## ▶ Next session (written end of session N, date ~time PT)` section: state (main's commit, the suite baseline as "N passed / M skipped" — **main's** suite after the last merge, not a feature branch's — open PRs), then numbered steps in priority order, each with what "done" means and anything to re-check by date.
  - Add a short `## Session N` record of what happened.
  - Run `npm run handoff:archive` (#429): it moves superseded plans and all but the last 3 session records to `notes/archive/`, so the next session reads less.
- **Plan check (#430):** `check:daily`'s `plan` lines must be clean or explained: every new issue is in the plan's Inbox (or placed), dates are current, and "Last re-plan" is updated when you re-planned. **After the plan is final, re-run `npm run check:daily`** and commit its history with the notes: the scheduled run carries the last plan results forward, so a stale warning would age into a false alert.
- Commit and push the notes. The handoff, the check history and the ledger go together.

## 3. Memory
Update the project memories that changed (state, decisions, new feedback). **Memories hold lasting facts and decisions, not logs:** rewrite the fact in place ("no first sign-in as of <date>"), never append a per-session entry; history belongs in the handoff and its archive. Don't duplicate what the handoff or repo already records.

## 4. Last: confirm nothing is left behind
Run `npm run session:end` **after** the notes are pushed. It lists uncommitted or unpushed work in the repo and the notes, a ledger that doesn't parse, a handoff whose "▶ Next session" isn't dated the session's day or wasn't rewritten since `session:start`, and any PR merged this session with no recorded review (it writes nothing). Fix anything it lists and run it again until it exits 0, or tell the owner what stays open and why. Open PRs are listed for the handoff, not counted.

## 5. The next prompt
Give the owner the prompt for the next session. With this skill in place it is short: `/session-start` plus anything the handoff can't know (for example "planning session" or a date to watch). Say in one line what the next session will start with.
