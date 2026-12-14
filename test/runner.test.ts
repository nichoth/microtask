import { test } from '@substrate-system/tapzero'
import { execFileSync } from 'node:child_process'
import {
    chmodSync, existsSync, readFileSync, writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { runQueue, type RunContext } from '../src/core/runner.js'
import { formatSummary } from '../src/core/log.js'
import { loadTaskFile } from '../src/core/tasks.js'
import { makeRepo } from './helpers/repo.js'
import { startFakeOpenAI } from './helpers/fake-openai.js'
import type {
    AttemptStats, LogRecord, Progress, Settings, WorkerInput, WorkerKind,
    WorkerResult
} from '../src/core/types.js'

const TASKS = 'microtask.tasks.json'
const DEAD_URL = 'http://127.0.0.1:1/v1'

interface Step {
    write?:string
    kind?:WorkerKind
    stats?:Partial<AttemptStats>
    run?:(input:WorkerInput) => Promise<WorkerResult>
}

interface TaskSpec {
    id:string
    edit:string
    check:string
    context?:string[]
}

function settings (over:Partial<Settings> = {}):Settings {
    return {
        attempts: 2,
        temperature: 0.2,
        maxTokens: 16384,
        timeoutMs: 5000,
        checkTimeoutMs: 5000,
        promptBudget: 6000,
        extraBody: {},
        thinking: null,
        turns: 20,
        ...over
    }
}

function taskJson (tasks:TaskSpec[]):string {
    return JSON.stringify({
        tasks: tasks.map(t => ({
            id: t.id,
            goal: `do ${t.id}`,
            edit: t.edit,
            context: t.context ?? [],
            check: t.check,
            status: 'pending'
        }))
    }, null, 4) + '\n'
}

/** A worker that plays the given steps in order, one per attempt. */
function scripted (steps:Step[]) {
    const calls:WorkerInput[] = []
    const queue = [...steps]
    const worker = {
        runner: 'microtask' as const,
        async attempt (input:WorkerInput):Promise<WorkerResult> {
            calls.push(input)
            const step = queue.shift()
            if (!step) throw new Error('worker called too often')
            if (step.run) return step.run(input)
            if (step.write !== undefined) {
                writeFileSync(join(input.root, input.task.edit), step.write)
            }
            return {
                kind: step.kind ?? 'finished',
                message: 'scripted',
                stats: { seconds: 1, outputTokens: null, ...step.stats }
            }
        }
    }
    return { worker, calls }
}

function setup (
    tasks:TaskSpec[],
    files:Record<string, string> = {}
) {
    const root = makeRepo({
        [TASKS]: taskJson(tasks),
        'a.txt': 'original\n',
        ...files
    })
    return root
}

function context (
    root:string,
    worker:RunContext['worker'],
    over:Partial<RunContext> = {}
):RunContext&{ lines:string[] } {
    const lines:string[] = []
    return {
        root,
        taskFile: loadTaskFile(join(root, TASKS)),
        feature: null,
        settings: settings(),
        worker,
        device: { baseUrl: DEAD_URL, apiKey: 'secret-key' },
        model: 'm1',
        only: null,
        signal: new AbortController().signal,
        out: (line:string) => { lines.push(line) },
        lines,
        ...over
    }
}

function git (root:string, ...args:string[]):string {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8' })
}

function statusOf (root:string, id:string):string|undefined {
    return loadTaskFile(join(root, TASKS)).tasks
        .find(t => t.id === id)?.status
}

function readLog (root:string):LogRecord[] {
    const file = join(root, '.microtask', 'log.jsonl')
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8').split('\n').filter(Boolean)
        .map(line => JSON.parse(line))
}

function read (root:string, rel:string):string {
    return readFileSync(join(root, rel), 'utf8')
}

function attemptOpen (root:string):boolean {
    return existsSync(join(root, '.microtask', 'attempt.json'))
}

const CHECK_GOOD = 'grep -qx good a.txt'
const RETRY_LINES = 60

test('pass commits file and status', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker } = scripted([{ write: 'good\n' }])
    const code = await runQueue(context(root, worker))
    t.equal(code, 0, 'exit 0')
    t.equal(statusOf(root, 't1'), 'done', 'status done')
    const changed = git(root, 'show', '--name-only', '--format=', 'HEAD')
        .split('\n').filter(Boolean).sort()
    t.deepEqual(changed, ['a.txt', TASKS], 'commit has both files')
    t.deepEqual(git(root, 'status', '--porcelain', '--', 'a.txt', TASKS),
        '', 'nothing left uncommitted')
    t.ok(!attemptOpen(root), 'attempt.json is gone')
})

