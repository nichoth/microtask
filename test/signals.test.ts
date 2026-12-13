import { test } from '@substrate-system/tapzero'
import { execFileSync, type ChildProcess } from 'node:child_process'
import {
    chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadTaskFile } from '../src/core/tasks.js'
import { startFakeOpenAI } from './helpers/fake-openai.js'
import {
    fakePiCalls, fakePiSleepers, installFakePi, type FakePiPlan
} from './helpers/fake-pi.js'
import { makeRepo } from './helpers/repo.js'
import { alive, startCli, waitFor } from './helpers/cli.js'

const TASKS = '.scratch/demo/microtasks/tasks.json'
const KEY = 'sk-signals-never-print-this-1'

function setup (check:string):string {
    return makeRepo({
        [TASKS]: JSON.stringify({
            tasks: [{
                id: 'one',
                goal: 'make one.txt say one',
                edit: 'one.txt',
                check
            }]
        }, null, 4) + '\n',
        '.gitignore': '.microtask/\n'
    })
}

function scratch ():string {
    return mkdtempSync(join(tmpdir(), 'mr-signals-'))
}

function pidFrom (file:string):number {
    return Number(readFileSync(file, 'utf8').trim())
}

function ready (file:string):boolean {
    return existsSync(file) && readFileSync(file, 'utf8').trim() !== ''
}

function status (root:string):string {
    return loadTaskFile(join(root, TASKS)).tasks[0].status
}

function porcelain (root:string):string {
    return execFileSync('git', ['status', '--porcelain'], {
        cwd: root, encoding: 'utf8'
    }).trim()
}

