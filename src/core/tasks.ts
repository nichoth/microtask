import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type {
    FileOptions, Task, TaskFile, TaskStatus
} from './types.js'

export class TaskFileError extends Error {
    problems:string[]

    constructor (problems:string[]) {
        super(`invalid task file: ${problems.join('; ')}`)
        this.name = 'TaskFileError'
        this.problems = problems
    }
}

const ID_RE = /^[a-z0-9-]+$/
const STATUSES:TaskStatus[] = ['pending', 'done', 'escalated']
const TASK_KEYS = ['id', 'goal', 'edit', 'context', 'check', 'status']

// Pi's --thinking levels (Pi 1.6.1, docs/cli.md)
const THINKING_LEVELS = [
    'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'
]

type Kind = 'count'|'positive'|'nonneg'|'object'|'thinking'
const OPTION_KINDS:Record<keyof FileOptions, Kind> = {
    attempts: 'count',
    temperature: 'nonneg',
    maxTokens: 'count',
    timeout: 'positive',
    checkTimeout: 'positive',
    promptBudget: 'count',
    extraBody: 'object',
    thinking: 'thinking',
    turns: 'count'
}

function isObject (v:unknown):v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function validOption (kind:Kind, v:unknown):boolean {
    switch (kind) {
        case 'count':
            return Number.isInteger(v) && (v as number) > 0
        case 'positive':
            return typeof v === 'number' && Number.isFinite(v) && v > 0
        case 'nonneg':
            return typeof v === 'number' && Number.isFinite(v) && v >= 0
        case 'object':
            return isObject(v)
        case 'thinking':
            return typeof v === 'string' && THINKING_LEVELS.includes(v)
    }
}

function parseOptions (raw:unknown, problems:string[]):FileOptions {
    if (raw === undefined) return {}
    if (!isObject(raw)) {
        problems.push('options must be an object')
        return {}
    }
    for (const [key, value] of Object.entries(raw)) {
        if (!Object.keys(OPTION_KINDS).includes(key)) {
            problems.push(`unknown option: ${key}`)
        } else if (
            !validOption(OPTION_KINDS[key as keyof FileOptions], value)
        ) {
            problems.push(`bad value for option ${key}`)
        }
    }
    return raw as FileOptions
}

function parseTask (
    raw:unknown, index:number, seen:Set<string>, problems:string[]
):Task|null {
    const label = `tasks[${index}]`
    if (!isObject(raw)) {
        problems.push(`${label} must be an object`)
        return null
    }
    const before = problems.length
    for (const key of Object.keys(raw)) {
        if (!TASK_KEYS.includes(key)) {
            problems.push(`${label}: unknown key ${key}`)
        }
    }
    for (const key of ['id', 'goal', 'edit', 'check']) {
        const v = raw[key]
        if (typeof v !== 'string' || v === '') {
            problems.push(`${label}: ${key} must be a non-empty string`)
        }
    }
    if (typeof raw.id === 'string') {
        if (!ID_RE.test(raw.id)) {
            problems.push(`${label}: id must match [a-z0-9-]+`)
        }
        if (seen.has(raw.id)) {
            problems.push(`${label}: duplicate id ${raw.id}`)
        }
        seen.add(raw.id)
    }
    const context = raw.context ?? []
    if (!Array.isArray(context) ||
        !context.every(c => typeof c === 'string')) {
        problems.push(`${label}: context must be an array of strings`)
    }
    const status = raw.status ?? 'pending'
    if (!STATUSES.includes(status as TaskStatus)) {
        problems.push(`${label}: bad status`)
    }
    if (problems.length > before) return null
    return {
        id: raw.id as string,
        goal: raw.goal as string,
        edit: raw.edit as string,
        context: context as string[],
        check: raw.check as string,
        status: status as TaskStatus
    }
}

export function loadTaskFile (path:string):TaskFile {
    const abs = resolve(path)
    let data:unknown
    try {
        data = JSON.parse(readFileSync(abs, 'utf8'))
    } catch (err) {
        throw new TaskFileError([
            `cannot read ${abs}: ${(err as Error).message}`
        ])
    }
    const problems:string[] = []
    if (!isObject(data)) {
        throw new TaskFileError(['top level must be an object'])
    }
    for (const key of Object.keys(data)) {
        if (key !== 'tasks' && key !== 'options') {
            problems.push(`unknown top-level key: ${key}`)
        }
    }
    const options = parseOptions(data.options, problems)
    const tasks:Task[] = []
    if (!Array.isArray(data.tasks)) {
        problems.push('tasks must be an array')
    } else {
        const seen = new Set<string>()
        data.tasks.forEach((raw, i) => {
            const task = parseTask(raw, i, seen, problems)
            if (task) tasks.push(task)
        })
    }
    if (problems.length > 0) throw new TaskFileError(problems)
    return { path: abs, tasks, options }
}