test('fail then pass retries with last failure', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker, calls } = scripted([
        { write: 'bad\n' }, { write: 'good\n' }
    ])
    const code = await runQueue(context(root, worker))
    t.equal(code, 0, 'exit 0')
    t.equal(calls.length, 2, 'two attempts')
    t.equal(calls[0].parts.last, null, 'no last on attempt 1')
    t.ok(calls[1].parts.last, 'last on attempt 2')
    t.equal(calls[1].parts.last?.code, 'bad\n',
        'last code is the failed attempt')
    t.equal(calls[1].parts.edit.content, 'original\n',
        'attempt 2 sees the restored file')
})

test('exhausted attempts escalate', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker } = scripted([{ write: 'bad\n' }, { write: 'bad\n' }])
    const code = await runQueue(context(root, worker))
    t.equal(code, 2, 'exit 2')
    t.equal(statusOf(root, 't1'), 'escalated', 'status escalated')
    t.ok(existsSync(join(root, '.microtask/escalations/t1.md')),
        'escalation note written')
    t.equal(read(root, 'a.txt'), 'original\n', 'edit file restored')
    const changed = git(root, 'show', '--name-only', '--format=', 'HEAD')
        .split('\n').filter(Boolean)
    t.deepEqual(changed, [TASKS], 'escalate commit has only the task file')
    t.ok(!attemptOpen(root), 'attempt.json is gone')
})

test('unchanged file fails without running the check', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: 'true' }])
    const { worker, calls } = scripted([
        { kind: 'format-error' }, { kind: 'format-error' }
    ])
    const code = await runQueue(context(root, worker))
    t.equal(code, 2, 'exit 2')
    t.equal(statusOf(root, 't1'), 'escalated', 'escalated')
    t.equal(calls[1].parts.last?.code, null,
        'unchanged file is not shown as the last code')
    t.ok(calls[1].parts.last?.output, 'last output is the worker message')
    const log = readLog(root)
    t.equal(log.length, 2, 'one record per attempt')
    t.equal(log[0].result, 'fail', 'fail')
    t.equal(log[0].reason, 'format-error', 'reason is the worker kind')
    t.equal(log[0].checkExit, null, 'check did not run')
})

test('blocked task is skipped and stays pending', async (t) => {
    const root = setup([
        { id: 't1', edit: 'a.txt', check: CHECK_GOOD },
        { id: 't2', edit: 'b.txt', check: 'true', context: ['a.txt'] }
    ])
    const { worker, calls } = scripted([
        { write: 'bad\n' }, { write: 'bad\n' }
    ])
    const code = await runQueue(context(root, worker))
    t.equal(code, 2, 'exit 2')
    t.ok(calls.every(c => c.task.id === 't1'), 't2 worker never called')
    t.equal(statusOf(root, 't1'), 'escalated', 't1 escalated')
    t.equal(statusOf(root, 't2'), 'pending', 't2 stays pending')
})

test('blocking is transitive through skipped tasks', async (t) => {
    const root = setup([
        { id: 't1', edit: 'a.txt', check: CHECK_GOOD },
        { id: 't2', edit: 'b.txt', check: 'true', context: ['a.txt'] },
        { id: 't3', edit: 'b.txt', check: 'true' }
    ])
    const { worker, calls } = scripted([
        { write: 'bad\n' }, { write: 'bad\n' }
    ])
    const code = await runQueue(context(root, worker))
    t.equal(code, 2, 'exit 2')
    t.ok(calls.every(c => c.task.id === 't1'),
        'worker never called for t2 or t3')
    t.equal(statusOf(root, 't1'), 'escalated', 't1 escalated')
    t.equal(statusOf(root, 't2'), 'pending', 't2 stays pending')
    t.equal(statusOf(root, 't3'), 'pending', 't3 stays pending')
})

