# 05: Pick a spec in the terminal

**What to build:** A person with several unfinished specs types
`microtask run` in a terminal and gets a picker that shows how many
tasks are pending and escalated in each. The one they choose runs. A
script with no terminal still gets the list and exit `1`.

**Blocked by:** 04

**Touches:** `package.json`, `package-lock.json`, `src/cli.ts` (`Io`,
`validateCommand`, `runCommand`), `src/start.ts` (`start`), the
selection module from ticket 02, `test/microtask.test.ts`,
`test/minitask.test.ts`

**Status:** done

Notes:

- Add `@inquirer/prompts` as a runtime dependency.
- The picker is an optional function on `Io` that takes the choices and
  the abort signal. `start` supplies it only when both standard input
  and standard output are terminals. When it is absent, `main` takes the
  no-terminal path from ticket 04. `main` never reads terminal state.
- The prompt reads Ctrl-C itself, so the run's abort signal may not fire.
  Handle both ways of interrupting it: the prompt's own exit, and the
  abort signal.
- The picker selects exactly one spec. Labels are the ones from ticket
  04.

- [x] With several unfinished specs and an injected picker, the picker
      is offered exactly the unfinished specs, sorted by name, including
      one with an invalid task file
- [x] The spec the picker returns is the one that runs, and the others
      are unchanged
- [x] `validate` uses the picker the same way
- [x] Choosing a spec with an invalid task file reports its problems and
      exits `1`
- [x] A picker interrupted by Ctrl-C exits `130` with no stack trace, no
      commit and no device request
- [x] A picker interrupted by the run's abort signal exits `130` and
      leaves no abort listeners on the signal
- [x] The picker is not called with `--spec`, with `--tasks`, or when
      fewer than two specs are unfinished
- [x] With no picker on `Io`, several unfinished specs still exit `1`
