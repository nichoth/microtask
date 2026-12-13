import { select } from '@inquirer/prompts'
import type { PickSpec } from './core/select.js'

/**
 * A picker on a terminal, which defaults to the process's own. It
 * rejects on Ctrl-C and when the signal aborts.
 */
export function terminalPicker (
    input?:NodeJS.ReadableStream, output?:NodeJS.WritableStream
):PickSpec {
    return (choices, signal) => select({
        message: 'Which spec?',
        choices: choices.map(c => ({ name: c.label, value: c.name }))
    }, { input, output, signal })
}
