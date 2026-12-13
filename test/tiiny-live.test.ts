import { test, type Test } from '@substrate-system/tapzero'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { main, type Io } from '../src/cli.js'
import { chooseModel, listModels, resolveBaseUrl } from '../src/core/device.js'
import { loadTaskFile } from '../src/core/tasks.js'
import type { LogRecord, RunnerName } from '../src/core/types.js'
import { makeRepo } from './helpers/repo.js'

// Tests against the real Tiiny device. Opt in with TIINY_LIVE=1, with
// TIINY_API_KEY set and the device reachable (TIINY_BASE_URL, or the
// address in ~/.local/tiiny/config.json). TIINY_MODEL picks a model
// when the device lists more than one.
//
// The model is real, so these tests can fail on a bad day for the
// model. The tasks are kept trivial so a failure means something.

// The bundle runs from dist/test/
const SKILLS = fileURLToPath(new URL('../../skills', import.meta.url))
const TASKS = '.scratch/demo/microtasks/tasks.json'
const KEY = process.env.TIINY_API_KEY ?? ''
const MODEL = process.env.TIINY_MODEL

const STUB = [
    'export function add (a, b) {',
    '    throw new Error(\'not written\')',
    '}',
    '',
    'export function clamp (n, lo, hi) {',
    '    throw new Error(\'not written\')',
    '}',
    ''
].join('\n')

const TESTS = [
    'import { test } from \'node:test\'',
    'import assert from \'node:assert/strict\'',
    'import { add, clamp } from \'../src/math.mjs\'',
    '',
    'test(\'add: adds two numbers\', () => {',
    '    assert.equal(add(2, 3), 5)',
    '    assert.equal(add(-1, 1), 0)',
    '})',
    '',
    'test(\'clamp: keeps a number inside the range\', () => {',
    '    assert.equal(clamp(5, 0, 10), 5)',
    '    assert.equal(clamp(-3, 0, 10), 0)',
    '    assert.equal(clamp(42, 0, 10), 10)',
    '})',
    ''
].join('\n')

const RULE = 'Write plain JavaScript (ES modules), no TypeScript. ' +
    'Keep every other function in the file exactly as it is.'

function check (pattern:string):string {
    return 'node --test --test-name-pattern=\'' + pattern + '\' ' +
        'test/math.test.mjs'
}

function taskFile (runner:RunnerName):string {
    return JSON.stringify({
        tasks: [
            {
                id: 'add',
                goal: 'Write the body of add(a, b) in src/math.mjs. ' +
                    'It returns a + b. ' + RULE,
                edit: 'src/math.mjs',
                context: ['test/math.test.mjs'],
                check: check('^add:')
            },
            {
                id: 'clamp',
                goal: 'Write the body of clamp(n, lo, hi) in ' +
                    'src/math.mjs. It returns lo when n < lo, hi when ' +
                    'n > hi, and n otherwise. ' + RULE,
                edit: 'src/math.mjs',
                context: ['test/math.test.mjs'],
                check: check('^(add|clamp):')
            }
        ],
        options: runner === 'minitask' ? { timeout: 600 } : {}
    }, null, 4) + '\n'
}

function setup (runner:RunnerName):string {
    return makeRepo({
        [TASKS]: taskFile(runner),
        'src/math.mjs': STUB,
        'test/math.test.mjs': TESTS,
        '.gitignore': '.microtask/\n'
    })
}

function harness (cwd:string) {
    const out:string[] = []
    const err:string[] = []
    const io:Io = {
        cwd,
        env: { ...process.env },
        home: homedir(),
        out: s => { out.push(s) },
        err: s => { err.push(s) },
        signal: new AbortController().signal,
        skillsDir: SKILLS
    }
    return { io, out, err }
}

function readLog (root:string):string {
    const path = join(root, '.microtask', 'log.jsonl')
    return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

// One line per attempt, without any output text
function describeLog (text:string):string {
    return text.split('\n').filter(Boolean).map(line => {
        const r = JSON.parse(line) as LogRecord
        const rate = r.tokensPerSecond === null ?
            '-' :
            r.tokensPerSecond.toFixed(1)
        return `# ${r.task} #${r.attempt} ${r.result} ${r.reason} ` +
            `${r.seconds.toFixed(1)}s ${rate} tok/s`
    }).join('\n')
}

function noKey (t:Test, text:string, where:string):void {
    t.ok(!KEY || !text.includes(KEY), `the key is not in ${where}`)
}

async function runEndToEnd (t:Test, runner:RunnerName):Promise<void> {
    const root = setup(runner)
    const args = MODEL ? ['--model', MODEL] : []

    const red = harness(root)
    t.equal(await main(runner, ['validate', '--red'], red.io), 0,
        'validate --red passes before the run')

    const h = harness(root)
    const code = await main(runner, ['run', ...args], h.io)
    const log = readLog(root)
    console.log(describeLog(log))
    if (code !== 0) console.log(h.err.map(s => '# ' + s).join('\n'))
    t.equal(code, 0, `${runner} run exits 0`)

    const statuses = loadTaskFile(join(root, TASKS)).tasks
        .map(task => task.status)
    t.deepEqual(statuses, ['done', 'done'], 'both tasks are done')

    const subjects = execFileSync('git', ['log', '--format=%s'], {
        cwd: root, encoding: 'utf8'
    }).split('\n').filter(s => s.startsWith('microtask:'))
    t.equal(subjects.length, 2, 'one commit per task')

    const all = spawnSync('node', ['--test', 'test/math.test.mjs'], {
        cwd: root, encoding: 'utf8'
    })
    t.equal(all.status, 0, 'the whole test file passes afterwards')

    noKey(t, h.out.join('\n') + h.err.join('\n'), 'the output')
    noKey(t, log, 'the log')
}

const live = process.env.TIINY_LIVE === '1' && KEY !== ''

if (live) {
    test('the device lists a model to use', async (t) => {
        const baseUrl = resolveBaseUrl(process.env, homedir())
        t.ok(baseUrl, 'a device endpoint is configured')
        const ids = await listModels(
            { baseUrl: baseUrl!, apiKey: KEY }, 10000)
        t.ok(ids.length > 0, 'at least one model is loaded')
        const choice = chooseModel(ids, MODEL ?? null)
        t.ok(choice.ok, 'a model can be chosen')
        if (choice.ok) console.log(`# model: ${choice.id}`)
    })

    test('microtask: two small tasks pass on the device', async (t) => {
        await runEndToEnd(t, 'microtask')
    })

    if (spawnSync('pi', ['--version']).status === 0) {
        test('minitask: two small tasks pass on the device', async (t) => {
            await runEndToEnd(t, 'minitask')
        })
    } else {
        console.log('# minitask live test skipped (pi is not on PATH)')
    }
} else {
    console.log('# tiiny-live skipped (set TIINY_LIVE=1 and TIINY_API_KEY)')
}
