# Review fixes

Status: superseded by `.scratch/review-fixes/spec.md`

Fixes for the fifteen findings of the 2026-12-11 code review of the
whole project. The first priority is process cleanup: no run, however
it ends, may leave a Pi session, a check, or anything they started
still running.

## Problem Statement

A person runs `microtask run` or `minitask run`, then presses Ctrl-C
twice because the first one seemed slow. The runner exits at once, but
the Pi session, or the check it was running, keeps going in its own
process group. Nothing stops it. It can keep writing the edit file after
the next run has restored it, hold ports, and use the device. The same
thing happens when the terminal is closed (SIGHUP, which the runner does
not handle at all), and when Pi is killed while a `run_check` is in
flight, because the check runs in a process group that only Pi knows
about.

Other problems the review found leave the repository in a confusing
state, or waste the person's time:

1. An edit file that git ignores passes its check, the task file says
   `done`, and then the commit fails. The runner says the change is
   "left staged", but nothing is staged, and the next run refuses to
   start because the tree is dirty.
2. If the runner dies after the commit but before it removes the attempt
   record, the next run "recovers" by writing the original content over
   a change that is already committed.
3. A Pi crash, an extension that will not load, or an edit file that
   cannot be written counts as a failed model attempt. After enough of
   them the task is escalated and the escalation committed, although the
   model never had a real try.
4. An edit file that is a symlink always fails with the stray-files
   error, because the write lands on the link's target.
5. A device address of the form `host:port` in the Tiiny config is
   taken for IPv6 and becomes a broken URL.
6. The first commit rewrites the whole task file as 4-space JSON, so a
   hand-formatted task file gets a whole-file diff.
7. A run that stops early (interrupt, device down, strays) prints no
   summary, which is when one is most useful.
8. Ctrl-C while the model list is being fetched waits up to five
   seconds.
9. The package ships build metadata and type declarations nobody uses,
   says its license is in a LICENSE file that does not exist, and builds
   twice on publish.

## Solution

Every process group the runner starts, directly or through Pi, is known
to the runner and is killed on every way the runner can end that Node
can observe: normal exit, error, a first or second SIGINT or SIGTERM,
and SIGHUP. After a run returns, nothing it started is alive, and no
listener or timer it added is left on the run's abort signal.

Validation rejects edit files that cannot work (ignored by git, or a
symlink). The runner never reverts a passing change. Setup failures stop
the run instead of spending attempts. Commits change only the task's
status in the task file. Every run that made an attempt ends with a
summary. The package contains only what the CLI needs.

## User Stories

1. As a person running minitask, I want a second Ctrl-C to stop Pi and
   every check at once, so that nothing keeps writing to my repository
   after the runner has exited.
2. As a person running minitask, I want closing the terminal to stop the
   run the same way Ctrl-C does, so that a session does not keep using
   the device with nobody watching.
3. As a person running minitask, I want checks started by `run_check` to
   be stopped even when Pi itself had to be killed, so that a hung test
   server does not outlive the run.
4. As a person running microtask, I want a second Ctrl-C to stop a
   running check, so that a slow test suite does not keep running in the
   background.
5. As a person writing a task file, I want validation to reject an edit
   file that git ignores, so that I learn about it before the model
   spends an attempt on it.
6. As a person writing a task file, I want validation to reject an edit
   file that is a symlink, so that I am not sent to chase stray files.
7. As a person whose run was killed, I want the next run never to
   revert a change that was already committed, so that I do not lose
   passing work.
8. As a person whose Pi install is broken, I want the run to stop on the
   first setup failure with the task still pending, so that a local
   problem does not escalate my tasks.
9. As a person whose Tiiny config holds `host:port`, I want the runner to
   reach the device, so that I do not have to set `TIINY_BASE_URL`.
10. As a person who formats the task file by hand, I want each commit to
    change only the status of the task it is about, so that my history
    stays readable.
11. As a person whose run stopped early, I want the summary anyway, so
    that I can see what was done and what is left.
