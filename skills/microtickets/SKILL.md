---
name: microtickets
description: "Splits a spec into .scratch/<feature>/microtasks/tasks.json: scaffolds stubs and failing tests, then writes one task per function body, sized for a small local model."
disable-model-invocation: true
---

# microtask tickets

Turn a spec into tasks in the task file,
`.scratch/<feature>/microtasks/tasks.json`, the queue that `microtask`
and `minitask` run on a Tiiny device.

You are the planner. The device model has about 3B active parameters. It
sees one goal, a few files and the one file it may change, and it writes
code. It cannot design, explore or judge its own work: a check command
you write decides whether its change is right. The device runs one task
at a time, slowly, and a task it fails comes back to you as an
escalation.

So you do the design in code: types, signatures, wiring and tests. The
device fills in function bodies. A task is one function body in one
named file, with every decision already made. That is smaller than a
`ralph` story or a `to-tickets` slice. Slices exist only to agree the
breakdown with the user.

## Process

### 1. Read

Read the spec: the path passed as the argument, or the conversation.
Explore the target codebase: language, test runner, how tests are named
and run, module layout.

Name the feature. It decides where the tasks go:
`.scratch/<feature>/microtasks/tasks.json`. A spec at
`.scratch/<feature>/spec.md` uses that feature, so
`.scratch/rollout/billing/spec.md` is the feature `rollout/billing`.
For a spec anywhere else, or only in the conversation, pick a short
lowercase name with hyphens. The spec stays where it is.

If `.scratch/<feature>/` already exists, check whose it is, also after
the user changes the name. It belongs to this spec when this spec is
its `spec.md`, or its tasks build what this spec describes: read the
task file, and add the new tasks after the ones already there. When a
different spec uses the name, ask the user which name to use.

Done when you can name the feature and every file the spec touches.

### 2. Slice

Cut the work into small vertical slices, as `to-tickets` does: each a
narrow, complete path that can be verified on its own. Present them as
a numbered list with a title, what the slice delivers and the files it
touches. Show the feature name with the list, so the user can change
it. Ask whether the granularity is right and whether any slice should
be merged or split. Iterate until the user approves.

With the slices, give a first guess at the break-even (see "Break-even"
below): how many function bodies the device would write, and how long.
When the work is mostly design, wiring, tests or a few short functions,
say that the queue will likely cost more of your tokens than writing the
code yourself, and ask whether to go on.

The user reviews slices only. The tasks you derive from them come back
to the user only as the numbers of step 5.

### 3. Scaffold

For each slice, in order, write in code:

1. types and interfaces;
2. every new file, with each function stubbed at its exact signature and
   a body that throws `not implemented`;
3. imports, exports and wiring, so stubs are already called from where
   they will be used;
