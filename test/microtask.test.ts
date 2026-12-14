import { test, type Test } from '@substrate-system/tapzero'
import { execFileSync } from 'node:child_process'
import {
    chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
    realpathSync, symlinkSync, writeFileSync
} from 'node:fs'
import { getEventListeners } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { main, type Io } from '../src/cli.js'
import { loadTaskFile } from '../src/core/tasks.js'
import { terminalPicker } from '../src/pick.js'
import type { LogRecord } from '../src/core/types.js'
import { makeRepo } from './helpers/repo.js'
import { waitFor } from './helpers/cli.js'
import { startFakeOpenAI, type FakeReply } from './helpers/fake-openai.js'

// The bundle runs from dist/test/
const SKILLS = fileURLToPath(new URL('../../skills', import.meta.url))

const TASKS = '.scratch/demo/microtasks/tasks.json'
const KEY = 'sk-never-print-this-12345'

function taskJson (ids:string[]):string {
    return JSON.stringify({
        tasks: ids.map(id => ({
            id,
            goal: `make ${id}.txt say ${id}`,
            edit: `${id}.txt`,
            check: `grep -q ${id} ${id}.txt`
        }))
    }, null, 4) + '\n'
}

function reply (id:string):FakeReply {
    return { content: '```\n' + id + '\n```\n' }
}

function setup (ids:string[] = ['one', 'two']) {
    return makeRepo({ [TASKS]: taskJson(ids), '.gitignore': '.microtask/\n' })
}

function git (root:string, ...args:string[]):string {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8' })
}

function harness (cwd:string, env:Record<string, string|undefined>) {
    const out:string[] = []
    const err:string[] = []
    const io:Io = {
        cwd,
        env: { TIINY_API_KEY: KEY, ...env },
        home: cwd,
        out: s => { out.push(s) },
        err: s => { err.push(s) },
        signal: new AbortController().signal,
        skillsDir: SKILLS
    }
    return { io, out, err }
}

function statuses (root:string):string[] {
    return loadTaskFile(join(root, TASKS)).tasks.map(t => t.status)
}

/** The files in the last commit. */
function committed (root:string):string[] {
    return git(root, 'show', '--name-only', '--format=', 'HEAD')
        .split('\n').filter(Boolean).sort()
}

function commits (root:string):string[] {
    return git(root, 'log', '--format=%s').split('\n')
        .filter(s => s.startsWith('microtask:'))
}

test('end to end: two tasks pass', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one'), reply('two')]
    })
    const root = setup()
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.equal(commits(root).length, 2, 'two commits')
    t.deepEqual(statuses(root), ['done', 'done'], 'both done')
})

test('a run starts with a line naming the harness and model', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = setup(['one'])
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run', '--spec', 'demo'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    const [first] = h.out
    t.ok(first.includes('microtask'), 'names the runner')
    t.ok(first.includes('harness'), 'names the harness')
    t.ok(first.includes('m1'), 'names the model')
})

test('device address host:port from the Tiiny config', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one'), reply('two')]
    })
    const root = setup()
    const home = mkdtempSync(join(tmpdir(), 'mt-home-'))
    mkdirSync(join(home, '.local/tiiny'), { recursive: true })
    const port = new URL(fake.baseUrl).port
    writeFileSync(join(home, '.local/tiiny/config.json'),
        JSON.stringify({ deviceAddress: `127.0.0.1:${port}` }))
    const h = harness(root, {})
    h.io.home = home
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(statuses(root), ['done', 'done'], 'both done')
})

test('an edit file that cannot be written stops the run', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one'), reply('one')]
    })
    const root = setup(['one'])
    const file = join(root, 'one.txt')
    writeFileSync(file, 'original\n')
    git(root, 'add', 'one.txt')
    git(root, 'commit', '-m', 'add one.txt')
    chmodSync(file, 0o444)
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run'], h.io)
    t.equal(code, 1, 'exit 1')
    t.deepEqual(statuses(root), ['pending'], 'task stays pending')
    t.equal(commits(root).length, 0, 'no escalation commit')
    t.equal(readFileSync(file, 'utf8'), 'original\n', 'file as it was')
    t.ok(!existsSync(join(root, '.microtask', 'attempt.json')),
        'no attempt record left')
    const log = readFileSync(join(root, '.microtask', 'log.jsonl'), 'utf8')
        .split('\n').filter(Boolean).map(l => JSON.parse(l))
    t.equal(log.length, 1, 'one log record')
    t.equal(log[0].result, 'harness-error', 'result harness-error')

    chmodSync(file, 0o644)
    const again = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    t.equal(await main('microtask', ['run'], again.io), 0,
        'a later run completes the task')
    await fake.close()
})

test('runs from a subdirectory', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one'), reply('two')]
    })
    const root = setup()
    mkdirSync(join(root, 'src'))
    const h = harness(join(root, 'src'), { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.equal(commits(root).length, 2, 'two commits')
    t.deepEqual(statuses(root), ['done', 'done'], 'both done')
})

test('--tasks resolves against the cwd', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one'), reply('two')]
    })
    const root = setup()
    mkdirSync(join(root, 'sub'))
    const h = harness(join(root, 'sub'), { TIINY_BASE_URL: fake.baseUrl })
    const code = await main(
        'microtask', ['run', '--tasks', '../' + TASKS], h.io
    )
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(statuses(root), ['done', 'done'], 'both done')
})

test('refuses a dirty tree', async (t) => {
    const root = setup()
    writeFileSync(join(root, 'stray.txt'), 'x')
    const h = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
    t.equal(await main('microtask', ['run'], h.io), 1, 'exit 1')
    t.equal(commits(root).length, 0, 'no commits')
})

test('refuses a missing key', async (t) => {
    const root = setup()
    const h = harness(root, {
        TIINY_BASE_URL: 'http://127.0.0.1:1/v1',
        TIINY_API_KEY: undefined
    })
    t.equal(await main('microtask', ['run'], h.io), 1, 'exit 1')
    t.equal(commits(root).length, 0, 'no commits')
})

test('refuses an invalid task file', async (t) => {
    const root = makeRepo({ [TASKS]: '{"tasks": [{"id": "x"}]}' })
    const h = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
    t.equal(await main('microtask', ['run'], h.io), 1, 'exit 1')
    t.equal(commits(root).length, 0, 'no commits')
})

test('several models need --model', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1', 'm2'], replies: [reply('one'), reply('two')]
    })
    const root = setup()
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    t.equal(await main('microtask', ['run'], h.io), 1, 'exit 1')
    t.equal(fake.requests.length, 0, 'no completion requests')
    const h2 = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run', '--model', 'm2'], h2.io)
    await fake.close()
    t.equal(code, 0, 'exit 0 with --model')
})