function killQuietly (pid:number):void {
    try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

const SIGNALS:NodeJS.Signals[] = ['SIGHUP', 'SIGINT', 'SIGTERM']

// Well past the window in which a repeat signal counts as the first
const SECOND_PRESS_MS = 1000

for (const sig of SIGNALS) {
    test(`microtask: one ${sig} stops a running check`, async (t) => {
        const fake = await startFakeOpenAI({
            models: ['m1'], replies: [{ content: '```\none\n```\n' }]
        })
        const pidFile = join(scratch(), 'check.pid')
        const root = setup(`sleep 60 & echo $! > ${pidFile}; wait`)
        const run = startCli('microtask', ['run'], {
            cwd: root,
            env: { TIINY_API_KEY: KEY, TIINY_BASE_URL: fake.baseUrl }
        })
        await waitFor(() => ready(pidFile), 'the check to start')
        const pid = pidFrom(pidFile)
        run.child.kill(sig)
        const { code } = await run.exited
        await fake.close()
        t.equal(code, 130, 'exit 130')
        t.equal(existsSync(join(root, 'one.txt')), false, 'edit file gone')
        t.equal(status(root), 'pending', 'task stays pending')
        t.equal(porcelain(root), '', 'tree is clean')
        try {
            await waitFor(() => !alive(pid), 'the check to end', 5000)
            t.ok(true, 'the check process is gone')
        } catch {
            killQuietly(pid)
            t.fail('the check process is still alive')
        }
    })
}

test('minitask: one SIGHUP stops a running session', async (t) => {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup('grep -q one one.txt')
    const pi = installFakePi(scratch())
    const plan:FakePiPlan = { events: 'hang' }
    const run = startCli('minitask', ['run'], {
        cwd: root,
        env: {
            TIINY_API_KEY: KEY,
            TIINY_BASE_URL: fake.baseUrl,
            PATH: `${pi}:${process.env.PATH}`,
            FAKE_PI: JSON.stringify(plan)
        }
    })
    await waitFor(() => fakePiCalls(pi).length > 0, 'pi to start')
    const pid = fakePiCalls(pi)[0].pid
    run.child.kill('SIGHUP')
    const { code } = await run.exited
    await fake.close()
    t.equal(code, 130, 'exit 130')
    t.equal(status(root), 'pending', 'task stays pending')
    t.equal(porcelain(root), '', 'tree is clean')
    try {
        await waitFor(() => !alive(pid), 'pi to end', 5000)
        t.ok(true, 'the fake pi is gone')
    } catch {
        killQuietly(pid)
        t.fail('the fake pi is still alive')
    }
})

async function startHungPi (plan:FakePiPlan) {
    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const root = setup('grep -q one one.txt')
    const pi = installFakePi(scratch())
    const run = startCli('minitask', ['run'], {
        cwd: root,
        env: {
            TIINY_API_KEY: KEY,
            TIINY_BASE_URL: fake.baseUrl,
            PATH: `${pi}:${process.env.PATH}`,
            FAKE_PI: JSON.stringify(plan)
        }
    })
    await waitFor(() => fakePiCalls(pi).length > 0, 'pi to start')
    // The call is logged before the sleeper starts
    if (plan.sleeper) {
        await waitFor(() => fakePiSleepers(pi).length > 0,
            'the sleeper to start')
    }
    return { fake, root, pi, run, pid: fakePiCalls(pi)[0].pid }
}

test('minitask: a second SIGINT kills a pi that ignores SIGTERM',
    async (t) => {
        const { fake, root, run, pid } = await startHungPi({
            events: 'hang',
            ignoreSigterm: true,
            write: { path: 'one.txt', content: 'partial\n' }
        })
        run.child.kill('SIGINT')
        await new Promise(resolve => setTimeout(resolve, SECOND_PRESS_MS))
        t.ok(alive(pid), 'the first signal did not end pi')
        run.child.kill('SIGINT')
        const { code } = await run.exited
        t.equal(code, 130, 'exit 130')
        try {
            await waitFor(() => !alive(pid), 'pi to end', 5000)
            t.ok(true, 'the fake pi is gone')
        } catch {
            killQuietly(pid)
            t.fail('the fake pi is still alive')
        }
        // The next run restores the edit file from the attempt record
        const next = startCli('minitask', ['run'], {
            cwd: root,
            env: {
                TIINY_API_KEY: KEY,
                TIINY_BASE_URL: fake.baseUrl,
                PATH: `${scratch()}:${process.env.PATH}`
            }
        })
        await next.exited
        await fake.close()
        t.equal(existsSync(join(root, 'one.txt')), false,
            'the edit file is restored by the next run')
    })

test('minitask: one SIGINT ends a pi that ignores SIGTERM', async (t) => {
    const { fake, run, pid } = await startHungPi({
        events: 'hang', ignoreSigterm: true
    })
    run.child.kill('SIGINT')
    const { code } = await run.exited
    await fake.close()
    t.equal(code, 130, 'exit 130')
    try {
        await waitFor(() => !alive(pid), 'pi to end', 5000)
        t.ok(true, 'the fake pi is gone after the grace period')
    } catch {
        killQuietly(pid)
        t.fail('the fake pi is still alive')
    }
})

async function sleeperGone (pid:number):Promise<boolean> {
    try {
        await waitFor(() => !alive(pid), 'the sleeper to end', 5000)
        return true
    } catch {
        killQuietly(pid)
        return false
    }
}

test('minitask: two SIGINTs kill a check pi started', async (t) => {
    const { fake, run, pi } = await startHungPi({
        events: 'hang', sleeper: 'running'
    })
    await waitFor(() => fakePiSleepers(pi).length > 0, 'the sleeper')
    const [sleeper] = fakePiSleepers(pi)
    run.child.kill('SIGINT')
    await new Promise(resolve => setTimeout(resolve, SECOND_PRESS_MS))
    run.child.kill('SIGINT')
    const { code } = await run.exited
    await fake.close()
    t.equal(code, 130, 'exit 130')
    t.ok(await sleeperGone(sleeper), 'the sleeper is gone')
})

test('minitask: one SIGINT with SIGTERM-proof pi kills the check',
    async (t) => {
        const { fake, run, pi } = await startHungPi({
            events: 'hang', ignoreSigterm: true, sleeper: 'running'
        })
        await waitFor(() => fakePiSleepers(pi).length > 0, 'the sleeper')
        const [sleeper] = fakePiSleepers(pi)
        run.child.kill('SIGINT')
        const { code } = await run.exited
        await fake.close()
        t.equal(code, 130, 'exit 130')
        t.ok(await sleeperGone(sleeper), 'the sleeper is gone')
    })

test('minitask: a session timeout kills the check pi started',
    async (t) => {
        const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
        const root = setup('grep -q one one.txt')
        const pi = installFakePi(scratch())
        const plan:FakePiPlan = { events: 'hang', sleeper: 'running' }
        const run = startCli('minitask',
            ['run', '--timeout', '2', '--attempts', '1'], {
                cwd: root,
                env: {
                    TIINY_API_KEY: KEY,
                    TIINY_BASE_URL: fake.baseUrl,
                    PATH: `${pi}:${process.env.PATH}`,
                    FAKE_PI: JSON.stringify(plan)
                }
            })
        await waitFor(() => fakePiSleepers(pi).length > 0, 'pi to start')
        const [sleeper] = fakePiSleepers(pi)
        await run.exited
        await fake.close()
        t.ok(await sleeperGone(sleeper), 'the sleeper is gone')
    })

test('minitask: a check recorded as finished is left alone',
    async (t) => {
        const { fake, run, pi } = await startHungPi({
            events: 'hang', sleeper: 'finished'
        })
        await waitFor(() => fakePiSleepers(pi).length > 0, 'the sleeper')
        const [sleeper] = fakePiSleepers(pi)
        run.child.kill('SIGINT')
        await run.exited
        await fake.close()
        await new Promise(resolve => setTimeout(resolve, 500))
        const stillThere = alive(sleeper)
        killQuietly(sleeper)
        t.ok(stillThere, 'no signal reached the finished group')
    })

const PAIRS:[NodeJS.Signals, NodeJS.Signals][] = [
    ['SIGINT', 'SIGINT'],
    ['SIGTERM', 'SIGINT'],
    ['SIGHUP', 'SIGTERM'],
    ['SIGINT', 'SIGHUP']
]

for (const [first, second] of PAIRS) {
    test(`a ${second} after a ${first} exits 130`, async (t) => {
        const fake = await startFakeOpenAI({
            models: ['m1'], replies: [{ content: '```\none\n```\n' }]
        })
        const pidFile = join(scratch(), 'check.pid')
        // The check ignores SIGTERM, so the first signal cannot end it
        const root = setup(
            `trap '' TERM; sleep 60 & echo $! > ${pidFile}; wait`)
        const run = startCli('microtask', ['run'], {
            cwd: root,
            env: { TIINY_API_KEY: KEY, TIINY_BASE_URL: fake.baseUrl }
        })
        await waitFor(() => ready(pidFile), 'the check to start')
        const pid = pidFrom(pidFile)
        run.child.kill(first)
        // Give the runner time to handle the first one
        await new Promise(resolve => setTimeout(resolve, SECOND_PRESS_MS))
        run.child.kill(second)
        const { code } = await run.exited
        await fake.close()
        t.equal(code, 130, 'exit 130')
        t.ok(existsSync(join(root, '.microtask/attempt.json')),
            'the attempt record is kept')
        try {
            await waitFor(() => !alive(pid), 'the check to end', 5000)
            t.ok(true, 'the check process is gone')
        } catch {
            killQuietly(pid)
            t.fail('the check process is still alive')
        }
    })
}

// npm forwards SIGINT to the child it runs, which is also in the
// terminal's foreground group, so one Ctrl-C under npx arrives twice,
// a few milliseconds apart. Two kills with no gap can merge into one
// pending signal, so leave a short one.
async function doubledSigint (child:ChildProcess):Promise<void> {
    child.kill('SIGINT')
    await new Promise(resolve => setTimeout(resolve, 30))
    child.kill('SIGINT')
}

test('microtask: a doubled SIGINT stops like one', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [{ content: '```\none\n```\n' }]
    })
    const pidFile = join(scratch(), 'check.pid')
    // The check ignores SIGTERM, so the runner is still stopping it
    // when the second signal comes
    const root = setup(
        `trap '' TERM; sleep 60 & echo $! > ${pidFile}; wait`)
    const run = startCli('microtask', ['run'], {
        cwd: root,
        env: { TIINY_API_KEY: KEY, TIINY_BASE_URL: fake.baseUrl }
    })
    await waitFor(() => ready(pidFile), 'the check to start')
    const pid = pidFrom(pidFile)
    await doubledSigint(run.child)
    const { code } = await run.exited
    await fake.close()
    t.equal(code, 130, 'exit 130')
    t.equal(existsSync(join(root, 'one.txt')), false, 'edit file gone')
    t.equal(existsSync(join(root, '.microtask/attempt.json')), false,
        'no attempt record left')
    t.equal(porcelain(root), '', 'tree is clean')
    try {
        await waitFor(() => !alive(pid), 'the check to end', 5000)
        t.ok(true, 'the check process is gone')
    } catch {
        killQuietly(pid)
        t.fail('the check process is still alive')
    }
})

