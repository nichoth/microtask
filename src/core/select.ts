import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import { loadTaskFile, TaskFileError } from './tasks.js'
import type { Task } from './types.js'

export interface TaskFlags {
    tasks:string|null
    spec:string|null
}

export interface SpecChoice {
    name:string
    label:string
}

/** Ask a person for one spec. Resolves to its name. */
export type PickSpec = (
    choices:SpecChoice[], signal:AbortSignal
) => Promise<string>

/** `pick` is absent when there is no terminal to ask in. */
export interface Ask {
    pick?:PickSpec
    signal:AbortSignal
}

/**
 * `path` is a realpath inside the repo. `feature` is null for a task
 * file outside `.scratch/<feature>/microtasks/tasks.json`. `found` is
 * the spec chosen because no flag named one.
 */
export type Selection =
    { kind:'ok', path:string, feature:string|null, found:string|null }|
    { kind:'fail', message:string, code:number }

function fail (message:string) {
    return { kind: 'fail' as const, message, code: 1 }
}

function featureOf (rel:string):string|null {
    const parts = rel.split(sep)
    if (parts.length < 4 || parts[0] !== '.scratch' ||
        parts.at(-2) !== 'microtasks' || parts.at(-1) !== 'tasks.json') {
        return null
    }
    return parts.slice(1, -2).join('/')
}

/** The feature's task file, or null unless its name is under .scratch. */
function specPath (root:string, spec:string):string|null {
    const scratch = join(root, '.scratch')
    const dir = resolve(scratch, spec)
    if (isAbsolute(spec) || !dir.startsWith(scratch + sep)) return null
    return join(dir, 'microtasks', 'tasks.json')
}

interface Spec {
    name:string
    path:string
}

/** The direct children of .scratch/ that hold a task file, by name. */
function specsIn (root:string):Spec[] {
    const scratch = join(root, '.scratch')
    if (!existsSync(scratch)) return []
    return readdirSync(scratch).sort()
        .map(name => ({
            name,
            path: join(scratch, name, 'microtasks', 'tasks.json')
        }))
        .filter(spec => existsSync(spec.path))
}

/**
 * `auth (3 pending, 1 escalated)` or `auth (invalid task file)`, or null
 * for a finished spec.
 */
function openLabel ({ name, path }:Spec):string|null {
    let tasks:Task[]
    try {
        tasks = loadTaskFile(path).tasks
    } catch (e) {
        if (e instanceof TaskFileError) return `${name} (invalid task file)`
        throw e
    }
    const counts = (['pending', 'escalated'] as const)
        .map(status => ({
            status,
            n: tasks.filter(t => t.status === status).length
        }))
        .filter(c => c.n > 0)
        .map(c => `${c.n} ${c.status}`)
    return counts.length === 0 ? null : `${name} (${counts.join(', ')})`
}

/** The pick, or null if Ctrl-C or the abort signal stopped it. */
async function pickName (
    pick:PickSpec, choices:SpecChoice[], signal:AbortSignal
):Promise<string|null> {
    if (signal.aborted) return null
    try {
        const name = await pick(choices, signal)
        return signal.aborted ? null : name
    } catch (e) {
        // The prompt reads Ctrl-C itself, so the signal does not fire
        if (signal.aborted || (e as Error).name === 'ExitPromptError') {
            return null
        }
        throw e
    }
}

/** The one unfinished spec, or the one picked out of several. */
async function findSpec (root:string, ask:Ask):Promise<Wanted> {
    const specs = specsIn(root)
    if (specs.length === 0) return fail('no task files under .scratch/')
    const open = specs.flatMap(spec => {
        const label = openLabel(spec)
        return label === null ? [] : [{ ...spec, label }]
    })
    if (open.length === 0) {
        return { kind: 'fail', message: 'all specs are finished', code: 0 }
    }
    let chosen = open[0]
    if (open.length > 1 && ask.pick) {
        const choices = open.map(({ name, label }) => ({ name, label }))
        const name = await pickName(ask.pick, choices, ask.signal)
        if (name === null) {
            return { kind: 'fail', message: 'interrupted', code: 130 }
        }
        chosen = open.find(spec => spec.name === name)!
    } else if (open.length > 1) {
        const list = open.map(spec => `  ${spec.label}`)
        return fail(['several specs are unfinished; pass --spec <name>:',
            ...list].join('\n'))
    }
    return { kind: 'ok', path: chosen.path, found: chosen.name }
}

type Wanted =
    { kind:'ok', path:string, found:string|null }|
    { kind:'fail', message:string, code:number }

/** The task file to use, before any check of where it is. */
async function wantedPath (
    root:string, cwd:string, flags:TaskFlags, ask:Ask
):Promise<Wanted> {
    if (flags.spec !== null) {
        const path = specPath(root, flags.spec)
        return path === null ?
            fail('--spec takes the name of a directory under .scratch/') :
            { kind: 'ok', path, found: null }
    }
    if (flags.tasks !== null) {
        return { kind: 'ok', path: resolve(cwd, flags.tasks), found: null }
    }
    return findSpec(root, ask)
}

/**
 * Choose the task file. It must sit inside the repo and outside .git
 * and .microtask. Git may ignore it: the runner commits it with a
 * forced add. `root` is the repo's realpath.
 */
export async function selectTaskFile (
    root:string, cwd:string, flags:TaskFlags, ask:Ask
):Promise<Selection> {
    if (flags.spec !== null && flags.tasks !== null) {
        return fail('pass --spec or --tasks, not both')
    }
    const wanted = await wantedPath(root, cwd, flags, ask)
    if (wanted.kind === 'fail') return wanted
    let { path } = wanted
    try {
        path = realpathSync(path)
    } catch {
        // loadTaskFile reports the missing file
    }
    const rel = relative(root, path)
    const first = rel.split(sep)[0].toLowerCase()
    if (rel === '' || rel === '..' || rel.startsWith('..' + sep) ||
        isAbsolute(rel) || first === '.git' || first === '.microtask') {
        return fail('the task file must be inside the repository, ' +
            'outside .git and .microtask')
    }
    return {
        kind: 'ok', path, feature: featureOf(rel), found: wanted.found
    }
}
