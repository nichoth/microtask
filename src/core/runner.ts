import { readFileSync } from 'node:fs'
import { join, normalize, relative } from 'node:path'
import {
    beginAttempt, endAttempt, restoreFile, type AttemptRecord
} from './attempt.js'
import { runCheck } from './check.js'
import { deviceAlive } from './device.js'
import { writeEscalation } from './escalate.js'
import { commitPaths, dirtyPaths } from './git.js'
import {
    appendLog, formatAttempt, formatSummary, type Paint
} from './log.js'
import {
    estimateTokens, lastLines, MICRO_SYSTEM_PROMPT, MINI_SYSTEM_PROMPT,
    readPromptParts, renderTaskPrompt
} from './prompt.js'
import { setTaskStatus } from './tasks.js'
import { blockedIds } from './validate.js'
import type {
    AttemptStats, Device, LastFailure, LogReason, LogRecord, PromptParts,
    Settings, StatusSink, Task, TaskFile, Worker, WorkerResult
} from './types.js'

export interface RunContext {
    root:string
    taskFile:TaskFile
    feature:string|null
    settings:Settings
    worker:Worker
    device:Device
    model:string
    only:string|null
    signal:AbortSignal
    out:(line:string) => void
    /** Colors for the summary. Plain when left out. */
    paint?:Paint
    /** The live status line. Only on a terminal. */
    status?:StatusSink
}

const RETRY_LINES = 60
const RETRY_CHARS = 8000
const INTERRUPTED = 130

type Outcome =
    { kind:'pass' }|
    { kind:'fail', last:LastFailure }|
    { kind:'stop', code:number }

const stop = (code:number):Outcome => ({ kind: 'stop', code })

/**
 * Run every pending task in file order. Returns the exit code: 0 when
 * every task in scope is done, 1 for stray files, a rejected commit or a
 * setup failure, 2 when escalated or blocked tasks remain, 3 when the
 * device is gone, 130 when the signal aborts.
 */
export async function runQueue (ctx:RunContext):Promise<number> {
    const tasks = ctx.taskFile.tasks.map(t => ({ ...t }))
    const records:LogRecord[] = []
    const code = await runTasks(ctx, tasks, records)
    // One place for every stop reason. A run that stops before it
    // logged anything has nothing to summarise.
    if (records.length > 0 || code === 0 || code === 2) {
        ctx.out(formatSummary(records, tasks, {
            feature: ctx.feature,
            taskFile: taskFileRel(ctx),
            paint: ctx.paint
        }))
    }
    return code
}

async function runTasks (
    ctx:RunContext,
    tasks:Task[],
    records:LogRecord[]
):Promise<number> {
    for (const task of tasks) {
        if (ctx.signal.aborted) return INTERRUPTED
        if (task.status !== 'pending') continue
        if (ctx.only !== null && task.id !== ctx.only) continue
        if (blockedIds(tasks).has(task.id)) {
            ctx.out(`${task.id}: blocked by an escalated task, skipped`)
            continue
        }
        const code = await runTask(ctx, task, records)
        if (code !== null) return code
    }
    return scopeCode(tasks, ctx.only)
}

/** The tasks a run would try: pending, in scope and not blocked. */
export function runnable (tasks:Task[], only:string|null):Task[] {
    const blocked = blockedIds(tasks)
    return tasks.filter(t => t.status === 'pending' &&
        (only === null || t.id === only) && !blocked.has(t.id))
}

/** 0 when every task in scope is done, else 2. */
export function scopeCode (tasks:Task[], only:string|null):number {
    const scope = only === null ? tasks : tasks.filter(t => t.id === only)
    return scope.every(t => t.status === 'done') ? 0 : 2
}