test('minitask: a doubled SIGINT removes its temp files', async (t) => {
    const { fake, run, pid } = await startHungPi({
        events: 'hang', ignoreSigterm: true
    })
    await doubledSigint(run.child)
    const { code } = await run.exited
    await fake.close()
    t.equal(code, 130, 'exit 130')
    t.deepEqual(readdirSync(run.tmp), [], 'the temp directory is empty')
    try {
        await waitFor(() => !alive(pid), 'pi to end', 5000)
        t.ok(true, 'the fake pi is gone')
    } catch {
        killQuietly(pid)
        t.fail('the fake pi is still alive')
    }
})

function installHook (root:string, name:string, body:string):void {
    const hook = join(root, '.git/hooks', name)
    writeFileSync(hook, `#!/bin/sh\n${body}\n`)
    chmodSync(hook, 0o755)
}

/** Run once with a hook that SIGKILLs the runner, then run again. */
async function killedDuringCommit (
    hookName:string,
    hookExit:number
):Promise<{ root:string, recordLeft:boolean, second:number|null }> {
    const fake = await startFakeOpenAI({
        models: ['m1'],
        // The pid file is written right after the spawn
        replies: [{ content: '```\none\n```\n', delayMs: 500 }]
    })
    const root = setup('grep -q one one.txt')
    const pidFile = join(scratch(), 'runner.pid')
    installHook(root, hookName, `kill -9 "$(cat ${pidFile})"\nexit ${hookExit}`)
    const env = { TIINY_API_KEY: KEY, TIINY_BASE_URL: fake.baseUrl }
    const first = startCli('microtask', ['run'], { cwd: root, env })
    writeFileSync(pidFile, String(first.child.pid))
    await first.exited
    rmSync(join(root, '.git/hooks', hookName))
    // Look before the next run, which would recover and remove it
    const recordLeft = existsSync(join(root, '.microtask/attempt.json'))
    const second = startCli('microtask', ['run', '--spec', 'demo'],
        { cwd: root, env })
    const { code } = await second.exited
    await fake.close()
    return { root, recordLeft, second: code }
}

