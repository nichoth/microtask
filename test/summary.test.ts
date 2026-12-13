import { test } from '@substrate-system/tapzero'
import { formatSummary, type Paint } from '../src/core/log.js'
import type { Task, TaskStatus } from '../src/core/types.js'

const CHECK = '✔'
const CROSS = '✘'

function task (id:string, status:TaskStatus, edit = `${id}.ts`):Task {
    return { id, goal: `do ${id}`, edit, context: [], check: 'true', status }
}

// Marks a painted span, so a test can see what was colored
const TAGS:Paint = {
    green: (s) => `<g>${s}</g>`,
    red: (s) => `<r>${s}</r>`
}

function lineWith (summary:string, word:string):string|undefined {
    return summary.split('\n').find(l => l.includes(word))
}

test('formatSummary: a check mark on done when a task is done', (t) => {
    const out = formatSummary([], [task('a', 'done'), task('b', 'done')])
    t.ok(lineWith(out, 'done')?.includes(CHECK), 'done has the mark')
})

test('formatSummary: no check mark when nothing is done', (t) => {
    const out = formatSummary([], [task('a', 'pending')])
    t.ok(!out.includes(CHECK), 'no mark')
})

test('formatSummary: no failed line when every task is done', (t) => {
    const out = formatSummary([], [task('a', 'done')])
    t.equal(lineWith(out, 'failed'), undefined, 'no failed line')
})

test('formatSummary: failed counts escalated, blocked and pending', (t) => {
    const out = formatSummary([], [
        task('a', 'done'),
        task('b', 'escalated', 'shared.ts'),
        task('c', 'pending', 'shared.ts'),
        task('d', 'pending')
    ])
    const line = lineWith(out, 'failed')
    t.ok(line?.includes(CROSS), 'the failed line has the cross')
    t.ok(line?.includes('3 failed'), 'three tasks are not done')
})

test('formatSummary: with only, failed counts that task alone', (t) => {
    const tasks = [task('a', 'escalated'), task('b', 'pending')]
    const out = formatSummary([], tasks, { only: 'a' })
    t.ok(lineWith(out, 'failed')?.includes('1 failed'), 'one failed')
    const done = formatSummary([], [task('a', 'done'), task('b', 'pending')],
        { only: 'a' })
    t.equal(lineWith(done, 'failed'), undefined,
        'a done task in scope leaves no failed line')
})

test('formatSummary: paint colors the check green and the cross red',
    (t) => {
        const out = formatSummary([],
            [task('a', 'done'), task('b', 'escalated')], { paint: TAGS })
        t.ok(lineWith(out, 'done')?.includes(`<g>${CHECK}</g>`), 'green')
        t.ok(lineWith(out, 'failed')?.includes(`<r>${CROSS}</r>`), 'red')
    })

test('formatSummary: plain output has no escape codes', (t) => {
    const out = formatSummary([],
        [task('a', 'done'), task('b', 'escalated')])
    t.ok(!out.includes('\u001b'), 'no escapes')
})

test('formatSummary: the rows stay aligned with a mark', (t) => {
    const out = formatSummary([], [task('a', 'done'), task('b', 'pending')])
    const rows = out.split('\n').slice(1)
        .filter(l => !l.includes('failed'))
    const starts = rows.map(l => l.search(/[a-z]/))
    t.ok(starts.every(s => s === starts[0]), 'labels start together')
})