/** Run one task's attempts. Returns an exit code to stop the run. */
async function runTask (
    ctx:RunContext,
    task:Task,
    records:LogRecord[]
):Promise<number|null> {
    const runner = ctx.worker.runner
    let parts:PromptParts
    try {
        parts = readPromptParts(ctx.root, task, null)
    } catch (err) {
        record(ctx, records, task, 0, { seconds: 0, outputTokens: null },
            'fail', 'unreadable', null)
        return escalate(ctx, task, {
            code: null,
            output: `cannot read a file: ${(err as Error).message}`
        }, 0)
    }

    const system = runner === 'microtask' ?
        MICRO_SYSTEM_PROMPT :
        MINI_SYSTEM_PROMPT
    const tokens = estimateTokens(system) +
        estimateTokens(renderTaskPrompt(parts, runner))
    if (tokens > ctx.settings.promptBudget) {
        record(ctx, records, task, 0, { seconds: 0, outputTokens: null },
            'over-budget', 'over-budget', null)
        return escalate(ctx, task, {
            code: null,
            output: `estimated prompt of ${tokens} tokens is over the ` +
                `budget of ${ctx.settings.promptBudget}`
        }, 0)
    }

    let last:LastFailure|null = null
    for (let n = 1; n <= ctx.settings.attempts; n++) {
        ctx.status?.begin(task.id, n)
        let res:Outcome
        try {
            res = await runAttempt(ctx, task, { ...parts, last }, n,
                records)
        } finally {
            ctx.status?.end()
        }
        if (res.kind === 'stop') return res.code
        if (res.kind === 'pass') return null
        last = res.last
    }
    return escalate(ctx, task, last, ctx.settings.attempts)
}

async function runAttempt (
    ctx:RunContext,
    task:Task,
    parts:PromptParts,
    n:number,
    records:LogRecord[]
):Promise<Outcome> {
    const { root, signal } = ctx
    if (signal.aborted) return stop(INTERRUPTED)
    const rec = beginAttempt(root, task.edit)
    const undo = () => {
        restoreFile(root, rec)
        endAttempt(root)
    }
    const interrupted = () => {
        undo()
        return stop(INTERRUPTED)
    }

    const res = await callWorker(ctx, task, parts)
    if (signal.aborted) return interrupted()

    let deviceDown = res.kind === 'device-error'
    if (res.kind === 'timeout' || res.kind === 'harness-error') {
        const alive = await deviceAlive(ctx.device)
        if (signal.aborted) return interrupted()
        deviceDown = !alive
    }
    if (deviceDown) {
        undo()
        record(ctx, records, task, n, res.stats, 'device-error', res.kind,
            null)
        ctx.out(`device unreachable: ${res.message}`)
        ctx.out(`${task.id} stays pending; run again when the device ` +
            'is back')
        return stop(3)
    }

    if (res.kind === 'harness-error' && !res.stats.turns) {
        // No model turn happened, so the model never had a real try
        undo()
        record(ctx, records, task, n, res.stats, 'harness-error',
            'harness-error', null)
        ctx.out(`setup failed: ${res.message}`)
        ctx.out(`${task.id} stays pending; fix the problem and run again`)
        return stop(1)
    }

    const current = readEdit(root, task.edit)
    let output = res.message
    let checkExit:number|null = null
    let passed = false
    // A check that times out has no exit code, so keep this separately
    const changed = current !== rec.original
    if (changed) {
        ctx.status?.update({ activity: 'checking' })
        const check = await runCheck(task.check, root,
            ctx.settings.checkTimeoutMs, signal)
        if (signal.aborted || check.aborted) return interrupted()
        checkExit = check.exitCode
        passed = check.exitCode === 0 && !check.timedOut
        output = check.timedOut ?
            `${check.output}\n(check timed out)` :
            check.output
    }

    const edit = normalize(task.edit)
    const strays = dirtyPaths(root).filter(p => p !== edit)
    if (strays.length > 0) {
        undo()
        record(ctx, records, task, n, res.stats, 'fail', 'stray-files',
            checkExit)
        ctx.out(`${task.id}: files changed outside ${task.edit}. ` +
            'Restored the edit file; left these for you:')
        for (const p of strays) ctx.out(`  ${p}`)
        return stop(1)
    }

    if (passed) {
        // From here the change is never reverted, even if the runner dies
        endAttempt(root)
        record(ctx, records, task, n, res.stats, 'pass', res.kind,
            checkExit)
        return commitPass(ctx, task, rec)
    }

    undo()
    const reason:LogReason = changed ?
        'check-failed' :
        res.kind === 'finished' ? 'unchanged' : res.kind
    record(ctx, records, task, n, res.stats, 'fail', reason, checkExit)
    // An unchanged file is not the model's code, so it is not shown as one
    const last:LastFailure = {
        code: changed ? current : null,
        output: tail(output)
    }
    return { kind: 'fail', last }
}

