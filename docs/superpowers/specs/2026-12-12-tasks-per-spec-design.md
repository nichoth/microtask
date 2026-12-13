# One task directory per spec

Status: approved. Spec: `.scratch/tasks-per-spec/spec.md`

## Intent

`/microtickets` will be run many times, over many specs. Today every run
appends to the one file `.scratch/microtask/tasks.json`, so the tasks of
unrelated specs become a single queue. Each spec should get its own
directory, and the CLI should run one spec's tasks at a time. It should
feel like `redeye`.

## Layout

```text
.scratch/auth/spec.md                  the spec
.scratch/auth/issues/                  redeye's tickets, if any
.scratch/auth/microtasks/tasks.json    written by /microtickets
```

`auth` is the feature name. The format of `tasks.json` does not change:
it is still one file with a `tasks` array and optional `options`.

## The skill

- `/microtickets .scratch/auth/spec.md` writes to
  `.scratch/auth/microtasks/tasks.json`.
- For a spec anywhere else, or a spec in the conversation, the skill
  picks a short feature name. `docs/billing.md` gives
  `.scratch/billing/microtasks/tasks.json`. It shows the name along with
  the slices, so the user can change it. The spec file is not moved.
- Running the skill again on the same spec appends to that spec's file.
  If the name is already used by a different spec, it asks.
- Every command it runs or suggests includes `--spec <feature>`.
- It stages the task file with `git add -f` (see "Ignored `.scratch/`").

## The CLI

`run` and `validate`, in both `microtask` and `minitask`, choose the task
file in this order:

1. `--tasks <file>`: that file, as today.
2. `--spec <feature>`: `.scratch/<feature>/microtasks/tasks.json`. A
   nested name such as `rollout/billing` works. A name that leaves
   `.scratch/` is an error.
3. Neither: look for `.scratch/*/microtasks/tasks.json` files with at
   least one task that is not `done`.
   - One: use it, and print `Using spec: auth`.
   - Several, in a terminal: a picker, with choices such as
     `auth (3 pending, 1 escalated)`. The user picks one.
   - Several, no terminal: list them, ask for `--spec`, exit `1`.
   - None unfinished: say so, exit `0`.
   - No task files at all: say so, exit `1`.

`--tasks` and `--spec` together are an error. A task file that cannot be
parsed counts as unfinished and is labelled invalid, so it is never
skipped silently. Ctrl-C in the picker exits `130`.

## Keeping specs apart

Task ids are unique within a file, not across files, so anything keyed
by id also needs the feature:

- Escalation notes move to `.microtask/escalations/<feature>/<id>.md`.
- Records in `.microtask/log.jsonl` get a `feature` field.

A `--tasks` file outside the standard layout has no feature. Its notes
stay at `.microtask/escalations/<id>.md`, and its log records have no
`feature` field.

## Ignored `.scratch/`

`redeye` recommends ignoring `.scratch/` and force-adds its own files.
The runner will do the same for the task file, and only the task file:
`git add -f` replaces today's refusal to run when git ignores it. An
ignored `edit` file is still refused.

## Non-goals

- Running several specs in one run.
- Blocking across specs. An escalated task in `auth` does not block a
  task in `billing` that uses the same file.
- Finding the old `.scratch/microtask/tasks.json`. It still runs with
  `--tasks`, or can be moved to the new layout.

## Approaches

- **Location.** `.scratch/microtask/<feature>/` needs no new ignore
  rules but separates tasks from their spec. `.scratch/<feature>/` with
  a bare `tasks.json` does not say which tool owns the file. Chosen by
  the user: `.scratch/<feature>/microtasks/`.
- **Several unfinished specs.** Running them all in turn suits overnight
  runs, but puts several features on one branch in an order nobody
  chose. Chosen by the user: pick one.
- **Ignored task file.** Refusing means nothing ignored is ever
  committed, but every repo then needs a `.gitignore` exception, and
  redeye's recommended setup fails without it. Force-adding works in
  both cases. The cost is that the file disappears from disk on a
  checkout of a branch without it. Proposed: force-add, to match
  `redeye`.

## Builder's calls

- The picker uses `@inquirer/prompts`, a new dependency that `redeye`
  already uses. It is passed in through `Io`, so tests need no terminal.
- Tests cover each way of choosing a file, two features with the same
  task id, and a run with `.scratch/` ignored. The tests that expect an
  ignored task file to be refused change to expect a commit.
- The README and `SKILL.md` are updated to match.
