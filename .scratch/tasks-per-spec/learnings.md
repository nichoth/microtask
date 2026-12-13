<!-- redeye:entry ticket=tasks-per-spec:2 attempt=1 outcome=tests -->
## 2026-12-12 13:21 -- tasks-per-spec/02 attempt 1 -- failed (tests)

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $0.70. Checked items: "With two features, `run --spec <feature>` finishes that feature's tasks and leaves the other feature's task file unchanged", "`run --spec rollout/billing` runs the nested feature's tasks", "`--spec` gives the same result from a subdirectory of the repo", "`validate --spec <feature>` exits `0` for a valid file and `1` for an invalid one, whatever state the other features are in", "`--spec` with an empty name, an absolute path, or a name that leaves `.scratch/` exits `1` on `run` and `validate`, with no commit and no device request", "`--spec` together with `--tasks` exits `1` on `run` and `validate`, with no commit and no device request", "`--spec` naming a feature with no task file exits `1`", "`minitask run --spec <feature>` runs that feature's tasks", "`--tasks <file>` still runs a file outside the standard layout".

Test gate failed.
Last 40 lines of `02-choose-a-spec-with-the-spec-flag.test.log`:
```
# accepts a clean file
ok 1 no errors
ok 2 no warnings
# rejects unsafe paths
ok 3 edit through symlink
ok 4 context outside root
ok 5 names the task
# context from an earlier task is allowed, a later one is not
ok 6 earlier edit is fine
ok 7 later edit is an error
# an unreadable edit file is an error, not a crash
ok 8 error reported
# warns over budget and over 300 lines
ok 9 no error for long file
ok 10 warns for 300 lines
ok 11 no error over budget
ok 12 warns over budget
# redCheck flags a check that already passes
ok 13 only the passing one
ok 14 no strays
# redCheck skips tasks whose context is missing
ok 15 listed as not checked
ok 16 not run
# redCheck reports strays
ok 17 junk reported
ok 18 stopped at first stray
# blockedIds follows edit and context paths
ok 19 both blocked
# blockedIds is transitive through blocked tasks
ok 20 the chain is blocked
# blockedIds compares normalized paths
ok 21 spellings of one path match

1..21
# tests 21
# pass  21

# ok
failed suites:
    signals
```

### Agent notes
# Ticket 02: --spec <feature>

## Done
All nine checklist items. `npm test` passed in full (exit 0) before the
last commit, which only touched AGENTS.md. Typecheck and lint are clean.

Files: `src/core/select.ts` (new), `src/cli.ts`,
`test/microtask.test.ts`, `test/minitask.test.ts`, `AGENTS.md`.

`selectTaskFile(root, cwd, flags)` returns `{ kind: 'ok', path, feature }`
or `{ kind: 'fail', message, code }`. The old default path and the
ignored-file check moved there unchanged.

## Readings and choices
- `feature` is derived from the resolved path, per the spec. Nothing
  reads it yet, so no test covers it. The notes and logs ticket should.
- "Leaves .scratch/" is lexical: the resolved name must be strictly
  inside `.scratch/`, so `''`, `.` and `a/..` are refused too. Symlinks
  still go through the existing realpath location checks.
- Added, beyond the checklist: a repeated `--spec` is refused. Before,
  it was read as no flag and the default file ran. `--tasks` repeated
  still behaves that way (pre-existing, left alone).
- Tests for nested, subdirectory, validate, no task file, minitask and
  the outside-layout --tasks items passed on first run: the first item's
  code already covered them.
- README not updated: it is not in this ticket's checklist.

## Flaky test, pre-existing
`test/signals.test.ts` "minitask: a check recorded as finished is left
alone" (assert "no signal reached the finished group") fails about half
the time when the signals suite runs alone, also on base c284162 (2 of 4
runs). The first full `npm test` of this attempt hit it; the next passed.
Likely cause: it reads `fakePiSleepers(pi)` right after `startHungPi`,
which only waits for the fake Pi's call log, written before the sleeper
starts. A `waitFor(() => fakePiSleepers(pi).length > 0, ...)` before that
read should fix it. Not changed here (out of scope). If the orchestrator's
`npm test` fails on this assert, it is this race.

