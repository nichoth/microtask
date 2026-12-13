# 06: Update the skill and README

**What to build:** `/microtickets` writes each spec's tasks beside that
spec and tells the person how to run them, and the README describes the
finished behaviour.

**Blocked by:** 01, 02, 03, 04, 05

**Touches:** `skills/microtickets/SKILL.md`, `README.md`

**Status:** done

This ticket changes docs only. Do not write tests for it: the spec rules
out tests of the README or the skill's text. Check each item by reading.
Use `--` and `->` in the docs, never an em dash or an arrow character.

The skill:

- [x] A spec at `.scratch/<feature>/spec.md` uses that feature, and the
      tasks go to `.scratch/<feature>/microtasks/tasks.json`
- [x] For a spec anywhere else, or only in the conversation, the skill
      picks a short lowercase name with hyphens and shows it with the
      slices so the user can change it. It does not move the spec
- [x] It appends when the directory already belongs to the same spec,
      and asks when the name is used by a different one
- [x] Every `microtask` and `minitask` command it runs or suggests
      includes `--spec <feature>`
- [x] It stages the task file with `git add -f`, and no longer says that
      an ignore rule may not match the task file. The rule for ignored
      edit files stays
- [x] Its escalation steps use
      `.microtask/escalations/<feature>/<id>.md` and stage the task file
      with a forced add
- [x] The frontmatter description names the new location

The README:

- [x] It covers the new layout, `--spec`, how a spec is chosen with no
      flag, the picker, and the exit codes for each case
- [x] It gives the new note location and the `feature` log field, and
      says what happens for a `--tasks` file outside the layout
- [x] The section on keeping `.scratch/microtask/` out of the ignore
      rules is replaced by a short note on forced adds. The note says
      the task file disappears from disk on a checkout of a branch that
      does not have it
- [x] No reference to `.scratch/microtask/tasks.json` as the default is
      left in the README or the skill
