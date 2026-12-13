# One task directory per spec

**Status:** ready-for-agent

Each spec gets its own microtask directory, and the CLI runs one spec's
tasks at a time, in the style of `redeye`.

## Problem Statement

A person runs `/microtickets` on one spec, then on another. Both runs
append to the same file, `.scratch/microtask/tasks.json`, so the tasks of
unrelated specs become a single queue. They cannot run, validate or
review one spec's tasks on their own, and the tasks sit far from the spec
they came from.

`redeye` already solves this for tickets: each feature has a directory
under `.scratch/`, and `--spec <name>` or a picker chooses one. A person
who uses both tools has to remember two different models. They also hit a
conflict over git: `redeye` recommends ignoring `.scratch/`, and
`microtask` refuses to run when its task file is ignored.

## Solution

Tasks live beside their spec:

```text
.scratch/auth/spec.md                  the spec
.scratch/auth/issues/                  redeye's tickets, if any
.scratch/auth/microtasks/tasks.json    written by /microtickets
```

`auth` is the feature name. `/microtickets .scratch/auth/spec.md` creates
the `microtasks` directory. `microtask run --spec auth` runs it. With no
flag, the CLI uses the only unfinished spec, or shows a picker when there
are several. Escalation notes and log records are kept apart by feature.
An ignored `.scratch/` works without any extra ignore rules.

## User Stories

1. As a person with several specs, I want `/microtickets` to write each
   spec's tasks to that spec's own directory, so that the queues never
   mix.
2. As a person whose spec is outside `.scratch/`, or only in the
   conversation, I want the skill to propose a feature name that I can
   change, so that I know where the tasks will go.
3. As a person who runs `/microtickets` again on the same spec, I want
   new tasks added after the existing ones, so that finished work is
   kept.
4. As a person with several specs, I want `--spec <feature>` on `run`
   and `validate`, in both runners, so that I can choose one by name.
5. As a person with one unfinished spec, I want plain `microtask run` to
   use it and print its name, so that the common case needs no flag.
6. As a person with several unfinished specs, I want a picker that shows
   how many tasks are pending and escalated, so that I can choose
   without opening the files.
7. As a script with no terminal, I want a list of the unfinished specs
   and a non-zero exit instead of a prompt, so that I never hang.
8. As a person whose specs are all done, I want to be told so with exit
   `0`, so that a finished queue is not reported as a failure.
9. As a person with a broken task file, I want it shown as invalid, so
   that it is not skipped silently.
10. As a person with a task file somewhere else, I want `--tasks <file>`
    to keep working, so that the standard layout is not forced on me.
11. As a person finishing escalations, I want notes kept per feature, so
    that two specs with the same task id do not overwrite each other.
12. As a person reading the log, I want each record to name its feature,
    so that I can measure one spec's run.
13. As a person who ignores `.scratch/`, as `redeye` recommends, I want
    the runner to commit the task file anyway, so that both tools work
    in one repository.

## Implementation Decisions

### Choosing the task file

- The same selection is used by `run` and `validate` in both runners. It
  belongs in one module, which returns either a task file with its
  optional feature name, or a message and an exit code.
- `--tasks <file>` wins and behaves as it does today: it resolves from
  the current directory.
- `--spec <feature>` resolves from the repo root to the feature's
  `microtasks/tasks.json`. Nested names such as `rollout/billing` are
  accepted. An empty name, an absolute path, or a name that leaves
  `.scratch/` is an error with exit `1`.
- `--tasks` together with `--spec` is an error with exit `1`.
- With neither flag, look at the direct children of `.scratch/` that
  hold a `microtasks/tasks.json`, sorted by name. Nested features are
  reached only through `--spec`, as in `redeye`.
- A spec is unfinished when at least one task is not `done`. Escalated
  tasks therefore keep it in the list. A file that cannot be parsed or
  is not a valid task file counts as unfinished. An empty task list
  counts as finished.

| Found, with no flag | Result |
| --- | --- |
| No task files | Say so, exit `1` |
| Task files, none unfinished | Say so, exit `0` |
| One unfinished | Print `Using spec: <feature>`, continue |
| Several, with a terminal | Picker, then continue |
| Several, no terminal | List them, ask for `--spec`, exit `1` |

