import { test } from '@substrate-system/tapzero'
import { formatStatus, statusLine } from '../src/status.js'
import { piProgress } from '../src/workers/pi.js'

const CLEAR_LINE = '\u001b[2K'

/** A small terminal: what the writes leave on screen, line by line. */
function screen (written:string):string[] {
    const lines:string[] = ['']
    let col = 0
    for (let i = 0; i < written.length; i++) {
        if (written.startsWith(CLEAR_LINE, i)) {
            lines[lines.length - 1] = ''
            i += CLEAR_LINE.length - 1
            continue
        }
        const ch = written[i]
        if (ch === '\r') {
            col = 0
        } else if (ch === '\n') {
            lines.push('')
            col = 0
        } else {
            const row = lines[lines.length - 1].padEnd(col)
            lines[lines.length - 1] = row.slice(0, col) + ch +
                row.slice(col + 1)
            col++
        }
    }
    return lines
}

function fakeTerminal (columns = 80) {
    let written = ''
    let now = 0
    const stream = {
        columns,
        write: (s:string) => { written += s; return true }
    }
    const line = statusLine(stream, { now: () => now, tickMs: 60000 })
    return {
        line,
        print: (s:string) => line.above(() => stream.write(s + '\n')),
        screen: () => screen(written),
        writes: () => written,
        advance: (ms:number) => { now += ms }
    }
}

test('formatStatus: task, attempt and whole seconds', (t) => {
    const s = formatStatus({
        task: 'parse-net', attempt: 2, activity: 'generating'
    }, 12.7)
    t.ok(s.startsWith('parse-net #2'), 'task and attempt first')
    t.ok(s.includes('12s'), 'whole seconds')
    t.ok(s.endsWith('generating'), 'activity last')
})

test('formatStatus: turns and checks only when known', (t) => {
    const micro = formatStatus({
        task: 'a', attempt: 1, activity: 'waiting for model'
    }, 1)
    t.ok(!micro.includes('turn'), 'no turn for one call')
    const mini = formatStatus({
        task: 'a', attempt: 1, activity: 'edit', turn: 3, runChecks: 2
    }, 1)
    t.ok(mini.includes('turn 3'), 'turn shown')
    t.ok(mini.includes('2 run_check'), 'checks shown')
})

test('statusLine: draws on begin and clears on end', (t) => {
    const term = fakeTerminal()
    term.line.begin('a', 1)
    t.ok(term.screen()[0].startsWith('a #1'), 'the line is shown')
    term.line.end()
    t.deepEqual(term.screen(), [''], 'nothing left on screen')
})

test('statusLine: printed lines scroll above it', (t) => {
    const term = fakeTerminal()
    term.print('header')
    term.line.begin('a', 1)
    term.print('first')
    term.print('second')
    const rows = term.screen()
    t.deepEqual(rows.slice(0, 3), ['header', 'first', 'second'],
        'printed lines in order, whole')
    t.ok(rows[3].startsWith('a #1'), 'the status line is last')
    t.equal(rows.length, 4, 'one status line')
})

test('statusLine: update changes the shown line', (t) => {
    const term = fakeTerminal()
    term.line.begin('a', 1)
    term.line.update({ turn: 2, activity: 'running check' })
    const row = term.screen()[0]
    t.ok(row.includes('turn 2'), 'turn updated')
    t.ok(row.endsWith('running check'), 'activity updated')
})

test('statusLine: an update that changes nothing writes nothing', (t) => {
    const term = fakeTerminal()
    term.line.begin('a', 1)
    term.line.update({ activity: 'generating' })
    const before = term.writes().length
    term.line.update({ activity: 'generating' })
    t.equal(term.writes().length, before, 'no redraw')
})

test('statusLine: the clock moves on the next draw', (t) => {
    const term = fakeTerminal()
    term.line.begin('a', 1)
    term.advance(5000)
    term.line.update({ activity: 'generating' })
    t.ok(term.screen()[0].includes('5s'), 'elapsed time shown')
})

test('statusLine: the line never wraps', (t) => {
    const term = fakeTerminal(20)
    term.line.begin('a-very-long-task-id-that-goes-on', 1)
    const rows = term.screen()
    t.equal(rows.length, 1, 'one row')
    t.ok(rows[0].length < 20, 'shorter than the terminal')
})

test('statusLine: nothing is drawn between attempts', (t) => {
    const term = fakeTerminal()
    term.line.update({ activity: 'generating' })
    term.print('plain')
    t.deepEqual(term.screen(), ['plain', ''], 'only the printed line')
})

test('piProgress: turns, tools and streaming', (t) => {
    const count = { turns: 0, runChecks: 0 }
    const ev = (o:object) => piProgress(JSON.stringify(o), count)
    t.deepEqual(ev({ type: 'turn_start' }),
        { turn: 1, activity: 'waiting for model' }, 'a turn starts')
    t.deepEqual(
        piProgress('{"type":"message_update","delta":"x"}', count),
        { activity: 'generating' }, 'streaming')
    t.deepEqual(ev({ type: 'tool_execution_start', toolName: 'run_check' }),
        { runChecks: 1, activity: 'running check' }, 'a check')
    t.deepEqual(ev({ type: 'tool_execution_start', toolName: 'edit' }),
        { activity: 'edit' }, 'another tool')
    t.deepEqual(ev({ type: 'turn_start' }),
        { turn: 2, activity: 'waiting for model' }, 'the next turn')
    t.equal(piProgress('not json', count), null, 'junk is skipped')
    t.equal(ev({ type: 'agent_start' }), null, 'other events say nothing')
})