test('unreachable device at preflight gives 3', async (t) => {
    const root = setup()
    const h = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
    t.equal(await main('microtask', ['run'], h.io), 3, 'exit 3')
})

test('unknown --only exits 1 before any device call', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run', '--only', 'nope'], h.io)
    await fake.close()
    t.equal(code, 1, 'exit 1')
    t.equal(fake.requests.length, 0, 'no requests')
})

test('bad numeric flags and --turns exit 1', async (t) => {
    const root = setup()
    const bad = [
        ['--attempts', '0'], ['--attempts', 'x'], ['--attempts', '1.5'],
        ['--timeout', '-1'], ['--timeout', 'NaN'], ['--turns', '3']
    ]
    for (const flags of bad) {
        const h = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
        const code = await main('microtask', ['run', ...flags], h.io)
        t.equal(code, 1, `exit 1 for ${flags.join(' ')}`)
        t.ok(h.err.length > 0, 'usage on err')
    }
})

test('--help exits 0', async (t) => {
    const h = harness(setup(), {})
    t.equal(await main('microtask', ['--help'], h.io), 0, 'exit 0')
    t.ok(h.out.length > 0, 'usage printed')
})

test('restores a crashed attempt before the clean-tree check', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one'), reply('two')]
    })
    const root = setup()
    mkdirSync(join(root, '.microtask'))
    writeFileSync(
        join(root, '.microtask', 'attempt.json'),
        JSON.stringify({ edit: TASKS, original: taskJson(['one', 'two']) })
    )
    writeFileSync(join(root, TASKS), taskJson(['one', 'two', 'junk']))
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'run proceeds')
    t.equal(git(root, 'status', '--porcelain').trim(), '', 'clean')
    t.equal(
        existsSync(join(root, '.microtask', 'attempt.json')), false,
        'record removed'
    )
})

test('the API key never appears in output or log', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'],
        replies: [reply('one'), { content: 'no fence' },
            { content: 'no fence' }, { content: 'no fence' }]
    })
    const root = setup()
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    await main('microtask', ['run'], h.io)
    const bad = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
    await main('microtask', ['run', '--attempts', 'x'], bad.io)
    await fake.close()
    const log = join(root, '.microtask', 'log.jsonl')
    t.ok(existsSync(log), 'log exists')
    const all = [
        ...h.out, ...h.err, ...bad.out, ...bad.err,
        readFileSync(log, 'utf8')
    ].join('\n')
    t.ok(!all.includes(KEY), 'key absent')
})

test('validate --red exits 1 on strays, 0 otherwise', async (t) => {
    const root = makeRepo({
        [TASKS]: JSON.stringify({
            tasks: [{
                id: 'one',
                goal: 'g',
                edit: 'one.txt',
                check: 'grep -q one one.txt'
            }]
        })
    })
    const h = harness(root, {})
    t.equal(await main('microtask', ['validate', '--red'], h.io), 0, 'ok')
    t.equal(await main('microtask', ['validate'], h.io), 0, 'plain ok')

    const dirty = makeRepo({
        [TASKS]: JSON.stringify({
            tasks: [{
                id: 'one',
                goal: 'g',
                edit: 'one.txt',
                check: 'echo x > stray.txt; false'
            }]
        })
    })
    const h2 = harness(dirty, {})
    t.equal(
        await main('microtask', ['validate', '--red'], h2.io), 1, 'strays'
    )
})

test('validate exits 1 on errors', async (t) => {
    const root = makeRepo({ [TASKS]: '{"tasks": []', })
    const h = harness(root, {})
    t.equal(await main('microtask', ['validate'], h.io), 1, 'exit 1')
})

function harnessWith (
    cwd:string,
    env:Record<string, string|undefined>,
    signal:AbortSignal
) {
    const h = harness(cwd, env)
    h.io.signal = signal
    return h
}

test('a task file outside the repo is refused and untouched', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = setup(['one'])
    const outside = makeRepo({ [TASKS]: taskJson(['one']) })
    const before = readFileSync(join(outside, TASKS), 'utf8')
    for (const cmd of ['run', 'validate']) {
        const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
        const code = await main(
            'microtask', [cmd, '--tasks', join(outside, TASKS)], h.io
        )
        t.equal(code, 1, `${cmd} exits 1`)
    }
    await fake.close()
    t.equal(readFileSync(join(outside, TASKS), 'utf8'), before, 'untouched')
    t.equal(fake.requests.length, 0, 'no requests')
    t.equal(commits(root).length, 0, 'no commits')
    t.equal(existsSync(join(root, 'one.txt')), false, 'no edit file')
})

test('a task file inside .git is refused', async (t) => {
    const root = setup(['one'])
    const inGit = join(root, '.git', 'tasks.json')
    writeFileSync(inGit, taskJson(['one']))
    for (const cmd of ['run', 'validate']) {
        const h = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
        const code = await main(
            'microtask', [cmd, '--tasks', inGit], h.io
        )
        t.equal(code, 1, `${cmd} exits 1`)
    }
    t.equal(readFileSync(inGit, 'utf8'), taskJson(['one']), 'untouched')
})

const IGNORE_SCRATCH = '.microtask/\n.scratch/\n'

/** Run one passing task and check what its pass commit holds. */
async function passesAndCommits (
    t:Test,
    root:string
) {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(statuses(root), ['done'], 'done')
    t.deepEqual(committed(root), [TASKS, 'one.txt'],
        'the pass commit holds the task file and the edit file')
    t.equal(git(root, 'status', '--porcelain'), '', 'clean tree')
}

test('an ignored, never committed task file is committed', async (t) => {
    // makeRepo's `git add -A` skips the ignored task file
    const root = makeRepo({
        [TASKS]: taskJson(['one']), '.gitignore': IGNORE_SCRATCH
    })
    await passesAndCommits(t, root)
})

/** A repo that tracks the task file and then ignores .scratch/. */
function trackedThenIgnored ():string {
    const root = setup(['one'])
    writeFileSync(join(root, '.gitignore'), IGNORE_SCRATCH)
    git(root, 'commit', '-q', '-am', 'ignore .scratch')
    return root
}

test('an ignored, tracked task file is committed', async (t) => {
    await passesAndCommits(t, trackedThenIgnored())
})

test('an escalation commits an ignored task file', async (t) => {
    const untracked = makeRepo({
        [TASKS]: taskJson(['one']), '.gitignore': IGNORE_SCRATCH
    })
    for (const root of [untracked, trackedThenIgnored()]) {
        const fake = await startFakeOpenAI({
            models: ['m1'],
            replies: [reply('wrong'), reply('wrong'), reply('wrong')]
        })
        const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
        const code = await main('microtask', ['run'], h.io)
        await fake.close()
        t.equal(code, 2, 'exit 2')
        t.deepEqual(committed(root), [TASKS], 'commit holds the task file')
        const file = JSON.parse(git(root, 'show', `HEAD:${TASKS}`))
        t.equal(file.tasks[0].status, 'escalated', 'committed as escalated')
    }
})