---
<!-- redeye:entry ticket=tasks-per-spec:1 attempt=1 outcome=done -->
## 2026-12-12 13:21 -- tasks-per-spec/01 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $0.66. Checked items: "With `.scratch/` ignored and the task file never committed, `run` exits `0`, the task is `done`, and the pass commit contains both the edit file and the task file", "With `.scratch/` ignored and the task file already tracked, `run` gives the same result", "With `.scratch/` ignored, a task that escalates leaves a commit that contains the task file with status `escalated`", "With `.scratch/` ignored, `validate` exits `0` for a valid file", "An ignored edit file, tracked or not, still makes `run` and `validate` exit `1` with no commit and no device request".

### Agent notes
# Notes: 01 commit an ignored task file

All five checklist items are done. `npm test`, lint and typecheck pass.

## Changes
- src/cli.ts: taskPath no longer refuses an ignored task file.
- src/core/git.ts: commitPaths takes `forced` paths (added with -f).
  `staged` on failure now comes from `git diff --cached`, so it is right
  when the first add worked and a later one did not.
- src/core/runner.ts: commitPass and escalate force only the task file.
- test/microtask.test.ts: replaced the "ignored task file is refused"
  test; the ignored edit file test now also ignores .scratch/ and covers
  an existing untracked file.
- test/repo.test.ts: two commitPaths tests.
- AGENTS.md: note on git and ignore rules.

## Outside the ticket
test/signals.test.ts, "a check recorded as finished is left alone",
failed most runs, with the original src too: it read the sleeper pid
before the fake Pi had written it. Added one waitFor, in its own commit,
because the full suite is the merge gate. Other sleeper tests in that
file read the pid the same way and can pass without checking anything
(sleeperGone(undefined)). Not changed.

## Readings and deviations
- Items 2 to 5 use the same code as item 1, so their tests had no red
  step of their own. Items 1 to 4 were seen failing against the old src.
  Item 5 is existing behaviour and passes both ways.
- Items 2 to 5 were committed together, not one commit each.
- minitask shares this code path; no separate minitask test.

---
<!-- redeye:entry ticket=tasks-per-spec:2 attempt=2 outcome=done -->
## 2026-12-12 13:49 -- tasks-per-spec/02 attempt 2 -- done

Effort: high. Agent exit: 0. Subagents: 0. Cost: $0.57. Checked items: "With two features, `run --spec <feature>` finishes that feature's tasks and leaves the other feature's task file unchanged", "`run --spec rollout/billing` runs the nested feature's tasks", "`--spec` gives the same result from a subdirectory of the repo", "`validate --spec <feature>` exits `0` for a valid file and `1` for an invalid one, whatever state the other features are in", "`--spec` with an empty name, an absolute path, or a name that leaves `.scratch/` exits `1` on `run` and `validate`, with no commit and no device request", "`--spec` together with `--tasks` exits `1` on `run` and `validate`, with no commit and no device request", "`--spec` naming a feature with no task file exits `1`", "`minitask run --spec <feature>` runs that feature's tasks", "`--tasks <file>` still runs a file outside the standard layout".

### Agent notes
# Ticket 02: --spec <feature> (attempt 2)

## Done
All nine checklist items. Attempt 1 implemented them; this attempt
reviewed the diff, strengthened one test and fixed the races that made
the test gate fail. `npm test` exited 0 four times in a row, typecheck
and lint are clean.

## Why attempt 1 failed
Two startup races in the test helpers, not the `--spec` code. Both are in
tests that predate this ticket. They were fixed here (own commit,
test-only) because the gate could not pass reliably without it.

1. `startHungPi` waited for the fake Pi call log, which is written before
   the sleeper starts. "a check recorded as finished is left alone" then
   read no pid. It failed 6 of 6 runs of the signals suite. The two
   "sleeper is gone" tests had the same empty read and would pass without
   checking anything.
2. The fake Pi installed its SIGTERM handler after logging the call, so
   an early SIGINT killed a Pi meant to ignore it. It failed one full
   run; a temporary 500 ms delay reproduced it, and the fix passed with
   the delay still in.

