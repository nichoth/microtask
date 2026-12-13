# microtask and minitask Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One npm package with two commands that run a queue of
one-function coding tasks against a model on a Tiiny device:
`microtask` (no harness) and `minitask` (Pi as harness). The package
also has a planning skill, a README, and a script to measure Claude's
token use, followed by a measured trial in `../microtags`.

**Architecture:** A shared core loads the task file and validates it. It
also builds prompts, runs checks, uses git to commit or restore, and
writes escalations and the log. Two workers implement one interface: the
completion worker sends one HTTP request, and the Pi worker runs one Pi
session through a generated extension. The core decides pass or fail and
never trusts the model.

**Tech Stack:** TypeScript, Node built-ins only at runtime (`fetch`,
`node:child_process`, `node:fs`, `node:util` `parseArgs`). Build and test
use the repo's existing tools: esbuild, tsc, eslint and
`@substrate-system/tapzero`.

**Spec:** `docs/superpowers/specs/2026-12-10-microtask-design.md`.
Read it before starting any task; this plan argues from it.

## Global Constraints

- Follow the repo's existing scaffold, which overrides the spec's
  "Node >= 22.18, no build step": `engines.node >=24`, entries are
  `src/microtask.ts` and `src/minitask.ts`, built by `npm run build` to
  `dist/microtask.js` and `dist/minitask.js` (the `bin` entries).
- Zero runtime dependencies. Dev dependencies may be added only where a
  task says so.
- Tests are `test/*.test.ts`, run by `npm test` (`scripts/test.sh`
  bundles each with esbuild and runs it under a private `TMPDIR`, with
  global git config hidden). Test repos must set `user.name` and
  `user.email` locally.
- Tests never contact the device or a real model. The one exception is
  `test/pi-live.test.ts`, which runs real `pi` against a fake server and
  skips itself unless `MINITASK_PI_LIVE=1`.
- Do not assert on exact message text, HTML or CSS. Assert on exit codes,
  files, git history, task statuses and log record fields.
- Style: no space after a type-annotation colon (`x:string`), no spaces
  around `|` in types, 80 columns, 4-space indent, the ternary style from
  the user's global rules. Run `npm run lint`. Never change
  `eslint.config.js`.
- No em dashes and no `→` in docs or comments: use `--` and `->`.
- `TIINY_API_KEY` is never printed, logged, written to a file or put in
  argv.
- Exit codes: 0 all done, 1 preflight, validation, stray files or a
  rejected commit, 2 escalated or blocked tasks remain, 3 device
  unreachable, 130 interrupted.
- Defaults: attempts 3 (minitask 2), temperature 0.2, max output tokens
  16384, request timeout 600 s (minitask: session timeout 900 s), check
  timeout 120 s, prompt budget 6000 tokens, turns 20 (minitask only),
  `extraBody` `{}`, thinking unset, retry output tail 60 lines, probe
  timeout 5 s, edit-file warning above 300 lines.

## Review Focus

1. A file whose own content contains a ``` fence (a Markdown file, a
   template string) must come back intact from the completion worker. The
   extractor must honour fence length. Test in Task 6.
2. An `edit` path that goes outside the repo through a symlinked
   directory must be rejected by validation, not just `../` paths. Test
   in Task 5.
3. A check that hangs and leaves child processes (`sleep 60 &`) must be
   killed as a whole process group at the check timeout, and the run must
   go on. Test in Task 3.
4. A Tiiny model id containing a slash (`ornith-ai/Ornith-1.5-35B-A3B-
   Turbo`) must reach Pi intact. Pass `--provider tiiny --model <id>`,
   never `tiiny/<id>`. Test in Task 9 (argv) and Task 1 (live).
5. Running either command from a subdirectory of the repo must resolve
   the task file and task paths against the repo root. Test in Task 8.

---

## File map

```
src/
  microtask.ts          entry: main('microtask', ...)
  minitask.ts           entry: main('minitask', ...)
  cli.ts                 argv parsing, preflight, validate/run dispatch
  core/
    types.ts             shared types (below)
    tasks.ts             load task file, set status
    settings.ts          defaults per runner, merge file options and flags
    prompt.ts            prompt parts, rendering, system prompts, estimate
    paths.ts             repo-relative path safety
    git.ts               repo root, dirty paths, commit
    check.ts             run a check with timeout and process-group kill
    attempt.ts           attempt.json, restore, crash recovery
    validate.ts          static validation and --red
    device.ts            endpoint, model list, choose model, probe
    log.ts               log.jsonl, terminal lines, summary
    escalate.ts          escalation notes
    runner.ts            the queue loop
  workers/
    completion.ts        microtask worker and code extraction
    pi.ts                minitask worker: args, spawn, event parsing
    pi-extension.ts      extension source and its config type
test/
  helpers/fake-openai.ts fake OpenAI-compatible server (JSON and SSE)
  helpers/repo.ts        temp git repo builder
  helpers/fake-pi.ts     scriptable fake `pi` executable
  *.test.ts              one suite per task below
skills/microtickets/SKILL.md
scripts/claude-usage.ts  sums Claude Code transcript token usage
README.md
```

### Shared types (`src/core/types.ts`)

Every later task uses these names exactly.

```ts
export type RunnerName = 'microtask'|'minitask'
export type TaskStatus = 'pending'|'done'|'escalated'

