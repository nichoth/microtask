import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { styleText } from 'node:util'
import { main } from './cli.js'
import type { Paint } from './core/log.js'
import type { RunnerName } from './core/types.js'
import { terminalPicker } from './pick.js'
import { statusLine } from './status.js'

const SIGNALS:NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']

// Under npx one Ctrl-C arrives twice, a few milliseconds apart: npm
// forwards SIGINT to its child, which is also in the terminal's
// foreground group. A signal this soon after the first is that one.
const REPEAT_MS = 200

// start decides when to color, so the stream is not checked again
const COLORS:Paint = {
    green: (s) => styleText('green', s, { validateStream: false }),
    red: (s) => styleText('red', s, { validateStream: false })
}

/**
 * The body of both entry points. The first SIGINT, SIGTERM or SIGHUP
 * asks the run to stop; a second one, more than REPEAT_MS later, exits
 * at once. attempt.json stays, so the next run restores the edit file.
 */
export async function start (runner:RunnerName):Promise<void> {
    const controller = new AbortController()
    let firstAt = 0
    const onSignal = () => {
        const now = performance.now()
        if (!controller.signal.aborted) {
            firstAt = now
            controller.abort()
        } else if (now - firstAt > REPEAT_MS) {
            process.exit(130)
        }
    }
    // Node skips its exit hooks when a signal with no handler ends the
    // process, so SIGHUP needs a handler too.
    for (const sig of SIGNALS) process.on(sig, onSignal)

    // With the terminal gone, writes fail with EIO or EPIPE. That must
    // not end the process before the edit file is restored.
    const ignoreStreamError = () => {}
    process.stdout.on('error', ignoreStreamError)
    process.stderr.on('error', ignoreStreamError)

    const terminal = process.stdin.isTTY && process.stdout.isTTY
    const status = process.stdout.isTTY ?
        statusLine(process.stdout) :
        undefined
    // A forced exit skips the runner's own clear
    process.once('exit', () => status?.close())
    const show = (write:() => void) => {
        if (status) status.above(write)
        else write()
    }
    process.exitCode = await main(runner, process.argv.slice(2), {
        cwd: process.cwd(),
        env: process.env,
        home: homedir(),
        out: (s) => show(() => { process.stdout.write(s + '\n') }),
        err: (s) => show(() => { process.stderr.write(s + '\n') }),
        signal: controller.signal,
        pick: terminal ? terminalPicker() : undefined,
        paint: process.stdout.hasColors?.() ? COLORS : undefined,
        status,
        // dist/<entry>.js -> skills/ at the package root
        skillsDir: fileURLToPath(new URL('../skills', import.meta.url))
    })
}
