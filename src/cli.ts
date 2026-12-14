import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import yargs, { type Argv } from 'yargs'
import { recoverCrashed } from './core/attempt.js'
import {
    chooseModel, DeviceError, listModels, resolveBaseUrl
} from './core/device.js'
import { dirtyPaths, repoRoot } from './core/git.js'
import {
    formatHeader, formatSummary, formatValid, type Paint
} from './core/log.js'
import { runnable, runQueue, scopeCode } from './core/runner.js'
import {
    selectTaskFile, type PickSpec, type Selection
} from './core/select.js'
import { installSkills, linkSkills } from './core/skills.js'
import { resolveSettings, type FlagOverrides } from './core/settings.js'
import { loadTaskFile, TaskFileError } from './core/tasks.js'
import type {
    RunnerName, StatusSink, TaskFile, Worker
} from './core/types.js'
import { redCheck, validateTasks } from './core/validate.js'
import { completionWorker } from './workers/completion.js'
import { piWorker } from './workers/pi.js'

/** `out` and `err` each take one line, without a newline. */
export interface Io {
    cwd:string
    env:NodeJS.ProcessEnv
    home:string
    out:(s:string) => void
    err:(s:string) => void
    signal:AbortSignal
    /** The package's skills/ directory, copied by `init`. */
    skillsDir:string
    /** Ask for one spec. Supplied only when there is a terminal. */
    pick?:PickSpec
    /** Colors for the summary. Supplied only when stdout has them. */
    paint?:Paint
    /** The live status line. Supplied only when stdout is a terminal. */
    status?:StatusSink
}

const INTERRUPTED = 130

class UsageError extends Error {}

interface Parsed {
    command:'run'|'validate'|'init'
    tasks:string|null
    spec:string|null
    model:string|null
    only:string|null
    red:boolean
    global:boolean
    force:boolean
    flags:FlagOverrides
}

type ParseResult =
    { kind:'ok', parsed:Parsed }|
    { kind:'help', text:string }|
    { kind:'error', text:string }

function positive (name:string, raw:string, integer:boolean):number {
    const n = Number(raw)
    const ok = raw.trim() !== '' && Number.isFinite(n) && n > 0 &&
        (!integer || Number.isInteger(n))
    if (!ok) {
        throw new UsageError(`--${name} must be a positive ` +
            (integer ? 'integer' : 'number'))
    }
    return n
}

const TASKS_OPTION = {
    type: 'string',
    describe: 'the task file (default: that of the unfinished spec, ' +
        'picked if there are several)'
} as const

const SPEC_OPTION = {
    type: 'string',
    describe: 'the feature whose .scratch/<feature>/microtasks/' +
        'tasks.json to use'
} as const

function cli (runner:RunnerName):Argv {
    return yargs()
        .scriptName(runner)
        .exitProcess(false)
        .strict()
        .version(false)
        .help()
        .alias('help', 'h')
        .command('run', 'run the pending tasks', y => {
            const run = y
                .option('tasks', TASKS_OPTION)
                .option('spec', SPEC_OPTION)
                .option('model', {
                    type: 'string',
                    describe: 'a model the device lists'
                })
                .option('attempts', {
                    type: 'string',
                    describe: 'attempts per task'
                })
                .option('only', {
                    type: 'string',
                    describe: 'run only the task with this id'
                })
                .option('timeout', {
                    type: 'string',
                    describe: runner === 'minitask' ?
                        'seconds per session' :
                        'seconds per request'
                })
            return runner === 'minitask' ?
                run.option('turns', {
                    type: 'string',
                    describe: 'Pi turns per session'
                }) :
                run
        })
        .command('validate', 'check the task file', y => y
            .option('tasks', TASKS_OPTION)
            .option('spec', SPEC_OPTION)
            .option('red', {
                type: 'boolean',
                describe: 'also check that every pending check fails'
            }))
        .command('init', 'install the microtickets skill', y => y
            .option('global', {
                type: 'boolean',
                describe: 'install to ~/.agents/skills, not the repo'
            })
            .option('force', {
                type: 'boolean',
                describe: 'replace a skill whose files differ'
            }))
        .demandCommand(1, 'expected a command: run, validate or init')
}

function str (v:unknown):string|null {
    return typeof v === 'string' ? v : null
}

