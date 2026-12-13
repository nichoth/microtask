import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface FakePiPlan {
    write?:{ path:string, content:string }
    events:'stop'|'error'|'hang'|'turn-cap'|'no-turn'
    exit?:number
    // Hang plans only: SIGTERM does nothing, so only SIGKILL ends it
    ignoreSigterm?:boolean
    // Follow the extension's groups-file contract: start a detached
    // sleeper and record its group. 'finished' also records its end.
    sleeper?:'running'|'finished'
}

export interface FakePiCall {
    argv:string[]
    stdin:string
    cwd:string
    pid:number
    config:string|null
    agentDir:string|null
    extExists:boolean
}

// CommonJS, so Node runs the extensionless file without a package.json
const SCRIPT = String.raw`
const fs = require('node:fs')
const path = require('node:path')

const argv = process.argv.slice(2)
if (argv[0] === '--version') {
    process.stdout.write('0.0.0-fake\n')
    process.exit(0)
}

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const usage = {
    input: 10, output: 7, cacheRead: 0, cacheWrite: 0, totalTokens: 17
}
const assistant = (stopReason, extra) => ({
    role: 'assistant',
    content: [{ type: 'text', text: 'ok' }],
    usage,
    stopReason,
    ...extra
})

async function main () {
    let stdin = ''
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) stdin += chunk
    const e = argv.indexOf('-e')
    const ext = e === -1 ? null : argv[e + 1]
    const plan = JSON.parse(process.env.FAKE_PI ?? '{"events":"stop"}')
    // Before the log: a test may signal as soon as the call is there
    if (plan.events === 'hang' && plan.ignoreSigterm) {
        process.on('SIGTERM', () => {})
    }
    fs.appendFileSync(LOG, JSON.stringify({
        argv,
        stdin,
        cwd: process.cwd(),
        pid: process.pid,
        config: process.env.MINITASK_EXT_CONFIG ?? null,
        agentDir: process.env.PI_CODING_AGENT_DIR ?? null,
        extExists: ext !== null && fs.existsSync(ext)
    }) + '\n')

    if (plan.write) {
        fs.writeFileSync(path.resolve(plan.write.path), plan.write.content)
    }
    if (plan.events === 'no-turn') {
        process.stderr.write('fake pi: cannot start\n')
        process.exit(plan.exit ?? 1)
    }
    if (plan.sleeper) {
        const sleeper = require('node:child_process').spawn(
            'sleep', ['60'], { detached: true, stdio: 'ignore' })
        sleeper.unref()
        const cfg = JSON.parse(process.env.MINITASK_EXT_CONFIG)
        fs.appendFileSync(cfg.groupsFile, 'start ' + sleeper.pid + '\n')
        if (plan.sleeper === 'finished') {
            fs.appendFileSync(cfg.groupsFile, 'end ' + sleeper.pid + '\n')
        }
        fs.appendFileSync(path.join(path.dirname(LOG), 'sleepers.txt'),
            sleeper.pid + '\n')
    }
    out({ type: 'session', version: 3, id: 'fake', cwd: process.cwd() })
    out({ type: 'agent_start' })
    if (plan.events === 'hang') {
        // Ends by itself, so a failing test leaves nothing behind
        setTimeout(() => process.exit(0), 60000)
        return
    }
    const messages = []
    if (plan.events === 'turn-cap') {
        const turns = JSON.parse(process.env.MINITASK_EXT_CONFIG).turns
        for (let i = 0; i < turns; i++) {
            const msg = assistant('toolUse')
            out({ type: 'turn_start' })
            out({ type: 'message_end', message: msg })
            out({
                type: 'tool_execution_start',
                toolCallId: 'c' + i,
                toolName: 'run_check',
                args: {}
            })
            out({ type: 'turn_end', message: msg, toolResults: [] })
            messages.push(msg)
        }
        const aborted = assistant('aborted', {
            errorMessage: 'Request was aborted'
        })
        out({ type: 'turn_start' })
        out({ type: 'message_end', message: aborted })
        out({ type: 'turn_end', message: aborted, toolResults: [] })
        messages.push(aborted)
    } else {
        const msg = plan.events === 'error' ?
            assistant('error', { errorMessage: 'fake provider error' }) :
            assistant('stop')
        out({ type: 'turn_start' })
        out({ type: 'message_end', message: msg })
        out({ type: 'turn_end', message: msg, toolResults: [] })
        messages.push(msg)
    }
    out({ type: 'agent_end', messages, willRetry: false })
    out({ type: 'agent_settled', aborted: plan.events === 'turn-cap' })
    process.exit(plan.exit ?? 0)
}

main()
`

/**
 * Write an executable `pi` into `dir` and return `dir`. Each run appends
 * a FakePiCall to `calls.jsonl` there, then follows the `FAKE_PI` plan.
 */
export function installFakePi (dir:string):string {
    const file = join(dir, 'pi')
    const log = `const LOG = ${JSON.stringify(join(dir, 'calls.jsonl'))}\n`
    writeFileSync(file, `#!${process.execPath}\n${log}${SCRIPT}`)
    chmodSync(file, 0o755)
    return dir
}

export function fakePiCalls (dir:string):FakePiCall[] {
    const log = join(dir, 'calls.jsonl')
    if (!existsSync(log)) return []
    return readFileSync(log, 'utf8').split('\n')
        .filter(line => line.trim() !== '')
        .map(line => JSON.parse(line) as FakePiCall)
}

/** The pids of the sleepers the fake Pi started. */
export function fakePiSleepers (dir:string):number[] {
    const file = join(dir, 'sleepers.txt')
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8').split('\n')
        .filter(line => line.trim() !== '')
        .map(Number)
}