test('checks run without the API key', async (t) => {
    const key = 'sk-runner-check-never-sees-4242'
    const root = setup([{
        id: 't1',
        edit: 'a.txt',
        check: 'printenv TIINY_API_KEY; echo ran; exit 1'
    }])
    const { worker } = scripted([{ write: 'bad\n' }, { write: 'bad\n' }])
    const saved = process.env.TIINY_API_KEY
    process.env.TIINY_API_KEY = key
    let code:number
    try {
        code = await runQueue(context(root, worker))
    } finally {
        if (saved === undefined) delete process.env.TIINY_API_KEY
        else process.env.TIINY_API_KEY = saved
    }
    t.equal(code, 2, 'exit 2')
    const note = read(root, '.microtask/escalations/t1.md')
    t.ok(note.includes('ran'), 'the note has the check output')
    t.ok(!note.includes(key), 'the check output has no key')
})

test('over budget escalates without a model call', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker, calls } = scripted([])
    const ctx = context(root, worker, {
        settings: settings({ promptBudget: 1 })
    })
    const code = await runQueue(ctx)
    t.equal(code, 2, 'exit 2')
    t.equal(calls.length, 0, 'no model call')
    t.equal(statusOf(root, 't1'), 'escalated', 'escalated')
    t.ok(existsSync(join(root, '.microtask/escalations/t1.md')),
        'escalation note written')
    const log = readLog(root)
    t.equal(log.length, 1, 'one record')
    t.equal(log[0].result, 'over-budget', 'over-budget record')
})

test('device error stops with 3 and keeps task pending', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker, calls } = scripted([
        { write: 'good\n', kind: 'device-error' }
    ])
    const code = await runQueue(context(root, worker))
    t.equal(code, 3, 'exit 3')
    t.equal(calls.length, 1, 'stops after one call')
    t.equal(read(root, 'a.txt'), 'original\n', 'file restored')
    t.equal(statusOf(root, 't1'), 'pending', 'still pending')
    t.ok(!attemptOpen(root), 'attempt.json is gone')
    const log = readLog(root)
    t.equal(log.length, 1, 'one record')
    t.equal(log[0].result, 'device-error', 'not counted as an attempt')
})

test('timeout with dead device is a device error', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker } = scripted([{ write: 'good\n', kind: 'timeout' }])
    const code = await runQueue(context(root, worker))
    t.equal(code, 3, 'exit 3')
    t.equal(read(root, 'a.txt'), 'original\n', 'file restored')
    t.equal(statusOf(root, 't1'), 'pending', 'still pending')
    t.equal(readLog(root)[0]?.result, 'device-error', 'device-error')
})

test('timeout with live device is a failed attempt', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker } = scripted([{ kind: 'timeout' }])
    const ctx = context(root, worker, {
        settings: settings({ attempts: 1 }),
        device: { baseUrl: fake.baseUrl, apiKey: 'k' }
    })
    const code = await runQueue(ctx)
    await fake.close()
    t.equal(code, 2, 'exit 2')
    t.equal(statusOf(root, 't1'), 'escalated', 'escalated')
    const log = readLog(root)
    t.equal(log[0]?.result, 'fail', 'failed attempt')
    t.equal(log[0]?.reason, 'timeout', 'reason timeout')
})

test('a throwing worker is a harness error', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker } = scripted([{
        run: async (input) => {
            writeFileSync(join(input.root, 'a.txt'), 'good\n')
            throw new Error('boom')
        }
    }])
    const code = await runQueue(context(root, worker))
    t.equal(code, 3, 'dead device makes it a device error')
    t.equal(read(root, 'a.txt'), 'original\n', 'file restored')
    t.equal(readLog(root)[0]?.reason, 'harness-error', 'harness-error')
})

test('stray file from check stops with 1', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: 'touch junk' }])
    const { worker } = scripted([{ write: 'good\n' }])
    const code = await runQueue(context(root, worker))
    t.equal(code, 1, 'exit 1')
    t.equal(read(root, 'a.txt'), 'original\n', 'edit file restored')
    t.ok(existsSync(join(root, 'junk')), 'junk left in place')
    const log = readLog(root)
    t.equal(log.length, 1, 'the attempt is logged')
    t.equal(log[0]?.result, 'fail', 'as a failure')
    t.equal(log[0]?.reason, 'stray-files', 'reason stray-files')
    t.equal(statusOf(root, 't1'), 'pending', 'still pending')
    t.ok(!attemptOpen(root), 'attempt.json is gone')
})

