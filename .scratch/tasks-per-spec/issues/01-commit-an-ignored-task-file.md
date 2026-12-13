# 01: Commit an ignored task file

**What to build:** A person who ignores `.scratch/`, as `redeye`
recommends, can run `microtask` and `minitask` with no extra ignore
rules. The runner commits the task file even though git ignores it. An
ignored edit file is still refused.

**Blocked by:** None (can start immediately)

**Touches:** `src/cli.ts` (`taskPath`), `src/core/git.ts`
(`commitPaths`), `src/core/runner.ts` (`commitPass`, `escalate`),
`test/microtask.test.ts`, `test/repo.test.ts`

**Status:** done

Notes:

- Remove the ignore check on the task file only. `isIgnored` stays,
  because `validateTasks` uses it for edit files.
- Only the task file gets a forced add. The edit file is staged by a
  normal add. When an add or the commit fails, the message must still
  say truthfully whether the change was left staged.
- An ignored task file that was never committed does not show up as a
  change, so the clean-tree check passes and the first commit adds it.
- The existing test `an ignored task file is refused, tracked or not`
  changes to expect a commit.
- Leave the README and the skill alone. Ticket 06 covers them.

- [x] With `.scratch/` ignored and the task file never committed, `run`
      exits `0`, the task is `done`, and the pass commit contains both
      the edit file and the task file
- [x] With `.scratch/` ignored and the task file already tracked, `run`
      gives the same result
- [x] With `.scratch/` ignored, a task that escalates leaves a commit
      that contains the task file with status `escalated`
- [x] With `.scratch/` ignored, `validate` exits `0` for a valid file
- [x] An ignored edit file, tracked or not, still makes `run` and
      `validate` exit `1` with no commit and no device request