export interface Task {
    id:string
    goal:string
    edit:string          // repo-relative
    context:string[]     // repo-relative, [] when absent
    check:string
    status:TaskStatus    // 'pending' when absent in the file
}

export interface FileOptions {
    attempts?:number
    temperature?:number
    maxTokens?:number
    timeout?:number        // seconds
    checkTimeout?:number   // seconds
    promptBudget?:number   // tokens
    extraBody?:Record<string, unknown>
    thinking?:string
    turns?:number
}

export interface TaskFile {
    path:string            // absolute
    tasks:Task[]
    options:FileOptions
}

export interface Settings {
    attempts:number
    temperature:number
    maxTokens:number
    timeoutMs:number
    checkTimeoutMs:number
    promptBudget:number
    extraBody:Record<string, unknown>
    thinking:string|null
    turns:number
}

export interface Device { baseUrl:string, apiKey:string }

export interface FileSnap { path:string, content:string|null }
export interface LastFailure { code:string|null, output:string }
export interface PromptParts {
    goal:string
    edit:FileSnap
    context:FileSnap[]
    last:LastFailure|null
}

export type WorkerKind =
    'finished'|'format-error'|'timeout'|'harness-error'|'device-error'
export type SessionEnd = 'stop'|'turn-cap'|'timeout'|'harness-error'

export interface AttemptStats {
    seconds:number
    outputTokens:number|null
    turns?:number
    sessionEnd?:SessionEnd
    runChecks?:number
}

export interface WorkerResult {
    kind:WorkerKind
    stats:AttemptStats
    message:string
}

export interface WorkerInput {
    root:string
    task:Task
    parts:PromptParts
    model:string
    device:Device
    settings:Settings
    signal:AbortSignal
}

export interface Worker {
    runner:RunnerName
    attempt(input:WorkerInput):Promise<WorkerResult>
}

