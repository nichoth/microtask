import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The entries are bundled next to the test bundle by scripts/test.sh
export function entryPath (runner:'microtask'|'minitask'):string {
    return fileURLToPath(new URL(`./cli/${runner}.js`, import.meta.url))
}

export interface CliRun {
    child:ChildProcess
    /** The run's private TMPDIR */
    tmp:string
    exited:Promise<{ code:number|null, signal:NodeJS.Signals|null }>
}

/**
 * Start the built CLI as a real process. A failing test leaves nothing
 * behind: the runner is killed after a minute, if nothing else did.
 */
export function startCli (
    runner:'microtask'|'minitask',
    args:string[],
    opts:{ cwd:string, env:Record<string, string|undefined> }
):CliRun {
    // A private temp directory: a forced exit leaves temp files, and
    // other suites check the shared one
    const TMPDIR = mkdtempSync(join(tmpdir(), 'mr-cli-'))
    const child = spawn(process.execPath, [entryPath(runner), ...args], {
        cwd: opts.cwd,
        env: { ...process.env, TMPDIR, ...opts.env },
        stdio: 'ignore',
        timeout: 60000,
        killSignal: 'SIGKILL'
    })
    const exited = new Promise<{
        code:number|null, signal:NodeJS.Signals|null
    }>((resolve) => {
        child.on('exit', (code, signal) => resolve({ code, signal }))
    })
    return { child, tmp: TMPDIR, exited }
}

export function alive (pid:number):boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

/** Poll until `cond` is true. Throws at the deadline. */
export async function waitFor (
    cond:() => boolean,
    what:string,
    ms = 20000
):Promise<void> {
    const end = Date.now() + ms
    while (!cond()) {
        if (Date.now() > end) throw new Error('timed out waiting for ' + what)
        await new Promise(resolve => setTimeout(resolve, 20))
    }
}
