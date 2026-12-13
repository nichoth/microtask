import { test } from '@substrate-system/tapzero'
import { execFileSync } from 'node:child_process'
import {
    existsSync, mkdtempSync, readdirSync, readFileSync
} from 'node:fs'
import { getEventListeners } from 'node:events'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { main, type Io } from '../src/cli.js'
import { loadTaskFile } from '../src/core/tasks.js'
import type { LogRecord } from '../src/core/types.js'
import { readPiEvents } from '../src/workers/pi.js'
import { startFakeOpenAI } from './helpers/fake-openai.js'
import {
    fakePiCalls, installFakePi, type FakePiPlan
} from './helpers/fake-pi.js'
import { makeRepo } from './helpers/repo.js'
import { waitFor } from './helpers/cli.js'

// The bundle runs from dist/test/
const SKILLS = fileURLToPath(new URL('../../skills', import.meta.url))

const TASKS = '.scratch/demo/microtasks/tasks.json'
const KEY = 'sk-mini-never-print-this-54321'
const DEAD_URL = 'http://127.0.0.1:1/v1'
// A session that hangs runs this long, in seconds. The fake Pi has to
// log its call first, which can take seconds on a loaded machine.
const HANG_TIMEOUT = '5'

function setup ():string {
    return makeRepo({
        [TASKS]: JSON.stringify({
            tasks: [{
                id: 'one',
                goal: 'make one.txt say one',
                edit: 'one.txt',
                check: 'grep -q one one.txt'
            }]
        }, null, 4) + '\n',
        '.gitignore': '.microtask/\n'
    })
}

function fakeDir ():string {
    return installFakePi(mkdtempSync(join(tmpdir(), 'fake-pi-')))
}

function harness (
    cwd:string,
    pi:string,
    plan:FakePiPlan,
    baseUrl:string
) {
    const out:string[] = []
    const err:string[] = []
    const io:Io = {
        cwd,
        env: {
            TIINY_API_KEY: KEY,
            TIINY_BASE_URL: baseUrl,
            PATH: `${pi}:${process.env.PATH}`,
            FAKE_PI: JSON.stringify(plan)
        },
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

function logRecords (root:string):LogRecord[] {
    const log = join(root, '.microtask', 'log.jsonl')
    if (!existsSync(log)) return []
    return readFileSync(log, 'utf8').split('\n')
        .filter(l => l.trim() !== '')
        .map(l => JSON.parse(l))
}

function commits (root:string):string[] {
    return execFileSync('git', ['log', '--format=%s'], {
        cwd: root, encoding: 'utf8'
    }).split('\n').filter(s => s.startsWith('microtask:'))
}

function alive (pid:number):boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

const PASS:FakePiPlan = {
    write: { path: 'one.txt', content: 'one\n' },
    events: 'stop'
}

function after (argv:string[], flag:string):string|undefined {
    const i = argv.indexOf(flag)
    return i === -1 ? undefined : argv[i + 1]
}

test('piArgs isolates Pi and keeps a slashed model id', async (t) => {
    const fake = await startFakeOpenAI({ models: ['ornith-ai/x'], replies: [] })
    const root = setup()
    const pi = fakeDir()
    const h = harness(root, pi, PASS, fake.baseUrl)
    const code = await main('minitask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    const [call] = fakePiCalls(pi)
    t.ok(call, 'pi was called')
    for (const flag of [
        '--no-session', '--no-context-files', '--no-skills',
        '--no-extensions', '--no-mcp', '-na'
    ]) {
        t.ok(call.argv.includes(flag), flag)
    }
    t.equal(after(call.argv, '--tools'), 'read,edit,write,run_check',
        'tools')
    t.equal(after(call.argv, '--provider'), 'tiiny', 'provider')
    t.equal(after(call.argv, '--model'), 'ornith-ai/x', 'model intact')
    t.equal(call.cwd, root, 'runs in the repo root')
    t.ok(call.stdin.includes('make one.txt say one'), 'prompt on stdin')
    t.ok(call.extExists, 'extension exists during the run')
    t.ok(call.agentDir !== null &&
        !call.agentDir.startsWith(join(homedir(), '.pi')),
    'agent dir is isolated')
    t.ok(!JSON.stringify(call.argv).includes(KEY), 'no key in argv')
    t.ok(call.config !== null && !call.config.includes(KEY),
        'no key in the extension config')
    t.equal(JSON.parse(call.config!).edit, 'one.txt', 'config names edit')
})

test('session that writes a passing file commits', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const h = harness(root, fakeDir(), PASS, fake.baseUrl)
    const code = await main('minitask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.deepEqual(statuses(root), ['done'], 'done')
    t.equal(commits(root).length, 1, 'one commit')
    const [rec] = logRecords(root)
    t.equal(rec.runner, 'minitask', 'runner recorded')
    t.equal(rec.sessionEnd, 'stop', 'session stopped')
    t.equal(rec.turns, 1, 'turns recorded')
    t.equal(rec.outputTokens, 7, 'output tokens recorded')
})

test('a run starts with a line naming Pi and the model', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const h = harness(root, fakeDir(), PASS, fake.baseUrl)
    const code = await main('minitask', ['run', '--spec', 'demo'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    const [first] = h.out
    t.ok(first.includes('minitask'), 'names the runner')
    t.ok(first.includes('pi 0.0.0-fake'), 'names Pi and its version')
    t.ok(first.includes('m1'), 'names the model')
})

test('session stop with no change is a failed attempt', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const pi = fakeDir()
    const h = harness(root, pi, { events: 'stop' }, fake.baseUrl)
    const code = await main('minitask', ['run'], h.io)
    await fake.close()
    t.equal(code, 2, 'exit 2')
    t.deepEqual(statuses(root), ['escalated'], 'escalated')
    t.equal(fakePiCalls(pi).length, 2, 'two attempts by default')
    const recs = logRecords(root)
    t.equal(recs.length, 2, 'two records')
    t.ok(recs.every(r => r.result === 'fail'), 'both failed')
})

test('turn cap is recorded', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const h = harness(root, fakeDir(), { events: 'turn-cap' }, fake.baseUrl)
    const code = await main('minitask',
        ['run', '--turns', '3', '--attempts', '1'], h.io)
    await fake.close()
    t.equal(code, 2, 'exit 2')
    const [rec] = logRecords(root)
    t.equal(rec.sessionEnd, 'turn-cap', 'turn cap')
    t.equal(rec.turns, 3, 'three turns')
    t.equal(rec.runChecks, 3, 'three run_check calls')
})

test('hang hits the session timeout', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const pi = fakeDir()
    const h = harness(root, pi, { events: 'hang' }, fake.baseUrl)
    const code = await main('minitask',
        ['run', '--timeout', HANG_TIMEOUT, '--attempts', '1'], h.io)
    await fake.close()
    t.equal(code, 2, 'failed attempt, then escalated')
    const [rec] = logRecords(root)
    t.equal(rec.sessionEnd, 'timeout', 'session timed out')
    t.equal(rec.reason, 'timeout', 'reason is timeout')
    const [call] = fakePiCalls(pi)
    t.ok(call && !alive(call.pid), 'the hung pi was killed')
})

test('hang with the device gone exits 3', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const pi = fakeDir()
    const h = harness(root, pi, { events: 'hang' }, fake.baseUrl)
    let ended = false
    const run = main('minitask',
        ['run', '--timeout', HANG_TIMEOUT, '--attempts', '1'], h.io)
        .finally(() => { ended = true })
    // Also stop waiting if the run is over: Pi will not be started then
    await waitFor(() => ended || fakePiCalls(pi).length > 0, 'pi to start')
    await fake.close()
    const code = await run
    t.equal(code, 3, 'exit 3')
    t.deepEqual(statuses(root), ['pending'], 'task stays pending')
    const [call] = fakePiCalls(pi)
    t.ok(call && !alive(call.pid), 'the hung pi was killed')
})

