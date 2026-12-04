---
name: session-start
description: Start a dog-boarding working session the same way every time. Use when the user says "start the session", "session start", types /session-start, or opens a new numbered session. Runs the mechanical checks as one command, then the judgment steps (what to dig into, what to ask, the plan).
---

# Session start (#409, REQ-664)

The routine that used to be pasted as a long prompt at the start of each session. The mechanical part is `npm run session:start`; this skill is the part that needs judgment. Private details (people, booking reads, the owner's standing rules) live in the private notes, never here: the repo is public.

## 1. Context first
1. Read your memory index and the memories it points to for this project.
2. If `notes/SESSION_RITUAL.md` exists (private notes, cloned at `notes/`), read it now and follow its **Start** section alongside this one. It wins where the two differ. If `notes/` is missing, clone the private notes repo there (the private-notes memory names it) or ask.
3. Read `docs/ENGINEERING_PROCESS.md` if it isn't already in context this session.

## 2. One command
From the repo root: `npm run session:start`. It pulls the notes and `main` (only when on `main`), runs the suite against the baseline the last handoff recorded (main's suite after the last merge; on a feature branch with new tests the count is higher, which passes), runs `check:daily`, `check:deploy` and `ledger:data`, and prints the handoff's current "▶ Next session" steps. It takes a few minutes; run it in the background and read its summary when it ends.

Don't read `notes/archive/` (older handoff sections, moved by `handoff:archive`, #429) unless a question needs history the current handoff doesn't have.

## 3. Read the summary, dig only where it isn't pass
- **Report any `fail` first**, above all a roster window or anything that can make a roster or pay wrong. Those are high priority with their own date (triage rule).
- A `warn` that has aged to `fail` (48 h) is the aging working, not a new problem: say how old it is and what it is.
- Dig only into lines that aren't `pass`. **Before digging, match each warning against the handoff's step 1 ("Checks"):** one it already explains is reported as known, with its age, not investigated again.
- **`plan` lines (#430):** an issue outside the plan goes into the plan's Inbox (one line: what, roster/pay yes/no, suggested slot) for the owner to place; a due date within 2 days or past is raised with the owner first; a stale re-plan means re-plan with the owner before building.
- Live requests (`booking_status` pending) are `check:daily`'s `request` info lines: `npm run check:daily -- --all | grep -a request`. None = nothing to read on the site this session.
- Tests below the baseline or failing: stop and report before building anything.

## 4. The handoff's steps
Work through the printed "▶ Next session" steps in order. Anything that reads the booking site, sends a message, or runs SQL on production follows the rules in `notes/SESSION_RITUAL.md` and the handoff (ask first unless the owner's message already said yes).

## 5. Before building
- Name the top 3 from the sprint plan (`notes/SPRINT_PLAN.md`).
- Confirm the build order with the owner and ask before each item.
- Every defect found and every dated fix shipped gets a ledger row in the same session (`notes/LEDGER.md`; `npm run ledger:data` validates it).