test('rejecting hook stops with 1 and leaves change staged', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const hook = join(root, '.git/hooks/pre-commit')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)
    const { worker } = scripted([{ write: 'good\n' }])
    const code = await runQueue(context(root, worker))
    t.equal(code, 1, 'exit 1')
    t.equal(git(root, 'rev-list', '--count', 'HEAD').trim(), '1',
        'no new commit')
    const staged = git(root, 'diff', '--cached', '--name-only')
        .split('\n').filter(Boolean)
    t.ok(staged.includes('a.txt'), 'edit file staged')
    t.equal(read(root, 'a.txt'), 'good\n', 'change kept')
    t.ok(!attemptOpen(root), 'attempt.json is gone')
})

test('abort returns 130 and restores', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const controller = new AbortController()
    let started!:() => void
    const running = new Promise<void>(resolve => { started = resolve })
    const { worker } = scripted([{
        run: async (input) => {
            writeFileSync(join(input.root, 'a.txt'), 'partial\n')
            started()
            await new Promise<void>((resolve) => {
                input.signal.addEventListener('abort', () => resolve(),
                    { once: true })
            })
            return {
                kind: 'harness-error',
                message: 'aborted',
                stats: { seconds: 1, outputTokens: null }
            }
        }
    }])
    const pending = runQueue(context(root, worker, {
        signal: controller.signal
    }))
    await running
    controller.abort()
    const code = await pending
    t.equal(code, 130, 'exit 130')
    t.equal(read(root, 'a.txt'), 'original\n', 'file restored')
    t.ok(!attemptOpen(root), 'attempt.json is gone')
    t.equal(readLog(root).length, 0, 'no log record')
    t.equal(statusOf(root, 't1'), 'pending', 'still pending')
})

test('log has one record per attempt', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker } = scripted([
        { write: 'bad\n', stats: { seconds: 2, outputTokens: 10 } },
        { write: 'good\n', stats: { seconds: 4, outputTokens: null } }
    ])
    const ctx = context(root, worker)
    const code = await runQueue(ctx)
    t.equal(code, 0, 'exit 0')
    const log = readLog(root)
    t.equal(log.length, 2, 'two records')
    t.deepEqual(log.map(r => r.attempt), [1, 2], 'attempt numbers')
    t.deepEqual(log.map(r => r.result), ['fail', 'pass'], 'results')
    t.equal(log[0].reason, 'check-failed', 'check-failed')
    t.ok(log[0].checkExit !== null && log[0].checkExit !== 0,
        'failing check exit')
    t.equal(log[1].checkExit, 0, 'passing check exit')
    t.equal(log[0].tokensPerSecond, 5, 'tokens per second')
    t.equal(log[1].tokensPerSecond, null, 'unknown tokens')
    t.ok(log.every(r => r.runner === 'microtask' && r.task === 't1'),
        'runner and task')
    t.ok(log.every(r => !Number.isNaN(Date.parse(r.time))), 'ISO time')
    t.ok(!readFileSync(join(root, '.microtask/log.jsonl'), 'utf8')
        .includes('secret-key'), 'no api key in the log')
    t.ok(ctx.lines.length >= 3, 'attempt lines and a summary printed')
})

test('--only runs one task', async (t) => {
    const root = setup([
        { id: 't1', edit: 'a.txt', check: CHECK_GOOD },
        { id: 't2', edit: 'b.txt', check: 'grep -qx good b.txt' }
    ])
    const { worker, calls } = scripted([{ write: 'good\n' }])
    const code = await runQueue(context(root, worker, { only: 't2' }))
    t.equal(code, 0, 'exit 0')
    t.deepEqual(calls.map(c => c.task.id), ['t2'], 'only t2 ran')
    t.equal(statusOf(root, 't1'), 'pending', 't1 untouched')
    t.equal(statusOf(root, 't2'), 'done', 't2 done')
})

test('unreadable file escalates without a model call', async (t) => {
    const root = setup([
        { id: 't1', edit: 'a.txt', check: 'true', context: ['dir'] }
    ], { 'dir/inner.txt': 'x\n' })
    const { worker, calls } = scripted([])
    const code = await runQueue(context(root, worker))
    t.equal(code, 2, 'exit 2')
    t.equal(calls.length, 0, 'no model call')
    t.equal(statusOf(root, 't1'), 'escalated', 'escalated')
    t.ok(existsSync(join(root, '.microtask/escalations/t1.md')),
        'escalation note written')
    const log = readLog(root)
    t.equal(log.length, 1, 'one record')
    t.equal(log[0]?.result, 'fail', 'as a failure')
    t.equal(log[0]?.reason, 'unreadable', 'reason unreadable')
})