- The picker selects exactly one spec. Labels look like
  `auth (3 pending, 1 escalated)`, or `auth (invalid task file)`.
  Choosing an invalid one reports its problems as loading does today.
- "With a terminal" means both standard input and standard output are
  terminals.
- Interrupting the picker, by Ctrl-C or by the run's abort signal, exits
  `130` with no stack trace and leaves no abort listeners.
- The checks on the task file's location stay: inside the repository,
  outside `.git` and `.microtask`, after resolving symlinks.

### The picker

- Uses `@inquirer/prompts`, a new runtime dependency that `redeye`
  already uses.
- It is injected through the CLI's existing `Io` object, as an optional
  function that takes the choices and the abort signal. The entry points
  supply it only when there is a terminal. When it is absent the CLI
  takes the no-terminal path. The main module never reads terminal state
  itself.

### Feature name in notes and logs

- The feature name is derived from the task file's resolved path, so
  `--tasks .scratch/auth/microtasks/tasks.json` and `--spec auth` give
  the same result.
- Escalation notes go to `.microtask/escalations/<feature>/<id>.md`.
- Log records gain an optional `feature` field.
- A task file outside the standard layout has no feature. Its notes stay
  at `.microtask/escalations/<id>.md`, and its records omit the field.

### Ignored task files

- The check that refuses an ignored task file is removed. When the
  runner commits, it stages the task file with a forced add.
- Only the task file is forced. The edit file is staged by a normal add,
  and an ignored edit file is still refused before any model call.
- This replaces the earlier decision to refuse ignored task files.
- An ignored task file that was never committed does not show up as a
  change, so the clean-tree check passes and the first commit adds it.

### The skill

- A spec at `.scratch/<feature>/spec.md` uses that feature. For any other
  spec, the skill picks a short lowercase name with hyphens and shows it
  with the slices. It does not move the spec.
- It appends when the directory already belongs to the same spec, and
  asks when the name is used by a different one.
- Every `microtask` and `minitask` command it runs or suggests includes
  `--spec <feature>`.
- It stages the task file with a forced add, and its escalation
  instructions use the new note location.

### Documentation

- The README covers the new layout, `--spec`, the picker, the note
  location and the `feature` log field. The section on keeping
  `.scratch/microtask/` out of the ignore rules is replaced by a short
  note on forced adds. That note says the file disappears from disk on a
  checkout of a branch that does not have it.

## Testing Decisions

- A good test here runs a command and checks what a person could see:
  the exit code, task statuses, commits, notes, log records, and whether
  the device was called. Tests do not match message wording, and no test
  covers the README or the skill's text.
- There is one seam: the CLI's `main` function, called with a runner
  name, arguments and an `Io` object, against a temporary git repository
  and the fake device. This seam already exists. The injected picker is
  the only addition to it.
- Cases:
  - `--spec` runs only that feature's tasks and leaves the others
    unchanged, including a nested name;
  - `--spec` names that leave `.scratch/`, and `--spec` with `--tasks`,
    are refused;
  - each row of the table above;
  - the picker is offered the unfinished specs only, including an
    invalid one, and its choice is the one that runs;
  - an interrupted picker exits `130`;
  - two features with the same task id, both escalated, leave two notes
    and log records with different features;
  - a `--tasks` file outside the layout keeps the old note location;
  - a run with `.scratch/` ignored commits the task file, tracked or
    not, and an ignored edit file is still refused;
  - `minitask` accepts `--spec`.
- Prior art: the `microtask` and `minitask` CLI suites. The existing
  test that an ignored task file is refused changes to expect a commit.
  Suites that use the old default path move to the new layout, including
  the signal suite and the live-device suite.

## Out of Scope

- Running several specs in one command.
- Blocking across specs. An escalated task in one feature does not hold
  back a task in another that uses the same file.
- Finding or moving an old `.scratch/microtask/tasks.json`. It still runs
  with `--tasks`.
- Changing the task file format or the commit messages.
- A command that lists specs or their progress.

## Further Notes

- `redeye` finds features by their `issues/` directory, so a
  `microtasks/` directory beside it does not affect `redeye`.
- The approved design, with the alternatives that were considered, is
  `docs/superpowers/specs/2026-12-12-tasks-per-spec-design.md`.
