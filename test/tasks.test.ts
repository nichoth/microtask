import { test } from '@substrate-system/tapzero'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    loadTaskFile, setTaskStatus, TaskFileError
} from '../src/core/tasks.js'
import { defaultSettings, resolveSettings } from '../src/core/settings.js'

function write (data:unknown):string {
    const dir = mkdtempSync(join(tmpdir(), 'mr-tasks-'))
    const path = join(dir, 'microtask.tasks.json')
    writeFileSync(
        path,
        typeof data === 'string' ? data : JSON.stringify(data, null, 4)
    )
    return path
}

const good = {
    id: 'one',
    goal: 'do it',
    edit: 'src/a.ts',
    check: 'true'
}

function throwsProblems (data:unknown):boolean {
    try {
        loadTaskFile(write(data))
    } catch (err) {
        return err instanceof TaskFileError && err.problems.length >= 1
    }
    return false
}

test('loads a valid file and fills defaults', (t) => {
    const file = loadTaskFile(write({ tasks: [good] }))
    t.equal(file.tasks.length, 1, 'one task')
    t.deepEqual(file.tasks[0].context, [], 'context defaults to []')
    t.equal(file.tasks[0].status, 'pending', 'status defaults')
    t.deepEqual(file.options, {}, 'options default to empty')
})

test('temperature 0 is accepted, negative is not', (t) => {
    const file = loadTaskFile(
        write({ tasks: [good], options: { temperature: 0 } })
    )
    t.equal(file.options.temperature, 0, 'zero loads')
    t.ok(throwsProblems({ tasks: [good], options: { temperature: -1 } }),
        'negative rejected')
})

test('thinking must be one of Pi\'s levels', (t) => {
    for (const level of [
        'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'
    ]) {
        const file = loadTaskFile(
            write({ tasks: [good], options: { thinking: level } })
        )
        t.equal(file.options.thinking, level, level + ' loads')
    }
    for (const bad of ['', 'HIGH', 'extreme', 'on']) {
        t.ok(throwsProblems({ tasks: [good], options: { thinking: bad } }),
            JSON.stringify(bad) + ' rejected')
    }
})

test('rejects duplicate ids, bad ids, missing fields, unknown options',
    (t) => {
        t.ok(throwsProblems({ tasks: [good, good] }), 'duplicate id')
        t.ok(throwsProblems({ tasks: [{ ...good, id: 'Bad_Id' }] }), 'bad id')
        t.ok(throwsProblems({ tasks: [{ ...good, goal: undefined }] }),
            'missing goal')
        t.ok(throwsProblems({ tasks: [{ ...good, extra: 1 }] }),
            'unknown task key')
        t.ok(throwsProblems({ tasks: [good], options: { nope: 1 } }),
            'unknown option')
        t.ok(throwsProblems({ tasks: [good], options: { attempts: -1 } }),
            'bad option value')
        t.ok(throwsProblems({ tasks: [good], options: { extraBody: [] } }),
            'extraBody must be an object')
        t.ok(throwsProblems({ tasks: [{ ...good, status: 'weird' }] }),
            'bad status')
        t.ok(throwsProblems('{ not json'), 'bad json')
        t.ok(throwsProblems({ tasks: 'x' }), 'tasks not an array')
    })

test('setTaskStatus changes only status', (t) => {
    const path = write({
        options: { attempts: 4 },
        tasks: [good, { ...good, id: 'two', context: ['x.ts'] }]
    })
    const before = JSON.parse(readFileSync(path, 'utf8'))
    setTaskStatus(path, 'two', 'done')
    const text = readFileSync(path, 'utf8')
    const after = JSON.parse(text)
    t.ok(!text.endsWith('\n'), 'no final newline added')
    t.equal(after.tasks[1].status, 'done', 'status changed')
    after.tasks[1].status = undefined
    before.tasks[1].status = undefined
    t.deepEqual(after, before, 'everything else is unchanged')
    t.deepEqual(
        Object.keys(JSON.parse(text).tasks[1]).slice(0, 5),
        ['id', 'goal', 'edit', 'check', 'context'],
        'field order kept'
    )
    t.throws(() => setTaskStatus(path, 'nope', 'done'), 'unknown id throws')
})

test('defaults differ by runner', (t) => {
    const micro = defaultSettings('microtask')
    t.equal(micro.attempts, 3)
    t.equal(micro.timeoutMs, 600000)
    const mini = defaultSettings('minitask')
    t.equal(mini.attempts, 2)
    t.equal(mini.timeoutMs, 900000)
    t.equal(mini.turns, 20)
    t.equal(micro.checkTimeoutMs, 120000)
    t.equal(micro.thinking, null)
})