test('rejected escalate commit still leaves the note', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const hook = join(root, '.git/hooks/pre-commit')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)
    const { worker } = scripted([{ write: 'bad\n' }, { write: 'bad\n' }])
    const code = await runQueue(context(root, worker))
    t.equal(code, 1, 'exit 1')
    t.equal(git(root, 'rev-list', '--count', 'HEAD').trim(), '1',
        'no new commit')
    t.ok(existsSync(join(root, '.microtask/escalations/t1.md')),
        'escalation note written')
    t.equal(read(root, 'a.txt'), 'original\n', 'edit file restored')
})

test('retry output is capped by lines and characters', async (t) => {
    const lines = setup([{
        id: 't1', edit: 'a.txt', check: 'seq 1 200; false'
    }])
    const many = scripted([{ write: 'bad\n' }, { write: 'bad\n' }])
    await runQueue(context(lines, many.worker))
    const out = many.calls[1].parts.last?.output ?? ''
    t.equal(out.split('\n').length, RETRY_LINES, 'last 60 lines')
    t.ok(!out.endsWith('\n'), 'trailing newline stripped')

    const chars = setup([{
        id: 't1',
        edit: 'a.txt',
        check: "head -c 20000 /dev/zero | tr '\\0' x; false"
    }])
    const long = scripted([{ write: 'bad\n' }, { write: 'bad\n' }])
    await runQueue(context(chars, long.worker))
    t.equal(long.calls[1].parts.last?.output.length, 8000,
        'capped to 8000 characters')
})

test('timed-out check on a changed file keeps the attempt', async (t) => {
    const root = setup([{
        id: 't1', edit: 'a.txt', check: 'echo started; sleep 30'
    }])
    const { worker, calls } = scripted([
        { write: 'changed\n' }, { write: 'changed\n' }
    ])
    const ctx = context(root, worker, {
        settings: settings({ checkTimeoutMs: 300 })
    })
    const code = await runQueue(ctx)
    t.equal(code, 2, 'exit 2')
    t.equal(calls[1].parts.last?.code, 'changed\n',
        'the timed-out code is kept for the retry')
    t.ok(calls[1].parts.last?.output, 'check output kept')
    const log = readLog(root)
    t.deepEqual(log.map(r => r.reason), ['check-failed', 'check-failed'],
        'reason check-failed')
    t.equal(read(root, 'a.txt'), 'original\n', 'edit file restored')
})

/** The summary a person should see, built from what is on disk. */
function expectedSummary (root:string):string {
    return formatSummary(readLog(root),
        loadTaskFile(join(root, TASKS)).tasks,
        { feature: null, taskFile: TASKS })
}

function summaryCount (root:string, lines:string[]):number {
    const want = expectedSummary(root)
    return lines.filter(l => l === want).length
}

test('summary is printed once after a full run', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker } = scripted([{ write: 'good\n' }])
    const ctx = context(root, worker)
    await runQueue(ctx)
    t.equal(summaryCount(root, ctx.lines), 1, 'one summary')
})

test('summary is printed when interrupted after an attempt',
    async (t) => {
        const root = setup([
            { id: 't1', edit: 'a.txt', check: CHECK_GOOD },
            { id: 't2', edit: 'b.txt', check: 'grep -qx good b.txt' }
        ], { 'b.txt': 'original\n' })
        const controller = new AbortController()
        const { worker } = scripted([
            { write: 'good\n' },
            {
                run: async () => {
                    controller.abort()
                    return {
                        kind: 'harness-error' as const,
                        message: 'aborted',
                        stats: { seconds: 1, outputTokens: null }
                    }
                }
            }
        ])
        const ctx = context(root, worker, { signal: controller.signal })
        const code = await runQueue(ctx)
        t.equal(code, 130, 'exit 130')
        t.equal(summaryCount(root, ctx.lines), 1, 'one summary')
    })

test('summary is printed when the device goes down', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const { worker } = scripted([
        { write: 'good\n', kind: 'device-error' }
    ])
    const ctx = context(root, worker)
    t.equal(await runQueue(ctx), 3, 'exit 3')
    t.equal(summaryCount(root, ctx.lines), 1, 'one summary')
})

