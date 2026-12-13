import type { Progress, StatusSink } from './core/types.js'

/** Where the status line is drawn: a terminal stream. */
export interface StatusStream {
    columns?:number
    write(s:string):boolean
}

export interface StatusState extends Progress {
    task:string
    attempt:number
    activity:string
}

export interface StatusLine extends StatusSink {
    /** Run `write` with the status line out of its way. */
    above(write:() => void):void
    /** Clear the line and stop the clock. */
    close():void
}

const CLEAR = '\r\u001b[2K'
const TICK_MS = 1000

/** One status line: task, attempt, elapsed, turn, checks, activity. */
export function formatStatus (s:StatusState, seconds:number):string {
    const parts = [`${s.task} #${s.attempt}`, `${Math.floor(seconds)}s`]
    if (s.turn !== undefined) parts.push(`turn ${s.turn}`)
    if (s.runChecks !== undefined) parts.push(`${s.runChecks} run_check`)
    parts.push(s.activity)
    return parts.join('  ')
}

/**
 * A line kept at the bottom of a terminal while an attempt runs, and
 * redrawn every second. Lines printed through `above` scroll over it.
 */
export function statusLine (
    stream:StatusStream,
    opts:{ now?:() => number, tickMs?:number } = {}
):StatusLine {
    const now = opts.now ?? (() => performance.now())
    let state:StatusState|null = null
    let started = 0
    let shown:string|null = null
    let timer:NodeJS.Timeout|null = null

    const clear = () => {
        if (shown === null) return
        stream.write(CLEAR)
        shown = null
    }
    const draw = () => {
        if (state === null) return
        const text = fit(formatStatus(state, (now() - started) / 1000),
            stream.columns)
        if (text === shown) return
        stream.write(CLEAR + text)
        shown = text
    }
    const end = () => {
        state = null
        clear()
        if (timer !== null) clearInterval(timer)
        timer = null
    }

    return {
        begin (task, attempt) {
            state = { task, attempt, activity: 'starting' }
            started = now()
            draw()
            if (timer === null) {
                timer = setInterval(draw, opts.tickMs ?? TICK_MS)
                timer.unref()
            }
        },
        update (p) {
            if (state === null) return
            const next = { ...state }
            if (p.turn !== undefined) next.turn = p.turn
            if (p.runChecks !== undefined) next.runChecks = p.runChecks
            if (p.activity !== undefined) next.activity = p.activity
            state = next
            draw()
        },
        end,
        above (write) {
            clear()
            write()
            draw()
        },
        close: end
    }
}

// A wrapped line cannot be cleared with one carriage return
function fit (text:string, columns:number|undefined):string {
    if (columns === undefined || columns < 2) return text
    return text.length < columns ? text : text.slice(0, columns - 1)
}