12. As a person who pressed Ctrl-C at startup, I want the runner to exit
    at once, so that I am not left waiting on a network timeout.
13. As someone installing the package, I want it to contain only the CLI
    and its skills, with a license I can read, so that I know what I am
    installing and on what terms.

## Implementation Decisions

### Process cleanup (review item 2, the first priority)

- A new core module, the child-group registry, tracks every process
  group the runner owns. Adding a group returns a handle; finishing a
  group removes it. The module installs its process-exit hook once, the
  first time it is used, not once per group, so hooks do not pile up.
- The exit hook sends SIGKILL to every group still registered. It runs
  synchronously, because nothing asynchronous runs during process exit.
- One shared spawn helper starts a command in its own process group,
  registers it, collects its output, enforces a timeout, follows an
  abort signal (SIGTERM, then SIGKILL after a grace period), kills
  leftovers in the group when the leader exits, waits a short drain for
  the pipes, and on finish clears every timer, removes its abort
  listener, and leaves the registry. The runner's check and the Pi
  worker both use it. This also settles review item 8, the duplicated
  spawn code. The Pi extension keeps its own copy, because Pi loads it
  as a standalone file.
- The entry point handles SIGINT, SIGTERM and SIGHUP. The first signal
  aborts the run as today. The second kills every registered group with
  SIGKILL, then exits with 130. The attempt record stays, so the next run
  restores the edit file as today.
- Check groups started by the extension are grandchildren that the
  runner does not spawn. Each attempt passes the extension one more
  config value: the path of a groups file inside the attempt's private
  agent directory. The extension appends a line when it starts a check
  group and another when that group finishes. While the session is
  active, the Pi worker registers that groups file with the registry.
  Whenever the runner stops Pi (timeout, abort, Pi exit, process exit),
  it first reads the file and SIGKILLs each group that has started and
  not finished. It does this before it removes the agent directory.
- To keep the risk of process-id reuse small, only groups recorded as
  started and not finished are killed, and they are killed as soon as Pi
  stops, not later.
- The extension's own exit hook stays. It still cleans up when Pi exits
  normally, and the groups file covers the case where Pi is killed.
- No listeners leak. The checks, the Pi sessions, the completion
  request, and the startup model listing each remove what they add to
  the run's abort signal. After `main` returns, the signal has no abort
  listeners left.

### Validation and runner behavior

