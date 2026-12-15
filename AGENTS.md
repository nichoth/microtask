<!-- redeye:start -->
## Agent skills

### Issue tracker

Issues are tracked as local markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default label vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout. See `docs/agents/domain.md`.
<!-- redeye:end -->

## Task file edits

`setTaskStatus` edits the task file as text (small tokenizer, then a
parse-and-compare check, then a 4-space rewrite as fallback). Keep any
new task file writes formatting-preserving the same way. Test task
files that must stay hand-formatted need real context files, or
validation fails before the run starts.
## Build

`npm run typecheck` checks `src` and `test` with `tsconfig.json`. `npm run build` runs it first, so a type error fails the build. The build emits only the bundled JS and sourcemaps.
## Testing the built CLI

- Signal handling can only be tested on a real process. scripts/test.sh
  bundles both entries into dist/test/cli/ with a separate esbuild call
  (adding them to the test call moves the bundles base folder). Use
  startCli in test/helpers/cli.ts.
- Entry files are one call to start(runner) in src/start.ts. Put shared
  startup behavior there, not in the entries.
- Check liveness with process.kill(pid, 0), polled to a deadline. Test
  processes must end by themselves (fake Pi hang exits after a minute).
- The fake Pi can take seconds to start on a loaded machine. Wait, with
  a deadline, for what a test reads (`fakePiCalls`, `fakePiSleepers`; the
  call is logged before the sleeper starts). An empty list passes "is it
  dead" checks. To reproduce, add a sleep to the fake Pi script.
- `start` ignores a signal within `REPEAT_MS` of the first, because
  one Ctrl-C under npx arrives twice. A test of a second signal waits
  `SECOND_PRESS_MS` (test/signals.test.ts) between kills. Two kills
  with no gap can merge into one pending signal, so a doubled-signal
  test leaves a short gap and uses a child that ignores SIGTERM, or
  the run ends before the second one lands.
## Testing notes

- Count abort listeners with `getEventListeners(signal, 'abort')` from
  `node:events`. The fake OpenAI server's `holdModels` option accepts the
  model list request and never answers it.
- `listModels` takes an optional abort signal. A caller must check its
  signal before treating a thrown error as an unreachable device.
## Passing changes

The attempt record ends as soon as a check passes and the stray check is
clean, before the task file or git change. Do not move it later: a crash
would then revert a change that passed or was committed. Test it with
a git hook that SIGKILLs the runner (see test/signals.test.ts).
## Child processes

- Start every check through `runInGroup` in `src/core/spawn.ts`. It
  registers the process group in `src/core/groups.ts`, whose exit hook
  (installed once, synchronous) SIGKILLs groups still registered. Do not
  call `spawn` directly for anything long-lived.
- Tests for a forced exit need a check that ignores SIGTERM
  (`trap '' TERM`), or the first signal already kills it.
## Checks started by the Pi extension

- The extension's checks are grandchildren the runner does not spawn.
  Each one's shell appends `start <pgid>` to the groups file (in the
  attempt's agent directory) before it runs, and the extension appends
  `end <pgid>` when it finishes. `killRecorded` in `src/core/groups.ts`
  kills only started and not finished ids, and only after Pi has
  stopped. Keep the extension free of backticks and node-only.
- The fake Pi's `sleeper` plan follows this contract. A new
  `ExtConfig` field must also be added to the test configs in
  `test/pi-extension.test.ts` and `test/pi-live.test.ts`.
## Git and ignore rules

- Git may ignore the task file (`.scratch/` often is). `commitPaths`
  takes it in `forced`, which adds with `-f`. Edit files go in `paths`,
  so an ignored one is still refused. `dirtyPaths` does not report an
  ignored file that was never committed.

## Task file selection

- `src/core/select.ts` turns the flags into a task file for both `run`
  and `validate`. Put new selection and location rules there, not in
  `src/cli.ts`.
- With no flag, selection reads only the task files, where an
  uncommitted pass already says done. So `run` still does recovery and
  the clean-tree check (`cleanTree`) after "all finished".
- The escalation note ends with shell commands that a test runs
  (`test/microtask.test.ts`). Keep them in its last `sh` block.
- A test that expects a refusal must leave only one spec under
  `.scratch/`, or dropping the flag also exits 1 (several specs).
- The feature name comes only from `selectTaskFile` (the resolved path,
  not the flag). Code below the CLI takes it from `RunContext.feature`.
- In CLI tests, point `TIINY_BASE_URL` at a dead port to show the device
  was not called: a request would exit 3, not 1. The fake server's
  `requests` holds chat completions only, not model list requests.
- yargs gives a repeated string flag as an array, which `str()` in
  `src/cli.ts` reads as no flag.
- The fake Pi logs its call before it starts a sleeper. A test must
  `waitFor` `fakePiSleepers` before reading it, or it can get no pid.
  `startHungPi` in `test/signals.test.ts` does this.
- Tests signal as soon as the call is logged. Anything the fake Pi must
  have in place by then (a SIGTERM handler) goes before the log write.
- The picker is `Io.pick`, set only by `start` when both streams are
  terminals; `main` never reads terminal state. `src/pick.ts` takes
  streams, so tests run the real prompt over `PassThrough`s (arrows,
  Ctrl-C). Wait for its output before typing.
- The status line and the summary colors are `Io.status` and
  `Io.paint`, set only by `start` (status when stdout is a terminal,
  colors when `hasColors()` says so). `start` routes `out` and `err`
  through `status.above`, so a printed line never lands on it. Test
  `src/status.ts` with a fake stream (`test/status.test.ts` replays the
  writes onto a small screen); the wiring itself needs a pty.
- Inquirer reads Ctrl-C itself and rejects with `ExitPromptError`, also
  on a process signal; the run's abort signal gives `AbortPromptError`.
  `start`'s wiring has no automated test: check it under a pty.
- `README.md` and `skills/microtickets/SKILL.md` both state the task file
  location, the `--spec` flag and the escalation note path. Change them
  with `src/core/select.ts` and `src/core/escalate.ts`.

## Break-even

- The skill's "Weigh" step and its "Break-even" section decide whether
  a spec becomes a queue at all: it pays off only when it saves Claude
  tokens, never device tokens. Keep new skill steps and runner features
  on that side of the ledger.
- The "Break-even" section counts the turns of "Before handing off"
  (at least six) and prices a turn at context ÷ 50, from Claude's cache
  read and output prices. The README's "When the queue pays off" repeats
  both, with the same worked numbers. Adding or removing a hand-off step
  changes the turn count, and a price change changes the divisor: update
  both files together.

## Updating a ticket branch

- Rebase onto `wip`; do not merge `wip` into the branch. The merge step
  rebases, which drops merge commits and their conflict resolutions,
  so the same conflict comes back.