test('validate accepts an ignored task file', async (t) => {
    const untracked = makeRepo({
        [TASKS]: taskJson(['one']), '.gitignore': IGNORE_SCRATCH
    })
    for (const root of [untracked, trackedThenIgnored()]) {
        const h = harness(root, {})
        t.equal(await main('microtask', ['validate'], h.io), 0, 'exit 0')
    }
})

test('a task file unignored by a negation is accepted', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = makeRepo({
        [TASKS]: taskJson(['one']),
        '.gitignore': '.microtask/\n.scratch/*\n!.scratch/demo/\n'
    })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    t.equal(await main('microtask', ['run'], h.io), 0, 'exit 0')
    await fake.close()
    t.deepEqual(statuses(root), ['done'], 'done')
    t.equal(commits(root).length, 1, 'committed')
})

function editTask (edit:string, check = 'true'):string {
    return JSON.stringify({
        tasks: [{ id: 'one', goal: 'g', edit, check }]
    }, null, 4) + '\n'
}

async function refused (
    t:{ equal:(a:unknown, b:unknown, m?:string) => void },
    root:string,
    fake:{ requests:unknown[], baseUrl:string }
) {
    for (const cmd of ['run', 'validate']) {
        const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
        t.equal(await main('microtask', [cmd], h.io), 1, `${cmd} exits 1`)
    }
    t.equal(commits(root).length, 0, 'no commits')
}

test('an ignored edit file is refused before any model call', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const ignoreRules = `${IGNORE_SCRATCH}out/\n*.gen.txt\n`
    // missing edit file matching a rule
    const missing = makeRepo({
        [TASKS]: editTask('out/a.txt'), '.gitignore': ignoreRules
    })
    // tracked edit file that a later ignore rule covers
    const tracked = makeRepo({
        [TASKS]: editTask('x.gen.txt'),
        'x.gen.txt': 'old\n',
        '.gitignore': '.microtask/\n'
    })
    writeFileSync(join(tracked, '.gitignore'), ignoreRules)
    git(tracked, 'commit', '-q', '-am', 'ignore')
    // untracked edit file that exists and matches a rule
    const present = makeRepo({
        [TASKS]: editTask('b.gen.txt'), '.gitignore': ignoreRules
    })
    writeFileSync(join(present, 'b.gen.txt'), 'old\n')
    for (const root of [missing, tracked, present]) {
        await refused(t, root, fake)
    }
    await fake.close()
    t.equal(fake.requests.length, 0, 'no requests')
})

test('an edit file kept by a negated ignore rule is accepted',
    async (t) => {
        const fake = await startFakeOpenAI({
            models: ['m1'], replies: [{ content: '```\nhi\n```\n' }]
        })
        const root = makeRepo({
            [TASKS]: editTask('out/a.txt', 'grep -q hi out/a.txt'),
            '.gitignore': '.microtask/\nout/*\n!out/a.txt\n'
        })
        const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
        t.equal(await main('microtask', ['run'], h.io), 0, 'exit 0')
        await fake.close()
        t.equal(commits(root).length, 1, 'committed')
    })

test('a symlinked edit file or edit directory is refused', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const fileLink = makeRepo({
        [TASKS]: editTask('link.txt'),
        'real.txt': 'x\n',
        '.gitignore': '.microtask/\n'
    })
    symlinkSync('real.txt', join(fileLink, 'link.txt'))
    git(fileLink, 'add', '-A')
    git(fileLink, 'commit', '-q', '-m', 'link')
    const dirLink = makeRepo({
        [TASKS]: editTask('ln/new.txt'),
        'real/keep.txt': 'x\n',
        '.gitignore': '.microtask/\n'
    })
    symlinkSync('real', join(dirLink, 'ln'))
    git(dirLink, 'add', '-A')
    git(dirLink, 'commit', '-q', '-m', 'link')
    for (const root of [fileLink, dirLink]) await refused(t, root, fake)
    await fake.close()
    t.equal(fake.requests.length, 0, 'no requests')
})

test('a symlinked context file is accepted', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = makeRepo({
        [TASKS]: JSON.stringify({
            tasks: [{
                id: 'one',
                goal: 'g',
                edit: 'one.txt',
                context: ['ctx.txt'],
                check: 'grep -q one one.txt'
            }]
        }),
        'real.txt': 'x\n',
        '.gitignore': '.microtask/\n'
    })
    symlinkSync('real.txt', join(root, 'ctx.txt'))
    git(root, 'add', '-A')
    git(root, 'commit', '-q', '-m', 'ctx link')
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    t.equal(await main('microtask', ['validate'], h.io), 0, 'exit 0')
    await fake.close()
})

test('a repo reached through a symlinked parent still works',
    async (t) => {
        const fake = await startFakeOpenAI({
            models: ['m1'], replies: [reply('one')]
        })
        const root = setup(['one'])
        const parent = mkdtempSync(join(tmpdir(), 'mr-parent-'))
        const via = join(parent, 'repo')
        symlinkSync(root, via)
        const h = harness(via, { TIINY_BASE_URL: fake.baseUrl })
        t.equal(await main('microtask', ['validate'], h.io), 0, 'exit 0')
        await fake.close()
    })

test('validation errors give exit 1 for run and validate', async (t) => {
    const root = makeRepo({
        [TASKS]: JSON.stringify({
            tasks: [{
                id: 'one',
                goal: 'g',
                edit: '../x.ts',
                check: 'true'
            }]
        })
    })
    for (const cmd of ['run', 'validate']) {
        const h = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
        t.equal(await main('microtask', [cmd], h.io), 1, `${cmd} exits 1`)
        t.ok(h.err.length > 0, 'errors reported')
    }
    t.equal(commits(root).length, 0, 'no commits')
})

test('interrupt mid-run gives 130 and restores the file', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [{ ...reply('one'), delayMs: 3000 }]
    })
    const root = setup(['one'])
    const ac = new AbortController()
    const h = harnessWith(root, { TIINY_BASE_URL: fake.baseUrl }, ac.signal)
    setTimeout(() => ac.abort(), 300)
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 130, 'exit 130')
    t.equal(existsSync(join(root, 'one.txt')), false, 'edit file gone')
    t.equal(commits(root).length, 0, 'no commit')
    t.equal(git(root, 'status', '--porcelain').trim(), '', 'clean')
})

