import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { blockedIds } from './validate.js'
import { escalationPath } from './escalate.js'
import type {
    LogRecord, RunnerName, Task, TaskStatus
} from './types.js'

/** Append one record to `.microtask/log.jsonl`. */
export function appendLog (root:string, rec:LogRecord):void {
    const dir = join(root, '.microtask')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'log.jsonl'), JSON.stringify(rec) + '\n')
}

function num (n:number|null, digits:number):string {
    return n === null ? '-' : n.toFixed(digits)
}

export interface RunHeader {
    runner:RunnerName
    harness:string
    model:string
}

/** The first terminal line of a run: how the tasks will be run. */
export function formatHeader (h:RunHeader):string {
    return [h.runner, `harness ${h.harness}`, `model ${h.model}`]
        .join('  ')
}

/** One terminal line for one attempt. */
export function formatAttempt (rec:LogRecord):string {
    const parts = [
        `${rec.task} #${rec.attempt}`,
        `${num(rec.seconds, 1)}s`,
        `${rec.outputTokens ?? '-'} tok`,
        `${num(rec.tokensPerSecond, 1)} tok/s`,
        `${rec.result} (${rec.reason})`
    ]
    if (rec.checkExit !== null) parts.push(`check exit ${rec.checkExit}`)
    if (rec.turns !== undefined) parts.push(`${rec.turns} turns`)
    if (rec.sessionEnd !== undefined) parts.push(`end ${rec.sessionEnd}`)
    if (rec.runChecks !== undefined) {
        parts.push(`${rec.runChecks} run_check`)
    }
    return parts.join('  ')
}

/** Colors for terminal output. PLAIN leaves the text as it is. */
export interface Paint {
    green:(s:string) => string
    red:(s:string) => string
}

export const PLAIN:Paint = { green: (s) => s, red: (s) => s }

export interface SummaryOptions {
    /** The spec the tasks belong to, or null for a --tasks file. */
    feature:string|null
    /** Repo-relative. Names the tasks when there is no feature. */
    taskFile:string
    paint?:Paint
}

const CHECK = '\u2714'
const CROSS = '\u2718'

/** The line `validate` prints when the task file passes every check. */
export function formatValid (
    path:string,
    count:number,
    paint:Paint = PLAIN
):string {
    const tasks = count === 1 ? 'task' : 'tasks'
    return `${paint.green(CHECK)} ${path} is valid (${count} ${tasks})`
}

function plural (n:number, word:string):string {
    return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** What this run did, or null when it logged nothing. */
function runLine (recs:LogRecord[], tasks:Task[]):string|null {
    if (recs.length === 0) return null
    // Attempt 0 marks a task escalated before any model call
    const attempts = recs.filter(r => r.attempt > 0 &&
        (r.result === 'pass' || r.result === 'fail')).length
    const touched = new Set(recs.map(r => r.task))
    const now = (status:TaskStatus) => tasks
        .filter(t => touched.has(t.id) && t.status === status).length
    const rates = recs.map(r => r.tokensPerSecond)
        .filter((r):r is number => r !== null)
    const parts = [plural(attempts, 'attempt')]
    if (now('done') > 0) parts.push(`${now('done')} passed`)
    if (now('escalated') > 0) parts.push(`${now('escalated')} escalated`)
    if (rates.length > 0) {
        const mean = rates.reduce((a, b) => a + b, 0) / rates.length
        parts.push(`${num(mean, 1)} tok/s`)
    }
    return `this run  ${parts.join(', ')}`
}

/** A task's state for the summary: blocked is a pending task's. */
function stateOf (task:Task, blocked:Set<string>):string {
    return blocked.has(task.id) ? 'blocked' : task.status
}

/**
 * The tasks not done, one per line in file order, each with its state.
 * An escalated task's line ends with the note that says how to finish
 * it. Empty when every task is done.
 */
function remainingLines (
    tasks:Task[],
    blocked:Set<string>,
    feature:string|null
):string[] {
    const left = tasks.filter(t => t.status !== 'done')
    if (left.length === 0) return []
    const idWidth = Math.max(...left.map(t => t.id.length))
    const stateWidth = Math.max(...left.map(t =>
        stateOf(t, blocked).length))
    return ['', 'remaining:', ...left.map(t => {
        const state = stateOf(t, blocked)
        const line = `  ${t.id.padEnd(idWidth)}  ${state}`
        return t.status === 'escalated' ?
            `${line.padEnd(4 + idWidth + stateWidth)}  ` +
                escalationPath(feature, t.id) :
            line
    })]
}

/**
 * A line on what this run did, when it logged anything, then a count of
 * the spec's tasks by state, leaving out states with no tasks, then the
 * tasks that remain.
 */
export function formatSummary (
    recs:LogRecord[],
    tasks:Task[],
    opts:SummaryOptions
):string {
    const paint = opts.paint ?? PLAIN
    const blocked = blockedIds(tasks)
    const count = (state:string) => tasks
        .filter(t => stateOf(t, blocked) === state).length
    const rows = [
        { mark: paint.green(CHECK), label: 'done' },
        { mark: paint.red(CROSS), label: 'escalated' },
        { mark: ' ', label: 'blocked' },
        { mark: ' ', label: 'pending' }
    ].map(r => ({ ...r, n: count(r.label) }))
        .filter(r => r.n > 0)
    const width = Math.max(0, ...rows.map(r => r.label.length))
    const lines:string[] = []
    const run = runLine(recs, tasks)
    if (run !== null) lines.push(run)
    lines.push(`${opts.feature ?? opts.taskFile}  ` +
        plural(tasks.length, 'task'))
    for (const r of rows) {
        lines.push(`  ${r.mark} ${r.label.padEnd(width)}  ${r.n}`)
    }
    lines.push(...remainingLines(tasks, blocked, opts.feature))
    return lines.join('\n')
}
