import { spawn } from 'node:child_process'
import { addGroup } from './groups.js'

export interface GroupOptions {
    command:string
    args:string[]
    cwd:string
    env:NodeJS.ProcessEnv
    timeoutMs:number
    signal?:AbortSignal
    /** Text written to the child's stdin. Without it stdin is ignored. */
    stdin?:string
    /** Sees each stdout chunk as it arrives. */
    onStdout?:(chunk:Buffer) => void
    /** Do not keep stdout, for a caller that reads it through onStdout. */
    discardStdout?:boolean
}

export interface GroupResult {
    exitCode:number|null
    /** stdout and stderr, in arrival order */
    output:string
    stdout:string
    stderr:string
    timedOut:boolean
    aborted:boolean
    /** The message of a spawn error, if the process could not start */
    error?:string
}

const KILL_GRACE_MS = 2000
const DRAIN_MS = 200

/**
 * Run a command in its own process group. The group is registered, so
 * it dies when the runner exits. A timeout or an abort sends SIGTERM,
 * then SIGKILL after a grace period. When the leader exits, anything
 * left in the group is killed. Every timer and listener is cleared on
 * finish.
 */
export function runInGroup (opts:GroupOptions):Promise<GroupResult> {
    const { signal } = opts
    if (signal?.aborted) {
        return Promise.resolve({
            exitCode: null,
            output: '',
            stdout: '',
            stderr: '',
            timedOut: false,
            aborted: true
        })
    }
    return new Promise((resolvePromise) => {
        const child = spawn(opts.command, opts.args, {
            cwd: opts.cwd,
            env: opts.env,
            detached: true,
            stdio: [opts.stdin === undefined ? 'ignore' : 'pipe',
                'pipe', 'pipe']
        })
        const handle = child.pid === undefined ?
            null :
            addGroup(child.pid)
        const all:Buffer[] = []
        const out:Buffer[] = []
        const err:Buffer[] = []
        let timedOut = false
        let aborted = false
        let finished = false
        let error:string|undefined
        let killTimer:NodeJS.Timeout|undefined
        let drain:NodeJS.Timeout|undefined

        const killGroup = (sig:NodeJS.Signals) => {
            if (child.pid === undefined) return
            try {
                process.kill(-child.pid, sig)
            } catch { /* group already gone */ }
        }
        const stop = () => {
            killGroup('SIGTERM')
            clearTimeout(killTimer)
            killTimer = setTimeout(() => killGroup('SIGKILL'),
                KILL_GRACE_MS)
        }
        const finish = (exitCode:number|null) => {
            if (finished) return
            finished = true
            clearTimeout(timer)
            clearTimeout(killTimer)
            clearTimeout(drain)
            signal?.removeEventListener('abort', onAbort)
            child.stdout!.destroy()
            child.stderr!.destroy()
            handle?.done()
            const res:GroupResult = {
                exitCode,
                output: Buffer.concat(all).toString('utf8'),
                stdout: Buffer.concat(out).toString('utf8'),
                stderr: Buffer.concat(err).toString('utf8'),
                timedOut,
                aborted
            }
            if (error !== undefined) res.error = error
            resolvePromise(res)
        }
        const onAbort = () => {
            aborted = true
            stop()
        }
        const timer = setTimeout(() => {
            timedOut = true
            stop()
        }, opts.timeoutMs)

        child.stdout!.on('data', (d:Buffer) => {
            if (!opts.discardStdout) {
                all.push(d)
                out.push(d)
            }
            opts.onStdout?.(d)
        })
        child.stderr!.on('data', (d:Buffer) => {
            all.push(d)
            err.push(d)
        })
        if (opts.stdin !== undefined) {
            child.stdin!.on('error', () => { /* child closed stdin */ })
            child.stdin!.end(opts.stdin)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        child.on('error', (e) => {
            error = e.message
            finish(null)
        })
        // A leftover child can hold the pipes open, so do not wait on
        // close forever once the leader has exited.
        child.on('exit', (code) => {
            // The leader's group id stays valid while any member lives,
            // so this also stops children the command left behind.
            killGroup('SIGKILL')
            drain = setTimeout(() => finish(code), DRAIN_MS)
            child.on('close', () => finish(code))
        })
    })
}
