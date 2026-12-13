# 04: Find the unfinished spec when no flag is given

**What to build:** A person with one unfinished spec types
`microtask run` and it uses that spec and prints its name. With several,
the CLI lists them and asks for `--spec`. When everything is done it
says so and exits `0`. The old default file,
`.scratch/microtask/tasks.json`, is no longer looked for.

**Blocked by:** 02

**Touches:** the selection module from ticket 02, `src/cli.ts`
(`TASKS_FILE`, `TASKS_OPTION`, `validateCommand`, `runCommand`),
`test/microtask.test.ts`, `test/minitask.test.ts`,
`test/signals.test.ts`, `test/tiiny-live.test.ts`,
`test/pi-live.test.ts`

**Status:** done

With neither `--spec` nor `--tasks`, on `run` and `validate`:

| Found | Result |
| --- | --- |
| No task files | Say so, exit `1` |
| Task files, none unfinished | Say so, exit `0` |
| One unfinished | Print `Using spec: <feature>`, continue |
| Several unfinished | List them, ask for `--spec`, exit `1` |

Notes:

- Look at the direct children of `.scratch/` that hold a
  `microtasks/tasks.json`, sorted by name. Nested features are reached
  only through `--spec`.
- A spec is unfinished when at least one task is not `done`, so
  escalated tasks keep it in the list. A file that cannot be parsed or
  is not a valid task file counts as unfinished. An empty task list
  counts as finished.
- List entries look like `auth (3 pending, 1 escalated)`, or
  `auth (invalid task file)`. Ticket 05 uses the same labels in the
  picker.
- Suites that use the old default path move to the new layout.
  `test/pi-live.test.ts` writes `.scratch/minitask/tasks.json`, which no
  default has ever read, so its full-CLI test cannot find its task file
  today. Move it too.
- The two live suites need hardware or the real Pi. Update them, and say
  in the ticket comments if they were not run.

- [x] With no task files, `run` and `validate` exit `1`
- [x] With only finished specs, `run` and `validate` exit `0` with no
      device request
- [x] A spec with an empty task list counts as finished
- [x] With one unfinished spec among finished ones, `run` runs that
      spec's tasks and its output names the feature
- [x] A spec whose only tasks left are escalated is still selected, and
      `run` exits `2`
- [x] With several unfinished specs, `run` and `validate` exit `1`, name
      every unfinished spec and no finished one, and make no commit and
      no device request
- [x] An invalid task file beside one unfinished spec counts as a second
      unfinished spec, so `run` exits `1` and lists both
- [x] When the only unfinished spec has an invalid task file, its
      problems are reported and `run` exits `1`
- [x] A nested feature is not found without `--spec`
- [x] An old `.scratch/microtask/tasks.json` is not found by default and
      still runs with `--tasks`
