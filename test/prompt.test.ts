import { test } from '@substrate-system/tapzero'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    estimateTokens, lastLines, MICRO_SYSTEM_PROMPT, MINI_SYSTEM_PROMPT,
    readPromptParts, renderTaskPrompt
} from '../src/core/prompt.js'
import type { PromptParts, Task } from '../src/core/types.js'

function parts (over:Partial<PromptParts> = {}):PromptParts {
    return {
        goal: 'GOAL-MARKER make add work',
        edit: { path: 'src/add.ts', content: 'EDIT-MARKER body' },
        context: [
            { path: 'src/a.ts', content: 'CTX-A-MARKER' },
            { path: 'src/b.ts', content: 'CTX-B-MARKER' }
        ],
        last: null,
        ...over
    }
}

test('renders every part', (t) => {
    for (const runner of ['microtask', 'minitask'] as const) {
        const out = renderTaskPrompt(parts(), runner)
        t.ok(out.includes('GOAL-MARKER'), 'goal')
        t.ok(out.includes('CTX-A-MARKER'), 'context a')
        t.ok(out.includes('CTX-B-MARKER'), 'context b')
        t.ok(out.includes('EDIT-MARKER'), 'edit')
        t.ok(out.includes('src/a.ts'), 'context path')
    }
})

test('new edit file is marked', (t) => {
    const p = parts({ edit: { path: 'src/add.ts', content: null } })
    const out = renderTaskPrompt(p, 'microtask')
    t.ok(!out.includes('null'), 'no null')
    t.ok(out.includes('src/add.ts'), 'path named')
})

test('minitask names the write tool for a new edit file', (t) => {
    const fresh = parts({ edit: { path: 'src/add.ts', content: null } })
    const write = /\bwrite\b/
    t.ok(write.test(renderTaskPrompt(fresh, 'minitask')), 'new file')
    t.ok(!write.test(renderTaskPrompt(parts(), 'minitask')),
        'not for an existing file')
    t.ok(!write.test(renderTaskPrompt(fresh, 'microtask')),
        'not for microtask')
})

test('retry adds previous code and output once', (t) => {
    const last = { code: 'PREV-CODE-MARKER', output: 'PREV-OUT-MARKER' }
    const p = parts({ last })
    const out = renderTaskPrompt(p, 'microtask')
    t.ok(out.includes('PREV-CODE-MARKER'), 'code')
    t.ok(out.includes('PREV-OUT-MARKER'), 'output')
    t.equal(renderTaskPrompt(p, 'microtask').length, out.length, 'stable')
    t.ok(
        renderTaskPrompt(p, 'microtask').length >
            renderTaskPrompt(parts(), 'microtask').length,
        'retry is longer'
    )
})

function sharedPrefix (a:string, b:string):number {
    let i = 0
    while (i < a.length && i < b.length && a[i] === b[i]) i++
    return i
}

test('tasks with the same context share a prompt prefix', (t) => {
    // The device caches a prompt prefix, so context goes before the goal
    for (const runner of ['microtask', 'minitask'] as const) {
        const one = renderTaskPrompt(parts(), runner)
        const two = renderTaskPrompt(parts({ goal: 'OTHER goal' }), runner)
        const shared = sharedPrefix(one, two)
        t.ok(shared >= one.indexOf('CTX-B-MARKER') + 'CTX-B-MARKER'.length,
            `${runner}: all context is in the shared prefix`)
        t.ok(shared >= one.indexOf('EDIT-MARKER') + 'EDIT-MARKER'.length,
            `${runner}: the edit file is in the shared prefix`)
    }
})

test('a retry keeps the first attempt prompt as its prefix', (t) => {
    const first = renderTaskPrompt(parts(), 'microtask')
    const last = { code: 'PREV', output: 'OUT' }
    const retry = renderTaskPrompt(parts({ last }), 'microtask')
    const goalEnd = first.indexOf('GOAL-MARKER') + 'GOAL-MARKER'.length
    t.ok(sharedPrefix(first, retry) >= goalEnd, 'goal and files shared')
})

test('a null previous code is not printed', (t) => {
    const p = parts({ last: { code: null, output: 'OUT-ONLY-MARKER' } })
    const out = renderTaskPrompt(p, 'minitask')
    t.ok(out.includes('OUT-ONLY-MARKER'), 'output')
    t.ok(!out.includes('null'), 'no null')
})

test('fence is longer than any backtick run in a file', (t) => {
    const body = 'before\n```ts\nconst x = 1\n```\nafter'
    const p = parts({ edit: { path: 'README.md', content: body } })
    const out = renderTaskPrompt(p, 'microtask')
    t.ok(out.includes('````\n' + body + '\n````'), 'outer fence is 4')
})

test('system prompts are stable', (t) => {
    const before = MICRO_SYSTEM_PROMPT
    renderTaskPrompt(parts(), 'microtask')
    renderTaskPrompt(parts({ last: { code: 'x', output: 'y' } }), 'minitask')
    t.equal(MICRO_SYSTEM_PROMPT, before, 'unchanged')
    t.ok(MICRO_SYSTEM_PROMPT.length < 1200, 'micro short')
    t.ok(MINI_SYSTEM_PROMPT.length < 1200, 'mini short')
    for (const tool of ['read', 'edit', 'write', 'run_check']) {
        t.ok(MINI_SYSTEM_PROMPT.includes(tool), tool)
    }
})

test('lastLines keeps the tail', (t) => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`)
        .join('\n')
    const out = lastLines(text, 60).split('\n')
    t.equal(out.length, 60, 'count')
    t.equal(out[59], 'line 100', 'last line')
    t.equal(lastLines('a\nb', 60), 'a\nb', 'short text unchanged')
})

test('estimateTokens', (t) => {
    t.equal(estimateTokens('abcde'), 2, 'rounds up')
    t.equal(estimateTokens(''), 0, 'empty')
})

test('readPromptParts reads files and marks missing as null', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'mr-prompt-'))
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src/a.ts'), 'AAA')
    const task:Task = {
        id: 't1',
        goal: 'g',
        edit: 'src/new.ts',
        context: ['src/a.ts', 'src/gone.ts'],
        check: 'true',
        status: 'pending'
    }
    const last = { code: 'c', output: 'o' }
    const got = readPromptParts(root, task, last)
    t.equal(got.goal, 'g', 'goal')
    t.equal(got.edit.content, null, 'new edit file')
    t.equal(got.edit.path, 'src/new.ts', 'edit path')
    t.equal(got.context[0]?.content, 'AAA', 'context read')
    t.equal(got.context[1]?.content, null, 'missing context')
    t.equal(got.last, last, 'last passed through')
})

test('readPromptParts throws when the edit path is a directory', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'mr-prompt-'))
    mkdirSync(join(root, 'src'))
    const task:Task = {
        id: 't1',
        goal: 'g',
        edit: 'src',
        context: [],
        check: 'true',
        status: 'pending'
    }
    t.throws(() => readPromptParts(root, task, null), 'throws')
})
