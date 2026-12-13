import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addGroupsFile, killRecorded } from '../core/groups.js'
import { runInGroup } from '../core/spawn.js'
import { MINI_SYSTEM_PROMPT, renderTaskPrompt } from '../core/prompt.js'
import type {
    Progress, SessionEnd, Settings, Worker, WorkerInput, WorkerKind,
    WorkerResult
} from '../core/types.js'
import { extensionSource, type ExtConfig } from './pi-extension.js'

export interface PiSummary {
    turns:number
    runChecks:number
    outputTokens:number|null
    stopReason:string|null
    error:string|null
}

export interface PiWorkerOptions {
    piCommand?:string
    // The environment Pi runs with, and whose PATH finds it
    env?:NodeJS.ProcessEnv
}

const TOOLS = 'read,edit,write,run_check'
const STDERR_CHARS = 4000

export function piArgs (
    extPath:string,
    model:string,
    settings:Settings
):string[] {
    const args = [
        '-p', '--mode', 'json', '--no-session', '--no-context-files',
        '--no-skills', '--no-extensions', '--no-mcp',
        '--no-prompt-templates', '--offline', '-na',
        '-e', extPath,
        '--provider', 'tiiny', '--model', model,
        '--tools', TOOLS,
        '--system-prompt', MINI_SYSTEM_PROMPT
    ]
    if (settings.thinking !== null) args.push('--thinking', settings.thinking)
    return args
}

/** Summarize Pi's JSON event stream. Lines that are not JSON are skipped. */
export function readPiEvents (stdout:string):PiSummary {
    const sum:PiSummary = {
        turns: 0,
        runChecks: 0,
        outputTokens: null,
        stopReason: null,
        error: null
    }
    for (const line of stdout.split('\n')) {
        let ev:any
        try {
            ev = JSON.parse(line)
        } catch {
            continue
        }
        if (ev === null || typeof ev !== 'object') continue
        if (ev.type === 'turn_end') {
            // An aborted turn, as at the turn cap, sent no request
            if (ev.message?.stopReason !== 'aborted') sum.turns++
        } else if (ev.type === 'tool_execution_start' &&
            ev.toolName === 'run_check') {
            sum.runChecks++
        } else if (ev.type === 'message_end' &&
            ev.message?.role === 'assistant') {
            const out = ev.message.usage?.output
            if (typeof out === 'number') {
                sum.outputTokens = (sum.outputTokens ?? 0) + out
            }
        } else if (ev.type === 'agent_end' && Array.isArray(ev.messages)) {
            const last = [...ev.messages].reverse().find(
                (m:any) => m?.role === 'assistant'
            )
            if (last) {
                sum.stopReason = typeof last.stopReason === 'string' ?
                    last.stopReason :
                    null
                sum.error = typeof last.errorMessage === 'string' ?
                    last.errorMessage :
                    null
            }
        }
    }
    return sum
}

export interface PiCount {
    turns:number
    runChecks:number
}

const STREAMING = '{"type":"message_update"'

/**
 * What one line of Pi's event stream says about the session, for the
 * status line, or null when it says nothing. Counts turns and checks
 * in `count`.
 */
export function piProgress (line:string, count:PiCount):Progress|null {
    // Deltas come many times a second: no need to parse them
    if (line.startsWith(STREAMING)) return { activity: 'generating' }
    let ev:any
    try {
        ev = JSON.parse(line)
    } catch {
        return null
    }
    if (ev?.type === 'turn_start') {
        count.turns++
        return { turn: count.turns, activity: 'waiting for model' }
    }
    if (ev?.type === 'tool_execution_start') {
        if (ev.toolName === 'run_check') {
            count.runChecks++
            return { runChecks: count.runChecks, activity: 'running check' }
        }
        return {
            activity: typeof ev.toolName === 'string' ? ev.toolName : 'tool'
        }
    }
    return null
}

export function piWorker (opts:PiWorkerOptions = {}):Worker {
    const command = opts.piCommand ?? 'pi'
    const env = opts.env ?? process.env
    return {
        runner: 'minitask',
        attempt: (input) => attempt(input, command, env)
    }
}

interface PiRun {
    code:number|null
    stdout:string
    stderr:string
    timedOut:boolean
    spawnError:string|null
}

