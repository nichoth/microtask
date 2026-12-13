/**
 * The Pi extension that minitask writes to a temp file for each
 * attempt. Pi loads it with `-e`; it reads its settings from the JSON
 * in `MINITASK_EXT_CONFIG`. It never holds the API key: the provider
 * names the `TIINY_API_KEY` variable and Pi reads it.
 */
export interface ExtConfig {
    baseUrl:string
    model:string
    root:string
    edit:string           // repo-relative
    check:string
    checkTimeoutMs:number
    turns:number
    temperature:number
    maxTokens:number
    extraBody:Record<string, unknown>
    reasoning:boolean
    // Each check records its process group here, one line per event
    groupsFile:string
}

// A standalone module: Pi loads it from the temp directory, so it may
// import only node built-ins and types. Keep it free of backticks.
const SOURCE = String.raw`
import { spawn } from 'node:child_process'
import {
    appendFileSync, existsSync, lstatSync, readlinkSync, realpathSync
} from 'node:fs'
import { homedir } from 'node:os'
import {
    basename, dirname, isAbsolute, join, relative, resolve, sep
} from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

interface ExtConfig {
    baseUrl:string
    model:string
    root:string
    edit:string
    check:string
    checkTimeoutMs:number
    turns:number
    temperature:number
    maxTokens:number
    extraBody:Record<string, unknown>
    reasoning:boolean
    groupsFile:string
}

interface CheckResult {
    code:number|null
    output:string
    timedOut:boolean
}

const OUTPUT_LINES = 60
const KILL_GRACE_MS = 2000
const DRAIN_MS = 200
const MAX_LINKS = 40
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g

// Checks still running, so their groups die if Pi exits first
const groups = new Set<number>()
process.on('exit', () => {
    for (const pid of groups) killGroup(pid, 'SIGKILL')
})

function killGroup (pid:number, sig:NodeJS.Signals):void {
    try {
        process.kill(-pid, sig)
    } catch {
        // group already gone
    }
}

// The same spelling rules Pi's tools apply to a path argument
function expand (raw:string):string {
    let p = raw.replace(UNICODE_SPACES, ' ')
    if (p.startsWith('@')) p = p.slice(1)
    if (p === '~') return homedir()
    if (p.startsWith('~/')) return join(homedir(), p.slice(2))
    if (p.startsWith('file://')) return fileURLToPath(p)
    return p
}

// The real path, following symlinks, including a dangling last link.
// The part that does not exist yet is kept as written.
function canonical (abs:string):string {
    let head = resolve(abs)
    const tail:string[] = []
    for (let links = 0; ;) {
        try {
            return join(realpathSync(head), ...tail.reverse())
        } catch {
            // head is missing, or a link to something missing
        }
        let link = false
        try {
            link = lstatSync(head).isSymbolicLink()
        } catch {
            // head is missing
        }
        if (link && links < MAX_LINKS) {
            links++
            head = resolve(dirname(head), readlinkSync(head))
            continue
        }
        const parent = dirname(head)
        if (parent === head) return join(head, ...tail.reverse())
        tail.push(basename(head))
        head = parent
    }
}

function inside (root:string, path:string):boolean {
    const rel = relative(root, path)
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) &&
        !isAbsolute(rel))
}

// The check's environment: Pi's own, without the API key
function checkEnv ():NodeJS.ProcessEnv {
    const env = { ...process.env }
    delete env.TIINY_API_KEY
    return env
}

function lastLines (text:string, n:number):string {
    const lines = text.replace(/\n$/, '').split('\n')
    return lines.slice(-n).join('\n')
}

// The shell records its own group id before it runs the check, so a
// check is never running unrecorded. The file and the command are
// arguments, never part of the script text.
const RECORD = 'printf "start %s\\n" "$$" >> "$1"; exec sh -c "$2"'

function runCheck (
    command:string,
    cwd:string,
    timeoutMs:number,
    groupsFile:string,
    signal?:AbortSignal
):Promise<CheckResult> {
    return new Promise((done) => {
        const args = ['-c', RECORD, 'sh', groupsFile, command]
        const child = spawn('sh', args, {
            cwd,
            env: checkEnv(),
            detached: true,
            stdio: ['ignore', 'pipe', 'pipe']
        })
        const pid = child.pid
        if (pid !== undefined) groups.add(pid)
        const chunks:Buffer[] = []
        let timedOut = false
        let finished = false
        let killTimer:NodeJS.Timeout|undefined

        const stop = () => {
            if (pid === undefined) return
            killGroup(pid, 'SIGTERM')
            killTimer = setTimeout(() => killGroup(pid, 'SIGKILL'),
                KILL_GRACE_MS)
        }
        const onAbort = () => stop()
        const finish = (code:number|null) => {
            if (finished) return
            finished = true
            clearTimeout(timer)
            clearTimeout(killTimer)
            if (pid !== undefined) {
                groups.delete(pid)
                try {
                    appendFileSync(groupsFile, 'end ' + pid + '\n')
                } catch {
                    // the runner reads what it can
                }
            }
            signal?.removeEventListener('abort', onAbort)
            child.stdout.destroy()
            child.stderr.destroy()
            done({
                code,
                output: Buffer.concat(chunks).toString('utf8'),
                timedOut
            })
        }
        const timer = setTimeout(() => {
            timedOut = true
            stop()
        }, timeoutMs)

        child.stdout.on('data', (d:Buffer) => chunks.push(d))
        child.stderr.on('data', (d:Buffer) => chunks.push(d))
        if (signal?.aborted) stop()
        signal?.addEventListener('abort', onAbort, { once: true })
        child.on('error', () => finish(null))
        child.on('exit', (code) => {
            // Stop whatever the check left running in its group
            if (pid !== undefined) killGroup(pid, 'SIGKILL')
            const drain = setTimeout(() => finish(code), DRAIN_MS)
            child.on('close', () => {
                clearTimeout(drain)
                finish(code)
            })
        })
    })
}

function describe (res:CheckResult, timeoutMs:number):string {
    const head = res.timedOut ?
        'The check timed out after ' + (timeoutMs / 1000) + ' s.' :
        'The check exited with code ' + res.code + '.'
    const out = lastLines(res.output, OUTPUT_LINES)
    return out.trim() === '' ? head : head + '\nLast output:\n' + out
}

export default function (pi:ExtensionAPI) {
    const cfg:ExtConfig = JSON.parse(process.env.MINITASK_EXT_CONFIG ?? '')
    const root = canonical(cfg.root)
    const edit = canonical(join(root, cfg.edit))

    pi.registerProvider('tiiny', {
        name: 'Tiiny',
        baseUrl: cfg.baseUrl,
        apiKey: '$TIINY_API_KEY',
        api: 'openai-completions',
        models: [{
            id: cfg.model,
            name: cfg.model,
            reasoning: cfg.reasoning,
            input: ['text'],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 65536,
            maxTokens: cfg.maxTokens
        }]
    })

    pi.registerTool({
        name: 'run_check',
        label: 'Run check',
        description: 'Run the task check from the repository root. ' +
            'Shows its exit code and the last lines of its output.',
        parameters: { type: 'object', properties: {} },
        async execute (_id:string, _params:unknown, signal?:AbortSignal) {
            const res = await runCheck(cfg.check, root, cfg.checkTimeoutMs,
                cfg.groupsFile, signal)
            return {
                content: [{
                    type: 'text',
                    text: describe(res, cfg.checkTimeoutMs)
                }],
                details: {}
            }
        }
    } as any)

    pi.on('tool_call', (event:any) => {
        const name = event.toolName
        if (name === 'run_check') return
        if (name !== 'read' && name !== 'write' && name !== 'edit') {
            return { block: true, reason: 'Blocked: unknown tool.' }
        }
        const raw = event.input?.path
        if (typeof raw !== 'string' || raw === '') {
            return { block: true, reason: 'A path is required.' }
        }
        const target = canonical(resolve(root, expand(raw)))
        if (name === 'read') {
            if (!inside(root, target)) {
                return {
                    block: true,
                    reason: 'Blocked: reads are limited to the repository.'
                }
            }
            // Pi retries a missing path with other spellings, which are
            // not checked here, so a missing file is never read.
            if (existsSync(target)) return
            return { block: true, reason: 'No such file: ' + raw }
        }
        if (target === edit) return
        return {
            block: true,
            reason: 'Blocked: only ' + cfg.edit + ' may be changed.'
        }
    })

    let turns = 0
    pi.on('turn_end', (_event:unknown, ctx:any) => {
        turns++
        if (turns >= cfg.turns) ctx.abort()
    })

    pi.on('before_provider_request', (event:any) => {
        const payload = { ...event.payload }
        delete payload.max_completion_tokens
        return {
            ...payload,
            temperature: cfg.temperature,
            max_tokens: cfg.maxTokens,
            ...cfg.extraBody
        }
    })
}
`

/** The extension module, as TypeScript source. */
export function extensionSource ():string {
    return SOURCE
}
