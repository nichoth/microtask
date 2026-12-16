# microtask

Run coding tasks against a small local model.

A strong model ("frontier" model) plans the work, scaffolds the code, and
writes the tests. Your local model only fills in function bodies, one task
at a time, checked by a [check command](#check-commands) you provide.

<details><summary><h2>Contents</h2></summary>

<!-- toc -->

- [Install](#install)
- [Install the `microtickets` skill without the full package](#install-the-microtickets-skill-without-the-full-package)
- [Quick start](#quick-start)
- [Specs](#specs)
- [How it works](#how-it-works)
- [CLI reference](#cli-reference)
- [The task file](#the-task-file)
  * [Choosing a spec](#choosing-a-spec)
  * [Git and path constraints](#git-and-path-constraints)
  * [Example](#example)
  * [Task fields](#task-fields)
  * [Options](#options)
- [Check commands](#check-commands)
- [Environment](#environment)
- [Exit codes](#exit-codes)
- [What is in `.microtask/`](#what-is-in-microtask)
- [Measuring token usage](#measuring-token-usage)
  * [When the queue pays off](#when-the-queue-pays-off)
- [Testing](#testing)

<!-- tocstop -->

</details>


## Install

Requires **Node 24 or newer**.

```sh
npm i -D @nichoth/microtask
```

Setup:

```sh
npx microtask init
```

Run commands with `npx microtask` (or `npx minitask`).

>
> [!NOTE]
> Command `minitask` requires `pi` on your `PATH`. Each attempt runs Pi with
> an isolated, temporary config directory (deleted afterwards), so your
> personal Pi settings, skills, and extensions do not interfere.
>

---

## Install the `microtickets` skill without the full package

The `microtickets` skill breaks a spec into a queue of small,
single-function tasks in `.scratch/<feature>/microtasks/tasks.json`. The
local model only ever sees one task at a time: its goal, a few read-only
context files, and the single file it may edit.

```sh
npx microtask init
```

This installs the skill locally to `.agents/skills/microtickets/` and
creates a symlink in `.claude/skills/`. Pass `--global` to install it
globally for your user shell.

>
> [!NOTE]
> The skill sets `disable-model-invocation: true`, so it will never run
> automatically -- you must invoke it explicitly.
>

---


## Quick start

1. **Generate tasks from a spec.** In the "frontier" model, run `/microtickets`
   and point it at [your spec](#specs). It scaffolds stubs and failing tests,
   then writes one task per function body to
   `.scratch/<feature>/microtasks/tasks.json`. Before it writes the task
   file, it tells you whether the queue
   [saves Claude tokens](#when-the-queue-pays-off), and offers to write the
   bodies itself when that is cheaper.
2. **Validate the task file.** Run `microtask validate --spec <feature>` and
   fix any errors or warnings.
3. **Commit the scaffold and task file together.**
4. **Verify all checks fail first.** Run
   `microtask validate --spec <feature> --red` on a clean working tree.
   It runs every pending check to confirm each one
   fails before any edits and catches any stray files left behind. Amend
   your commit if you need to fix anything.
5. **Run the queue.** Execute `microtask run --spec <feature>` or
   `minitask run --spec <feature>`.
6. **Handle escalations.** For any task marked `escalated`, read
   `.microtask/escalations/<feature>/<id>.md`, finish the function with a stronger
   model, set the task's `status` to `"done"`, commit both files, and run
   the queue again.



---


## Specs

For [step 1](#quick-start), you need a spec. This should be a written document
of what you are building. It can be created with skill
[to-spec](https://github.com/substrate-system/redeye#tdd) or skill
[prd](https://github.com/nichoth/ralph#prd).


## How it works

The package includes two runners: **`microtask`**
(a single chat-completions call per attempt) and **`minitask`**
(a short, tool-enabled Pi session per attempt).

- **Harness**
  - `microtask`: None
  - `minitask`: Pi
- **Per attempt**
  - `microtask`: One HTTP request to the device
  - `minitask`: One Pi session (up to 20 turns)
- **How code changes**
  - `microtask`: Model returns the full file; runner writes it
  - `minitask`: Model edits the file using Pi's tools
- **Test feedback**
  - `microtask`: Sees check output only on the next retry
  - `minitask`: Can run `run_check` and iterate mid-session
- **Default attempts**
  - `microtask`: 3
  - `minitask`: 2

Both runners share the same core loop:

1. **The model never decides when it is done.** After each attempt, the
   runner executes the task's `check` command itself.
2. **Pass commits; fail restores.** A passing check commits both the
   edited file and the task file. A failing check restores the edited
   file and retries with the tail of the check output.
3. **Escalation on exhaustion.** When attempts run out, the task is marked
   `escalated` and a hand-off note is written to
   `.microtask/escalations/<feature>/<id>.md` for a stronger model.

Both runners also share the same task file format, `validate` command, and
`.microtask/log.jsonl` log.

Once the device has been checked, `run` prints one line naming the runner, the
harness (with Pi's version for `minitask`) and the model, before the first
attempt:

```
minitask  harness pi 1.6.1  model qwen3-8b
```

After that it prints one line per attempt, when the attempt ends, and a
summary when the run stops. In a terminal, a status line at the bottom shows
the running attempt and is redrawn every second: the task and attempt
number, elapsed seconds, and what is happening now (waiting for the model,
generating, a Pi tool, or the check). For `minitask` it also shows the
turn and how many `run_check` calls the session made.

```
packet-decoder-push #1  45s  turn 3  1 run_check  generating
```

The summary starts with a `this run` line: attempts made, tasks that
passed or escalated, and the mean tokens per second. A run that logged
nothing leaves it out. Then come the spec's tasks by state, from the task
file, so a task done on an earlier run still counts as done. States with
no tasks are left out. Last, `remaining:` lists each task that is not
done, one per line in file order, with its state. An escalated task's
line ends with the note that says how to finish it. The check and cross
are green and red when the terminal has colors (`NO_COLOR` turns them
off). Piped output has no status line and no colors.

```
this run  9 attempts, 5 passed, 1 escalated, 23.5 tok/s
packet-decoder  7 tasks
  ✔ done       5
  ✘ escalated  1
    blocked    1

remaining:
  push   escalated  .microtask/escalations/packet-decoder/push.md
  flush  blocked
```

When no task can run (every one is done, escalated or blocked), `run`
prints `nothing to run` and the same summary without the `this run` line,
and does not contact the device. It exits 0 if every task is done, else
2.


---


## CLI reference

```sh
microtask run [--spec FEATURE | --tasks FILE] [--model ID]
              [--attempts N] [--only ID] [--timeout SECONDS]
microtask validate [--spec FEATURE | --tasks FILE] [--red]
microtask init [--global] [--force]
minitask run ... [--turns N]
```

Run any subcommand with `--help` for full details.

- **Flags:** `--turns` is only available on `minitask`. All numeric flags
  must be positive.
- **Model selection (`--model`):** Must match a model listed by your
  device. It is required when the device lists more than one model. If the
  device lists no models, preflight fails regardless of whether `--model`
  is set.
- **Working directory & git state:** You can run `microtask` or
  `minitask` from any subdirectory (see [Choosing a spec](#choosing-a-spec)
  for path resolution). `run` requires a clean working tree (`.microtask/`
  is ignored) and automatically restores any edit file left behind by an
  interrupted run before starting.
- **Interrupting a run:** Pressing `Ctrl-C` once restores the edit file and
  stops cleanly. Pressing `Ctrl-C` a second time exits immediately and also
  kills the running check, or the `minitask` Pi session, and everything in
  its process group; the next run will restore the file from
  `.microtask/attempt.json`. A signal that arrives within 200ms of the
  first counts as the same press, so a single `Ctrl-C` under `npx` (which
  delivers `SIGINT` twice) still stops cleanly.
- **Closing the terminal:** `SIGHUP` is handled like the first `Ctrl-C`. The
  session or check ends, the edit file is restored, and the runner exits with
  `130`. A second signal of any kind (`SIGINT`, `SIGTERM` or `SIGHUP`) exits
  with `130` at once.


---


## The task file

Each spec has its own task file, beside the spec:

```text
.scratch/auth/spec.md                  the spec
.scratch/auth/issues/                  redeye's tickets, if any
.scratch/auth/microtasks/tasks.json    written by /microtickets
```

Here `auth` is the feature name. Every path *inside* a task file resolves
relative to the repo root.

### Choosing a spec

Both runners' `run` and `validate` work on one task file at a time.

- `--spec <feature>` reads `.scratch/<feature>/microtasks/tasks.json`, from
  the repo root. Nested names such as `rollout/billing` work. An empty name,
  an absolute path, a name that leaves `.scratch/`, or a feature with no task
  file exits with `1`.
- `--tasks <file>` reads any task file, resolved from your current working
  directory. Passing both `--spec` and `--tasks` exits with `1`.

With neither flag, the runner looks at the direct children of `.scratch/`
that hold a `microtasks/tasks.json`. Nested features are reached only through
`--spec`. A spec is unfinished when at least one task is not `done`, so
escalated tasks keep it unfinished. A task file that cannot be parsed or is
not valid counts as unfinished, and an empty task list counts as finished.

| Found | Result |
| --- | --- |
| No task files | Says so, exits `1` |
| Task files, none unfinished | Says so, exits `0` (see below) |
| One unfinished spec | Prints `Using spec: <feature>` and continues |
| Several, in a terminal | Shows a picker, then continues |
| Several, no terminal | Lists them, asks for `--spec`, exits `1` |

When no spec is unfinished, `run` still exits `1` if the working tree is not
clean. A task is marked `done` before its commit, so a rejected commit leaves
a finished spec with uncommitted work.

You are in a terminal when both standard input and standard output are one.
The picker selects exactly one of the unfinished specs, labeled like
`auth (3 pending, 1 escalated)` or `auth (invalid task file)`. Choosing an
invalid one reports its problems and exits with `1`. Interrupting the picker
with `Ctrl-C` or a signal exits with `130`.

### Git and path constraints

- All paths (including the task file itself and any symlinks) must stay
  inside the repository and may not point into `.git`, `.microtask`, or
  the task file itself.
- **Git may ignore the task file**, so `.scratch/` can stay in your ignore
  rules. The runner commits the file with a forced add (`git add -f`). Use
  the same when you stage it yourself. Once committed, the file disappears
  from disk when you check out a branch that does not have it.
- An ignored `edit` file is refused: if git ignores it (tracked or not,
  existing or not), `run` and `validate` exit with code `1` before any model
  call, because the runner could not commit it.
- An `edit` path may not be a symlink or go through a symlinked
  directory, even when the target is inside the repository. `run` and
  `validate` exit with code `1`. Use the real path. Symlinked `context`
  files are allowed, and so is a repository reached through a symlinked
  parent directory: only parts below the repo root are checked.

### Example

```json
{
  "options": {
    "attempts": 3,
    "checkTimeout": 60
  },
  "tasks": [
    {
      "id": "parse-semver",
      "goal": "In src/semver.ts, implement parseSemver(input:string) per SemVer 2.0.0. Throw a TypeError on invalid input. Change only that function's body.",
      "edit": "src/semver.ts",
      "context": ["test/semver.test.ts", "src/types.ts"],
      "check": "node --test --test-name-pattern='^parseSemver:' test/semver.test.ts",
      "status": "pending"
    }
  ]
}
```

### Task fields

- `id` (required): Unique identifier using lowercase letters, digits, and
  `-`.
- `goal` (required): What the function must do, including edge cases and
  error behavior.
- `edit` (required): Repo-relative path to the single file the model may
  modify.
- `context` (optional): Repo-relative paths to read-only files shown to the
  model.
- `check` (required): Shell command run from the repo root. Exit `0` means
  pass.
- `status` (optional): `pending` (default), `done`, or `escalated`. Managed
  by the runner.

> [!NOTE]
> **Dependency blocking:** If a task escalates, any subsequent task that
> builds on its `edit` file is marked blocked and skipped. This cascades to
> tasks that build on a blocked task's `edit` file as well.

### Options

All fields in `options` are optional, and CLI flags override them per run
where available. Unknown keys are treated as errors.

- **`attempts`** (default `3`, `2` for `minitask`): Overridable with
  `--attempts`.
- **`temperature`** (default `0.2`): Sampling temperature.
- **`maxTokens`** (default `16384`): Maximum output tokens.
- **`timeout`** (default `600` s, `900` s for `minitask`): Per request or
  session. Overridable with `--timeout`.
- **`checkTimeout`** (default `120` s): Kills the check's entire process
  group if exceeded.
- **`promptBudget`** (default `6000` tokens): Estimated limit; tasks over
  budget escalate without a model call.
- **`turns`** (default `20`): `minitask` only. Overridable with `--turns`.
- **`extraBody`** (default `{}`): Extra fields merged into the
  chat-completions request body.
- **`thinking`** (default unset): `minitask` only. Pi's `--thinking` level:
  `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`.

## Check commands

A task's `check` command is the sole judge of success. A good check is fast,
deterministic, and scoped to the single function being implemented so
unrelated failures do not block the task:

```sh
node --test --test-name-pattern='^parseSemver:' test/semver.test.ts
```

**How checks execute:**

- Runs via `sh -c` from the repo root after every attempt that modifies the
  `edit` file. (If an attempt leaves the file unchanged, it fails
  immediately without running the check.)
- Runs **without** `TIINY_API_KEY` in its environment.
- **Pass/fail:** Exit code `0` passes. Any other exit code or timeout
  fails. On failure, the last 60 lines of combined stdout and stderr
  (capped at 8,000 characters) are passed to the model on the next retry
  and recorded in the escalation note if attempts run out.
- **Cleanup & isolation:** At `checkTimeout`, the check's entire process
  group is killed; any background processes left running after the check
  exits are also killed. Checks must not leave files behind -- any change
  outside the `edit` file halts the run with exit code `1`.
- **`minitask` iteration:** During a `minitask` session, the model can
  invoke the same command via its `run_check` tool to iterate. Once the
  session ends, the runner still runs the check itself to determine the
  final result.
- **Red-phase verification:** `microtask validate --red` runs every pending
  check before any edits and requires each one to fail -- a check that
  already passes cannot verify the model's work.

## Environment

- **`TIINY_API_KEY`** (required for `run`): API key for your local device.
  Never printed, logged, or written to disk.
- **`TIINY_BASE_URL`** (optional): OpenAI-compatible endpoint (e.g.,
  `http://192.168.1.50/v1`). If unset, the runner reads `deviceAddress` from
  `~/.local/tiiny/config.json` and uses `http://<address>/v1`. The address
  may be a host (`192.168.1.50`), `host:port` (`192.168.1.50:8080`), or a
  bare IPv6 address. An IPv6 address with a port needs brackets
  (`[fe80::1]:8080`).

```sh
export TIINY_API_KEY=<your-device-key>
export TIINY_BASE_URL=http://<device-address>/v1
```

## Exit codes

- **`0`**: All tasks completed (`done`), the task file passed `validate`, or
  no flag was given and every spec is finished (for `run`, with a clean tree).
- **`1`**: Usage error, preflight or validation failure, stray files,
  rejected commit, setup failure, or `init` detecting a modified skill. Also
  a bad `--spec`, `--spec` with `--tasks`, and, with no flag, no task files or
  several unfinished specs and no terminal (see
  [Choosing a spec](#choosing-a-spec)).
- **`2`**: Escalated or blocked tasks remain.
- **`3`**: Device unreachable.
- **`130`**: Interrupted (`Ctrl-C`, `SIGTERM`, or the terminal closing)
  during `run`, `validate --red`, or the spec picker.

A setup failure is a problem on your side that gave the model no real try:
Pi crashing or failing to start before its first turn, or an edit file that
cannot be written, while the device is still reachable. The run restores the
edit file, leaves the task `pending`, logs the attempt with result
`harness-error`, and stops, so the task is not escalated. Fix the problem and
run again. A Pi error after the model has taken a turn is a failed attempt.

Preflight failures (exit `1`) include a dirty git tree, a missing API key or
endpoint, `pi` missing from `PATH` for `minitask`, or an unlisted model.

## What is in `.microtask/`

You can commit or gitignore `.microtask/` as you prefer -- the runner ignores
it when checking for a clean working tree.

- **`log.jsonl`**: One JSON record per attempt containing timestamp, runner,
  task ID, attempt number, elapsed seconds, output tokens, tokens per second,
  result, reason, and check exit code. `feature` names the spec the task
  belongs to. `minitask` also logs `turns`, `sessionEnd`, and `runChecks`.
  - `result` is one of `pass`, `fail`, `device-error`, `over-budget`, or
    `harness-error`.
  - `reason` is one of `finished`, `format-error`, `timeout`,
    `harness-error`, `device-error` (the worker's own outcome),
    `check-failed`, `stray-files`, `unreadable`, `over-budget`, or
    `unchanged` (the attempt finished but left the edit file as it was).
- **`escalations/<feature>/<id>.md`**: A hand-off note for each escalated
  task containing the goal, relevant files, check command, last attempt, and
  last check output. Two specs can use the same task id.
- **`attempt.json`**: Stores the `edit` file's original contents while an
  attempt is in flight. If a run crashes or is force-interrupted, the next
  run restores the file from here. The record is removed as soon as the
  check passes and no stray files are found, so a passing change is never
  reverted, even if the runner dies before or during the commit.

The feature name comes from where the task file is, so `--spec auth` and
`--tasks .scratch/auth/microtasks/tasks.json` give the same one. A `--tasks`
file outside `.scratch/<feature>/microtasks/tasks.json` has no feature: its
notes go to `.microtask/escalations/<id>.md`, and its log records have no
`feature` field.

## Measuring token usage

`scripts/claude-usage.ts` sums Claude token usage from Claude Code transcripts
so you can compare planning and escalation costs against implementing the
entire feature with Claude:

```sh
node scripts/claude-usage.ts <session-id>...
```

It outputs `input`, `cache write`, `cache read`, and `output` totals as JSON.
Pass every related session ID together so forked sessions do not double-count
their parent's messages. For device-side metrics (attempts, duration, tokens
per second), read `.microtask/log.jsonl`.

To compare the four totals, weigh them by price. With cached input at a
tenth of the input price and output at five times it, a cache read costs
about 1/50 of an output token and a cache write about 1/4.

### When the queue pays off

The device's tokens are free, so the queue pays off only when it saves
Claude tokens. It saves just the code the device types. Claude reads the
codebase, designs the change and writes the tests either way.

- **Saved, per task:** the length of the function body minus the length
  of its goal, plus any fix-and-retest rounds the device makes instead
  of Claude.
- **Spent, per batch:** the rest of the task file, scaffold work only the
  queue needs, and the turns of validating and committing the queue
  (at least six). Each turn re-reads Claude's whole context, so at 100k
  of context six turns cost about as much as 12k output tokens. An
  escalated task costs more than writing it directly.

A few short functions never break even: two 200-token bodies with
80-token goals save about 250 tokens against more than 10k of hand-off.
Twenty 1500-token bodies with 100-token goals save about 28k against about
14k. Code that already exists saves nothing, because the device would
only type it again.

The `microtickets` skill does this arithmetic before it writes the task
file (its "Weigh" step) and reports the numbers.

## Testing

`npm test` runs the whole suite against a fake device and a fake `pi`. It
needs no hardware.

To try `validate` by hand, build and point the binary at a task file in
`test/fixtures/validate/`. Run it from the repo root, because task paths
are relative to it. `valid.json` passes, and `missing-fields.json` and
`bad-paths.json` each fail with errors.

```sh
npm run build
node dist/microtask.js validate --tasks test/fixtures/validate/valid.json
```

`npm run test:live` runs `test/tiiny-live.test.ts` against your real
device. It needs `TIINY_API_KEY` set and the device reachable (see
[Environment](#environment)). Set `TIINY_MODEL` when the device lists more
than one model. The test:

1. checks that the device lists a model;
2. plans two tiny tasks (`add` and `clamp`) in a temp repo, runs
   `validate --red`, then runs `microtask run` and expects both tasks to
   pass, one commit each, and the key absent from output and log;
3. does the same with `minitask run`, if `pi` is on `PATH`.

It prints one line per attempt with its time and tokens per second. The
model is real, so a run can fail on an unlucky reply. The tasks are
trivial, so a failure is still worth a look.

```sh
npm run test:live
```