async function attempt (
    input:WorkerInput,
    command:string,
    env:NodeJS.ProcessEnv
):Promise<WorkerResult> {
    const { settings } = input
    const start = performance.now()
    const ext = join(tmpdir(),
        `minitask-ext-${randomBytes(8).toString('hex')}.ts`)
    let agentDir:string|null = null
    let run:PiRun
    let recorded:{ done:() => void }|null = null
    let groupsFile:string|null = null
    try {
        writeFileSync(ext, extensionSource(), { flag: 'wx', mode: 0o600 })
        agentDir = mkdtempSync(join(tmpdir(), 'minitask-pi-'))
        groupsFile = join(agentDir, 'groups')
        recorded = addGroupsFile(groupsFile)
        input.progress?.({ activity: 'starting pi' })
        const config:ExtConfig = {
            baseUrl: input.device.baseUrl,
            model: input.model,
            root: input.root,
            edit: input.task.edit,
            check: input.task.check,
            checkTimeoutMs: settings.checkTimeoutMs,
            turns: settings.turns,
            temperature: settings.temperature,
            maxTokens: settings.maxTokens,
            extraBody: settings.extraBody,
            reasoning: settings.thinking !== null,
            groupsFile
        }
        run = await runPi(command, piArgs(ext, input.model, settings), {
            cwd: input.root,
            env: {
                ...env,
                TIINY_API_KEY: input.device.apiKey,
                PI_CODING_AGENT_DIR: agentDir,
                MINITASK_EXT_CONFIG: JSON.stringify(config)
            },
            stdin: renderTaskPrompt(input.parts, 'minitask'),
            timeoutMs: settings.timeoutMs,
            signal: input.signal,
            progress: input.progress
        })
    } finally {
        // Pi has stopped, so the file is complete: kill the checks it
        // started and did not finish, then remove the directory
        if (groupsFile !== null) killRecorded(groupsFile)
        recorded?.done()
        rmSync(ext, { force: true })
        if (agentDir !== null) {
            rmSync(agentDir, { recursive: true, force: true })
        }
    }

    const sum = readPiEvents(run.stdout)
    const done = (
        kind:WorkerKind,
        sessionEnd:SessionEnd,
        message:string
    ):WorkerResult => ({
        kind,
        message: hideKey(message, input.device.apiKey),
        stats: {
            seconds: (performance.now() - start) / 1000,
            outputTokens: sum.outputTokens,
            turns: sum.turns,
            sessionEnd,
            runChecks: sum.runChecks
        }
    })

    if (run.spawnError !== null) {
        return done('harness-error', 'harness-error',
            `cannot run pi: ${run.spawnError}`)
    }
    if (input.signal.aborted) {
        return done('harness-error', 'harness-error', 'interrupted')
    }
    if (run.timedOut) {
        return done('timeout', 'timeout',
            `session timed out after ${settings.timeoutMs / 1000} s`)
    }
    if (run.code !== 0 || sum.stopReason === 'error') {
        const why = sum.error ?? lastLine(run.stderr) ??
            `pi exited with code ${run.code}`
        return done('harness-error', 'harness-error', `pi failed: ${why}`)
    }
    if (sum.stopReason === 'aborted' && sum.turns >= settings.turns) {
        return done('finished', 'turn-cap',
            `session reached the turn cap of ${settings.turns}`)
    }
    return done('finished', 'stop', 'session ended')
}

function hideKey (text:string, key:string):string {
    return key === '' ? text : text.replaceAll(key, '***')
}

function lastLine (text:string):string|null {
    const lines = text.split('\n').map(l => l.trim()).filter(l => l !== '')
    return lines.length === 0 ? null : lines[lines.length - 1]
}

/**
 * Run Pi in its own process group. Stdout keeps every line except
 * streaming deltas, which are dropped as they arrive.
 */
async function runPi (
    command:string,
    args:string[],
    opts:{
        cwd:string
        env:NodeJS.ProcessEnv
        stdin:string
        timeoutMs:number
        signal:AbortSignal
        progress?:(p:Progress) => void
    }
):Promise<PiRun> {
    const kept:string[] = []
    let partial = ''
    const count:PiCount = { turns: 0, runChecks: 0 }
    const keep = (line:string) => {
        if (opts.progress) {
            const p = piProgress(line, count)
            if (p !== null) opts.progress(p)
        }
        if (!line.startsWith(STREAMING)) kept.push(line)
    }
    const res = await runInGroup({
        command,
        args,
        cwd: opts.cwd,
        env: opts.env,
        stdin: opts.stdin,
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
        discardStdout: true,
        onStdout: (chunk) => {
            const lines = (partial + chunk.toString('utf8')).split('\n')
            partial = lines.pop() ?? ''
            for (const line of lines) keep(line)
        }
    })
    keep(partial)
    return {
        code: res.exitCode,
        stdout: kept.join('\n'),
        stderr: res.stderr.slice(-STDERR_CHARS),
        timedOut: res.timedOut,
        spawnError: res.error ?? null
    }
}
