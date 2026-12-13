import { test } from '@substrate-system/tapzero'
import { spawn, spawnSync } from 'node:child_process'
import {
    existsSync, mkdtempSync, readdirSync, readFileSync, rmSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defaultSettings } from '../src/core/settings.js'
import { readPromptParts } from '../src/core/prompt.js'
import type { Settings, Task } from '../src/core/types.js'
import { piArgs, piWorker } from '../src/workers/pi.js'
import {
    extensionSource, type ExtConfig
} from '../src/workers/pi-extension.js'
import { startFakeOpenAI } from './helpers/fake-openai.js'
import { makeRepo } from './helpers/repo.js'
import { alive, startCli, waitFor } from './helpers/cli.js'

// Real `pi` against the local fake server only. Skipped unless
// MINITASK_PI_LIVE=1 and `pi --version` runs.

const MODEL = 'ornith-ai/test-model'
const KEY = 'sk-live-test-key-24680'

function settings (over:Partial<Settings> = {}):Settings {
    return {
        ...defaultSettings('minitask'),
        timeoutMs: 90_000,
        checkTimeoutMs: 10_000,
        extraBody: { top_k: 20 },
        ...over
    }
}

function config (root:string, check:string):ExtConfig {
    const s = settings()
    return {
        baseUrl: '',
        model: MODEL,
        root,
        edit: 'ok.txt',
        check,
        checkTimeoutMs: s.checkTimeoutMs,
        turns: s.turns,
        temperature: s.temperature,
        maxTokens: s.maxTokens,
        extraBody: s.extraBody,
        reasoning: false,
        groupsFile: join(root, '.groups-test')
    }
}

// The reason the extension gives for a call, loaded in this process
async function blockReason (
    cfg:ExtConfig,
    toolName:string,
    input:object
):Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'live-ext-'))
    const file = join(dir, 'minitask-ext-reason.ts')
    writeFileSync(file, extensionSource())
    const factory = (await import(pathToFileURL(file).href)).default
    rmSync(dir, { recursive: true, force: true })
    type Handler = (event:object, ctx:object) => Promise<any>|any
    const handlers:Handler[] = []
    process.env.MINITASK_EXT_CONFIG = JSON.stringify(cfg)
    try {
        factory({
            registerProvider () {},
            registerTool () {},
            on (ev:string, h:Handler) {
                if (ev === 'tool_call') handlers.push(h)
            }
        })
    } finally {
        delete process.env.MINITASK_EXT_CONFIG
    }
    const res = await handlers[0]({ toolName, toolCallId: 'x', input }, {})
    return res.reason
}

function task (check:string):Task {
    return {
        id: 'ok',
        goal: 'make ok.txt say done',
        edit: 'ok.txt',
        context: [],
        check,
        status: 'pending'
    }
}

const live = process.env.MINITASK_PI_LIVE === '1' &&
    spawnSync('pi', ['--version']).status === 0