test('interrupt during validate --red gives 130', async (t) => {
    const root = makeRepo({
        [TASKS]: JSON.stringify({
            tasks: [{
                id: 'one',
                goal: 'g',
                edit: 'one.txt',
                check: 'sleep 5'
            }]
        })
    })
    const ac = new AbortController()
    const h = harnessWith(root, {}, ac.signal)
    setTimeout(() => ac.abort(), 300)
    const code = await main('microtask', ['validate', '--red'], h.io)
    t.equal(code, 130, 'exit 130')
})

const SKILL_FILE = join('microtickets', 'SKILL.md')

function skillAt (base:string):string|null {
    const path = join(base, '.agents', 'skills', SKILL_FILE)
    return existsSync(path) ? readFileSync(path, 'utf8') : null
}

/** The skill as Claude Code sees it, if .claude/skills links to it. */
function claudeSkillAt (base:string):string|null {
    const link = join(base, '.claude', 'skills', 'microtickets')
    try {
        if (!lstatSync(link).isSymbolicLink()) return null
    } catch {
        return null
    }
    return realpathSync(link) ===
        realpathSync(join(base, '.agents', 'skills', 'microtickets')) ?
        readFileSync(join(link, 'SKILL.md'), 'utf8') :
        null
}

const source = () => readFileSync(join(SKILLS, SKILL_FILE), 'utf8')

test('init copies the skill into the repo, from a subdirectory', async (t) => {
    const root = setup()
    mkdirSync(join(root, 'src'))
    const h = harness(join(root, 'src'), {})
    t.equal(await main('microtask', ['init'], h.io), 0, 'exit 0')
    t.equal(skillAt(root), source(), 'skill at the repo root')
    t.equal(claudeSkillAt(root), source(), 'linked for Claude Code')
    t.equal(skillAt(join(root, 'src')), null, 'not in the subdirectory')
    const again = harness(root, {})
    t.equal(await main('microtask', ['init'], again.io), 0, 'rerun ok')
    t.equal(skillAt(root), source(), 'still the same')
    t.equal(claudeSkillAt(root), source(), 'still linked')
})

test('init refuses to overwrite a changed skill without --force', async (t) => {
    const root = setup()
    t.equal(await main('microtask', ['init'], harness(root, {}).io), 0)
    const path = join(root, '.agents', 'skills', SKILL_FILE)
    writeFileSync(path, 'local edits\n')
    const h = harness(root, {})
    t.equal(await main('microtask', ['init'], h.io), 1, 'exit 1')
    t.ok(h.err.length > 0, 'says why')
    t.equal(readFileSync(path, 'utf8'), 'local edits\n', 'left alone')
    const forced = harness(root, {})
    const code = await main('microtask', ['init', '--force'], forced.io)
    t.equal(code, 0, '--force exits 0')
    t.equal(skillAt(root), source(), 'replaced')
})

test('init --global installs under the home directory', async (t) => {
    const root = setup()
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'mr-home-')))
    const h = harness(root, {})
    h.io.home = home
    t.equal(await main('microtask', ['init', '--global'], h.io), 0)
    t.equal(skillAt(home), source(), 'skill in home')
    t.equal(claudeSkillAt(home), source(), 'linked in home')
    t.equal(skillAt(root), null, 'not in the repo')
})

test('init replaces a non-link .claude skill only with --force',
    async (t) => {
        const root = setup()
        const old = join(root, '.claude', 'skills', 'microtickets')
        mkdirSync(old, { recursive: true })
        writeFileSync(join(old, 'SKILL.md'), 'an old copy\n')
        const h = harness(root, {})
        t.equal(await main('microtask', ['init'], h.io), 1, 'exit 1')
        t.ok(h.err.length > 0, 'says why')
        t.equal(readFileSync(join(old, 'SKILL.md'), 'utf8'), 'an old copy\n',
            'left alone')
        t.equal(skillAt(root), source(), 'still copied to .agents')
        const forced = harness(root, {})
        const code = await main('microtask', ['init', '--force'], forced.io)
        t.equal(code, 0, '--force exits 0')
        t.equal(claudeSkillAt(root), source(), 'now a link')
    })

test('init accepts .claude/skills that is itself a link to .agents',
    async (t) => {
        const root = setup()
        mkdirSync(join(root, '.agents', 'skills'), { recursive: true })
        mkdirSync(join(root, '.claude'))
        symlinkSync(join('..', '.agents', 'skills'),
            join(root, '.claude', 'skills'))
        for (const args of [['init'], ['init', '--force']]) {
            const h = harness(root, {})
            t.equal(await main('microtask', args, h.io), 0,
                `exit 0 for [${args.join(' ')}]`)
            t.equal(skillAt(root), source(), 'skill files intact')
        }
    })

test('options that do not belong to the command exit 1', async (t) => {
    const root = setup()
    const bad = [
        ['validate', '--model', 'm1'], ['run', '--red'],
        ['init', '--tasks', TASKS], ['run', 'extra'], ['nope'], []
    ]
    for (const args of bad) {
        const h = harness(root, {})
        t.equal(await main('microtask', args, h.io), 1,
            `exit 1 for [${args.join(' ')}]`)
        t.ok(h.err.length > 0, 'usage on err')
    }
})

function handFile (ids:string[]):string {
    const tasks = ids.map(id => [
        '    {',
        `      "id": "${id}",`,
        `      "goal": "make ${id}.txt say ${id}",`,
        `      "edit": "${id}.txt",`,
        `      "check": "grep -q ${id} ${id}.txt",`,
        '      "context": ["README.md", "package.json"]',
        '    }'
    ].join('\n'))
    return '{\n  "options": { "attempts": 1 },\n  "tasks": [\n' +
        tasks.join(',\n') + '\n  ]\n}\n'
}

/** The file with the added status key taken back out. */
function withoutStatus (text:string):string {
    return text.replace(/,\n *"status": "[a-z]+"/, '')
}

test('a passing task changes only its status in the file', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const original = handFile(['one'])
    const root = makeRepo({
        [TASKS]: original,
        'README.md': 'r\n',
        'package.json': '{}\n',
        '.gitignore': '.microtask/\n'
    })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    const after = readFileSync(join(root, TASKS), 'utf8')
    t.equal(withoutStatus(after), original, 'only the status was added')
    t.deepEqual(statuses(root), ['done'], 'done')
})

test('an escalated task changes only its status in the file', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [{ content: '```\nwrong\n```\n' }]
    })
    const original = handFile(['one'])
    const root = makeRepo({
        [TASKS]: original,
        'README.md': 'r\n',
        'package.json': '{}\n',
        '.gitignore': '.microtask/\n'
    })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    await main('microtask', ['run'], h.io)
    await fake.close()
    t.deepEqual(statuses(root), ['escalated'], 'escalated')
    const after = readFileSync(join(root, TASKS), 'utf8')
    t.equal(withoutStatus(after), original, 'only the status was added')
})

