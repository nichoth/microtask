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

interface Row {
    mark:string
    label:string
    ids:string[]
    /** Each id is followed by its escalation note. */
    notes:boolean
}

/**
 * A line on what this run did, when it logged anything, then the spec's
 * tasks by state. Each escalated task is named with the note that says
 * how to finish it, and each blocked task is named. States with no tasks
 * are left out.
 */
export function formatSummary (
    recs:LogRecord[],
    tasks:Task[],
    opts:SummaryOptions
):string {
    const paint = opts.paint ?? PLAIN
    const blocked = blockedIds(tasks)
    const ids = (pred:(t:Task) => boolean) => tasks.filter(pred)
        .map(t => t.id)
    const rows:Row[] = [
        {
            mark: paint.green(CHECK),
            label: 'done',
            ids: ids(t => t.status === 'done'),
            notes: false
        },
        {
            mark: paint.red(CROSS),
            label: 'escalated',
            ids: ids(t => t.status === 'escalated'),
            notes: true
        },
        {
            mark: ' ',
            label: 'blocked',
            ids: ids(t => blocked.has(t.id)),
            notes: false
        },
        {
            mark: ' ',
            label: 'pending',
            ids: ids(t => t.status === 'pending' && !blocked.has(t.id)),
            notes: false
        }
    ].filter(r => r.ids.length > 0)
    const width = Math.max(0, ...rows.map(r => r.label.length))
    const digits = Math.max(0, ...rows.map(r => String(r.ids.length)
        .length))
    // Where the ids after a count start: "  x " + label + count
    const indent = ' '.repeat(4 + width + 2 + digits + 2)
    const lines:string[] = []
    const run = runLine(recs, tasks)
    if (run !== null) lines.push(run)
    lines.push(`${opts.feature ?? opts.taskFile}  ` +
        plural(tasks.length, 'task'))
    for (const r of rows) {
        const head = `  ${r.mark} ${r.label.padEnd(width)}  ` +
            String(r.ids.length).padEnd(digits)
        if (r.notes) {
            r.ids.forEach((id, i) => {
                lines.push(i === 0 ? `${head}  ${id}` : indent + id)
                lines.push(indent + escalationPath(opts.feature, id))
            })
        } else if (r.label === 'blocked') {
            lines.push(`${head}  ${r.ids.join(', ')}`)
        } else {
            lines.push(head)
        }
    }
    return lines.join('\n')
}