- Item 1: task validation reports an error when git ignores the edit
  file, using the same ignore check as the task file. When a commit is
  rejected, the runner's message says what is left: staged when `git
  add` succeeded, otherwise unstaged and on disk.
- Item 3: the runner ends the attempt record as soon as the check passes
  and the stray check is clean, before it updates the task file or
  commits. A crash after that point can leave a passing change
  uncommitted, but never reverted.
- Item 4: a harness error with the device still reachable stops the run
  when the model made no turns (Pi) or the edit file could not be
  written (completion). The edit file is restored, the task stays
  pending, the attempt is logged with result `harness-error`, and the
  exit code is 1. A harness error after model turns still counts as a
  failed attempt. `LogRecord.result` gains `harness-error`.
- Item 5: task validation reports an error when the edit file exists and
  is a symlink. Symlinked context files stay allowed.
- Item 6: the device address is read as IPv6 only when it holds more
  than one colon. A single colon means `host:port`, used as written. An
  IPv6 address with a port must use brackets in the config, and is then
  used as written too.
- Item 7: updating a task's status keeps the task file's existing
  indentation and trailing newline. The commit diff touches only the
  status line of that task, or adds one when the task had none.
- Item 10: `LogRecord.reason` becomes a union of the actual reasons:
  each worker kind, `check-failed`, `stray-files`, `unreadable`,
  `over-budget`, and a new `unchanged` for an attempt that left the edit
  file as it was. That attempt is logged as `fail (unchanged)`, no
  longer as `fail (finished)`.
- Item 11: the queue prints the summary on every return after at least
  one attempt record, including interrupt, device down, strays, and a
  rejected commit.
- Item 12: the startup model listing follows the run's abort signal as
  well as its own timeout, and an abort returns 130.
- Item 9: the two entry points share one start function that takes the
  runner name. Each entry is one call to it.

### Packaging and config (items 13 to 15)

- Add a LICENSE file. The owner picks the license (see Further Notes).
- The build no longer emits type declarations, and the esbuild
  metafile is no longer written inside `dist`, so neither one ships.
  The build runs once per publish, not twice.
- The TypeScript config drops the decorator flags, matches `lib` to
  `target`, drops `listFiles`, and turns `noImplicitAny` back on, with
  the resulting errors fixed by adding explicit types. The ESLint config
  does not change.

## Testing Decisions

- A good test drives the program from outside and checks what a person
  could see: the exit code, file contents, git history, log records,
  and whether a process is still alive. Tests do not check message
  wording or module internals. They wait on conditions with a deadline,
  never on fixed sleeps.
- The first seam is `main(runner, argv, io)`, driven by the fake OpenAI
  server and the fake Pi, as in the existing CLI and runner tests. It
  covers items 1, 3 (the ordering, through a commit hook that fails), 4,
  5, 6 (a Tiiny config holding `127.0.0.1:<fake server port>` with no
  `TIINY_BASE_URL`), 7, 10, 11, 12, and the listener check: after `main`
  returns, the run's abort signal has no listeners.
- The second seam is new: the built CLI as a real child process. It is
  the only honest test of signal handling. The test script also bundles
  both entry points into the test output, so these tests run the current
  source. Cases:
  - microtask with a check that starts a long-lived process and records
    its pid, then two SIGINTs. The runner exits 130 and the process is
    gone.
  - minitask with the fake Pi set to hang, then two SIGINTs. The fake
    Pi's pid is gone.
  - minitask where the fake Pi follows the extension's groups-file
    contract: it starts a detached sleeper, records it, then hangs. The
    test sends SIGINT twice, and separately sends one SIGINT with Pi
    ignoring SIGTERM so that the grace-period SIGKILL is needed. In both
    cases the sleeper is gone.
  - SIGHUP alone stops the run and leaves nothing alive.
  - item 3 for real: a post-commit hook SIGKILLs the runner. The next
    run exits 0 or refuses the dirty tree, but never changes the
    committed edit file.
- Whether a process is alive is checked with signal 0, which fails with
  ESRCH once the process is gone, polled until a deadline.
- The extension's side of the groups-file contract is covered by the
  existing extension tests, which run its `run_check` directly.
- The live Pi test gets one optional case under `TIINY_LIVE`: a hanging
  `run_check`, two SIGINTs, and nothing left alive.
- Items 13 to 15 get no tests. They are checked by a clean build, `npm
  pack --dry-run`, the type-check, and lint.
- Prior art: the abort test in the runner tests, the abort cases in the
  microtask tests, the fake Pi's `hang` plan, and the private temp
  directory the test script makes for each run.

## Out of Scope

- A runner killed with SIGKILL by another process. Node cannot see that
  signal, so its children survive. See Further Notes.
- Windows. Process groups and the signals used here are POSIX only, as
  they already are.
- Changes to the escalation flow, the prompts, or the task file format
  beyond keeping its formatting.
- Any ESLint config change.

## Further Notes

- Review item 13 needs one decision from the owner: which license goes
  in the LICENSE file. The package already says the license is in that
  file.
- Item 4's rule (stop on a setup failure with no model turns, exit 1) is
  a judgment call made for this spec. The other choice was a new exit
  code, which would also need a README update.
- A later follow-up could also cover a runner killed with SIGKILL: keep
  the live group ids in `.microtask` and have the next run kill any that
  are still alive. That trades a larger window of process-id reuse for
  coverage of hard kills, so it is left out here.
- The item numbers under Implementation Decisions are the review's
  finding numbers. The numbered list in the Problem Statement is not.
