import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { blockedIds } from './validate.js'
import type { LogRecord, RunnerName, Task } from './types.js'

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
    /** The run's --only task: failed counts only that one. */
    only?:string|null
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

/**
 * Counts of tasks by state, attempts, and mean tokens per second. A
 * check marks done when any task is done, and a last line counts the
 * tasks in scope that are not done.
 */
export function formatSummary (
    recs:LogRecord[],
    tasks:Task[],
    opts:SummaryOptions = {}
):string {
    const paint = opts.paint ?? PLAIN
    const only = opts.only ?? null
    const blocked = blockedIds(tasks)
    const count = (pred:(t:Task) => boolean) => tasks.filter(pred).length
    // Attempt 0 marks a task escalated before any model call
    const attempts = recs.filter(r => r.attempt > 0 &&
        (r.result === 'pass' || r.result === 'fail')).length
    const rates = recs.map(r => r.tokensPerSecond)
        .filter((r):r is number => r !== null)
    const mean = rates.length === 0 ?
        null :
        rates.reduce((a, b) => a + b, 0) / rates.length
    const done = count(t => t.status === 'done')
    const rows:[string, string, string][] = [
        [done > 0 ? paint.green(CHECK) : ' ', 'done', String(done)],
        [' ', 'escalated', String(count(t => t.status === 'escalated'))],
        [' ', 'blocked', String(blocked.size)],
        [' ', 'pending', String(count(t => t.status === 'pending' &&
            !blocked.has(t.id)))],
        [' ', 'attempts', String(attempts)],
        [' ', 'mean tok/s', num(mean, 1)]
    ]
    const width = Math.max(...rows.map(([, label]) => label.length))
    const lines = ['summary', ...rows.map(([mark, label, value]) =>
        `  ${mark} ${label.padEnd(width)}  ${value}`)]
    const failed = count(t => t.status !== 'done' &&
        (only === null || t.id === only))
    if (failed > 0) lines.push(`  ${paint.red(CROSS)} ${failed} failed`)
    return lines.join('\n')
}
