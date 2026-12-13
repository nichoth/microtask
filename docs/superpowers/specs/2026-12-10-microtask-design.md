# microtask and minitask design

Date: 2026-12-10

## Intent

A Tiiny device on the desk can run 20-35B models, but used as a coding
agent (the Pi loop in `../ralph/ralph_tiiny.sh`) it is slow and weak. Each
turn sends tens of thousands of tokens of prompt, and the model has to
plan, remember, use tools and judge its own work. Small local models fail
at exactly those things.

`microtask` keeps the device busy on code work it can actually finish. A
strong model (Claude, or the user) splits a feature into micro-tasks. Each
task changes one file, and a shell command decides whether the change is
right. The device does one task at a time with a short prompt and no tools.
The runner checks the result, commits passes, retries failures with the
error output, and sets aside what it cannot do for the strong model or
the user.

The key trick: the planner writes the tests (the check) and the device
writes the code that makes them pass. The device never decides whether it
is done.

One package ships two commands that share everything except how a change
gets made:

- `microtask`: no harness. One request to the device, the whole file
  comes back, the runner writes it.
- `minitask`: Pi as the harness. Each attempt is a fresh Pi session in
  which the model can read files, edit the one file it may change, and
  run the task's check itself to iterate on the test output.

Both read the same task file, use the same validation, check, commit,
restore and escalation code, and write the same log. That lets the user
run one queue through each and compare pass rates and speed directly.

## Goals

1. Run a queue of code micro-tasks against a model loaded on the Tiiny,
   unattended, and leave a clean git history of passing changes.
2. Keep every prompt small (a few thousand tokens), so prefill stays fast.
3. Never commit a change whose check failed. Never mark a task done that
   did not pass.
4. Make failures cheap to pick up: each escalated task leaves a file that
   a strong model can read and finish.
5. Resume safely after a crash or Ctrl-C.
6. Show throughput, so the user can judge whether the device earns its
   place (attempts, seconds, tokens per second, per task and in total).

## Non-goals (v1)

1. `microtask`: no agent loop and no tool calls. One request in, one
   file out.