## This attempt's other change
The "names that leave .scratch/" test now has a valid task file at the
default path. Before, an ignored `--spec=` still exited 1 (no file). It
now fails if the empty name is read as no flag (checked by breaking it).

## Files
Ticket: `src/core/select.ts`, `src/cli.ts`, `test/microtask.test.ts`,
`test/minitask.test.ts`, `AGENTS.md`.
Race fixes: `test/signals.test.ts`, `test/helpers/fake-pi.ts`.

## Readings and choices (from attempt 1)
- `selectTaskFile(root, cwd, flags)` returns `{ kind: 'ok', path,
  feature }` or `{ kind: 'fail', message, code }`. Nothing reads
  `feature` yet, so no test covers it. The notes and logs ticket should.
- "Leaves .scratch/" is lexical: the resolved name must be strictly
  inside `.scratch/`, so `''`, `.` and `a/..` are refused. Symlinks go
  through the existing realpath location checks.
- A repeated `--spec` is refused. A repeated `--tasks` is still read as
  no flag (pre-existing, left alone).
- README not updated: not in this ticket's checklist.

---
<!-- redeye:entry ticket=tasks-per-spec:2 attempt=0 outcome=merge -->
## 2026-12-12 15:00 -- tasks-per-spec/02 -- merge failed

Merge failed.
```
Rebasing (1/13)error: could not apply 071375d... feat: choose a spec's task file with --spec
hint: Resolve all conflicts manually, mark them as resolved with
hint: "git add/rm <conflicted_files>", then run "git rebase --continue".
hint: You can instead skip this commit: run "git rebase --skip".
hint: To abort and get back to the state before "git rebase", run "git rebase --abort".
hint: Disable this message with "git config set advice.mergeConflict false"
Could not apply 071375d... feat: choose a spec's task file with --spec

```

---
<!-- redeye:entry ticket=tasks-per-spec:2 attempt=1 outcome=done -->
## 2026-12-12 17:17 -- tasks-per-spec/02 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $0.34. Checked items: "With two features, `run --spec <feature>` finishes that feature's tasks and leaves the other feature's task file unchanged", "`run --spec rollout/billing` runs the nested feature's tasks", "`--spec` gives the same result from a subdirectory of the repo", "`validate --spec <feature>` exits `0` for a valid file and `1` for an invalid one, whatever state the other features are in", "`--spec` with an empty name, an absolute path, or a name that leaves `.scratch/` exits `1` on `run` and `validate`, with no commit and no device request", "`--spec` together with `--tasks` exits `1` on `run` and `validate`, with no commit and no device request", "`--spec` naming a feature with no task file exits `1`", "`minitask run --spec <feature>` runs that feature's tasks", "`--tasks <file>` still runs a file outside the standard layout".

### Agent notes
# Ticket 02: --spec <feature> (attempt 3)

## Done
All nine checklist items were already implemented (attempt 2). This
attempt only dealt with the failed merge. No source or test behaviour
changed. typecheck, lint and `npm test` all exit 0 on the rebased branch.

## Why the merge failed
`wip` got ticket 01, which edited `taskPath` in `src/cli.ts`; this branch
moves that function to `src/core/select.ts`. The branch had merged `wip`
in, but the merge step rebases, which replays the original commits and
drops the merge resolution, so it conflicted again on 071375d.

## What was done
Ran `git rebase wip`: 13 commits, one conflict (in the first), resolved
by deleting `taskPath` and dropping the ignored-file check from
`select.ts`. The branch is now linear on `wip` (3a28c39). The only tree
difference from the old merged HEAD was the section order in AGENTS.md,
plus one new AGENTS.md section added afterwards.

The old history is kept in `backup/tasks-per-spec-02-before-rebase`;
delete it once the ticket has merged.

The `post-rewrite` hook prints "Not a directory" in a worktree (it
assumes `.git` is a directory). Harmless here; not changed.

---
<!-- redeye:entry ticket=tasks-per-spec:3 attempt=1 outcome=done -->
## 2026-12-12 17:23 -- tasks-per-spec/03 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $0.41. Checked items: "Two features with the same task id, both escalated, leave two notes, one under each feature's directory, each with its own goal", "The log records of those two runs carry the two different `feature` values", "A nested feature's note lands under its full name, such as `.microtask/escalations/rollout/billing/<id>.md`", "`--tasks .scratch/auth/microtasks/tasks.json` and `--spec auth` give the same note location and the same `feature` value", "An escalated task from a `--tasks` file outside the layout leaves its note at `.microtask/escalations/<id>.md`, and its log records have no `feature` field".