function toParsed (argv:Record<string, unknown>):Parsed {
    const command = (argv._ as unknown[])[0]
    if (command !== 'run' && command !== 'validate' &&
        command !== 'init') {
        throw new UsageError('expected a command: run, validate or init')
    }
    const flags:FlagOverrides = {}
    const attempts = str(argv.attempts)
    if (attempts !== null) {
        flags.attempts = positive('attempts', attempts, true)
    }
    const turns = str(argv.turns)
    if (turns !== null) flags.turns = positive('turns', turns, true)
    const timeout = str(argv.timeout)
    if (timeout !== null) {
        flags.timeout = positive('timeout', timeout, false)
    }
    if (Array.isArray(argv.spec)) {
        throw new UsageError('--spec takes one feature')
    }
    if (Array.isArray(argv.tasks)) {
        throw new UsageError('--tasks takes one file')
    }
    return {
        command,
        tasks: str(argv.tasks),
        spec: str(argv.spec),
        model: str(argv.model),
        only: str(argv.only),
        red: argv.red === true,
        global: argv.global === true,
        force: argv.force === true,
        flags
    }
}

function parse (runner:RunnerName, args:string[]):Promise<ParseResult> {
    return new Promise(resolve => {
        // With a callback, yargs returns help and errors as text
        // instead of printing them or exiting.
        cli(runner).parse(args, {}, (err, argv, output) => {
            if (err) {
                resolve({ kind: 'error', text: output || err.message })
            } else if (argv.help === true) {
                resolve({ kind: 'help', text: output })
            } else {
                try {
                    resolve({ kind: 'ok', parsed: toParsed(argv) })
                } catch (e) {
                    if (!(e instanceof UsageError)) throw e
                    resolve({ kind: 'error', text: e.message })
                }
            }
        })
    })
}

/** Pi is found on, and runs with, the CLI's own environment. */
function workerFor (runner:RunnerName, io:Io):Worker {
    return runner === 'microtask' ?
        completionWorker() :
        piWorker({ env: io.env })
}

const PI_VERSION_TIMEOUT_MS = 30000

/** Pi's version line, or null when Pi does not run. */
function piVersion (env:NodeJS.ProcessEnv):string|null {
    const res = spawnSync('pi', ['--version'], {
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: PI_VERSION_TIMEOUT_MS
    })
    if (res.error !== undefined || res.status !== 0) return null
    return res.stdout.trim().split('\n')[0] ?? ''
}

/** What runs the model, as the run's first line names it. */
function harnessName (pi:string|null):string {
    if (pi === null) return 'none (chat completions)'
    return pi === '' ? 'pi' : `pi ${pi}`
}

function loadTasks (path:string, io:Io):TaskFile|null {
    try {
        return loadTaskFile(path)
    } catch (e) {
        if (e instanceof TaskFileError) {
            for (const problem of e.problems) io.err(problem)
            return null
        }
        throw e
    }
}

type Chosen = Extract<Selection, { kind:'ok' }>

/** The chosen task file, or the exit code after saying why not. */
async function select (
    root:string, p:Parsed, io:Io
):Promise<Chosen|number> {
    const selected = await selectTaskFile(root, io.cwd, p, io)
    if (selected.kind === 'fail') {
        lines(selected.message, selected.code === 0 ? io.out : io.err)
        return selected.code
    }
    if (selected.found !== null) io.out(`Using spec: ${selected.found}`)
    return selected
}

function checkTasks (
    runner:RunnerName, root:string, file:TaskFile, p:Parsed, io:Io
):boolean {
    const settings = resolveSettings(runner, file.options, p.flags)
    const report = validateTasks(root, file, settings, runner)
    for (const w of report.warnings) io.out(`warning: ${w}`)
    for (const e of report.errors) io.err(`error: ${e}`)
    return report.errors.length === 0
}

/** Undo a crashed attempt, then say whether the tree is clean. */
function cleanTree (root:string, io:Io):boolean {
    const rec = recoverCrashed(root)
    if (rec) io.out(`restored ${rec.edit} from an interrupted run`)
    const dirty = dirtyPaths(root)
    if (dirty.length === 0) return true
    io.err('working tree is not clean:')
    for (const d of dirty) io.err(`  ${d}`)
    return false
}

async function validateCommand (
    runner:RunnerName, p:Parsed, io:Io
):Promise<number> {
    const root = realpathSync(repoRoot(io.cwd))
    const selected = await select(root, p, io)
    if (typeof selected === 'number') return selected
    const { path } = selected
    if (p.red && !cleanTree(root, io)) return 1
    const file = loadTasks(path, io)
    if (file === null) return 1
    let ok = checkTasks(runner, root, file, p, io)
    if (ok && p.red) {
        const settings = resolveSettings(runner, file.options, p.flags)
        const red = await redCheck(root, file, settings, io.signal)
        if (io.signal.aborted) return INTERRUPTED
        for (const id of red.alreadyPassing) {
            io.out(`warning: ${id}: check already passes before the change`)
        }
        for (const id of red.notChecked) io.out(`${id}: not checked`)
        if (red.strays.length > 0) {
            io.err('checks left files behind:')
            for (const s of red.strays) io.err(`  ${s}`)
            ok = false
        }
    }
    if (!ok) return 1
    const count = file.tasks.length
    io.out(formatValid(relative(root, path), count, io.paint))
    return 0
}