function abortListeners (signal:AbortSignal):number {
    return getEventListeners(signal, 'abort').length
}

test('interrupt while listing models returns 130 at once', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [], holdModels: true
    })
    const root = setup(['one'])
    const ac = new AbortController()
    const h = harnessWith(root, { TIINY_BASE_URL: fake.baseUrl }, ac.signal)
    setTimeout(() => ac.abort(), 200)
    const started = Date.now()
    const code = await main('microtask', ['run'], h.io)
    const took = Date.now() - started
    await fake.close()
    t.equal(code, 130, 'exit 130')
    t.ok(took < 2500, 'returned well before the model list timeout')
    t.equal(abortListeners(ac.signal), 0, 'no abort listeners left')
})

test('a device that never answers the model list exits 3', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [], holdModels: true
    })
    const root = setup(['one'])
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 3, 'exit 3')
})

test('a passing run leaves no abort listeners', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = setup(['one'])
    const ac = new AbortController()
    const h = harnessWith(root, { TIINY_BASE_URL: fake.baseUrl }, ac.signal)
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.equal(abortListeners(ac.signal), 0, 'no abort listeners left')
})

test('interrupt during a request leaves no abort listeners', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [{ ...reply('one'), delayMs: 3000 }]
    })
    const root = setup(['one'])
    const ac = new AbortController()
    const h = harnessWith(root, { TIINY_BASE_URL: fake.baseUrl }, ac.signal)
    setTimeout(() => ac.abort(), 300)
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 130, 'exit 130')
    t.equal(abortListeners(ac.signal), 0, 'no abort listeners left')
})

test('interrupt during a check leaves no abort listeners', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = makeRepo({
        [TASKS]: JSON.stringify({
            tasks: [{
                id: 'one',
                goal: 'g',
                edit: 'one.txt',
                check: 'sleep 5'
            }]
        }),
        '.gitignore': '.microtask/\n'
    })
    const ac = new AbortController()
    const h = harnessWith(root, { TIINY_BASE_URL: fake.baseUrl }, ac.signal)
    setTimeout(() => ac.abort(), 800)
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 130, 'exit 130')
    t.equal(abortListeners(ac.signal), 0, 'no abort listeners left')
})

function taskPathOf (feature:string):string {
    return `.scratch/${feature}/microtasks/tasks.json`
}

/** A repo with one task per feature. */
function setupSpecs (features:Record<string, string>) {
    const files:Record<string, string> = { '.gitignore': '.microtask/\n' }
    for (const [feature, id] of Object.entries(features)) {
        files[taskPathOf(feature)] = taskJson([id])
    }
    return makeRepo(files)
}

function statusesOf (root:string, feature:string):string[] {
    return loadTaskFile(join(root, taskPathOf(feature))).tasks
        .map(t => t.status)
}

test('run --spec runs only that feature', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = setupSpecs({ auth: 'one', billing: 'two' })
    const other = join(root, taskPathOf('billing'))
    const before = readFileSync(other, 'utf8')
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run', '--spec', 'auth'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(statusesOf(root, 'auth'), ['done'], 'auth done')
    t.equal(readFileSync(other, 'utf8'), before, 'billing unchanged')
    t.equal(commits(root).length, 1, 'one commit')
})

test('run --spec runs a nested feature', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = setupSpecs({ 'rollout/billing': 'one' })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main(
        'microtask', ['run', '--spec', 'rollout/billing'], h.io
    )
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(statusesOf(root, 'rollout/billing'), ['done'], 'done')
})

test('--spec resolves from the repo root in a subdirectory', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = setupSpecs({ auth: 'one' })
    mkdirSync(join(root, 'src'))
    const h = harness(join(root, 'src'), { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run', '--spec', 'auth'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(statusesOf(root, 'auth'), ['done'], 'done')
    t.equal(commits(root).length, 1, 'committed')
})

test('validate --spec checks only that feature', async (t) => {
    const root = makeRepo({
        [taskPathOf('good')]: taskJson(['one']),
        [taskPathOf('bad')]: '{"tasks": [{"id": "x"}]}'
    })
    const good = harness(root, {})
    t.equal(
        await main('microtask', ['validate', '--spec', 'good'], good.io),
        0, 'valid exits 0'
    )
    const bad = harness(root, {})
    t.equal(
        await main('microtask', ['validate', '--spec', 'bad'], bad.io),
        1, 'invalid exits 1'
    )
})

test('validate reports a green check only when the file is valid',
    async (t) => {
        const green = (s:string) => `<g>${s}</g>`
        const paint = { green, red: (s:string) => s }
        const root = makeRepo({
            [taskPathOf('good')]: taskJson(['one']),
            [taskPathOf('bad')]: '{"tasks": [{"id": "x"}]}'
        })
        const good = harness(root, {})
        good.io.paint = paint
        await main('microtask', ['validate', '--spec', 'good'], good.io)
        t.ok(good.out.some(l => l.includes(green('✔'))), 'checked')

        const bad = harness(root, {})
        bad.io.paint = paint
        await main('microtask', ['validate', '--spec', 'bad'], bad.io)
        t.ok(!bad.out.some(l => l.includes('<g>')), 'no check')
    })

test('run with nothing pending stops before calling the device',
    async (t) => {
        const settled = (id:string, status:string) => ({
            id,
            goal: `make ${id}.txt`,
            edit: `${id}.txt`,
            check: 'true',
            status
        })
        const root = makeRepo({
            [taskPathOf('auth')]: JSON.stringify({
                tasks: [settled('one', 'done'), settled('two', 'escalated')]
            }, null, 4) + '\n'
        })
        const h = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
        const code = await main('microtask', ['run', '--spec', 'auth'], h.io)
        t.equal(code, 2, 'exit 2 for the escalated task, not 3')
        const note = '.microtask/escalations/auth/two.md'
        t.ok(h.out.some(l => l.includes(note)), 'names the note')
    })

test('validate fixtures give the exit code their names promise',
    async (t) => {
        // dist/test/<suite>.js -> the repo root
        const repo = fileURLToPath(new URL('../..', import.meta.url))
        const fixtures = 'test/fixtures/validate'
        const cases:[string, number][] = [
            ['valid', 0], ['missing-fields', 1], ['bad-paths', 1]
        ]
        for (const [name, code] of cases) {
            const h = harness(repo, {})
            const args = ['validate', '--tasks', `${fixtures}/${name}.json`]
            t.equal(await main('microtask', args, h.io), code, name)
        }
    })

test('--spec names that leave .scratch/ are refused', async (t) => {
    // A valid task file wherever a plain join of each name would land.
    // auth is the only spec that dropping the flag would pick.
    const json = taskJson(['one'])
    const root = makeRepo({
        [taskPathOf('auth')]: json,
        '.scratch/microtasks/tasks.json': json,
        'microtasks/tasks.json': json,
        'other/microtasks/tasks.json': json,
        '.gitignore': '.microtask/\n'
    })
    const names = [
        '', '.', '..', '../other', 'auth/../../other', '/auth',
        join(root, '.scratch', 'auth')
    ]
    for (const name of names) {
        for (const cmd of ['run', 'validate']) {
            // A device request to this address would exit 3
            const h = harness(root, {
                TIINY_BASE_URL: 'http://127.0.0.1:1/v1'
            })
            const code = await main('microtask', [cmd, `--spec=${name}`], h.io)
            t.equal(code, 1, `${cmd} --spec=${name} exits 1`)
        }
    }
    t.equal(commits(root).length, 0, 'no commits')
})

test('--spec together with --tasks is refused', async (t) => {
    const root = setupSpecs({ auth: 'one' })
    for (const cmd of ['run', 'validate']) {
        // A device request to this address would exit 3
        const h = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
        const code = await main('microtask', [
            cmd, '--spec', 'auth', '--tasks', taskPathOf('auth')
        ], h.io)
        t.equal(code, 1, `${cmd} exits 1`)
    }
    t.equal(commits(root).length, 0, 'no commits')
})

test('--spec naming a feature with no task file exits 1', async (t) => {
    const root = setupSpecs({ auth: 'one' })
    for (const cmd of ['run', 'validate']) {
        const h = harness(root, { TIINY_BASE_URL: 'http://127.0.0.1:1/v1' })
        const code = await main('microtask', [cmd, '--spec', 'nope'], h.io)
        t.equal(code, 1, `${cmd} exits 1`)
    }
    t.equal(commits(root).length, 0, 'no commits')
})

test('--tasks runs a file outside the standard layout', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = makeRepo({
        'plans/jobs.json': taskJson(['one']),
        '.gitignore': '.microtask/\n'
    })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main(
        'microtask', ['run', '--tasks', 'plans/jobs.json'], h.io
    )
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.equal(loadTaskFile(join(root, 'plans/jobs.json')).tasks[0].status,
        'done', 'done')
    t.equal(commits(root).length, 1, 'committed')
})