### Agent notes
# Ticket 03: notes and log records by feature

## Done
All five checklist items. `npm test`, lint and typecheck pass.

## Changes
- `escalate.ts`: `EscalationInput.feature`; note path includes it.
- `runner.ts`: `RunContext.feature` (required, null without one);
  passed to `writeEscalation` and set on `LogRecord` when not null.
- `types.ts`: optional `LogRecord.feature`.
- `cli.ts`: passes `selected.feature` to `runQueue`.
- Tests at the `main` seam in `test/microtask.test.ts`;
  `test/runner.test.ts` context gained `feature: null`.

## Notes
- The derivation (`featureOf` in `select.ts`) already existed from
  ticket 02, so items 3-5 passed without new source code.
- README.md and skills/microtickets/SKILL.md still describe
  `.microtask/escalations/<id>.md`. Left alone: not in this ticket.

---
<!-- redeye:entry ticket=tasks-per-spec:4 attempt=1 outcome=done -->
## 2026-12-12 17:30 -- tasks-per-spec/04 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $0.74. Checked items: "With no task files, `run` and `validate` exit `1`", "With only finished specs, `run` and `validate` exit `0` with no device request", "A spec with an empty task list counts as finished", "With one unfinished spec among finished ones, `run` runs that spec's tasks and its output names the feature", "A spec whose only tasks left are escalated is still selected, and `run` exits `2`", "With several unfinished specs, `run` and `validate` exit `1`, name every unfinished spec and no finished one, and make no commit and no device request", "An invalid task file beside one unfinished spec counts as a second unfinished spec, so `run` exits `1` and lists both", "When the only unfinished spec has an invalid task file, its problems are reported and `run` exits `1`", "A nested feature is not found without `--spec`", "An old `.scratch/microtask/tasks.json` is not found by default and still runs with `--tasks`".

### Agent notes
# Ticket 04: find the unfinished spec when no flag is given

## Done
All ten checklist items. `npm test`, typecheck, lint and build exit 0.

- `src/core/select.ts`: discovery of `.scratch/<name>/microtasks/`,
  labels, the four table rows. `DEFAULT_TASKS` is removed. The ok result
  has a new `found` field (the discovered name).
- `src/cli.ts`: `select()` helper shared by run and validate, prints
  `Using spec:`. The exit 0 message goes to stdout, the others to stderr.
- Tests in `test/microtask.test.ts`. The old default path moved to
  `.scratch/demo/microtasks/` in the microtask, minitask, signals,
  tiiny-live and pi-live suites.

## Judgement calls, worth a review
- `test/signals.test.ts`, "a runner killed before the commit keeps the
  change": the second run now passes `--spec demo`. The task file on
  disk says done, so a flagless run exits 0 ("all specs are finished")
  before the dirty-tree check, as the spec table requires. The assertion
  (exit 1 on the dirty tree) is unchanged. This does mean a flagless
  rerun after a kill at that point does not mention the uncommitted
  change. If that is unwanted, the spec needs to say so.
- Refusal tests for `--spec` and a repeated `--spec` relied on the old
  default path. They now keep one spec under `.scratch/`, so dropping
  the flag would still succeed and fail the test.
- "Invalid" means `loadTaskFile` rejects it, not `validateTasks`, so a
  finished spec whose context files are gone stays finished.

## Process
- Some items were already satisfied by earlier slices when their tests
  were written. Each was checked by breaking the code (all six
  mutations were caught).
- TDD seam: `main`, as named in the spec.

## Live suites
- pi-live: run with `MINITASK_PI_LIVE=1 TIINY_LIVE=1` (real Pi 1.6.1,
  fake server), 29/29 passed.
- tiiny-live: NOT run (needs the device). Only its TASKS path changed.

## For later tickets
- README and `skills/microtickets/SKILL.md` still name
  `.scratch/microtask/tasks.json`, which is no longer a default
  (ticket 06).