2. `microtask`: no diffs or search/replace edits. The model returns the
   whole file. (`minitask` uses Pi's own edit and write tools.)
3. No more than one file changed per task.
4. No automatic hand-off to a cloud model. Escalation writes a file and
   stops that branch of work.
5. No parallel requests to the device.
6. No device management: microtask does not load, unload or download
   models, like `ralph_tiiny.sh`.
7. Data/extraction tasks (JSON schema output). The core should not make
   them hard to add later, but v1 does not build them.
8. `minitask`: no shell access for the model. It gets no `bash` tool,
   only `read`, `edit`, `write` and `run_check` (see below).

## Anti-goals

1. A broken or half-written file left in the working tree after a failed
   attempt.
2. Prompts that grow attempt after attempt until they are slow again.
3. Any path where the model's own claim ("done", "tests pass") counts as
   success.
4. Writing outside the repository, or to the task file, `.git` or
   `.microtask`.

## Approaches

The main choice is how the model hands back its change.

1. **Whole-file replacement (chosen).** The model returns the complete
   new content of the one file in a single fenced code block. Small
   models do this reliably; there is nothing to match against. The cost
   is output tokens, so files must stay small (see Constraints). This is
   my call; the user picked "code tasks" and left the how to me.
2. Search/replace blocks (aider style). Cheaper output for large files,
   but small models often get the exact search text slightly wrong and
   the edit fails to apply.
3. Unified diffs. Small models are worst at these: line numbers and
   context lines drift.

Asking for JSON with the file content inside was also ruled out: escaping
code into a JSON string is a frequent small-model failure.

For the language: TypeScript on Node, matching `../ralph` (Node >= 22.18,
`@substrate-system/tapzero` tests, `newneostandard` ESLint config, `tsc`
type checking). Bash and jq (as in `ralph_tiiny.sh`) would be harder to
test for this much logic.

## How it works

### Task file

`microtask.tasks.json` at the root of the target repository (path
overridable with `--tasks`). The planner writes it; the runner only ever
changes each task's `status`.

```json
{
    "tasks": [
        {
            "id": "slugify",
            "goal": "Implement slugify(s) so the tests pass. Lowercase, ...",
            "edit": "src/slug.ts",
            "context": ["src/types.ts", "test/slug.test.ts"],
            "check": "node --test test/slug.test.ts",
            "status": "pending"
        }
    ]
}
```

- `id`: unique, `[a-z0-9-]+`.
- `goal`: short plain-language instructions.
- `edit`: the one file the model writes. It may not exist yet.
- `context`: read-only files shown to the model (usually the test, and
  the types or modules it calls). Optional. Each must exist before the
  run, or be the `edit` file of an earlier task in the file.
- `check`: a shell command run from the repo root. Exit 0 means pass.
- `status`: `pending`, `done` or `escalated`. Missing means `pending`.

There is no dependency graph. The device runs one task at a time, so a
graph would buy no parallelism; the order of the task file is the only
sequencing, and the planner writes tasks in the order they must run.

One rule stands in for dependencies, worked out from paths alone: a
pending task whose `edit` or `context` file is the `edit` file of an
escalated task is skipped and reported as blocked, since it would be
built on code that does not work. Blocked tasks stay `pending`. Once the
escalated task is finished by hand and set to `done`, the next run picks
them up. (My call; it saves the device from burning attempts on tasks
that cannot pass.)

### One task, step by step

1. Build the prompt: a fixed system prompt (identical for every task, so
   the server can reuse its cache), then the goal, each context file, the
   current content of the edit file (or a note that it is new), and the
   rule to reply with exactly one fenced code block holding the whole
   file.
2. On a retry, add the previous attempt's code and the last 60 lines of
   its check output. Only the most recent failure is included, so the
   prompt never grows past one extra attempt.
3. Send `POST {baseUrl}/chat/completions` (OpenAI-compatible) with the
   model, temperature, max output tokens, a timeout, and any extra body
   fields from `options.extraBody` (for example a switch that turns a
   model's thinking off). Thinking is left at the server default unless
   `extraBody` says otherwise.
4. Read only the reply's `content`: ignore `reasoning_content` and strip
   any `<think>...</think>` block. Take the content of the last fenced
   code block. No block, an empty one, or a reply cut off by the token
   limit (`finish_reason: "length"`) is a failed attempt ("format error")
   and costs an attempt. Tokens per second uses `usage.completion_tokens`,
   which includes thinking tokens on most servers; the log records
   whatever the server reports.
5. Before writing, record the attempt in `.microtask/attempt.json`: the
   edit path and its original content, or that it was new. Then write the
   file and run `check` with a timeout.
6. After the check, compare `git status` with the state before the
   attempt. Any change outside the edit file and `.microtask/` (a check
   that wrote build output, rewrote a lockfile, updated snapshots) stops
   the whole run with exit 1 and lists the files. The runner restores
   the edit file but never cleans or reverts other files: that is for the
   user, and usually means a missing `.gitignore` entry.
7. Pass: stage the edit file and the task file (status `done`), commit
   `microtask: <id>`, remove `attempt.json`, move on. If the commit fails
   (for example a pre-commit hook rejects it), stop the run with exit 1
   and leave the change staged for the user to look at.
8. Fail: put the file back exactly as it was (or delete it if it was
   new), remove `attempt.json`, then retry. Default 3 attempts.
9. Still failing: set status `escalated`, commit only the task file
   change, and write `.microtask/escalations/<id>.md` with the goal, the
   files involved, the last attempt's code and the last check output.
   That file is written so Claude can finish the task from it alone.

### Before running

Preflight checks, each with a clear message and non-zero exit:

1. Inside a git repository, and the working tree is clean apart from
   ignored files. (So "put the file back" and commits never mix with the
   user's own edits.)
2. The task file parses and passes validation (below).
3. `TIINY_API_KEY` is set. It is sent as the bearer token and never
   printed or logged.
4. The endpoint answers `GET /models`, and the model is chosen: `--model`
   if given (and it must be listed), otherwise the single model listed.
   None, or several without `--model`, is an error that prints the ids.
   Whether the Tiiny lists only loaded models or its whole catalog here
   is not yet known (no model was loaded when this was written). If it
   lists the catalog, `--model` is simply always needed; the runner does
   not shell out to the `tiiny` CLI. Check this on the first live run.
5. No `.microtask/attempt.json` is left from a crash. If one is, the
   runner first restores the file it names (puts back the original or
   deletes the new file), says so, and then does the clean-tree check.

Endpoint: `TIINY_BASE_URL` if set, otherwise `http://<deviceAddress>/v1`
from `~/.local/tiiny/config.json`, the same rule as `ralph_tiiny.sh`.

### Validation (`microtask validate`)

Checks the task file without calling the model: shape and types, unique
ids, `edit` and `context` paths inside the repo and not the task file,
`.git` or `.microtask`, context files exist (or are the `edit` file of an
earlier task, as above), and an estimated
prompt size (characters / 4) under a budget (default 6000 tokens). Files
that do not exist yet are left out of the estimate, and `run` checks the
budget again with real files just before each task, escalating a task
that is over it without calling the model. It also warns when an edit
file is over 300 lines.

With `--red`, it runs the check of each pending task whose context files
all exist and warns about any that already pass: a check that passes
before the change proves nothing. Tasks whose context files do not exist
yet are reported as not checked. `--red` follows the same rule as `run` about
files a check leaves behind.

### Output and records

- The terminal shows one line per attempt (task, attempt, seconds, output
  tokens, tokens per second, pass/fail and why) and a summary table at
  the end.
- `.microtask/log.jsonl` gets one record per attempt with the same
  fields plus the check's exit code. It never contains the API key.
- The runner does not edit `.gitignore`. Escalation files and the log
  live in `.microtask/`, and the user decides whether to commit them. The
  runner only ever stages the edit file and the task file. Preflight's
  clean-tree check ignores `.microtask/`.

Exit codes: 0 when every task is done; 1 for preflight or validation
errors; 2 when the queue ends with escalated or blocked tasks; 3 when the
device cannot be reached; 130 on Ctrl-C.

### Device errors are not attempts

A failure to reach the device (connection refused, DNS failure, a non-2xx
HTTP status, or Pi reporting a provider error of that kind) is not the
model's fault. It does not cost an attempt. The runner restores the edit
file, leaves the task `pending`, and stops the run with exit 3, so a
device that drops off the network does not escalate the whole queue.

A timeout (`microtask`'s request timeout, `minitask`'s session timeout)
and any Pi error are ambiguous: the device may have gone away, or the
model may just be slow or confused. In those cases the runner probes
`GET /models` with a 5 s timeout. If the probe fails, it is a device
error as above. If it succeeds, it is a failed attempt (`timeout` or
`harness-error`). Pi's own automatic retries are left on; the probe runs
after Pi gives up. (My calls, added while designing `minitask`; they
apply to both commands.)

### Interruption and resume

On Ctrl-C the runner restores the file being edited, writes nothing
further and exits 130. After a hard crash, `attempt.json` lets the next
run restore the file (see Before running). Because status is committed
with each task, rerunning `microtask run` continues from the next
pending task.

### CLI

```
microtask run [--tasks FILE] [--model ID] [--attempts N]
               [--only ID] [--timeout SECONDS]
microtask validate [--tasks FILE] [--red]

minitask run [--tasks FILE] [--model ID] [--attempts N]
              [--only ID] [--timeout SECONDS] [--turns N]
minitask validate [--tasks FILE] [--red]
```

`validate` is the same code under both names. Both commands are `bin`
entries of the one package.

Defaults (overridable in the task file under a top-level `"options"`
object, and by flags): attempts 3, temperature 0.2, max output tokens
16384 (room for thinking plus a whole file), request timeout 600 s,
check timeout 120 s, prompt budget 6000 tokens, `extraBody` empty.

`minitask` differs in these defaults: attempts 2 (each session can
already iterate against the check), turns per session 20, and
`--timeout` is the whole session's wall-clock limit, default 900 s.
Temperature, max output tokens and `extraBody` apply to `minitask`
too, through the extension (below), so the two commands send the device
the same settings. `minitask` also takes `options.thinking` (passed to
Pi's `--thinking`, unset by default).

## minitask: Pi as the harness

Everything in "How it works" applies, except steps 1 to 4 of "One task,
step by step", which become a Pi session.

### One attempt

1. The shared core writes `.microtask/attempt.json` before calling
   either worker (for `microtask` this moves it from after the reply to
   before the request; nothing changes the file in between). Pi may write
   the edit file at any point in the session.
2. Write a temporary Pi extension to the OS temp directory (removed
   afterwards, as in `../ralph/ralph_tiiny.sh`). It:
   - registers a `tiiny` provider with the chosen endpoint and model, the
     bearer token read from `TIINY_API_KEY` by Pi (the extension holds the
     variable name, never the value);
   - registers a `run_check` tool with no parameters. It runs the task's
     `check` from the repo root with the check timeout and returns the
     exit code and the last 60 lines of output;
   - blocks, through the `tool_call` event, any `write` or `edit` whose
     resolved path is not the task's `edit` file, and any `read` outside
     the repository, with a short reason the model can see;
   - aborts the session when the turn cap is reached;
   - in `before_provider_request`, sets temperature and the output token
     limit on the payload and merges `options.extraBody` into it;
   - declares the model with a 65536-token context window and
     `reasoning: true` only when `options.thinking` is set. The prompt
     budget keeps the first turn far below that; the window only bounds
     how long a session can grow before Pi compacts it.
3. Run Pi once, non-interactive, isolated from the user's Pi setup:
   `pi -p --mode json --no-session --no-context-files --no-skills
   --no-extensions --no-mcp --no-prompt-templates --offline
   -e <extension> --model tiiny/<id> --tools read,edit,write,run_check
   --system-prompt <minitask system prompt>`, plus `--thinking` if
   set. The task prompt goes in on stdin. Pi's working directory is the
   repository root, so relative paths in tool calls resolve there.
4. The task prompt has the same parts as `microtask`'s (goal, context
   files inlined, the current edit file, and on a retry the failed
   attempt's code and the last 60 lines of the runner's own check
   output), so the prompt budget and the comparison stay the same. The
   runner reads the failed code from the edit file after the check and
   before restoring it. It tells the model to change only the edit
   file, to use `run_check`, and to stop once the check passes or it
   cannot make progress. The system prompt replaces Pi's default and is
   a few lines long, the same for every task.
5. The session ends when the model stops, the turn cap or the session
   timeout is hit, or Pi fails. However it ends, the runner then runs the
   check itself and continues from step 6 of "One task, step by step"
   (stray files, pass and commit, or fail and restore). What the model
   said, and whether its own `run_check` passed, count for nothing.
6. A non-zero Pi exit or a Pi error that is not a device error is a
   failed attempt ("harness error"), recorded with Pi's message.

Because writes are limited to the edit file, any other change in the
working tree came from a check (the model's `run_check` calls included),
and the stray-file rule applies unchanged.

### Records

From Pi's JSON events the runner records, per attempt: turns used, how
the session ended (`stop`, `turn-cap`, `timeout`, `harness-error`), the
number of `run_check` calls, output tokens summed from each assistant
`message_end` usage, and seconds. Records in `.microtask/log.jsonl` and
escalation files gain a `runner` field (`microtask` or `minitask`).

### Risks to check first

- The design relies on Pi extension features documented for Pi 1.6.1:
  `pi.registerTool()`, blocking in `tool_call`, and payload changes in
  `before_provider_request`. Pi maps `typebox` imports to its own copy,
  so a tool schema should load from the temp directory, but this is
  unverified. The first build step is a spike that loads such an
  extension and runs one session against the fake server. If any of
  these features does not work, the build stops and the question goes
  back to the user. There is no fallback to giving the model `bash`.
- Pi's own system prompt is replaced, so its tool descriptions still need
  to reach the model. Confirm in the spike that the tool list is sent
  with `--system-prompt` set.
- Preflight for `minitask` adds: `pi` is on `PATH` and `pi --version`
  runs.

### Comparing the two

Both commands share `status` in the task file, so a queue finished by one
has nothing left for the other. To compare, run the same planned queue on
two branches (one per command) from the same starting commit, then read
the two logs. The runner does not automate this in v1.

## The planning skill: `microtickets`

The package ships a Claude Code skill at
`skills/microtickets/SKILL.md` that turns a spec into a task file.
The README says how to install it (symlink the folder into
`~/.claude/skills/`). It replaces the `PLANNING.md` guide in earlier
drafts. It is used by Claude, never by the device.

It draws on two existing skills and goes further than both:
`../ralph/skills/ralph` sizes a story to one context window of a strong
agent, and `../redeye/src/skills/to-tickets` cuts vertical slices
through every layer and avoids naming files. A small model can do
neither. A microtask task is one function in one named file, with every
design decision already made.

### Process

1. **Read** the spec (a path passed as the argument, or the conversation)
   and explore the target codebase.
2. **Slice** the work into small vertical slices, as `to-tickets` does,
   and present them as a numbered list. Iterate with the user until the
   slices are approved. This is the only point where the user reviews
   the breakdown; the many micro-tasks that follow are not quizzed one
   by one.
3. **Scaffold** each slice, in order. Claude does all the design work in
   code and commits it:
   - types and interfaces;
   - every new file, with each function stubbed at its exact signature
     and a body that throws "not implemented";
   - imports, exports and wiring, so stubs are already called from where
     they will be used;
   - the tests, which fail against the stubs.
   Tests, types, config, docs and wiring are Claude's job, never a task.
4. **Split** each slice into tasks, one per function body. Group two
   functions in one task only when neither can be tested alone.
5. **Validate**: append the tasks to `microtask.tasks.json`, run
   `microtask validate --red`, fix what it reports, and commit the task
   file with the scaffold.

### Task rules

1. One function body per task, about 40 lines of new code at most. The
   edit file stays under 150 lines.
2. The goal names the function and its signature, states the behaviour
   with edge cases and errors, and says to change only that function's
   body and leave the rest of the file as it is.
3. Context: the test file first, then at most two more files (the types,
   a module the function calls). Never the whole module tree.
4. The check runs this function's tests plus the tests of functions that
   earlier tasks finished in the same file (through the test runner's
   name filter), so a whole-file rewrite that breaks earlier work fails.
   It must finish in about 30 seconds and leave no files behind that are
   not in `.gitignore`.
5. Order: functions that others call come first (leaves before callers),
   and a slice's tasks come after its scaffold.
6. If a task cannot meet these rules, it is too big or not designed
   enough: split it further, or move more of the design into the
   scaffold.
7. Only hand the device functions that are cheap to specify. If stating
   a function's behaviour precisely would take about as many words as
   writing it (novel logic, many special cases, subtle control flow),
   Claude writes it in the scaffold and makes no task for it. The
   device gets work where a short goal and the tests produce much more
   code than they cost: parsers, mappers, validators, converters, ports,
   families of similar handlers. Otherwise Claude pays for the function
   twice, once in prose and again if it escalates.

### Finishing escalations

The skill also tells Claude how to finish a task from its file in
`.microtask/escalations/`: make the check pass, set the task's status
to `done`, and commit both, so the blocked tasks behind it run next
time.

## Constraints

- Node >= 22.18, run as plain TypeScript with type stripping, as in
  `../ralph`. Zero runtime dependencies (built-in `fetch`,
  `child_process`, `fs`).
- Code style from the user's global rules: no spaces after type-annotation
  colons, 80 columns, the ternary style shown there.
- Tests run offline: a fake OpenAI-compatible HTTP server and temporary
  git repositories. No device needed. Live use is checked by hand.
- Do not write tests that assert on exact message text.

## README

The README covers what the two commands are for, the task file, the
skill and how to install it, and a quick start. It includes this table
comparing the two commands:

| | `microtask` | `minitask` |
|---|---|---|
| Harness | none | Pi |
| One attempt | one HTTP request to the device | one Pi session, up to 20 turns |
| How the code changes | the model replies with the whole file, and the runner writes it | the model edits the file with Pi's tools |
| Can the model run the test? | no, it only sees results on the next retry | yes, through `run_check`, and it can iterate within a session |
| Default attempts | 3 | 2 |

followed by the list of what both share: the task file, `validate`, the
runner's own check after each attempt, commit or restore, escalation
notes and the log.

## Left to the builder

- Module layout, within this split: a shared core (task file,
  validation, prompt parts, `attempt.json`, check, git, restore,
  escalation, log, the `/models` probe) and two workers with one
  interface. A worker receives the task and the prompt parts, leaves the
  edit file in its new state (or untouched), and returns an outcome of
  `changed`, `format-error`, `timeout`, `harness-error` or
  `device-error`, with its stats and a message. The core owns
  everything after that: the probe, the check, commit or restore, and
  exit 3.
- How the CLI is exposed (`bin` entries, `npm link`).
- Exact wording of both system prompts and of the skill, within the
  process and rules above.
- How the prompt-size estimate is computed, within "about characters / 4".
- Formatting of the terminal output.
