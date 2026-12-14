import { test } from '@substrate-system/tapzero'
import {
    formatSummary, type Paint, type SummaryOptions
} from '../src/core/log.js'
import type { LogRecord, Task, TaskStatus } from '../src/core/types.js'

const CHECK = '✔'
const CROSS = '✘'

function task (id:string, status:TaskStatus, edit = `${id}.ts`):Task {
    return { id, goal: `do ${id}`, edit, context: [], check: 'true', status }
}

function rec (
    id:string,
    result:LogRecord['result'],
    attempt = 1,
    tokensPerSecond:number|null = 10
):LogRecord {
    return {
        time: '2026-01-01T00:00:00.000Z',
        runner: 'microtask',
        task: id,
        attempt,
        seconds: 1,
        outputTokens: 10,
        tokensPerSecond,
        result,
        reason: result === 'pass' ? 'finished' : 'check-failed',
        checkExit: result === 'pass' ? 0 : 1
    }
}

const OPTS:SummaryOptions = {
    feature: 'auth',
    taskFile: '.scratch/auth/microtasks/tasks.json'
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
    const out = formatSummary([], [task('a', 'done'), task('b', 'done')],
        OPTS)
    t.ok(lineWith(out, 'done')?.includes(CHECK), 'done has the mark')
})

test('formatSummary: no check mark when nothing is done', (t) => {
    const out = formatSummary([], [task('a', 'pending')], OPTS)
    t.ok(!out.includes(CHECK), 'no mark')
})

test('formatSummary: rows with nothing in them are left out', (t) => {
    const out = formatSummary([], [task('a', 'done')], OPTS)
    for (const label of ['escalated', 'blocked', 'pending']) {
        t.equal(lineWith(out, label), undefined, `no ${label} row`)
    }
})

test('formatSummary: the first line names the spec', (t) => {
    const out = formatSummary([], [task('a', 'done')], OPTS)
    t.ok(out.split('\n')[0].startsWith('auth'), 'feature name')
    const file = formatSummary([], [task('a', 'done')],
        { feature: null, taskFile: 'tasks.json' })
    t.ok(file.split('\n')[0].startsWith('tasks.json'),
        'task file path without a feature')
})

/** The lines under `remaining:`, or null when there is no list. */
function remaining (summary:string):string[]|null {
    const lines = summary.split('\n')
    const at = lines.indexOf('remaining:')
    return at === -1 ? null : lines.slice(at + 1)
}

const MIXED = [
    task('a', 'done'),
    task('b', 'escalated', 'shared.ts'),
    task('c', 'pending', 'shared.ts'),
    task('d', 'pending')
]

test('formatSummary: remaining lists each unfinished task in order',
    (t) => {
        const list = remaining(formatSummary([], MIXED, OPTS))
        t.deepEqual(list?.map(l => l.trim().split(/\s+/)[0]),
            ['b', 'c', 'd'], 'one line per task, in file order')
        t.ok(list?.every(l => /^\s+\S/.test(l)), 'indented')
    })

test('formatSummary: each remaining task says its state', (t) => {
    const list = remaining(formatSummary([], MIXED, OPTS)) ?? []
    t.ok(list[0]?.includes('escalated'), 'b is escalated')
    t.ok(list[1]?.includes('blocked'), 'c is blocked')
    t.ok(list[2]?.includes('pending'), 'd is pending')
})

test('formatSummary: an escalated task\'s line has its note', (t) => {
    const tasks = [task('a', 'escalated'), task('b', 'escalated')]
    const list = remaining(formatSummary([], tasks, OPTS)) ?? []
    for (const [i, id] of ['a', 'b'].entries()) {
        t.ok(list[i]?.includes(`.microtask/escalations/auth/${id}.md`),
            `note for ${id}`)
    }
    const plain = remaining(formatSummary([], tasks,
        { feature: null, taskFile: 'tasks.json' })) ?? []
    t.ok(plain[0]?.includes('.microtask/escalations/a.md'),
        'no feature directory without a feature')
})

test('formatSummary: no remaining list when every task is done', (t) => {
    const out = formatSummary([], [task('a', 'done')], OPTS)
    t.equal(remaining(out), null, 'no list')
})

test('formatSummary: the count rows name no tasks', (t) => {
    const tasks = [task('zed', 'escalated'), task('yak', 'pending')]
    const out = formatSummary([], tasks, OPTS)
    const counts = out.split('\n').slice(0, out.split('\n')
        .indexOf('remaining:'))
    t.ok(!counts.some(l => l.includes('zed') || l.includes('yak')),
        'ids only in the list')
})

test('formatSummary: no run line when the run logged nothing', (t) => {
    const out = formatSummary([], [task('a', 'done')], OPTS)
    t.equal(lineWith(out, 'this run'), undefined, 'no run line')
})

test('formatSummary: the run line counts this run alone', (t) => {
    const recs = [
        rec('a', 'pass'),
        rec('b', 'fail', 1, 20), rec('b', 'fail', 2, 30)
    ]
    const tasks = [
        task('a', 'done'), task('b', 'escalated'), task('c', 'escalated')
    ]
    const line = lineWith(formatSummary(recs, tasks, OPTS), 'this run')
    t.ok(line?.includes('3 attempts'), 'attempts')
    t.ok(line?.includes('1 passed'), 'passed')
    t.ok(line?.includes('1 escalated'), 'c escalated on an earlier run')
    t.ok(line?.includes('20.0 tok/s'), 'mean rate')
})

test('formatSummary: paint colors the check green and the cross red',
    (t) => {
        const out = formatSummary([],
            [task('a', 'done'), task('b', 'escalated')],
            { ...OPTS, paint: TAGS })
        t.ok(lineWith(out, 'done')?.includes(`<g>${CHECK}</g>`), 'green')
        t.ok(lineWith(out, 'escalated')?.includes(`<r>${CROSS}</r>`),
            'red')
    })

test('formatSummary: plain output has no escape codes', (t) => {
    const out = formatSummary([],
        [task('a', 'done'), task('b', 'escalated')], OPTS)
    t.ok(!out.includes('\u001b'), 'no escapes')
})

test('formatSummary: the rows stay aligned with a mark', (t) => {
    const out = formatSummary([], [
        task('a', 'done'), task('b', 'escalated', 'shared.ts'),
        task('c', 'pending', 'shared.ts'), task('d', 'pending')
    ], { ...OPTS, paint: TAGS })
    const plain = out.replace(/<\/?[gr]>/g, '')
    const rows = ['done', 'escalated', 'blocked', 'pending']
        .map(label => lineWith(plain, label) ?? '')
    t.ok(rows.every(l => l !== ''), 'every row is there')
    t.equal(new Set(rows.map(l => l.search(/[a-z]/))).size, 1,
        'labels start together')
    t.equal(new Set(rows.map(l => l.search(/\d/))).size, 1,
        'counts start together')
})