async function runCommand (
    runner:RunnerName, p:Parsed, io:Io
):Promise<number> {
    const worker = workerFor(runner, io)
    const root = realpathSync(repoRoot(io.cwd))
    const selected = await select(root, p, io)
    if (typeof selected === 'number') {
        // "All finished" is read from disk, where a task whose commit
        // never happened says done too
        return selected === 0 && !cleanTree(root, io) ? 1 : selected
    }
    const { path, feature } = selected
    if (!cleanTree(root, io)) return 1
    const file = loadTasks(path, io)
    if (file === null) return 1
    if (!checkTasks(runner, root, file, p, io)) return 1
    if (p.only !== null && !file.tasks.some(t => t.id === p.only)) {
        io.err(`no task with id ${p.only}`)
        return 1
    }
    // Nothing for the device to do, so do not ask it for a model
    if (runnable(file.tasks, p.only).length === 0) {
        io.out('nothing to run')
        io.out(formatSummary([], file.tasks, {
            feature,
            taskFile: relative(root, path),
            paint: io.paint
        }))
        return scopeCode(file.tasks, p.only)
    }
    const apiKey = io.env.TIINY_API_KEY
    if (!apiKey) {
        io.err('TIINY_API_KEY is not set')
        return 1
    }
    const baseUrl = resolveBaseUrl(io.env, io.home)
    if (baseUrl === null) {
        io.err('no device endpoint: set TIINY_BASE_URL or configure tiiny')
        return 1
    }
    const pi = runner === 'minitask' ? piVersion(io.env) : null
    if (runner === 'minitask' && pi === null) {
        io.err('pi is not on PATH, or pi --version failed')
        return 1
    }
    const device = { baseUrl, apiKey }
    const settings = resolveSettings(runner, file.options, p.flags)
    let ids:string[]
    try {
        ids = await listModels(device, 5000, io.signal)
    } catch (e) {
        if (io.signal.aborted) return INTERRUPTED
        if (e instanceof DeviceError) {
            io.err(e.message)
            return 3
        }
        throw e
    }
    if (io.signal.aborted) return INTERRUPTED
    const choice = chooseModel(ids, p.model)
    if (!choice.ok) {
        io.err(p.model === null ?
            'pick a model with --model. Available:' :
            `model ${p.model} is not listed. Available:`)
        for (const id of choice.ids) io.err(`  ${id}`)
        return 1
    }
    io.out(formatHeader({
        runner,
        harness: harnessName(pi),
        model: choice.id
    }))
    return runQueue({
        root,
        taskFile: file,
        feature,
        settings,
        worker,
        device,
        model: choice.id,
        only: p.only,
        signal: io.signal,
        out: io.out,
        paint: io.paint,
        status: io.status
    })
}

/**
 * Copy the package's skills into the repo's .agents/skills, or with
 * --global into ~/.agents/skills, and link each one from .claude/skills
 * next to it, because Claude Code reads only .claude.
 */
function initCommand (p:Parsed, io:Io):number {
    const base = p.global ? io.home : repoRoot(io.cwd)
    const copied = installSkills(io.skillsDir,
        join(base, '.agents', 'skills'), p.force)
    const linked = linkSkills(copied, join(base, '.claude', 'skills'),
        p.force)
    let ok = true
    for (const r of [...copied, ...linked]) {
        const where = relative(io.cwd, r.target) || r.target
        if (r.action === 'conflict') {
            io.err(`${where} ${linked.includes(r) ?
                'is in the way of a link to .agents' :
                'has other changes'}; pass --force to replace it`)
            ok = false
        } else {
            io.out(`${r.action === 'unchanged' ?
                'up to date' :
                r.action} ${where}`)
        }
    }
    return ok ? 0 : 1
}

function lines (text:string, write:(s:string) => void):void {
    for (const line of text.split('\n')) write(line)
}

export async function main (
    runner:RunnerName,
    argv:string[],
    io:Io
):Promise<number> {
    const res = await parse(runner, argv)
    if (res.kind === 'help') {
        lines(res.text, io.out)
        return 0
    }
    if (res.kind === 'error') {
        lines(res.text, io.err)
        return 1
    }
    const p = res.parsed
    try {
        if (p.command === 'init') return initCommand(p, io)
        return p.command === 'run' ?
            await runCommand(runner, p, io) :
            await validateCommand(runner, p, io)
    } catch (e) {
        io.err((e as Error).message)
        return 1
    }
}