function commitPass (
    ctx:RunContext,
    task:Task,
    rec:AttemptRecord
):Outcome {
    setTaskStatus(ctx.taskFile.path, task.id, 'done')
    task.status = 'done'
    const commit = commitPaths(ctx.root, [rec.edit],
        `microtask: ${task.id}`, [taskFileRel(ctx)])
    if (!commit.ok) {
        ctx.out(`${task.id}: commit rejected; the change is left ` +
            leftState(commit.staged))
        ctx.out(commit.output.trimEnd())
        return stop(1)
    }
    return { kind: 'pass' }
}

function leftState (staged:boolean):string {
    return staged ? 'staged' : 'unstaged, on disk'
}

function escalate (
    ctx:RunContext,
    task:Task,
    last:LastFailure|null,
    attempts:number
):number|null {
    // The note comes first, so a rejected commit still leaves it
    const note = writeEscalation(ctx.root, {
        runner: ctx.worker.runner,
        task,
        lastCode: last?.code ?? null,
        lastOutput: last?.output ?? '',
        attempts,
        feature: ctx.feature,
        taskFile: taskFileRel(ctx)
    })
    setTaskStatus(ctx.taskFile.path, task.id, 'escalated')
    task.status = 'escalated'
    const commit = commitPaths(ctx.root, [],
        `microtask: escalate ${task.id}`, [taskFileRel(ctx)])
    if (!commit.ok) {
        ctx.out(`${task.id}: commit rejected; the status change is ` +
            `left ${leftState(commit.staged)}. Notes: ${note}`)
        ctx.out(commit.output.trimEnd())
        return 1
    }
    ctx.out(`${task.id}: escalated, see ${note}`)
    return null
}

async function callWorker (
    ctx:RunContext,
    task:Task,
    parts:PromptParts
):Promise<WorkerResult> {
    const start = performance.now()
    const { status } = ctx
    try {
        return await ctx.worker.attempt({
            root: ctx.root,
            task,
            parts,
            model: ctx.model,
            device: ctx.device,
            settings: ctx.settings,
            signal: ctx.signal,
            progress: status ?
                (p) => status.update(p) :
                undefined
        })
    } catch (err) {
        return {
            kind: 'harness-error',
            message: err instanceof Error ? err.message : 'worker failed',
            stats: {
                seconds: (performance.now() - start) / 1000,
                outputTokens: null
            }
        }
    }
}

function record (
    ctx:RunContext,
    records:LogRecord[],
    task:Task,
    attempt:number,
    stats:AttemptStats,
    result:LogRecord['result'],
    reason:LogReason,
    checkExit:number|null
):void {
    const { seconds, outputTokens } = stats
    const rec:LogRecord = {
        time: new Date().toISOString(),
        runner: ctx.worker.runner,
        task: task.id,
        attempt,
        seconds,
        outputTokens,
        tokensPerSecond: outputTokens !== null && seconds > 0 ?
            outputTokens / seconds :
            null,
        result,
        reason,
        checkExit
    }
    if (ctx.feature !== null) rec.feature = ctx.feature
    if (stats.turns !== undefined) rec.turns = stats.turns
    if (stats.sessionEnd !== undefined) rec.sessionEnd = stats.sessionEnd
    if (stats.runChecks !== undefined) rec.runChecks = stats.runChecks
    appendLog(ctx.root, rec)
    records.push(rec)
    ctx.out(formatAttempt(rec))
}

function readEdit (root:string, edit:string):string|null {
    try {
        return readFileSync(join(root, edit), 'utf8')
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
    }
}

function tail (output:string):string {
    return lastLines(output.replace(/\n$/, ''), RETRY_LINES)
        .slice(-RETRY_CHARS)
}

function taskFileRel (ctx:RunContext):string {
    return relative(ctx.root, ctx.taskFile.path)
}