test('flags beat file options beat defaults', (t) => {
    const s = resolveSettings(
        'microtask', { attempts: 5, checkTimeout: 30 }, { attempts: 1 }
    )
    t.equal(s.attempts, 1, 'flag wins')
    t.equal(s.checkTimeoutMs, 30000, 'seconds become ms')
    const f = resolveSettings('minitask', { timeout: 10, turns: 7 }, {})
    t.equal(f.timeoutMs, 10000, 'file timeout')
    t.equal(f.turns, 7, 'file turns')
    const g = resolveSettings('minitask', { timeout: 10 }, { timeout: 2 })
    t.equal(g.timeoutMs, 2000, 'flag timeout')
})

const HAND = [
    '{',
    '  "options": { "attempts": 4 },',
    '  "tasks": [',
    '    { "id": "one", "goal": "status \\"pending\\" here",',
    '      "edit": "a.ts", "check": "true", "context": ["x", "y"] },',
    '    {',
    '      "id": "two",',
    '      "goal": "g",',
    '      "edit": "b.ts",',
    '      "check": "echo \\"status\\": \\"done\\"",',
    '      "context": ["p", "q"],',
    '      "status": "pending"',
    '    },',
    '    {',
    '      "id": "three",',
    '      "goal": "g",',
    '      "edit": "c.ts",',
    '      "check": "true"',
    '    }',
    '  ]',
    '}',
    ''
].join('\n')

test('setTaskStatus edits only the status text', (t) => {
    const path = write(HAND)
    setTaskStatus(path, 'two', 'done')
    const text = readFileSync(path, 'utf8')
    t.equal(
        text,
        HAND.replace('"status": "pending"\n', '"status": "done"\n'),
        'only the status value changed'
    )
    setTaskStatus(path, 'two', 'escalated')
    t.equal(
        JSON.parse(readFileSync(path, 'utf8')).tasks[1].status,
        'escalated',
        'escalated'
    )
})

test('setTaskStatus adds a missing status key', (t) => {
    const path = write(HAND)
    setTaskStatus(path, 'three', 'done')
    const text = readFileSync(path, 'utf8')
    t.equal(
        text.replace(/,\n {6}"status": "done"/, ''),
        HAND,
        'only the status was added to the last task'
    )
    t.equal(
        JSON.parse(text).tasks.map((x:{ status?:string }) => x.status)
            .join(','),
        ',pending,done',
        'status added to the right task'
    )
})

test('setTaskStatus handles tasks written on one line', (t) => {
    const path = write(HAND)
    setTaskStatus(path, 'one', 'done')
    const text = readFileSync(path, 'utf8')
    t.ok(
        text.includes('"context": ["x", "y"], "status": "done" },'),
        'added on the same line'
    )
    t.equal(JSON.parse(text).tasks[0].goal, 'status "pending" here', 'goal')
    const two = write(
        '{"tasks":[{"id":"a","goal":"g","edit":"e","check":"c",' +
        '"status":"pending"}]}'
    )
    setTaskStatus(two, 'a', 'done')
    t.equal(
        readFileSync(two, 'utf8'),
        '{"tasks":[{"id":"a","goal":"g","edit":"e","check":"c",' +
        '"status":"done"}]}',
        'replaced in place, no final newline added'
    )
})

test('setTaskStatus keeps CRLF and a missing final newline', (t) => {
    const crlf = HAND.replace(/\n/g, '\r\n').trimEnd()
    const path = write(crlf)
    setTaskStatus(path, 'three', 'done')
    const text = readFileSync(path, 'utf8')
    t.ok(!/[^\r]\n/.test(text), 'every newline is still CRLF')
    t.ok(!text.endsWith('\n'), 'no final newline')
    t.equal(JSON.parse(text).tasks[2].status, 'done', 'status set')
})

test('setTaskStatus falls back when the text edit is unsafe', (t) => {
    const dup = write(
        '{"tasks":[{"id":"a","goal":"g","edit":"e","check":"c",' +
        '"status":"pending","status":"escalated"}]}'
    )
    setTaskStatus(dup, 'a', 'done')
    t.equal(
        JSON.parse(readFileSync(dup, 'utf8')).tasks[0].status,
        'done',
        'status is correct'
    )
})