test('Pi error with live device is harness-error', async (t) => {
    for (const plan of [
        { events: 'error' },
        { events: 'stop', exit: 1 }
    ] as FakePiPlan[]) {
        const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
        const root = setup()
        const h = harness(root, fakeDir(), plan, fake.baseUrl)
        const code = await main('minitask', ['run', '--attempts', '1'],
            h.io)
        await fake.close()
        t.equal(code, 2, `exit 2 for ${JSON.stringify(plan)}`)
        const [rec] = logRecords(root)
        t.equal(rec.reason, 'harness-error', 'harness error')
        t.equal(rec.sessionEnd, 'harness-error', 'session end recorded')
        t.ok(!JSON.stringify(h.out).includes(KEY), 'no key in output')
    }
})

test('Pi failing before any turn stops the run', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const pi = fakeDir()
    const h = harness(root, pi, { events: 'no-turn' }, fake.baseUrl)
    const code = await main('minitask', ['run'], h.io)
    t.equal(code, 1, 'exit 1')
    t.deepEqual(statuses(root), ['pending'], 'task stays pending')
    t.equal(commits(root).length, 0, 'no escalation commit')
    t.equal(fakePiCalls(pi).length, 1, 'no second attempt')
    t.ok(!existsSync(join(root, 'one.txt')), 'edit file as it was')
    t.ok(!existsSync(join(root, '.microtask', 'attempt.json')),
        'no attempt record left')
    const recs = logRecords(root)
    t.equal(recs.length, 1, 'one log record')
    t.equal(recs[0].result, 'harness-error', 'result harness-error')

    const fixed = harness(root, pi, PASS, fake.baseUrl)
    t.equal(await main('minitask', ['run'], fixed.io), 0,
        'a later run completes the task')
    await fake.close()
    t.deepEqual(statuses(root), ['done'], 'done')
})