test('summary is printed when a check leaves stray files', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: 'touch junk' }])
    const { worker } = scripted([{ write: 'good\n' }])
    const ctx = context(root, worker)
    t.equal(await runQueue(ctx), 1, 'exit 1')
    t.equal(summaryCount(root, ctx.lines), 1, 'one summary')
})

test('summary is printed when a task commit is rejected', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const hook = join(root, '.git/hooks/pre-commit')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)
    const { worker } = scripted([{ write: 'good\n' }])
    const ctx = context(root, worker)
    t.equal(await runQueue(ctx), 1, 'exit 1')
    t.equal(summaryCount(root, ctx.lines), 1, 'one summary')
})

test('summary is printed when an escalation commit is rejected',
    async (t) => {
        const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
        const hook = join(root, '.git/hooks/pre-commit')
        writeFileSync(hook, '#!/bin/sh\nexit 1\n')
        chmodSync(hook, 0o755)
        const { worker } = scripted([{ write: 'bad\n' }, { write: 'bad\n' }])
        const ctx = context(root, worker)
        t.equal(await runQueue(ctx), 1, 'exit 1')
        t.equal(summaryCount(root, ctx.lines), 1, 'one summary')
    })

test('no summary when interrupted before any attempt record',
    async (t) => {
        const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
        const controller = new AbortController()
        const { worker } = scripted([{
            run: async () => {
                controller.abort()
                return {
                    kind: 'harness-error' as const,
                    message: 'aborted',
                    stats: { seconds: 1, outputTokens: null }
                }
            }
        }])
        const ctx = context(root, worker, { signal: controller.signal })
        t.equal(await runQueue(ctx), 130, 'exit 130')
        t.ok(!ctx.lines.some(l => l.startsWith(TASKS)), 'no summary')
    })

/** A status sink that keeps what the runner told it. */
function recordingStatus () {
    const events:string[] = []
    const status = {
        begin: (task:string, n:number) => { events.push(`begin ${task} ${n}`) },
        update: (p:Progress) => {
            if (p.activity) events.push(p.activity)
        },
        end: () => { events.push('end') }
    }
    return { status, events }
}

test('status: one begin and end per attempt, checking between',
    async (t) => {
        const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
        const { worker } = scripted([
            { write: 'bad\n' },
            {
                run: async (input) => {
                    input.progress?.({ activity: 'generating' })
                    writeFileSync(join(input.root, 'a.txt'), 'good\n')
                    return {
                        kind: 'finished',
                        message: 'scripted',
                        stats: { seconds: 1, outputTokens: null }
                    }
                }
            }
        ])
        const { status, events } = recordingStatus()
        const code = await runQueue(context(root, worker, { status }))
        t.equal(code, 0, 'exit 0')
        t.deepEqual(events, [
            'begin t1 1', 'checking', 'end',
            'begin t1 2', 'generating', 'checking', 'end'
        ], 'the worker and the check report through the sink')
    })

test('status: end is called when the run is interrupted', async (t) => {
    const root = setup([{ id: 't1', edit: 'a.txt', check: CHECK_GOOD }])
    const controller = new AbortController()
    const { worker } = scripted([{
        run: async () => {
            controller.abort()
            return {
                kind: 'harness-error',
                message: 'interrupted',
                stats: { seconds: 1, outputTokens: null }
            }
        }
    }])
    const { status, events } = recordingStatus()
    const code = await runQueue(context(root, worker, {
        status, signal: controller.signal
    }))
    t.equal(code, 130, 'exit 130')
    t.equal(events[events.length - 1], 'end', 'the line is cleared')
})

test('summary: an --only run still shows the tasks it left', async (t) => {
    const root = setup([
        { id: 't1', edit: 'a.txt', check: CHECK_GOOD },
        { id: 't2', edit: 'b.txt', check: 'grep -qx good b.txt' }
    ])
    const { worker } = scripted([{ write: 'good\n' }])
    const ctx = context(root, worker, { only: 't1' })
    t.equal(await runQueue(ctx), 0, 'exit 0')
    const pending = ctx.lines.join('\n').split('\n')
        .find(l => l.includes('pending'))
    t.ok(pending?.includes('1'), 't2 is still pending')
})
