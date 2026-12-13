# 02: Choose a spec with `--spec <feature>`

**What to build:** A person with several specs chooses one by name.
`microtask run --spec auth` runs the tasks in
`.scratch/auth/microtasks/tasks.json` and nothing else. The flag works
on `run` and `validate`, in both runners.

**Blocked by:** None (can start immediately)

**Touches:** `src/cli.ts` (`cli`, `Parsed`, `toParsed`, `taskPath`,
`validateCommand`, `runCommand`), a new selection module such as
`src/core/select.ts`, `test/microtask.test.ts`, `test/minitask.test.ts`

**Status:** done

Notes:

- Put the selection in one module, used by `run` and `validate` in both
  runners. It returns either a task file with its optional feature name,
  or a message and an exit code. Tickets 03, 04 and 05 build on it.
- `--spec` resolves from the repo root, whatever the current directory.
  `--tasks` is unchanged and resolves from the current directory.
- The checks on the task file's location stay: inside the repository,
  outside `.git` and `.microtask`, after resolving symlinks.
- With neither flag, keep the old default path for now. Ticket 04
  replaces it.

- [x] With two features, `run --spec <feature>` finishes that feature's
      tasks and leaves the other feature's task file unchanged
- [x] `run --spec rollout/billing` runs the nested feature's tasks
- [x] `--spec` gives the same result from a subdirectory of the repo
- [x] `validate --spec <feature>` exits `0` for a valid file and `1` for
      an invalid one, whatever state the other features are in
- [x] `--spec` with an empty name, an absolute path, or a name that
      leaves `.scratch/` exits `1` on `run` and `validate`, with no
      commit and no device request
- [x] `--spec` together with `--tasks` exits `1` on `run` and
      `validate`, with no commit and no device request
- [x] `--spec` naming a feature with no task file exits `1`
- [x] `minitask run --spec <feature>` runs that feature's tasks
- [x] `--tasks <file>` still runs a file outside the standard layout