export interface LogRecord {
    time:string
    runner:RunnerName
    task:string
    attempt:number
    seconds:number
    outputTokens:number|null
    tokensPerSecond:number|null
    result:'pass'|'fail'|'device-error'|'over-budget'
    reason:string          // worker kind, or 'check-failed'
    checkExit:number|null
    turns?:number
    sessionEnd?:SessionEnd
    runChecks?:number
}
```

One deviation from the spec's wording: the spec's worker outcome
`changed` is `finished` here. The core decides whether the file changed
by comparing its content with `attempt.json`, so a worker only reports
how it ended.

---

## Phase 1: build

### Task 1: Test helpers and the Pi spike

This task tests the spec's riskiest assumptions before anything depends
on them. **If any assertion in the live test fails, stop and report to
the user. Do not work around it** (spec: "There is no fallback to giving
the model `bash`").

**Files:**
- Create: `src/core/types.ts` (as above)
- Create: `test/helpers/fake-openai.ts`, `test/helpers/repo.ts`
- Create: `test/pi-live.test.ts`
- Modify: `scripts/test.sh`, so that arguments, when given, replace the
  `test/*.test.ts` list (`bash scripts/test.sh test/x.test.ts`)

**Interfaces:**
- Produces:
  - `startFakeOpenAI(opts:{models:string[], replies:FakeReply[]}):`
    `Promise<FakeServer>`
  - `FakeReply = { status?:number, content?:string, finishReason?:string,`
    `completionTokens?:number, delayMs?:number,`
    `toolCall?:{ name:string, args:object } }`
  - `FakeServer = { baseUrl:string, requests:any[], close():Promise<void> }`.
    `baseUrl` ends in `/v1`. `GET /v1/models` returns
    `{ data:[{ id }] }`. `POST /v1/chat/completions` pops the next reply
    and answers as JSON, or as OpenAI-style SSE chunks ending in
    `data: [DONE]` when the body has `stream:true`. It records every
    request body. With no replies left, it returns 500.
  - `makeRepo(files:Record<string, string>):string`: temp dir, `git init`,
    local user name and email, writes files, makes one commit, returns
    the absolute path.

- [ ] **Step 1: Write `test/pi-live.test.ts`**

Skip the whole file unless `process.env.MINITASK_PI_LIVE === '1'` and
`pi --version` runs. The extension is written inline here as the spike;
Task 9 turns it into `pi-extension.ts`. Its `run_check` tool declares its
parameters as a plain JSON-schema object
(`{ type:'object', properties:{} }`), with no runtime imports. Its
`tool_call` handler blocks `write` to any path but `ok.txt`.
`before_provider_request` sets `temperature: 0.2`.

Fake server replies, in order:
1. a `write` tool call to `other.txt`;
2. a `run_check` tool call;
3. a final text reply.

Run `pi -p --mode json --no-session --no-context-files --no-skills
--no-extensions --no-mcp --no-prompt-templates --offline -e <ext>
--provider tiiny --model ornith-ai/test-model --tools
read,edit,write,run_check --system-prompt "short"` with cwd set to a
`makeRepo` repo. Pass the prompt on stdin.

Assertions:
- `other.txt` does not exist afterwards;
- the check command's marker file exists, so `run_check` ran;
- the first recorded request lists the tools `read`, `edit`, `write` and
  `run_check`, even with `--system-prompt` set;
- every recorded request has `temperature === 0.2`;
- the request's `model` is `ornith-ai/test-model`;
- some line of Pi's stdout parses as JSON with `type === 'agent_end'`.

- [ ] **Step 2: Run it live**

Run: `MINITASK_PI_LIVE=1 bash scripts/test.sh test/pi-live.test.ts`
Expected: all assertions pass. If the plain-object schema is rejected,
retry with `import { Type } from 'typebox'` and `Type.Object({})`. If that
works, record it in the test file. Task 9 then adds `typebox` as a dev
dependency so the extension can be unit-tested. Anything else failing
means stop and ask.

- [ ] **Step 3: Run the normal suite**

Run: `npm test`
Expected: PASS, with the live test skipped.

- [ ] **Step 4: Commit**

```bash
git add src/core/types.ts test/ scripts/test.sh
git commit -m "test: fake device server, repo helper, Pi spike"
```

### Task 2: Task file and settings

**Files:**
- Create: `src/core/tasks.ts`, `src/core/settings.ts`
- Test: `test/tasks.test.ts`

**Interfaces:**
- Produces:
  - `loadTaskFile(path:string):TaskFile`: throws `TaskFileError` (with
    `problems:string[]`) on bad JSON or bad shape. Ids must match
    `[a-z0-9-]+` and be unique, `context` defaults to `[]` and `status` to
    `'pending'`, and unknown option keys are errors.
  - `setTaskStatus(path:string, id:string, status:TaskStatus):void`:
    re-reads the file, changes only that task's `status`, keeps the
    other fields and their order, and writes 4-space JSON with a final
    newline.
  - `defaultSettings(runner:RunnerName):Settings`
  - `resolveSettings(runner:RunnerName, file:FileOptions,
    flags:FlagOverrides):Settings`, where `FlagOverrides =
    { attempts?:number, timeout?:number, turns?:number }`. Precedence:
    flags, then file options, then defaults. Seconds become ms.

- [ ] **Step 1: Write failing tests**

- `loads a valid file and fills defaults`: `context` is `[]` and
  `status` is `'pending'`.
- `rejects duplicate ids, bad ids, missing fields, unknown options`:
  each case throws `TaskFileError`, and `problems.length >= 1`.
- `setTaskStatus changes only status`: deep-equal the parsed file before
  and after, except that one task's `status`.
- `defaults differ by runner`: microtask attempts 3, timeoutMs 600000;
  minitask attempts 2, timeoutMs 900000, turns 20.
- `flags beat file options beat defaults`: file `attempts:5` and flag
  `attempts:1` give 1. File `checkTimeout:30` gives
  `checkTimeoutMs:30000`.

- [ ] **Step 2: Run them to see them fail**

Run: `bash scripts/test.sh test/tasks.test.ts` (Expected: FAIL)

- [ ] **Step 3: Implement both modules with the signatures above**
- [ ] **Step 4: Run the tests and see them pass**

Run: `bash scripts/test.sh test/tasks.test.ts` (Expected: PASS)

- [ ] **Step 5: Commit**: `git commit -m "feat: task file and settings"`

### Task 3: Repo primitives: paths, git, check, attempt

**Files:**
- Create: `src/core/paths.ts`, `src/core/git.ts`, `src/core/check.ts`,
  `src/core/attempt.ts`
- Test: `test/repo.test.ts`

**Interfaces:**
- Produces:
  - `safeRepoPath(root:string, rel:string, taskFile:string):string|null`
    returns the absolute path, or null when the path:
    - is absolute;
    - resolves outside `root`, including through a symlinked parent (use
      `realpath` of the nearest existing ancestor);
    - is inside `.git/` or `.microtask/`;
    - equals `taskFile`.
  - `repoRoot(cwd:string):string`: `git rev-parse --show-toplevel`. It
    throws when not in a repo.
  - `dirtyPaths(root:string):string[]`: from `git status --porcelain -z
    --untracked-files=all`, repo-relative, with paths under
    `.microtask/` removed.
  - `commitPaths(root:string, paths:string[], message:string):`
    `{ ok:true }|{ ok:false, output:string }`: `git add -- ...paths`, then
    `git commit -m`. On failure it leaves the index as it is.
  - `runCheck(command:string, cwd:string, timeoutMs:number,
    signal?:AbortSignal):Promise<CheckResult>`, where `CheckResult =
    { exitCode:number|null, output:string, timedOut:boolean,
    aborted:boolean }`. It spawns `sh -c` detached, combines stdout and
    stderr, and on timeout or abort kills the process group (`SIGTERM`,
    then `SIGKILL` after 2 s).
  - `beginAttempt(root:string, edit:string):AttemptRecord`, where
    `AttemptRecord = { edit:string, original:string|null }`. It writes
    `.microtask/attempt.json`.
  - `restoreFile(root:string, rec:AttemptRecord):void`: writes the
    original back, or deletes the file if it was new.
  - `endAttempt(root:string):void`
  - `recoverCrashed(root:string):AttemptRecord|null`: if `attempt.json`
    exists, restores the file, removes the record and returns it.

- [ ] **Step 1: Write failing tests**

- `safeRepoPath rejects escapes`: `../x`, `/etc/x`, `.git/config`,
  `.microtask/log.jsonl` and the task file all give null. So does
  `link/x` where `link` is a symlink to a directory outside the repo.
  `src/a.ts` gives an absolute path.
- `dirtyPaths ignores .microtask`: write `.microtask/a` and `b.txt`,
  and the result is `['b.txt']`.
- `commitPaths commits only named paths`: after committing `a`, `git
  status` still shows the unrelated file `b`.
- `commitPaths reports a rejecting hook`: a `pre-commit` hook that exits
  1 gives `ok:false`, and the change stays staged.
- `runCheck passes, fails, times out`: `true` gives exit code 0, `exit 3`
  gives 3, and `sleep 60` with a 300 ms limit gives `timedOut`.
- `runCheck kills the process group` (Review Focus 3): run `sleep 60 &
  echo $! > pid; wait` with a 300 ms limit, then `process.kill(pid, 0)`
  throws within 3 s.
- `attempt round trip`: for an existing file and for a new one,
  `beginAttempt`, change the file, then `restoreFile` gives byte-equal
  content, or no file for the new one.
- `recoverCrashed restores after a crash`: `beginAttempt`, change the
  file, skip `endAttempt`, and `recoverCrashed` restores it and returns
  the record. A second call returns null.

- [ ] **Step 2: Run to fail**: `bash scripts/test.sh test/repo.test.ts`
- [ ] **Step 3: Implement the four modules with the signatures above**
- [ ] **Step 4: Run to pass**: `bash scripts/test.sh test/repo.test.ts`
- [ ] **Step 5: Commit**: `git commit -m "feat: repo primitives"`

### Task 4: Prompt parts and rendering

**Files:**
- Create: `src/core/prompt.ts`
- Test: `test/prompt.test.ts`

**Interfaces:**
- Consumes: `Task`, `PromptParts`, `LastFailure` (types).
- Produces:
  - `readPromptParts(root:string, task:Task, last:LastFailure|null):`
    `PromptParts`: a missing file gives `content:null`.
  - `renderTaskPrompt(parts:PromptParts, runner:RunnerName):string`:
    goal, then each context file under its path, then the edit file (or
    a line saying it is new), then on a retry the previous code and
    output. For microtask it ends with the rule to reply with exactly
    one fenced block holding the whole file. For minitask it says to
    change only the edit file, use `run_check`, and stop when it passes
    or no progress is possible.
  - `MICRO_SYSTEM_PROMPT:string`, `MINI_SYSTEM_PROMPT:string`: each a few
    lines, fixed, the same for every task.
  - `estimateTokens(text:string):number` = `Math.ceil(text.length / 4)`
  - `lastLines(text:string, n:number):string`

- [ ] **Step 1: Write failing tests**

- `renders every part`: the rendered text includes the goal, each
  context file's content, and the edit file's content. Check with
  `includes`, which tests content and not wording.
- `new edit file is marked`: with `content:null`, the output does not
  contain the string `null`.
- `retry adds previous code and output once`: with `last` set, the
  output includes `last.code` and `last.output`. Rendering again from the
  same parts gives the same length, so the prompt doesn't grow.
- `system prompts are stable`: calling `renderTaskPrompt` does not change
  `MICRO_SYSTEM_PROMPT`, and both prompts are under 1200 characters.
- `lastLines`: on 100 lines with n=60, the result has 60 lines, the last
  of which is line 100.

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement, using the spec's "One task, step by step"
  steps 1 and 2 and minitask step 4 for the content**
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit**: `git commit -m "feat: prompt parts"`

### Task 5: Validation

**Files:**
- Create: `src/core/validate.ts`
- Test: `test/validate.test.ts`

**Interfaces:**
- Consumes: `safeRepoPath`, `readPromptParts`, `renderTaskPrompt`,
  `estimateTokens`, `runCheck`, `dirtyPaths`.
- Produces:
  - `validateTasks(root:string, file:TaskFile, settings:Settings,
    runner:RunnerName):Report`, where `Report = { errors:string[],
    warnings:string[] }`. Errors: unsafe `edit` or `context` paths, and
    a context file that doesn't exist and is not the `edit` of an
    earlier task in file order. Warnings: an edit file over 300 lines,
    and an estimated prompt over `settings.promptBudget`, with files
    that don't exist left out of the estimate.
  - `redCheck(root:string, file:TaskFile, settings:Settings,
    signal?:AbortSignal):Promise<RedReport>`, where `RedReport =
    { alreadyPassing:string[], notChecked:string[], strays:string[] }`.
    It runs the check of each pending task whose context files all
    exist. A task whose check already exits 0 goes in `alreadyPassing`;
    `notChecked` lists the rest. It stops at the first check that leaves
    stray files (`dirtyPaths` not empty) and reports them.
  - `blockedIds(tasks:Task[]):Set<string>`: the ids of pending tasks
    whose `edit` or a `context` path equals the `edit` of an escalated
    task.

- [ ] **Step 1: Write failing tests**

- `accepts a clean file`: no errors.
- `rejects unsafe paths` (Review Focus 2): a symlink escape in `edit`
  gives an error.
- `context from an earlier task is allowed, from a later one is not`:
  the earlier case gives no error, the later case gives an error.
- `warns over budget and over 300 lines`: each gives a warning and no
  error.
- `redCheck flags a check that already passes`: a check of `true` puts
  its id in `alreadyPassing`. A check of `false` doesn't.
- `redCheck reports strays`: a check of `touch junk` gives
  `strays` = `['junk']`.
- `blockedIds follows edit and context paths`: one escalated task
  editing `a.ts`, a pending task editing `a.ts`, and another with `a.ts`
  in its context give both ids. A pending task on `b.ts` is not blocked.

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit**: `git commit -m "feat: validation"`

### Task 6: Device access and the completion worker

**Files:**
- Create: `src/core/device.ts`, `src/workers/completion.ts`
- Test: `test/completion.test.ts`

**Interfaces:**
- Consumes: `renderTaskPrompt`, `MICRO_SYSTEM_PROMPT`, `Worker` types,
  the fake server.
- Produces:
  - `resolveBaseUrl(env:NodeJS.ProcessEnv, home:string):string|null`:
    `TIINY_BASE_URL`, otherwise `http://<deviceAddress>/v1` from
    `<home>/.local/tiiny/config.json`. IPv6 addresses go in brackets with
    `%` written as `%25`.
  - `listModels(dev:Device, timeoutMs:number):Promise<string[]>`: throws
    `DeviceError` on a network failure or a non-2xx status.
  - `chooseModel(ids:string[], requested:string|null):`
    `{ ok:true, id:string }|{ ok:false, ids:string[] }`
  - `deviceAlive(dev:Device):Promise<boolean>`: `listModels` with a 5 s
    limit.
  - `extractCode(reply:string):string|null`:
    - removes `<think>...</think>`;
    - returns the body of the last fenced block, where the opening fence
      is 3 or more backticks and the block closes only at a fence of at
      least that length;
    - returns null for no block or an empty one.
  - `completionWorker():Worker` (runner `'microtask'`). It POSTs
    `{baseUrl}/chat/completions` with `model`, both messages,
    `temperature`, `max_tokens` and `...extraBody`, with no streaming,
    the `settings.timeoutMs` limit and `input.signal`. Results:
    - network error or non-2xx: `device-error`;
    - timeout: `timeout`;
    - `finish_reason === 'length'`, or `extractCode` gives null:
      `format-error`;
    - otherwise it writes the code to the edit file, adding a trailing
      newline if missing, and returns `finished`.
    `stats.outputTokens` is `usage.completion_tokens`, or null.

- [ ] **Step 1: Write failing tests**

- `resolveBaseUrl prefers env, falls back to config, brackets IPv6`.
- `chooseModel`: one id with none requested picks it. Several with none
  requested, or a requested id that isn't listed, give `ok:false` and
  the ids.
- `extractCode takes the last block`: two blocks give the second.
- `extractCode honours longer fences` (Review Focus 1): a ```` ````md ````
  block containing a ```` ```js ```` block comes back whole.
- `extractCode strips think blocks`: a fence inside `<think>` is
  ignored.
- `worker writes the file and reports tokens`: the fake replies with a
  block, the file has that content plus `\n`, and `outputTokens` equals
  the fake's `completionTokens`.
- `worker sends settings and extraBody`: the recorded request has
  `temperature` 0.2, `max_tokens` 16384, and an `extraBody` key such as
  `chat_template_kwargs`. Its `Authorization` header is not checked
  against any log.
- `worker classifies failures`: 500 gives `device-error`, a closed port
  gives `device-error`, a `delayMs` beyond the timeout gives `timeout`,
  `finishReason:'length'` gives `format-error`, no block gives
  `format-error`. In every failure case the file is untouched.

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit**: `git commit -m "feat: device access and completion worker"`

### Task 7: The queue runner, log and escalation

**Files:**
- Create: `src/core/runner.ts`, `src/core/log.ts`, `src/core/escalate.ts`
- Test: `test/runner.test.ts`, using a scripted fake `Worker`, defined in
  the test, that writes given content or returns a given kind

**Interfaces:**
- Consumes: everything from Tasks 2 to 6.
- Produces:
  - `runQueue(ctx:RunContext):Promise<number>`, which returns the exit
    code. `RunContext = { root:string, taskFile:TaskFile,
    settings:Settings, worker:Worker, device:Device, model:string,
    only:string|null, signal:AbortSignal, out:(line:string) => void }`.
  - `appendLog(root:string, rec:LogRecord):void`: appends to
    `.microtask/log.jsonl`.
  - `formatAttempt(rec:LogRecord):string`, `formatSummary(recs:
    LogRecord[], tasks:Task[]):string`
  - `writeEscalation(root:string, e:EscalationInput):string`, which
    returns the path `.microtask/escalations/<id>.md`.
    `EscalationInput = { runner:RunnerName, task:Task, lastCode:
    string|null, lastOutput:string, attempts:number }`. The note holds
    the goal, the edit and context paths, the check command, the last
    code, the last output, and how to finish (pass the check, set the
    status to `done`, commit).

Loop, per pending task in file order (only `only` when it is set):
1. Skip blocked ids (`blockedIds`).
2. Render with the real files. Over the budget: escalate with no model
   call, and log `result:'over-budget'`.
3. For each attempt:
   - `beginAttempt`, then `worker.attempt`.
   - `device-error`, or `timeout`/`harness-error` with `deviceAlive`
     false: restore, end the attempt, log `device-error`, return 3.
   - If the edit file's content differs from the original, run the
     check. Otherwise it fails with reason = the worker kind.
   - After the check, `dirtyPaths` minus the edit file not empty: restore,
     print the paths, return 1.
   - Pass: `setTaskStatus(done)`, then `commitPaths([edit, taskFile],
     'microtask: <id>')`. A rejected commit returns 1 and leaves the
     change staged. Then `endAttempt`.
   - Fail: keep `{ code:current content, output:lastLines(check output,
     60) }` (or the worker message when the check didn't run) as
     `last`, restore, `endAttempt`.
4. Out of attempts: `setTaskStatus(escalated)`, commit only the task
   file with `microtask: escalate <id>`, `writeEscalation`.

Each attempt appends one `LogRecord` and prints `formatAttempt`. At the
end it prints `formatSummary` and returns 0 if every task is `done`, or 2
otherwise. On `signal` abort at any point: restore, `endAttempt`, return
130 without writing anything further.

- [ ] **Step 1: Write failing tests** (each in a `makeRepo` repo with a
  `node --test` or `sh` check)

- `pass commits file and status`: the latest commit contains the edit
  file and the task file, the status is `done`, the exit code is 0, and
  `attempt.json` is gone.
- `fail then pass retries with last failure`: the worker sees
  `parts.last` with non-null `code` on attempt 2.
- `exhausted attempts escalate`:
  - the status is `escalated`;
  - the escalation file exists;
  - the edit file equals the original;
  - the escalate commit changes only the task file;
  - the exit code is 2.
- `blocked task is skipped and stays pending`: after an escalation, the
  dependent task's worker is never called, and its status stays
  `pending`.
- `over budget escalates without a model call`.
- `device error stops with 3 and keeps task pending`: the file is
  restored and no attempt is counted.
- `timeout with dead device is a device error`, and `timeout with live
  device is a failed attempt`. Point `device.baseUrl` at a closed port
  or at a fake server.
- `stray file from check stops with 1`: the check `touch junk` makes the
  edit file restored, `junk` still present, and the exit code 1.
- `rejecting hook stops with 1 and leaves change staged`.
- `abort returns 130 and restores`: the worker awaits until the signal
  aborts, the test aborts, and the file is restored.
- `log has one record per attempt`, with
  `tokensPerSecond = outputTokens / seconds` when both are known.
- `--only runs one task`.

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit**: `git commit -m "feat: queue runner"`

### Task 8: CLI and the `microtask` command

**Files:**
- Create: `src/cli.ts`
- Modify: `src/microtask.ts` (replace the placeholder)
- Test: `test/microtask.test.ts` (calls `main` in-process)

**Interfaces:**
- Consumes: Tasks 2 to 7.
- Produces:
  - `main(runner:RunnerName, argv:string[], io:Io):Promise<number>`,
    where `Io = { cwd:string, env:NodeJS.ProcessEnv, home:string,
    out:(s:string) => void, err:(s:string) => void,
    signal:AbortSignal }`.
  - It parses argv with `parseArgs`, following the spec's CLI section:
    `run` and `validate`; `--tasks --model --attempts --only --timeout`;
    `--turns` for minitask only; `--red` for validate; `--help`. Bad
    arguments give exit 1 and usage on `err`.
  - `run` preflight, in this order:
    1. `repoRoot(io.cwd)`;
    2. `recoverCrashed`, saying so if it restored something;
    3. a clean tree (`dirtyPaths` empty);
    4. `loadTaskFile` (default `<root>/microtask.tasks.json`, or
       `--tasks` resolved against `io.cwd`) and `validateTasks` with no
       errors;
    5. `TIINY_API_KEY` set;
    6. `resolveBaseUrl`;
    7. `listModels` (a `DeviceError` gives 3);
    8. `chooseModel` (a failure gives 1 and prints the ids).
    Every failure exits 1 unless noted. Then `runQueue`.
  - `validate`: steps 1, 4, plus `redCheck` when `--red`. It prints
    errors and warnings, and exits 1 on errors or strays, 0 otherwise.
  - `src/microtask.ts`: a shebang, then an `AbortController` wired to
    `SIGINT` and `SIGTERM`, then `process.exitCode = await
    main('microtask', process.argv.slice(2), {...})`.

- [ ] **Step 1: Write failing tests** (fake server plus `makeRepo`;
  `env` holds `TIINY_BASE_URL` = fake `baseUrl` and a dummy
  `TIINY_API_KEY`)

- `end to end: two tasks pass`: the exit code is 0, there are two
  `microtask:` commits, and both statuses are `done`.
- `runs from a subdirectory` (Review Focus 5): `cwd` = `<repo>/src`, with
  the same result.
- `refuses a dirty tree`, `refuses a missing key`, `refuses an invalid
  task file`: each gives exit 1 and no commits.
- `several models need --model`: exit 1. With `--model` it gives 0.
- `unreachable device at preflight gives 3`.
- `restores a crashed attempt before the clean-tree check`: an
  `attempt.json` plus a changed file are restored, and the run
  proceeds.
- `the API key never appears in output or log`: scan everything
  collected from `out` and `err`, plus `log.jsonl`, for the key.
- `validate --red exits 1 on strays, 0 otherwise`.

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run to pass**, then `npm run build && node
  dist/microtask.js --help` (Expected: usage, exit 0)
- [ ] **Step 5: Commit**: `git commit -m "feat: microtask command"`

### Task 9: The Pi worker and the `minitask` command

**Files:**
- Create: `src/workers/pi-extension.ts`, `src/workers/pi.ts`
- Create: `test/helpers/fake-pi.ts`
- Modify: `src/minitask.ts` (same shape as `src/microtask.ts`)
- Modify: `test/pi-live.test.ts`, so it uses `extensionSource()` instead
  of its inline spike
- Test: `test/pi-extension.test.ts`, `test/minitask.test.ts`

**Interfaces:**
- Consumes: `main`, `runQueue`, `MINI_SYSTEM_PROMPT`,
  `renderTaskPrompt`, `deviceAlive`.
- Produces:
  - `ExtConfig = { baseUrl:string, model:string, root:string,
    edit:string, check:string, checkTimeoutMs:number, turns:number,
    temperature:number, maxTokens:number,
    extraBody:Record<string, unknown>, reasoning:boolean }`
  - `extensionSource():string`: a fixed TypeScript module, with
    type-only imports unless Task 1 found `typebox` was needed. It reads
    `ExtConfig` from the JSON in `process.env.MINITASK_EXT_CONFIG` and:
    - registers provider `tiiny` (`api:'openai-completions'`,
      `apiKey:'$TIINY_API_KEY'`, context window 65536,
      `maxTokens`, `reasoning`), as `ralph_tiiny.sh` does;
    - registers `run_check`;
    - blocks `write` and `edit` outside `edit`, and `read` outside
      `root`;
    - aborts at `turns` `turn_end` events;
    - in `before_provider_request`, sets `temperature`, sets the output
      limit, and merges `extraBody`.
  - `piArgs(extPath:string, model:string, settings:Settings):string[]`:
    the spec's flags, plus `--provider tiiny --model <model>`, plus
    `--thinking` when `settings.thinking` is set.
  - `readPiEvents(stdout:string):PiSummary`, where `PiSummary =
    { turns:number, runChecks:number, outputTokens:number|null,
    stopReason:string|null, error:string|null }`. It takes:
    - turns from `turn_end` events;
    - `runChecks` from `tool_execution_start` events with toolName
      `run_check`;
    - output tokens summed from assistant `message_end`
      `message.usage.output`;
    - the stop reason and error from the last assistant message in
      `agent_end`.
    It ignores lines that are not JSON.
  - `piWorker(opts?:{ piCommand?:string }):Worker` (runner
    `'minitask'`), which:
    - writes the extension to `os.tmpdir()` and removes it in `finally`;
    - spawns Pi with cwd = root, env = `process.env` plus
      `MINITASK_EXT_CONFIG`, the prompt on stdin, and a
      `settings.timeoutMs` kill that also fires on `signal`.
    Results:
    - killed on timeout: `timeout`, `sessionEnd:'timeout'`;
    - exit non-zero, or stop reason `error`: `harness-error`;
    - aborted with `turns >= settings.turns`: `finished`,
      `sessionEnd:'turn-cap'`;
    - otherwise: `finished`, `sessionEnd:'stop'`.
    It never returns `device-error` itself: the core's probe decides.
  - `installFakePi(dir:string):string` writes an executable `pi` script
    and returns its directory. The script records its argv and stdin,
    then follows `FAKE_PI` (JSON `{ write?:{ path:string,
    content:string }, events:'stop'|'error'|'hang'|'turn-cap',
    exit?:number }`), printing Pi-shaped JSON lines.

- [ ] **Step 1: Write failing tests**

`test/pi-extension.test.ts` loads the extension with a fake Pi API
object. It writes `extensionSource()` to a temp `.ts` file and
dynamic-imports it; Node 24 strips the types. The fake object records
`registerProvider`, `registerTool` and `on` handlers. Tests:
- `blocks writes outside the edit file`: the `tool_call` handler returns
  `{ block:true }` for `write` to `other.ts`, and `undefined` for the
  edit file.
- `blocks reads outside the repo`: `/etc/hosts` is blocked, `src/a.ts`
  isn't.
- `run_check runs the task check`: `execute()` returns text containing
  the exit code, using a marker-file check.
- `sets temperature and merges extraBody`: the `before_provider_request`
  result has `temperature` 0.2 and the extra key.
- `aborts at the turn cap`: the third `turn_end` with `turns:3` calls
  `ctx.abort`.
- `registers the provider without the key value`: the serialized
  registration doesn't contain the key's value.

`test/minitask.test.ts` uses `main('minitask', ...)` with the fake Pi
on `PATH` and the fake server for `/models`:
- `piArgs isolates Pi and keeps a slashed model id` (Review Focus 4):
  argv includes:
  - `--no-session`, `--no-context-files`, `--no-skills`,
    `--no-extensions`, `--no-mcp`;
  - `--tools`, `read,edit,write,run_check`;
  - `--provider tiiny`;
  - `--model ornith-ai/x`.
- `session that writes a passing file commits`: exit 0, with the
  status `done`.
- `session stop with no change is a failed attempt`, and after 2
  attempts the task escalates (exit 2).
- `turn cap is recorded`: the log record has `sessionEnd:'turn-cap'`.
- `hang hits the session timeout`: with a live fake server, it's a
  failed attempt with `sessionEnd:'timeout'`. With the server closed
  before the probe, the exit code is 3.
- `Pi error with live device is harness-error`.
- `extension temp file is removed`: no `minitask-ext-*` files are left
  in `os.tmpdir()` after the run.
- `preflight fails when pi is missing`: `PATH` without `pi` gives exit
  1.

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement**, adding the `pi --version` preflight to
  `cli.ts` for `minitask`
- [ ] **Step 4: Run to pass**, then `MINITASK_PI_LIVE=1 bash
  scripts/test.sh test/pi-live.test.ts` (Expected: PASS with the real
  extension)
- [ ] **Step 5: Commit**: `git commit -m "feat: minitask command"`

### Task 10: The `microtickets` skill

**Files:**
- Create: `skills/microtickets/SKILL.md`
- Modify: `package.json` (add `"skills/**"` to `files`)

There is no automated test: it's documentation, and the user's rules
forbid tests for docs. Write it from the spec's "The planning skill"
section, using `../ralph/skills/ralph/SKILL.md` and
`../redeye/src/skills/to-tickets/SKILL.md` for format and tone.

The frontmatter has `name: microtickets`, a description with
triggers ("split this spec for microtask", "make microtask tasks"),
and `disable-model-invocation: true`.

The body has these sections:
1. **Process**: read, slice (quiz the user on the slices only),
   scaffold, split, validate.
2. **Task rules**: all 7, verbatim in substance, including rule 7
   ("cheap to specify").
3. **The task file format**: a full example with 3 tasks over 2 files.
   Each check uses `node --test --test-name-pattern` and accumulates
   the earlier functions in the same file.
4. **Finishing escalations.**
5. **Before handing off**: run `microtask validate --red`, then commit
   the scaffold and task file together.

- [ ] **Step 1: Write the skill**
- [ ] **Step 2: Check the example task file**: copy its JSON into a
  `makeRepo` scratch repo with matching stub files, and run `node
  dist/microtask.js validate` (Expected: exit 0)
- [ ] **Step 3: Commit**: `git commit -m "docs: microtickets skill"`

### Task 11: Claude usage script

This script supports the Phase 2 measurement.

**Files:**
- Create: `scripts/claude-usage.ts`
- Test: `test/claude-usage.test.ts`

**Interfaces:**
- Produces: `sumUsage(paths:string[]):Usage`, where `Usage = {
  input:number, cacheWrite:number, cacheRead:number, output:number,
  messages:number }`.
  - It reads Claude Code transcript JSONL files and, for each line with
    `message.usage`, adds `input_tokens`,
    `cache_creation_input_tokens`, `cache_read_input_tokens` and
    `output_tokens`.
  - It counts each `message.id` once, since streamed messages can repeat
    their usage.
  - Given a session id, the CLI wrapper finds
    `~/.claude/projects/*/<id>.jsonl` and any subagent transcripts under
    `<id>/`, and prints the totals as JSON.
  - Run it with `node scripts/claude-usage.ts <session-id>...`.
  - Before writing the parser, look at one real transcript under
    `~/.claude/projects/` to confirm the field names and the subagent
    folder layout.

- [ ] **Step 1: Write failing tests**: a fixture of 3 lines, one a
  repeat of an id, sums correctly, and non-JSON lines are ignored.
- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit**: `git commit -m "feat: claude usage script"`

### Task 12: README

**Files:**
- Modify: `README.md`

The README covers:
1. What the two commands are for, in two or three sentences.
2. The comparison table from the spec's README section, verbatim.
3. What both commands share.
4. Install: `npm link`, or `npx`.
5. Installing the skill: `ln -s "$PWD/skills/microtickets"
   ~/.claude/skills/`.
6. The task file format, with an example.
7. A quick start: plan with the skill, `validate --red`, then `run`.
8. Environment: `TIINY_API_KEY`, `TIINY_BASE_URL`.
9. Exit codes.
10. What is in `.microtask/`.
11. Measuring: `scripts/claude-usage.ts`.

Keep the `<!-- toc -->` markers used by `npm run toc`, and run it.

- [ ] **Step 1: Write it**, then run `npm run toc`
- [ ] **Step 2: Run the full gate**: `npm run lint && npm test && npm run
  build` (Expected: all pass)
- [ ] **Step 3: Commit**: `git commit -m "docs: README"`

---

## Phase 2: measured trial in `../microtags`

This phase is a procedure, not code. It needs Phase 1 finished, `npm
link` run in this repo, and a model loaded on the device by the user.
Nothing here edits microtags' `main` branch.

1. **Pick the feature** with the user: one microtags change with a
   written spec. It should be a fair test, with a fair share of
   cheap-to-specify functions under task rule 7. Record the starting
   commit `S`.
2. **Baseline:** on branch `trial/claude` from `S`, a fresh Claude Code
   session implements the spec alone, until `npm test` passes in
   microtags. Record its session id.
3. **Plan once:** on branch `trial/plan` from `S`, a fresh Claude Code
   session runs `/microtickets` on the same spec, until
   `microtask validate --red` is clean. Record its session id. Create
   `trial/micro` and `trial/mini` from the planned commit, so both
   commands get the identical queue.
4. **Run:** `microtask run` on `trial/micro`, and `minitask run` on
   `trial/mini`. Keep each `.microtask/log.jsonl`.
5. **Finish escalations:** on each branch, a fresh Claude Code session
   finishes every escalated task from its note, then reruns the command
   until the exit code is 0 and microtags' `npm test` passes. Record the
   session ids.
6. **Measure and write up** in `.scratch/microtask-trial.md` on the
   `trial/plan` branch:
   - Claude tokens for each path, from `scripts/claude-usage.ts`:
     baseline, versus planning plus escalation sessions, per command.
   - Device: tasks, attempts, pass on first try, escalation rate, wall
     time, mean tokens per second, from the logs.
   - Whether each branch's microtags tests pass.
   - A plain verdict on whether the device saved Claude tokens on this
     feature, and by how much.