test('a repeated --spec is refused, not ignored', async (t) => {
    // The only spec, which dropping both flags would pick
    const root = makeRepo({ [taskPathOf('auth')]: taskJson(['one']) })
    const h = harness(root, {})
    const code = await main(
        'microtask', ['validate', '--spec', 'auth', '--spec', 'auth'], h.io
    )
    t.equal(code, 1, 'exit 1')
})

test('a repeated --tasks is refused, not ignored', async (t) => {
    // The only spec, which dropping the flag would pick
    const root = makeRepo({
        [taskPathOf('auth')]: taskJson(['one']),
        'plans/jobs.json': taskJson(['two'])
    })
    const twice = ['--tasks', 'plans/jobs.json', '--tasks', 'plans/jobs.json']
    for (const flags of [twice, ['--spec', 'auth', ...twice]]) {
        const h = harness(root, {})
        const code = await main('microtask', ['validate', ...flags], h.io)
        t.equal(code, 1, `${flags.join(' ')} exits 1`)
    }
})

const DEAD_DEVICE = 'http://127.0.0.1:1/v1'

function doneJson (id:string):string {
    return taskJson([id]).replace('"check"', '"status": "done",\n"check"')
}

test('run takes the one unfinished spec', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = makeRepo({
        [taskPathOf('aaa')]: doneJson('old'),
        [taskPathOf('auth')]: taskJson(['one']),
        [taskPathOf('zzz')]: doneJson('older'),
        '.gitignore': '.microtask/\n'
    })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(statusesOf(root, 'auth'), ['done'], 'auth done')
    t.equal(commits(root).length, 1, 'one commit')
    t.ok(h.out.some(line => line.includes('auth')), 'names the feature')
})

test('only finished specs give exit 0, with no device call', async (t) => {
    const root = makeRepo({
        [taskPathOf('auth')]: doneJson('one'),
        [taskPathOf('billing')]: doneJson('two'),
        '.gitignore': '.microtask/\n'
    })
    for (const cmd of ['run', 'validate']) {
        // A device request to this address would exit 3
        const h = harness(root, { TIINY_BASE_URL: DEAD_DEVICE })
        t.equal(await main('microtask', [cmd], h.io), 0, `${cmd} exits 0`)
    }
    t.equal(commits(root).length, 0, 'no commits')
})

test('a rejected commit is not reported as finished', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = setup(['one'])
    const hook = join(root, '.git/hooks/pre-commit')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)
    const env = { TIINY_BASE_URL: fake.baseUrl }
    t.equal(await main('microtask', ['run'], harness(root, env).io), 1,
        'the rejected commit exits 1')
    t.equal(await main('microtask', ['run'], harness(root, env).io), 1,
        'the next run exits 1 too')
    await fake.close()
    t.deepEqual(statuses(root), ['done'], 'the change is left in place')
    t.equal(commits(root).length, 0, 'no commit')
})

function escalatedJson (id:string):string {
    return taskJson([id])
        .replace('"check"', '"status": "escalated",\n"check"')
}

/** A dirty tree or a device request would show up as more than exit 1. */
async function listed (t:Test, root:string, names:string[]) {
    for (const cmd of ['run', 'validate']) {
        // A device request to this address would exit 3
        const h = harness(root, { TIINY_BASE_URL: DEAD_DEVICE })
        t.equal(await main('microtask', [cmd], h.io), 1, `${cmd} exits 1`)
        const said = [...h.out, ...h.err].join('\n')
        for (const name of names) {
            t.ok(said.includes(name), `${cmd} names ${name}`)
        }
        t.ok(!said.includes('finished-feature'), 'no finished spec')
    }
    t.equal(commits(root).length, 0, 'no commits')
}

test('several unfinished specs are listed', async (t) => {
    const root = makeRepo({
        [taskPathOf('auth')]: taskJson(['one']),
        [taskPathOf('billing')]: escalatedJson('two'),
        [taskPathOf('finished-feature')]: doneJson('three'),
        '.gitignore': '.microtask/\n'
    })
    await listed(t, root, ['auth', 'billing'])
})

const INVALID = '{"tasks": [{"id": "x"}]}'

test('an invalid task file counts as unfinished', async (t) => {
    for (const bad of [INVALID, 'not json']) {
        const root = makeRepo({
            [taskPathOf('auth')]: taskJson(['one']),
            [taskPathOf('broken')]: bad,
            [taskPathOf('finished-feature')]: doneJson('three'),
            '.gitignore': '.microtask/\n'
        })
        await listed(t, root, ['auth', 'broken'])
    }
})

