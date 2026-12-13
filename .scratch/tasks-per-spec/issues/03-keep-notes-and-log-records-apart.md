# 03: Keep notes and log records apart by feature

**What to build:** Two specs can use the same task id without their
escalation notes overwriting each other, and each log record names the
feature it belongs to.

**Blocked by:** 02

**Touches:** the selection module from ticket 02, `src/cli.ts`
(`runCommand`), `src/core/runner.ts` (`RunContext`, `escalate`,
`record`), `src/core/escalate.ts` (`writeEscalation`),
`src/core/types.ts` (`LogRecord`), `test/microtask.test.ts`

**Status:** done

Notes:

- Derive the feature name from the task file's resolved path, not from
  the flag that chose it. A path that matches
  `.scratch/<feature>/microtasks/tasks.json` has a feature. Any other
  path has none.
- Notes go to `.microtask/escalations/<feature>/<id>.md`. Without a
  feature they stay at `.microtask/escalations/<id>.md`.
- `feature` is optional on `LogRecord`. Omit the field when there is no
  feature.

- [x] Two features with the same task id, both escalated, leave two
      notes, one under each feature's directory, each with its own goal
- [x] The log records of those two runs carry the two different
      `feature` values
- [x] A nested feature's note lands under its full name, such as
      `.microtask/escalations/rollout/billing/<id>.md`
- [x] `--tasks .scratch/auth/microtasks/tasks.json` and `--spec auth`
      give the same note location and the same `feature` value
- [x] An escalated task from a `--tasks` file outside the layout leaves
      its note at `.microtask/escalations/<id>.md`, and its log records
      have no `feature` field