if (live) {
    test('the real extension works in pi against a fake server',
        async (t) => {
            const server = await startFakeOpenAI({
                models: [MODEL],
                replies: [
                    {
                        toolCall: {
                            name: 'write',
                            args: { path: 'other.txt', content: 'x' }
                        }
                    },
                    { toolCall: { name: 'run_check', args: {} } },
                    { content: 'done' }
                ]
            })
            const repo = makeRepo({ 'ok.txt': 'start\n' })
            const work = mkdtempSync(join(tmpdir(), 'minitask-live-'))
            const ext = join(work, 'minitask-ext-live.ts')
            writeFileSync(ext, extensionSource())
            const marker = join(work, 'check-ran')
            const cfg = {
                ...config(repo, `touch '${marker}'`),
                baseUrl: server.baseUrl
            }

            try {
                const child = spawn('pi', piArgs(ext, MODEL, settings()), {
                    cwd: repo,
                    env: {
                        ...process.env,
                        TIINY_API_KEY: KEY,
                        PI_CODING_AGENT_DIR: join(work, 'agent'),
                        MINITASK_EXT_CONFIG: JSON.stringify(cfg)
                    },
                    stdio: ['pipe', 'pipe', 'pipe']
                })
                let stdout = ''
                let stderr = ''
                child.stdout.on('data', d => { stdout += d })
                child.stderr.on('data', d => { stderr += d })
                const exited = new Promise<number|null>((resolve) => {
                    child.on('close', resolve)
                })
                child.stdin.end('Write other.txt, then run the check.\n')
                const timer = setTimeout(() => child.kill('SIGKILL'),
                    90_000)
                const code = await exited
                clearTimeout(timer)
                if (code !== 0) console.error(stderr)

                t.equal(code, 0, 'pi exits 0')
                t.ok(!existsSync(join(repo, 'other.txt')),
                    'blocked write did not create other.txt')
                t.ok(existsSync(marker), 'run_check ran the check command')

                const first = server.requests[0]
                const names = (first?.tools ?? []).map(
                    (x:any) => x.function?.name ?? x.name
                )
                for (const name of ['read', 'edit', 'write', 'run_check']) {
                    t.ok(names.includes(name), `first request lists ${name}`)
                }
                t.equal(server.requests.length, 3, 'three requests')
                t.ok(
                    server.requests.every(r => r.temperature === 0.2),
                    'every request has temperature 0.2'
                )
                t.ok(
                    server.requests.every(r => r.top_k === 20 &&
                        r.max_tokens === 16384),
                    'every request has extraBody and the output limit'
                )
                t.equal(first?.model, MODEL,
                    'model id reaches the server intact')

                const reason = await blockReason(cfg, 'write',
                    { path: 'other.txt', content: 'x' })
                t.ok(reason.length > 0, 'the extension gives a reason')
                t.ok(JSON.stringify(server.requests[1].messages)
                    .includes(reason),
                'the blocked reason reaches the model')

                t.equal(server.headers[0].authorization, `Bearer ${KEY}`,
                    'pi reads the key from TIINY_API_KEY')
                t.ok(!JSON.stringify(server.requests).includes(KEY),
                    'the key is not in any request body')

                const ended = stdout.split('\n').some((line) => {
                    try {
                        return JSON.parse(line).type === 'agent_end'
                    } catch {
                        return false
                    }
                })
                t.ok(ended, 'stdout has an agent_end event')
            } finally {
                await server.close()
                rmSync(work, { recursive: true, force: true })
            }
        })

    test('piWorker runs a real session to a stop', async (t) => {
        const server = await startFakeOpenAI({
            models: [MODEL],
            replies: [
                {
                    toolCall: {
                        name: 'write',
                        args: { path: 'ok.txt', content: 'done\n' }
                    }
                },
                { toolCall: { name: 'run_check', args: {} } },
                { content: 'finished', completionTokens: 5 }
            ]
        })
        const repo = makeRepo({ 'ok.txt': 'start\n' })
        const check = 'grep -q done ok.txt'
        try {
            const res = await piWorker().attempt({
                root: repo,
                task: task(check),
                parts: readPromptParts(repo, task(check), null),
                model: MODEL,
                device: { baseUrl: server.baseUrl, apiKey: KEY },
                settings: settings(),
                signal: new AbortController().signal
            })
            t.equal(res.kind, 'finished', 'finished')
            t.equal(res.stats.sessionEnd, 'stop', 'stopped')
            t.equal(res.stats.turns, 3, 'three turns')
            t.equal(res.stats.runChecks, 1, 'one run_check')
            t.ok((res.stats.outputTokens ?? 0) >= 5, 'output tokens')
            t.equal(readFileSync(join(repo, 'ok.txt'), 'utf8'), 'done\n',
                'pi wrote the edit file')
            t.deepEqual(readdirSync(tmpdir()).filter(f =>
                f.startsWith('minitask-ext-')), [], 'extension removed')
        } finally {
            await server.close()
        }
    })

    test('piWorker stops a real session at the turn cap', async (t) => {
        const server = await startFakeOpenAI({
            models: [MODEL],
            replies: [
                { toolCall: { name: 'run_check', args: {} } },
                { toolCall: { name: 'run_check', args: {} } },
                { toolCall: { name: 'run_check', args: {} } },
                { content: 'never reached' }
            ]
        })
        const repo = makeRepo({ 'ok.txt': 'start\n' })
        try {
            const res = await piWorker().attempt({
                root: repo,
                task: task('false'),
                parts: readPromptParts(repo, task('false'), null),
                model: MODEL,
                device: { baseUrl: server.baseUrl, apiKey: KEY },
                settings: settings({ turns: 2 }),
                signal: new AbortController().signal
            })
            t.equal(res.kind, 'finished', 'finished')
            t.equal(res.stats.sessionEnd, 'turn-cap', 'turn cap')
            t.equal(res.stats.turns, 2, 'turns stop at the cap')
            t.equal(res.stats.runChecks, 2, 'two run_check calls')
            t.equal(server.requests.length, 2, 'no request past the cap')
        } finally {
            await server.close()
        }
    })
    // Also needs TIINY_LIVE=1: the whole CLI, with the real Pi
    if (process.env.TIINY_LIVE === '1') {
        test('two SIGINTs leave no hanging run_check alive', async (t) => {
            const server = await startFakeOpenAI({
                models: [MODEL],
                replies: [{ toolCall: { name: 'run_check', args: {} } }]
            })
            const work = mkdtempSync(join(tmpdir(), 'minitask-live-'))
            const pidFile = join(work, 'check.pid')
            const check = `trap '' TERM; sleep 120 & echo $! > ${pidFile}; wait`
            const repo = makeRepo({
                'ok.txt': 'start\n',
                '.scratch/demo/microtasks/tasks.json': JSON.stringify({
                    tasks: [{
                        id: 'ok',
                        goal: 'make ok.txt say done',
                        edit: 'ok.txt',
                        check
                    }]
                }, null, 4) + '\n',
                '.gitignore': '.microtask/\n'
            })
            const ready = () => existsSync(pidFile) &&
                readFileSync(pidFile, 'utf8').trim() !== ''
            const run = startCli('minitask', ['run'], {
                cwd: repo,
                env: { TIINY_API_KEY: KEY, TIINY_BASE_URL: server.baseUrl }
            })
            let pid = 0
            try {
                await waitFor(ready, 'the check to start', 60000)
                pid = Number(readFileSync(pidFile, 'utf8').trim())
                run.child.kill('SIGINT')
                await new Promise(resolve => setTimeout(resolve, 300))
                run.child.kill('SIGINT')
                await run.exited
                await waitFor(() => !alive(pid), 'the check to end', 5000)
                t.ok(true, 'the check is gone')
            } catch {
                if (pid > 1) {
                    try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
                }
                t.fail('the check is still alive')
            } finally {
                run.child.kill('SIGKILL')
                await server.close()
                rmSync(work, { recursive: true, force: true })
            }
        })
    }
} else {
    console.log('# pi-live skipped (set MINITASK_PI_LIVE=1)')
}