test('a runner killed after the commit keeps the change', async (t) => {
    const { root, recordLeft, second } =
        await killedDuringCommit('post-commit', 0)
    t.ok(!recordLeft, 'no attempt record left to recover')
    t.equal(second, 0, 'the next run exits 0')
    t.equal(readFileSync(join(root, 'one.txt'), 'utf8').trim(), 'one',
        'the edit file keeps the committed content')
})

test('a runner killed before the commit keeps the change', async (t) => {
    const { root, recordLeft, second } =
        await killedDuringCommit('pre-commit', 1)
    t.ok(!recordLeft, 'no attempt record left to recover')
    t.equal(second, 1, 'the next run refuses the dirty tree')
    t.equal(readFileSync(join(root, 'one.txt'), 'utf8').trim(), 'one',
        'the edit file keeps the passing content')
})

test('microtask validate --red: two SIGINTs kill the check', async (t) => {
    const pidFile = join(scratch(), 'check.pid')
    const root = setup(
        `trap '' TERM; sleep 60 & echo $! > ${pidFile}; wait`)
    execFileSync('git', ['add', '-A'], { cwd: root })
    const run = startCli('microtask', ['validate', '--red'], {
        cwd: root,
        env: { TIINY_API_KEY: KEY }
    })
    await waitFor(() => ready(pidFile), 'the check to start')
    const pid = pidFrom(pidFile)
    run.child.kill('SIGINT')
    await new Promise(resolve => setTimeout(resolve, SECOND_PRESS_MS))
    run.child.kill('SIGINT')
    const { code } = await run.exited
    t.equal(code, 130, 'exit 130')
    try {
        await waitFor(() => !alive(pid), 'the check to end', 5000)
        t.ok(true, 'the check process is gone')
    } catch {
        killQuietly(pid)
        t.fail('the check process is still alive')
    }
})