4. the tests, which fail against the stubs. Write each test as a
   top-level `test()` call, outside any `describe`, and start its name
   with its function's name and a colon (`parseSemver: invalid versions
   throw`), so the anchored name filter `^parseSemver:` selects exactly
   that function's tests.

Tests, types, config, docs and wiring are yours, never a task. Functions
that fail rule 7 below get their real body now.

Done when the project's type check passes and every stubbed function
has at least one test that fails because its stub throws.

### 4. Split

Make one task per stubbed function body. Group two functions in one task
only when neither can be tested alone. Order the tasks by the rules
below, then check every draft task against every rule.

### 5. Weigh

Work out the break-even for the drafted tasks, as "Break-even" below
describes, and tell the user the numbers and the verdict before you
write the task file:

```
3 tasks save about 1.2k output tokens. Handing them off costs about
14k (task file, about 7 turns at about 100k of context). Writing the
bodies myself is cheaper.
```

When the queue costs more, recommend writing the bodies yourself, and
do that unless the user chooses to queue anyway. Writing them yourself
means filling in the stubs and running the tests until they pass; there
is no task file and no step 6.

Done when the user has the numbers and the choice is made.

### 6. Validate

Append the tasks to the task file, then work through "Before
handing off".

## Task rules

1. One function body per task, about 40 lines of new code at most. The
   finished edit file, with every body in it written, stays under 150
   lines. Count your sketched bodies, not the stub file.
2. The goal names the function and its signature, states the behaviour
   with its edge cases and errors, and says to change only that
   function's body and leave the rest of the file as it is.
3. Context: the test file first, then at most two more files (the
   types, a module the function calls). Never the whole module tree.
4. The check runs this function's tests plus the tests of functions that
   earlier tasks finished in the same file, through the test runner's
   name filter, so a whole-file rewrite that breaks earlier work fails.
   It finishes in about 30 seconds and leaves no files behind that are
   not in `.gitignore`. Because the earlier functions are still stubs at
   planning time, their tests make the whole check fail; prove the new
   function's own tests fail with step 4 of "Before handing off".
5. Order: functions that others call come first (leaves before
   callers), and a slice's tasks come after its scaffold.
6. A task that cannot meet these rules is too big or not designed
   enough: split it further, or move more of the design into the
   scaffold.
7. Hand the device only functions that are cheap to specify. If stating
   a function's behaviour precisely takes about as many words as writing
   it (novel logic, many special cases, subtle control flow), write it
   yourself in the scaffold and make no task for it. The device gets work
   where a short goal and the tests produce much more code than they
   cost: parsers, mappers, validators, converters, ports, families of
   similar handlers. Otherwise you pay for the function twice: once in
   prose, and again when it escalates.

   The check: sketch the body, then draft the goal. Leaving out the two
   fixed sentences of rule 2 (what to implement, and what to leave
   alone), the goal must be about half the length of the sketch or
   less. A goal gets that short when something else carries the
   behaviour: a named format or standard, a sibling function to
   imitate, a source to port. If it is longer, write the body yourself.

Each function's tests include at least one that expects a value. A test
that only expects an error passes against a stub that throws, so it
proves nothing on its own.

## Break-even

The queue exists to save your tokens. The device's tokens are free, so
only yours count. The queue saves only the code the device types:
reading the codebase, the design, the scaffold and the tests cost the
same either way, so leave them out of both sides. Count in output
tokens.

Saved, per task:

- the sketched body minus its goal (rule 7 gives you both);
- the fix-and-retest turns you would expect to need for that body, at
  the turn cost below. The device makes them instead. For a body that
  passes rule 7 this is usually none.

A body that already exists, in the codebase or in your own drafts,
saves nothing: the device would only type it again. Keep it where it
is, and make no task for it.

Spent on the queue, once per batch:

- the task file's other fields, about 100 tokens a task;
- scaffold work that only the queue needs: code moved into new files
  for the device, or an existing body taken out so the device can write
  it again;
- the turns of "Before handing off": validate, commit, `--red`, the
  narrowed checks, amend, and often a second round. Count at least six.
  Every turn reads your whole context again from the cache, and a cached
  token costs about 1/50 of an output token, so a turn costs about your
  context size divided by 50. Estimate the context from what you have
  read this session: at 100k, six turns cost about 12k;
- escalations. An escalated task costs its goal, the escalation file and
  the body anyway, so it costs more than writing it directly. Count
  tasks near the rule 7 limit as likely escalations.

Spent writing directly: the bodies, and one test run that you already
make to check the scaffold.

The queue pays off when the saved total is larger than the spent total.
A few short bodies never get there: two 200-token bodies with 80-token
goals save about 250 tokens against more than 10k of hand-off. A large
batch of long bodies from short goals does: twenty 1500-token bodies
with 100-token goals save about 28k, against about 14k.

## The task file format

`.scratch/<feature>/microtasks/tasks.json`, from the repo root, is the
task file. Create the directory if it is missing. A `.gitignore` rule
may match it: the runner commits it with a forced add, and you must too
(`git add -f`). Each task has:

- `id`: unique, `[a-z0-9-]+`.
- `goal`: the instructions, per rule 2.
- `edit`: the one file the device writes.
- `context`: read-only files shown to the device.
- `check`: a shell command run from the repo root. Exit 0 is a pass.
- `status`: `pending` for new tasks. The runner sets `done` or
  `escalated`.

Validation enforces:

- `edit` and `context` paths are repo-relative, inside the repo, and
  never the task file, `.git/` or `.microtask/`.
- The `edit` file is not ignored by git (the runner must commit it),
  and no part of the `edit` path is a symlink. Symlinked `context`
  files are fine.
- Each context file exists, or is the `edit` file of an earlier task.
- The prompt fits the budget: system prompt, goal, context files and
  edit file together under about 24000 characters (6000 tokens).

When a function calls one that an earlier task writes, put that file in
`context`. The device sees the code it calls, and the runner skips the
task as blocked if the earlier task escalates. A pending task whose
`edit` or `context` file is the `edit` file of an escalated or blocked
task does not run, so one escalation blocks the whole chain built on it.

A top-level `options` object can override the runner defaults
(`attempts`, `temperature`, `maxTokens`, `timeout`, `checkTimeout`,
`promptBudget`, `extraBody`, `thinking`, `turns`). Leave it out unless
the user asks for one.

### Example

Two files, three tasks, and one function kept back. The scaffold:

```ts
// src/semver.ts
export interface SemVer {
    major:number
    minor:number
    patch:number
    prerelease:string[]
}

/** A SemVer 2.0.0 string as a SemVer. Build metadata is dropped. */
export function parseSemver (v:string):SemVer {
    throw new Error('not implemented')
}

/** -1, 0 or 1 by SemVer 2.0.0 precedence. */
export function compareSemver (a:string, b:string):number {
    throw new Error('not implemented')
}

export function formatSemver (v:SemVer):string {
    const core = `${v.major}.${v.minor}.${v.patch}`
    return v.prerelease.length ? `${core}-${v.prerelease.join('.')}` : core
}
```

```ts
// src/range.ts
import { compareSemver } from './semver.ts'