test('the only unfinished spec reports its problems', async (t) => {
    const root = makeRepo({
        [taskPathOf('broken')]: '{"tasks": [], "bogus-key": 1}',
        [taskPathOf('finished-feature')]: doneJson('one'),
        '.gitignore': '.microtask/\n'
    })
    const h = harness(root, { TIINY_BASE_URL: DEAD_DEVICE })
    t.equal(await main('microtask', ['run'], h.io), 1, 'exit 1')
    t.ok(h.err.some(line => line.includes('bogus-key')),
        'reports the problems in the file')
})

test('a spec with no tasks counts as finished', async (t) => {
    const root = makeRepo({
        [taskPathOf('empty')]: '{"tasks": []}\n',
        '.gitignore': '.microtask/\n'
    })
    for (const cmd of ['run', 'validate']) {
        const h = harness(root, { TIINY_BASE_URL: DEAD_DEVICE })
        t.equal(await main('microtask', [cmd], h.io), 0, `${cmd} exits 0`)
    }
})

test('a spec with only escalated tasks is still selected', async (t) => {
    const root = makeRepo({
        [taskPathOf('auth')]: escalatedJson('one'),
        [taskPathOf('finished-feature')]: doneJson('two'),
        '.gitignore': '.microtask/\n'
    })
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 2, 'exit 2')
    t.ok(h.out.some(line => line.includes('auth')), 'names the feature')
})

test('no task files give exit 1', async (t) => {
    const bare = makeRepo({ '.gitignore': '.microtask/\n' })
    const noTasks = makeRepo({
        '.scratch/auth/spec.md': 'a spec\n',
        '.gitignore': '.microtask/\n'
    })
    for (const root of [bare, noTasks]) {
        for (const cmd of ['run', 'validate']) {
            const h = harness(root, { TIINY_BASE_URL: DEAD_DEVICE })
            t.equal(await main('microtask', [cmd], h.io), 1, `${cmd} exits 1`)
        }
    }
})

test('a nested feature needs --spec', async (t) => {
    const root = setupSpecs({ 'rollout/billing': 'one' })
    for (const cmd of ['run', 'validate']) {
        const h = harness(root, { TIINY_BASE_URL: DEAD_DEVICE })
        t.equal(await main('microtask', [cmd], h.io), 1, `${cmd} exits 1`)
    }
})

test('the old default file needs --tasks', async (t) => {
    const old = '.scratch/microtask/tasks.json'
    const root = makeRepo({
        [old]: taskJson(['one']),
        '.gitignore': '.microtask/\n'
    })
    for (const cmd of ['run', 'validate']) {
        const h = harness(root, { TIINY_BASE_URL: DEAD_DEVICE })
        t.equal(await main('microtask', [cmd], h.io), 1, `${cmd} exits 1`)
    }
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main('microtask', ['run', '--tasks', old], h.io)
    await fake.close()
    t.equal(code, 0, '--tasks exits 0')
})

/** A task no reply in the tests below can pass, with its own goal. */
function failingJson (goal:string):string {
    return JSON.stringify({
        tasks: [{
            id: 'same',
            goal,
            edit: 'same.txt',
            check: 'grep -q right same.txt'
        }]
    }, null, 4) + '\n'
}

/** Run once with replies that fail, so the task escalates. */
async function escalateRun (root:string, args:string[]):Promise<number> {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('wrong')]
    })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const code = await main(
        'microtask', ['run', '--attempts', '1', ...args], h.io
    )
    await fake.close()
    return code
}

