import { test } from '@substrate-system/tapzero'
import { mkdtempSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultSettings } from '../src/core/settings.js'
import {
    blockedIds, redCheck, validateTasks
} from '../src/core/validate.js'
import type { Task, TaskFile } from '../src/core/types.js'
import { makeRepo } from './helpers/repo.js'

function task (id:string, over:Partial<Task> = {}):Task {
    return {
        id,
        goal: 'do ' + id,
        edit: id + '.ts',
        context: [],
        check: 'true',
        status: 'pending',
        ...over
    }
}

function fileFor (root:string, tasks:Task[]):TaskFile {
    return { path: join(root, 'tasks.json'), tasks, options: {} }
}

const settings = defaultSettings('microtask')

test('accepts a clean file', (t) => {
    const root = makeRepo({ 'ctx.ts': 'export {}\n' })
    const file = fileFor(root, [
        task('a', { context: ['ctx.ts'] }),
        task('b', { context: ['a.ts'] })
    ])
    const report = validateTasks(root, file, settings, 'microtask')
    t.equal(report.errors.length, 0, 'no errors')
    t.equal(report.warnings.length, 0, 'no warnings')
})

test('rejects unsafe paths', (t) => {
    const root = makeRepo({ 'ok.ts': 'x\n' })
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'mr-out-')))
    symlinkSync(outside, join(root, 'link'))
    const editEscape = validateTasks(root, fileFor(root, [
        task('a', { edit: 'link/file.ts' })
    ]), settings, 'microtask')
    t.ok(editEscape.errors.length > 0, 'edit through symlink')
    const ctxEscape = validateTasks(root, fileFor(root, [
        task('a', { context: ['../x.ts'] })
    ]), settings, 'microtask')
    t.ok(ctxEscape.errors.length > 0, 'context outside root')
    t.ok(ctxEscape.errors.some(e => e.includes('a')), 'names the task')
})

test('context from an earlier task is allowed, a later one is not', (t) => {
    const root = makeRepo({})
    const earlier = validateTasks(root, fileFor(root, [
        task('a'),
        task('b', { context: ['a.ts'] })
    ]), settings, 'microtask')
    t.equal(earlier.errors.length, 0, 'earlier edit is fine')
    const later = validateTasks(root, fileFor(root, [
        task('a', { context: ['b.ts'] }),
        task('b')
    ]), settings, 'microtask')
    t.ok(later.errors.length > 0, 'later edit is an error')
})

test('an unreadable edit file is an error, not a crash', (t) => {
    const root = makeRepo({ 'dir/keep.ts': 'x\n' })
    const report = validateTasks(root, fileFor(root, [
        task('a', { edit: 'dir' })
    ]), settings, 'microtask')
    t.ok(report.errors.length > 0, 'error reported')
})

test('warns over budget and over 300 lines', (t) => {
    const long = 'line\n'.repeat(350)
    const root = makeRepo({ 'long.ts': long, 'big.ts': 'x'.repeat(400) })
    const lines = validateTasks(root, fileFor(root, [
        task('l', { edit: 'long.ts' })
    ]), settings, 'microtask')
    t.equal(lines.errors.length, 0, 'no error for long file')
    t.ok(lines.warnings.length > 0, 'warns for 300 lines')

    const over = validateTasks(root, fileFor(root, [
        task('b', { edit: 'big.ts' })
    ]), { ...settings, promptBudget: 50 }, 'microtask')
    t.equal(over.errors.length, 0, 'no error over budget')
    t.ok(over.warnings.length > 0, 'warns over budget')
})

test('redCheck flags a check that already passes', async (t) => {
    const root = makeRepo({})
    const file = fileFor(root, [
        task('pass', { check: 'true' }),
        task('fail', { check: 'false' })
    ])
    const report = await redCheck(root, file, settings)
    t.deepEqual(report.alreadyPassing, ['pass'], 'only the passing one')
    t.equal(report.strays.length, 0, 'no strays')
})

test('redCheck skips tasks whose context is missing', async (t) => {
    const root = makeRepo({})
    const file = fileFor(root, [
        task('a', { check: 'true', context: ['nope.ts'] })
    ])
    const report = await redCheck(root, file, settings)
    t.deepEqual(report.notChecked, ['a'], 'listed as not checked')
    t.equal(report.alreadyPassing.length, 0, 'not run')
})

test('redCheck reports strays', async (t) => {
    const root = makeRepo({})
    const file = fileFor(root, [
        task('a', { check: 'touch junk; false' }),
        task('b', { check: 'true' })
    ])
    const report = await redCheck(root, file, settings)
    t.deepEqual(report.strays, ['junk'], 'junk reported')
    t.ok(!report.alreadyPassing.includes('b'), 'stopped at first stray')
})

test('blockedIds follows edit and context paths', (t) => {
    const tasks = [
        task('esc', { edit: 'a.ts', status: 'escalated' }),
        task('byEdit', { edit: 'a.ts' }),
        task('byCtx', { edit: 'c.ts', context: ['a.ts'] }),
        task('free', { edit: 'b.ts' }),
        task('doneOne', { edit: 'a.ts', status: 'done' })
    ]
    const blocked = blockedIds(tasks)
    t.deepEqual([...blocked].sort(), ['byCtx', 'byEdit'], 'both blocked')
})

test('blockedIds is transitive through blocked tasks', (t) => {
    const tasks = [
        task('esc', { edit: 'a.ts', status: 'escalated' }),
        task('mid', { edit: 'b.ts', context: ['a.ts'] }),
        task('next', { edit: 'b.ts' }),
        task('ctxOfMid', { edit: 'c.ts', context: ['b.ts'] }),
        task('free', { edit: 'd.ts' })
    ]
    t.deepEqual([...blockedIds(tasks)].sort(),
        ['ctxOfMid', 'mid', 'next'], 'the chain is blocked')
})

test('blockedIds compares normalized paths', (t) => {
    const tasks = [
        task('esc', { edit: './src/a.ts', status: 'escalated' }),
        task('byEdit', { edit: 'src/a.ts' }),
        task('byCtx', { edit: 'src/c.ts', context: ['src//x/../a.ts'] }),
        task('free', { edit: 'src/b.ts' })
    ]
    t.deepEqual([...blockedIds(tasks)].sort(), ['byCtx', 'byEdit'],
        'spellings of one path match')
})