test('a finished attempt that changes nothing is unchanged', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const h = harness(root, fakeDir(), { events: 'stop' }, fake.baseUrl)
    await main('minitask', ['run', '--attempts', '1'], h.io)
    await fake.close()
    const [rec] = logRecords(root)
    t.equal(rec.result, 'fail', 'failed attempt')
    t.equal(rec.reason, 'unchanged', 'reason unchanged')
})

test('extension temp file is removed', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const pi = fakeDir()
    const h = harness(root, pi, { events: 'stop' }, fake.baseUrl)
    await main('minitask', ['run'], h.io)
    await fake.close()
    t.equal(fakePiCalls(pi).length, 2, 'pi ran')
    const left = readdirSync(tmpdir()).filter(f =>
        f.startsWith('minitask-ext-') || f.startsWith('minitask-pi-'))
    t.deepEqual(left, [], 'no extension files or agent dirs left')
    for (const call of fakePiCalls(pi)) {
        t.ok(call.agentDir && !existsSync(call.agentDir),
            'agent dir removed')
    }
})

test('preflight fails when pi is missing', async (t) => {
    const root = setup()
    const empty = mkdtempSync(join(tmpdir(), 'no-pi-'))
    const h = harness(root, empty, PASS, DEAD_URL)
    h.io.env.PATH = empty
    const code = await main('minitask', ['run'], h.io)
    t.equal(code, 1, 'exit 1')
    t.ok(h.err.length > 0, 'reported')
    t.deepEqual(statuses(root), ['pending'], 'nothing ran')
})

test('readPiEvents reads a session and skips junk', (t) => {
    const lines = [
        'not json',
        JSON.stringify({ type: 'turn_end' }),
        JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', usage: { output: 4 } }
        }),
        JSON.stringify({
            type: 'message_end',
            message: { role: 'user', usage: { output: 100 } }
        }),
        JSON.stringify({
            type: 'tool_execution_start', toolName: 'run_check'
        }),
        JSON.stringify({ type: 'tool_execution_start', toolName: 'read' }),
        JSON.stringify({ type: 'turn_end' }),
        JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', usage: { output: 6 } }
        }),
        JSON.stringify({
            type: 'turn_end', message: { stopReason: 'aborted' }
        }),
        JSON.stringify({
            type: 'agent_end',
            messages: [
                { role: 'assistant', stopReason: 'toolUse' },
                { role: 'toolResult' },
                {
                    role: 'assistant',
                    stopReason: 'error',
                    errorMessage: 'boom'
                }
            ]
        }),
        ''
    ]
    const got = readPiEvents(lines.join('\n'))
    t.equal(got.turns, 2, 'turns, without the aborted one')
    t.equal(got.runChecks, 1, 'run_check calls')
    t.equal(got.outputTokens, 10, 'assistant output tokens summed')
    t.equal(got.stopReason, 'error', 'stop reason')
    t.equal(got.error, 'boom', 'error')
    const empty = readPiEvents('')
    t.equal(empty.outputTokens, null, 'no usage is null')
    t.equal(empty.stopReason, null, 'no stop reason')
})

test('a passing run leaves no abort listeners', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const ac = new AbortController()
    const h = harness(root, fakeDir(), PASS, fake.baseUrl)
    h.io.signal = ac.signal
    const code = await main('minitask', ['run'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.equal(getEventListeners(ac.signal, 'abort').length, 0,
        'no abort listeners left')
})

test('interrupt during a session leaves no abort listeners', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup()
    const pi = fakeDir()
    const ac = new AbortController()
    const h = harness(root, pi, { events: 'hang' }, fake.baseUrl)
    h.io.signal = ac.signal
    const run = main('minitask', ['run'], h.io)
    while (fakePiCalls(pi).length === 0) {
        await new Promise(resolve => setTimeout(resolve, 20))
    }
    ac.abort()
    const code = await run
    await fake.close()
    t.equal(code, 130, 'exit 130')
    t.equal(getEventListeners(ac.signal, 'abort').length, 0,
        'no abort listeners left')
})

test('run --spec runs that feature', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const path = '.scratch/auth/microtasks/tasks.json'
    const root = makeRepo({
        [path]: JSON.stringify({
            tasks: [{
                id: 'one',
                goal: 'make one.txt say one',
                edit: 'one.txt',
                check: 'grep -q one one.txt'
            }]
        }, null, 4) + '\n',
        '.gitignore': '.microtask/\n'
    })
    const h = harness(root, fakeDir(), PASS, fake.baseUrl)
    const code = await main('minitask', ['run', '--spec', 'auth'], h.io)
    await fake.close()
    t.equal(code, 0, 'exit 0')
    t.equal(loadTaskFile(join(root, path)).tasks[0].status, 'done', 'done')
    t.equal(commits(root).length, 1, 'committed')
})
