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

/** Counts of tasks by state, attempts, and mean tokens per second. */
export function formatSummary (recs:LogRecord[], tasks:Task[]):string {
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
    const rows:[string, string][] = [
        ['done', String(count(t => t.status === 'done'))],
        ['escalated', String(count(t => t.status === 'escalated'))],
        ['blocked', String(blocked.size)],
        ['pending', String(count(t => t.status === 'pending' &&
            !blocked.has(t.id)))],
        ['attempts', String(attempts)],
        ['mean tok/s', num(mean, 1)]
    ]
    const width = Math.max(...rows.map(([label]) => label.length))
    return ['summary', ...rows.map(([label, value]) =>
        `  ${label.padEnd(width)}  ${value}`)].join('\n')
}