/** True when version meets every comparator in range. */
export function satisfies (version:string, range:string):boolean {
    throw new Error('not implemented')
}
```

`test/semver.test.ts` holds top-level tests named `parseSemver: ...`
and `compareSemver: ...`; `test/range.test.ts` holds tests named
`satisfies: ...`. Each function has a test that expects a value. The
task file:

```json
{
    "tasks": [
        {
            "id": "parse-semver",
            "goal": "Implement parseSemver(v:string):SemVer in src/semver.ts. Parse a SemVer 2.0.0 version: MAJOR.MINOR.PATCH, an optional -prerelease split on dots, and an optional +build, which is dropped. Throw an Error for anything SemVer 2.0.0 rejects, such as leading zeros or empty identifiers. Change only the body of parseSemver and leave the rest of the file as it is.",
            "edit": "src/semver.ts",
            "context": ["test/semver.test.ts"],
            "check": "node --test --test-name-pattern='^parseSemver:' test/semver.test.ts",
            "status": "pending"
        },
        {
            "id": "compare-semver",
            "goal": "Implement compareSemver(a:string, b:string):number in src/semver.ts. Return -1, 0 or 1 by SemVer 2.0.0 precedence, using parseSemver: major, minor and patch numerically; a prerelease is lower than its release; prerelease identifiers left to right, numeric ones numerically and below alphanumeric ones, which compare in ASCII order; a shorter list is lower when the rest is equal. Change only the body of compareSemver and leave the rest of the file as it is.",
            "edit": "src/semver.ts",
            "context": ["test/semver.test.ts"],
            "check": "node --test --test-name-pattern='^(parseSemver|compareSemver):' test/semver.test.ts",
            "status": "pending"
        },
        {
            "id": "satisfies",
            "goal": "Implement satisfies(version:string, range:string):boolean in src/range.ts. range is comparators split by single spaces: an operator (>=, <=, >, <, = or none, meaning =) and a version. Return true when version meets every one, using compareSemver. Throw an Error for an empty range; let compareSemver's errors through. Change only the body of satisfies and leave the rest of the file as it is.",
            "edit": "src/range.ts",
            "context": ["test/range.test.ts", "src/semver.ts"],
            "check": "node --test --test-name-pattern='^satisfies:' test/range.test.ts",
            "status": "pending"
        }
    ]
}
```

Why each function is a task or not (rule 7):

- `parseSemver`, task: "SemVer 2.0.0" names the grammar, so the goal
  states only the edges; the body is a long regex plus assembly.
- `compareSemver`, task: "SemVer 2.0.0 precedence" names about 20 lines
  of prerelease ordering.
- `formatSemver`, kept back: the body is two lines, shorter than any
  goal for it.
- `satisfies`, task: a family of five near-identical operator cases
  from two sentences.

What else makes it right:

- `parse-semver` comes first: `compareSemver` calls it.
- The `compare-semver` check also runs the `parseSemver` tests, so a
  rewrite of `src/semver.ts` that breaks `parseSemver` fails.
- `satisfies` lists `src/semver.ts` in `context`: the device sees
  `compareSemver`, and the task is blocked if either earlier task
  escalates.
- Every goal names one function and its signature, states its edge
  cases and errors, and fences the change to that body.

## Before handing off

1. Run `microtask validate --spec <feature>`. Fix every error and warning.
2. Commit the scaffold and the task file together, in one commit.
   Stage the task file with
   `git add -f .scratch/<feature>/microtasks/tasks.json`:
   a plain `git add` refuses it when `.scratch/` is ignored.
   `validate --red` needs a clean working tree.
3. Run `microtask validate --spec <feature> --red`. It runs each
   pending task's check
   against the stubs, and every check must fail. Act on each report:
   - `check already passes before the change`: the check proves
     nothing. Usually the name filter matches no tests (a filter that
     matches nothing exits 0), or the function has only error tests. Fix
     the test or the filter.
   - `not checked`: a context file does not exist yet. Scaffold it.
   - `checks left files behind`: a check wrote files. Add them to
     `.gitignore` or change the check.
4. For every task, run its check with the name filter narrowed to the
   task's own function:

   ```
   node --test --test-name-pattern='^compareSemver:' test/semver.test.ts
   ```

   It must exit non-zero, and its output must show at least one test
   run (`node --test` prints `tests 2`). `--red` cannot see this for a
   check that accumulates: the earlier functions' tests fail on their
   stubs and hide a filter that selects nothing, or tests that only
   expect errors.
5. Amend the commit with your fixes (`git add -f` for the task file
   again) and repeat steps 3 and 4 until both are
   clean.
6. Tell the user how many tasks are queued, and that
   `microtask run --spec <feature>` or `minitask run --spec <feature>`
   starts them.

## Finishing escalations

An escalated task leaves
`.microtask/escalations/<feature>/<id>.md` with the
goal, the files, the check, the device's last attempt and the check's
last output. The runner has already restored the edit file. To finish
it:

1. Read the escalation file and the files it names.
2. Write the function body until the check passes. Run the check
   yourself; set `done` only after it exits 0.
3. Set the task's `status` to `done` in the task file.
4. Commit the edit file and the task file together, staging the task
   file with `git add -f .scratch/<feature>/microtasks/tasks.json`.
   Tasks blocked behind it run on the next
   `microtask run --spec <feature>`.

If the cause was the task itself (a vague goal, a missing context file,
a weak test), fix the pending tasks that share the flaw before the next
run.