- Ticket 05: the picker goes in `findSpec` where `open.length > 1`;
  labels are already built there.

---
<!-- redeye:entry ticket=tasks-per-spec:5 attempt=1 outcome=done -->
## 2026-12-12 17:38 -- tasks-per-spec/05 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $0.56. Checked items: "With several unfinished specs and an injected picker, the picker is offered exactly the unfinished specs, sorted by name, including one with an invalid task file", "The spec the picker returns is the one that runs, and the others are unchanged", "`validate` uses the picker the same way", "Choosing a spec with an invalid task file reports its problems and exits `1`", "A picker interrupted by Ctrl-C exits `130` with no stack trace, no commit and no device request", "A picker interrupted by the run's abort signal exits `130` and leaves no abort listeners on the signal", "The picker is not called with `--spec`, with `--tasks`, or when fewer than two specs are unfinished", "With no picker on `Io`, several unfinished specs still exit `1`".

### Agent notes
# Ticket 05: pick a spec in the terminal

## Done
All eight checklist items. `npm test`, lint, typecheck and build pass.

- `src/pick.ts` (new): the Inquirer `select` picker, streams optional.
- `src/core/select.ts`: `selectTaskFile` is now async and takes
  `{ pick, signal }`. An interrupted pick is code 130, message
  "interrupted".
- `src/cli.ts`: `Io.pick`; `--tasks` help text.
- `src/start.ts`: supplies the picker when stdin and stdout are TTYs.
- `@inquirer/prompts` `^8.7.0` (redeye's range). 9.x needs Node
  ^24.15, above this package's `>=24`. It was already in the lockfile,
  so the lockfile only loses the dev flags.

## Judgement calls
- `Using spec: <name>` is also printed after a pick.
- Interrupt tests use the real picker over fake streams, not a stub.
- "No picker on Io" is covered by the existing
  "several unfinished specs are listed" test; no new test.
- No test for the `start` wiring. Checked by hand under a pty against
  `dist/`: Enter, Ctrl-C, SIGINT, SIGTERM, and stdin not a terminal.

---
<!-- redeye:entry ticket=tasks-per-spec:6 attempt=1 outcome=done -->
## 2026-12-12 17:43 -- tasks-per-spec/06 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $0.53. Checked items: "A spec at `.scratch/<feature>/spec.md` uses that feature, and the tasks go to `.scratch/<feature>/microtasks/tasks.json`", "For a spec anywhere else, or only in the conversation, the skill picks a short lowercase name with hyphens and shows it with the slices so the user can change it. It does not move the spec", "It appends when the directory already belongs to the same spec, and asks when the name is used by a different one", "Every `microtask` and `minitask` command it runs or suggests includes `--spec <feature>`", "It stages the task file with `git add -f`, and no longer says that an ignore rule may not match the task file. The rule for ignored edit files stays", "Its escalation steps use `.microtask/escalations/<feature>/<id>.md` and stage the task file with a forced add", "The frontmatter description names the new location", "It covers the new layout, `--spec`, how a spec is chosen with no flag, the picker, and the exit codes for each case", "It gives the new note location and the `feature` log field, and says what happens for a `--tasks` file outside the layout", "The section on keeping `.scratch/microtask/` out of the ignore rules is replaced by a short note on forced adds. The note says the task file disappears from disk on a checkout of a branch that does not have it", "No reference to `.scratch/microtask/tasks.json` as the default is left in the README or the skill".

### Agent notes
# Notes: 06 update the skill and README

All eleven checklist items done. Docs only, so no tests were written
(the ticket and spec rule them out). Each item was checked by reading,
against src/core/select.ts, escalate.ts and cli.ts.

## Changes
- skills/microtickets/SKILL.md
- README.md: new "Choosing a spec" section, exit codes, notes and log.
- AGENTS.md: which docs to change with selection and note paths.

## Readings
- "The directory belongs to the same spec": the skill treats it as the
  same when the spec is its own spec.md, or its tasks build what this
  spec describes. The task file format records no spec, so nothing
  stronger is available.
- The forced-add note in the README was already short after ticket 01
  and is kept as it was.
- The git add -f wording in the skill was already right apart from the
  path.

---
