import { runInGroup } from './spawn.js'

export interface CheckResult {
    exitCode:number|null
    output:string
    timedOut:boolean
    aborted:boolean
}

const KEY_VAR = 'TIINY_API_KEY'

/** The environment a check runs with: this one, without the API key. */
function checkEnv ():NodeJS.ProcessEnv {
    const out = { ...process.env }
    delete out[KEY_VAR]
    return out
}

/**
 * Run a shell command, combining stdout and stderr, without the API
 * key in its environment. On timeout or abort the whole process group
 * is killed.
 */
export function runCheck (
    command:string,
    cwd:string,
    timeoutMs:number,
    signal?:AbortSignal
):Promise<CheckResult> {
    return runInGroup({
        command: 'sh',
        args: ['-c', command],
        cwd,
        env: checkEnv(),
        timeoutMs,
        signal
    }).then(res => ({
        exitCode: res.exitCode,
        output: res.output,
        timedOut: res.timedOut,
        aborted: res.aborted
    }))
}