interface Member {
    key:string
    keyStart:number
    valStart:number
    valEnd:number
}

class Scanner {
    text:string

    constructor (text:string) {
        this.text = text
    }

    ws (i:number):number {
        while (i < this.text.length && ' \t\r\n'.includes(this.text[i])) i++
        return i
    }

    /** Index just past the string that starts at i. */
    string (i:number):number {
        i++
        while (i < this.text.length) {
            const c = this.text[i]
            if (c === '\\') i += 2
            else if (c === '"') return i + 1
            else i++
        }
        throw new Error('unterminated string')
    }

    /** Index just past the value that starts at i. */
    value (i:number):number {
        const c = this.text[i]
        if (c === '"') return this.string(i)
        if (c === '{' || c === '[') {
            let depth = 0
            while (i < this.text.length) {
                const ch = this.text[i]
                if (ch === '"') {
                    i = this.string(i)
                    continue
                }
                if (ch === '{' || ch === '[') depth++
                if (ch === '}' || ch === ']') depth--
                i++
                if (depth === 0) return i
            }
            throw new Error('unterminated value')
        }
        while (i < this.text.length && !',}] \t\r\n'.includes(this.text[i])) {
            i++
        }
        return i
    }

    /** The members of the object that starts at i. */
    members (i:number):Member[] {
        if (this.text[i] !== '{') throw new Error('not an object')
        const out:Member[] = []
        i = this.ws(i + 1)
        while (this.text[i] !== '}') {
            if (this.text[i] !== '"') throw new Error('bad key')
            const keyEnd = this.string(i)
            const colon = this.ws(keyEnd)
            if (this.text[colon] !== ':') throw new Error('no colon')
            const valStart = this.ws(colon + 1)
            const valEnd = this.value(valStart)
            out.push({
                key: this.text.slice(i, keyEnd),
                keyStart: i,
                valStart,
                valEnd
            })
            i = this.ws(valEnd)
            if (this.text[i] === ',') i = this.ws(i + 1)
        }
        return out
    }

    /** The starts of the elements of the array that starts at i. */
    elements (i:number):number[] {
        if (this.text[i] !== '[') throw new Error('not an array')
        const out:number[] = []
        i = this.ws(i + 1)
        while (this.text[i] !== ']') {
            out.push(i)
            i = this.ws(this.value(i))
            if (this.text[i] === ',') i = this.ws(i + 1)
        }
        return out
    }
}

/**
 * Set one task's status by editing the text, so the rest of the file
 * keeps its formatting. Returns null when the text cannot be edited.
 */
function editStatusText (
    text:string, index:number, status:TaskStatus
):string|null {
    const sc = new Scanner(text)
    const top = sc.members(sc.ws(0))
    const tasks = top.find(m => m.key === '"tasks"')
    if (!tasks) return null
    const start = sc.elements(tasks.valStart)[index]
    if (start === undefined) return null
    const members = sc.members(start)
    const json = JSON.stringify(status)
    const existing = members.find(m => m.key === '"status"')
    if (existing) {
        return text.slice(0, existing.valStart) + json +
            text.slice(existing.valEnd)
    }
    const last = members[members.length - 1]
    if (!last) return null
    const before = text.slice(0, last.keyStart)
    const lineStart = Math.max(
        before.lastIndexOf('\n'), before.lastIndexOf('\r')
    ) + 1
    const gap = before.slice(lineStart)
    const ownLine = /^[ \t]*$/.test(gap) && lineStart > 0
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const sep = ownLine ? `,${eol}${gap}` : ', '
    return text.slice(0, last.valEnd) + `${sep}"status": ${json}` +
        text.slice(last.valEnd)
}

export function setTaskStatus (
    path:string, id:string, status:TaskStatus
):void {
    const text = readFileSync(path, 'utf8')
    const data = JSON.parse(text)
    const list = data.tasks as Record<string, unknown>[]
    const index = list.findIndex(t => t.id === id)
    if (index === -1) throw new Error(`no task with id ${id}`)
    try {
        const edited = editStatusText(text, index, status)
        if (edited !== null) {
            const expected = structuredClone(data)
            expected.tasks[index].status = status
            if (isDeepStrictEqual(JSON.parse(edited), expected)) {
                writeFileSync(path, edited)
                return
            }
        }
    } catch {
        // Fall through to the rewrite
    }
    list[index].status = status
    writeFileSync(path, JSON.stringify(data, null, 4) + '\n')
}