function noteOf (root:string, rel:string):string {
    const file = join(root, '.microtask', 'escalations', rel)
    return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

function logOf (root:string):LogRecord[] {
    return readFileSync(join(root, '.microtask', 'log.jsonl'), 'utf8')
        .split('\n').filter(Boolean).map(l => JSON.parse(l))
}

test('two features with the same task id leave two notes', async (t) => {
    const root = makeRepo({
        [taskPathOf('auth')]: failingJson('goal-for-auth'),
        [taskPathOf('billing')]: failingJson('goal-for-billing'),
        '.gitignore': '.microtask/\n'
    })
    t.equal(await escalateRun(root, ['--spec', 'auth']), 2, 'exit 2')
    t.equal(await escalateRun(root, ['--spec', 'billing']), 2, 'exit 2')
    t.ok(noteOf(root, 'auth/same.md').includes('goal-for-auth'),
        'auth note has its goal')
    t.ok(noteOf(root, 'billing/same.md').includes('goal-for-billing'),
        'billing note has its goal')
    t.deepEqual(logOf(root).map(r => r.feature), ['auth', 'billing'],
        'each log record names its feature')
})

test('a nested feature keeps its full name', async (t) => {
    const root = makeRepo({
        [taskPathOf('rollout/billing')]: failingJson('nested-goal'),
        '.gitignore': '.microtask/\n'
    })
    await escalateRun(root, ['--spec', 'rollout/billing'])
    t.ok(noteOf(root, 'rollout/billing/same.md').includes('nested-goal'),
        'note under the full name')
    t.deepEqual(logOf(root).map(r => r.feature), ['rollout/billing'],
        'log record has the full name')
})

test('--tasks names the same feature as --spec', async (t) => {
    const root = makeRepo({
        [taskPathOf('auth')]: failingJson('by-path'),
        '.gitignore': '.microtask/\n'
    })
    await escalateRun(root, ['--tasks', taskPathOf('auth')])
    t.ok(noteOf(root, 'auth/same.md').includes('by-path'),
        'same note location')
    t.deepEqual(logOf(root).map(r => r.feature), ['auth'],
        'same feature value')
})

test('a task file outside the layout has no feature', async (t) => {
    const root = makeRepo({
        'plans/jobs.json': failingJson('outside'),
        '.gitignore': '.microtask/\n'
    })
    await escalateRun(root, ['--tasks', 'plans/jobs.json'])
    t.ok(noteOf(root, 'same.md').includes('outside'), 'note where it was')
    const log = logOf(root)
    t.equal(log.length, 1, 'one record')
    t.ok(!('feature' in log[0]), 'no feature field')
})

test('the escalation note finishes a task by hand', async (t) => {
    const cases = [
        {
            path: taskPathOf('auth'),
            flags: ['--spec', 'auth'],
            note: 'auth/same.md'
        },
        {
            path: 'plans/jobs.json',
            flags: ['--tasks', 'plans/jobs.json'],
            note: 'same.md'
        }
    ]
    for (const { path, flags, note } of cases) {
        const root = makeRepo({
            [path]: failingJson('by-hand'),
            '.gitignore': '.microtask/\n.scratch/\nplans/\n'
        })
        // makeRepo's `git add -A` skips the ignored task file
        await escalateRun(root, flags)
        const text = noteOf(root, note)
        t.ok(text.includes(`microtask run ${flags[0]} `),
            `says how to run again with ${flags[0]}`)
        t.ok(text.includes(path), 'names the task file')

        writeFileSync(join(root, 'same.txt'), 'right\n')
        const file = join(root, path)
        writeFileSync(file,
            readFileSync(file, 'utf8').replace('"escalated"', '"done"'))
        const blocks = [...text.matchAll(/^```sh\n([\s\S]*?)^```$/gm)]
        execFileSync('sh', ['-e', '-c', blocks.at(-1)?.[1] ?? ''],
            { cwd: root, stdio: 'pipe' })
        t.deepEqual(committed(root), [path, 'same.txt'].sort(),
            'the note\'s commands commit both files')
    }
})

/** auth, billing and an invalid broken are unfinished; aaa is not. */
function pickRepo () {
    return makeRepo({
        [taskPathOf('aaa')]: doneJson('old'),
        [taskPathOf('auth')]: taskJson(['one']),
        [taskPathOf('billing')]: escalatedJson('two'),
        [taskPathOf('broken')]: '{"tasks": [], "bogus-key": 1}',
        '.gitignore': '.microtask/\n'
    })
}

/** A picker that answers `name` and records what it was offered. */
function picking (io:Io, name:string):string[][] {
    const offered:string[][] = []
    io.pick = async choices => {
        offered.push(choices.map(c => c.name))
        return name
    }
    return offered
}

test('run offers the unfinished specs and runs the pick', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = pickRepo()
    const others = ['aaa', 'billing', 'broken']
        .map(f => join(root, taskPathOf(f)))
    const before = others.map(p => readFileSync(p, 'utf8'))
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const offered = picking(h.io, 'auth')
    const code = await main('microtask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(offered, [['auth', 'billing', 'broken']], 'offered once')
    t.deepEqual(statusesOf(root, 'auth'), ['done'], 'auth done')
    t.deepEqual(others.map(p => readFileSync(p, 'utf8')), before,
        'others unchanged')
    t.equal(commits(root).length, 1, 'one commit')
})

test('validate uses the picker', async (t) => {
    const root = pickRepo()
    for (const [name, code] of [['auth', 0], ['broken', 1]] as const) {
        const h = harness(root, { TIINY_BASE_URL: DEAD_DEVICE })
        const offered = picking(h.io, name)
        t.equal(await main('microtask', ['validate'], h.io), code,
            `picking ${name} exits ${code}`)
        t.deepEqual(offered, [['auth', 'billing', 'broken']], 'offered once')
    }
})

test('picking an invalid task file reports its problems', async (t) => {
    const root = pickRepo()
    for (const cmd of ['run', 'validate']) {
        const h = harness(root, { TIINY_BASE_URL: DEAD_DEVICE })
        picking(h.io, 'broken')
        t.equal(await main('microtask', [cmd], h.io), 1, `${cmd} exits 1`)
        t.ok(h.err.some(line => line.includes('bogus-key')),
            'reports the problems in the file')
    }
    t.equal(commits(root).length, 0, 'no commits')
})

test('the picker is not called when a flag names the file', async (t) => {
    const root = pickRepo()
    for (const flag of [['--spec', 'auth'], ['--tasks', taskPathOf('auth')]]) {
        const h = harness(root, {})
        const offered = picking(h.io, 'billing')
        t.equal(await main('microtask', ['validate', ...flag], h.io), 0,
            `${flag[0]} exits 0`)
        t.deepEqual(offered, [], 'not called')
    }
})

test('the picker is not called for fewer than two specs', async (t) => {
    const one = makeRepo({
        [taskPathOf('auth')]: taskJson(['one']),
        [taskPathOf('billing')]: doneJson('two')
    })
    const none = makeRepo({ [taskPathOf('auth')]: doneJson('one') })
    const empty = makeRepo({ 'README.md': 'x\n' })
    for (const [root, code] of [[one, 0], [none, 0], [empty, 1]] as const) {
        const h = harness(root, {})
        const offered = picking(h.io, 'auth')
        t.equal(await main('microtask', ['validate'], h.io), code,
            `exits ${code}`)
        t.deepEqual(offered, [], 'not called')
    }
})

/** The real picker on streams the test holds, in place of a terminal. */
function fakeTerminal (io:Io) {
    const input = new PassThrough()
    const output = new PassThrough()
    let shown = ''
    output.on('data', chunk => { shown += chunk })
    io.pick = terminalPicker(input, output)
    return {
        type: (keys:string) => { input.write(keys) },
        ready: () => waitFor(() => shown.includes('billing'), 'the picker')
    }
}

test('the terminal picker runs the chosen spec', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [reply('one')]
    })
    const root = setupSpecs({ auth: 'two', billing: 'one' })
    const h = harness(root, { TIINY_BASE_URL: fake.baseUrl })
    const term = fakeTerminal(h.io)
    const done = main('microtask', ['run'], h.io)
    await term.ready()
    // Down one, then enter
    term.type('\x1b[B')
    term.type('\r')
    const code = await done
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(statusesOf(root, 'billing'), ['done'], 'billing done')
    t.deepEqual(statusesOf(root, 'auth'), ['pending'], 'auth unchanged')
})

/** No stack trace, no commit, and no device request (which exits 3). */
async function interrupted (
    t:Test, interrupt:(type:(keys:string) => void, ac:AbortController) => void
) {
    const root = pickRepo()
    for (const cmd of ['run', 'validate']) {
        const ac = new AbortController()
        const h = harnessWith(root, { TIINY_BASE_URL: DEAD_DEVICE },
            ac.signal)
        const term = fakeTerminal(h.io)
        const done = main('microtask', [cmd], h.io)
        await term.ready()
        interrupt(term.type, ac)
        t.equal(await done, 130, `${cmd} exits 130`)
        t.ok([...h.out, ...h.err].every(line => !/^\s+at /m.test(line)),
            'no stack trace')
        t.equal(abortListeners(ac.signal), 0, 'no abort listeners left')
    }
    t.equal(commits(root).length, 0, 'no commits')
}

test('Ctrl-C in the picker exits 130', async (t) => {
    await interrupted(t, type => type('\x03'))
})

test('the abort signal closes the picker with 130', async (t) => {
    await interrupted(t, (_type, ac) => ac.abort())
})

test('an already aborted run does not open the picker', async (t) => {
    const ac = new AbortController()
    ac.abort()
    const h = harnessWith(pickRepo(), {}, ac.signal)
    const offered = picking(h.io, 'auth')
    t.equal(await main('microtask', ['run'], h.io), 130, 'exit 130')
    t.deepEqual(offered, [], 'not called')
    t.equal(abortListeners(ac.signal), 0, 'no abort listeners left')
})
