import { test } from '@substrate-system/tapzero'
import {
    mkdirSync, mkdtempSync, readFileSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    chooseModel, DeviceError, deviceAlive, extractCode, listModels,
    resolveBaseUrl
} from '../src/core/device.js'
import { completionWorker } from '../src/workers/completion.js'
import { startFakeOpenAI, type FakeReply } from './helpers/fake-openai.js'
import type {
    Settings, Task, WorkerInput
} from '../src/core/types.js'

const FENCE = '```'

function settings (over:Partial<Settings> = {}):Settings {
    return {
        attempts: 3,
        temperature: 0.2,
        maxTokens: 16384,
        timeoutMs: 5000,
        checkTimeoutMs: 1000,
        promptBudget: 6000,
        extraBody: {},
        thinking: null,
        turns: 20,
        ...over
    }
}

const task:Task = {
    id: 't1',
    goal: 'make add work',
    edit: 'src/add.ts',
    context: [],
    check: 'true',
    status: 'pending'
}

function setup (baseUrl:string, over:Partial<Settings> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'mr-comp-'))
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src/add.ts'), 'ORIGINAL\n')
    const input:WorkerInput = {
        root,
        task,
        parts: {
            goal: task.goal,
            edit: { path: task.edit, content: 'ORIGINAL\n' },
            context: [],
            last: null
        },
        model: 'm1',
        device: { baseUrl, apiKey: 'secret-key' },
        settings: settings(over),
        signal: new AbortController().signal
    }
    return { root, input }
}

function code (text:string):string {
    return `${FENCE}ts\n${text}\n${FENCE}`
}

test('resolveBaseUrl prefers env, falls back to config, brackets IPv6',
    (t) => {
        const home = mkdtempSync(join(tmpdir(), 'mr-home-'))
        mkdirSync(join(home, '.local/tiiny'), { recursive: true })
        const cfg = join(home, '.local/tiiny/config.json')
        t.equal(resolveBaseUrl({ TIINY_BASE_URL: 'http://x/v1' }, home),
            'http://x/v1', 'env wins')
        t.equal(resolveBaseUrl({}, home), null, 'no config')
        writeFileSync(cfg, JSON.stringify({ deviceAddress: '10.0.0.5' }))
        t.equal(resolveBaseUrl({}, home), 'http://10.0.0.5/v1', 'config')
        writeFileSync(cfg, JSON.stringify({ deviceAddress: 'fe80::1%en0' }))
        t.equal(resolveBaseUrl({}, home), 'http://[fe80::1%25en0]/v1',
            'ipv6')
        writeFileSync(cfg, '{ not json')
        t.equal(resolveBaseUrl({}, home), null, 'bad config')
    })

test('resolveBaseUrl address forms', (t) => {
    const home = mkdtempSync(join(tmpdir(), 'mr-home-'))
    mkdirSync(join(home, '.local/tiiny'), { recursive: true })
    const cfg = join(home, '.local/tiiny/config.json')
    const url = (addr:string) => {
        writeFileSync(cfg, JSON.stringify({ deviceAddress: addr }))
        return resolveBaseUrl({}, home)
    }
    t.equal(url('192.168.1.50:8080'), 'http://192.168.1.50:8080/v1',
        'host:port')
    t.equal(url('device.local:8080'), 'http://device.local:8080/v1',
        'name:port')
    t.equal(url('[fe80::1]:8080'), 'http://[fe80::1]:8080/v1',
        'bracketed with port')
    t.equal(url('[::1]'), 'http://[::1]/v1', 'bracketed without port')
    t.equal(url('::1'), 'http://[::1]/v1', 'bare ipv6')
    t.equal(url('device.local'), 'http://device.local/v1', 'plain host')
})

test('chooseModel', (t) => {
    t.deepEqual(chooseModel(['a'], null), { ok: true, id: 'a' }, 'single')
    t.deepEqual(chooseModel(['a', 'b'], null), { ok: false, ids: ['a', 'b'] },
        'several')
    t.deepEqual(chooseModel(['a'], 'z'), { ok: false, ids: ['a'] },
        'unlisted')
    t.deepEqual(chooseModel(['a', 'b'], 'b'), { ok: true, id: 'b' },
        'requested')
})

test('extractCode takes the last block', (t) => {
    const reply = `${code('first')}\ntext\n${code('second')}`
    t.equal(extractCode(reply), 'second')
})

test('extractCode honours longer fences', (t) => {
    const inner = `# Title\n\n${FENCE}js\nlet a = 1\n${FENCE}\n\nend`
    const reply = `Here:\n\`\`\`\`md\n${inner}\n\`\`\`\`\n`
    t.equal(extractCode(reply), inner)
})

test('extractCode strips think blocks', (t) => {
    const reply = `<think>\n${code('draft')}\n</think>\n${code('final')}`
    t.equal(extractCode(reply), 'final')
    t.equal(extractCode(`<think>${code('only')}</think>done`), null)
})

test('extractCode never edits text inside a fence', (t) => {
    const body = 'const s = "<think>x</think>"'
    t.equal(extractCode(code(body)), body, 'fenced think pair kept')
})

test('extractCode handles a lone close tag', (t) => {
    const reply = `plan\n${code('draft')}\nmore\n</think>\n${code('real')}`
    t.equal(extractCode(reply), 'real')
})

test('extractCode returns null for none or empty', (t) => {
    t.equal(extractCode('no fences here'), null, 'none')
    t.equal(extractCode(`${FENCE}\n${FENCE}`), null, 'empty')
    t.equal(extractCode(`${FENCE}ts\nunclosed`), null, 'unclosed')
})

test('listModels, deviceAlive and DeviceError', async (t) => {
    const fake = await startFakeOpenAI({ models: ['a', 'b'], replies: [] })
    const dev = { baseUrl: fake.baseUrl, apiKey: 'secret-list-key' }
    t.deepEqual(await listModels(dev, 2000), ['a', 'b'], 'ids')
    t.ok(await deviceAlive(dev), 'alive')
    await fake.close()
    let err:unknown
    try {
        await listModels(dev, 2000)
    } catch (e) {
        err = e
    }
    t.ok(err instanceof DeviceError, 'DeviceError on closed port')
    // A pooled socket can make this ECONNRESET rather than ECONNREFUSED
    t.ok(/\bECONN[A-Z]+\b/.test((err as Error).message),
        'the message names the cause code')
    t.ok(!(err as Error).message.includes(dev.apiKey), 'no key')
    t.ok(!(await deviceAlive(dev)), 'not alive')
})

test('worker writes the file and reports tokens', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'],
        replies: [{ content: code('export const x = 1'), completionTokens: 42 }]
    })
    const { root, input } = setup(fake.baseUrl)
    const res = await completionWorker().attempt(input)
    await fake.close()
    t.equal(res.kind, 'finished')
    t.equal(res.stats.outputTokens, 42)
    t.ok(res.stats.seconds >= 0, 'seconds')
    t.equal(readFileSync(join(root, 'src/add.ts'), 'utf8'),
        'export const x = 1\n')
})

test('worker creates parent directories for a new file', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [{ content: code('new') }]
    })
    const { root, input } = setup(fake.baseUrl)
    input.task = { ...task, edit: 'deep/er/new.ts' }
    const res = await completionWorker().attempt(input)
    await fake.close()
    t.equal(res.kind, 'finished')
    t.equal(readFileSync(join(root, 'deep/er/new.ts'), 'utf8'), 'new\n')
})

test('worker sends settings and extraBody', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [{ content: code('x') }]
    })
    const { input } = setup(fake.baseUrl, {
        extraBody: { chat_template_kwargs: { enable_thinking: false } }
    })
    await completionWorker().attempt(input)
    await fake.close()
    const req = fake.requests[0]
    t.equal(req.model, 'm1')
    t.equal(req.temperature, 0.2)
    t.equal(req.max_tokens, 16384)
    t.ok(req.chat_template_kwargs, 'extraBody key')
    t.ok(!req.stream, 'not streaming')
    t.equal(req.messages.length, 2)
    t.equal(req.messages[0].role, 'system')
    t.equal(req.messages[1].role, 'user')
    t.ok(String(fake.headers[0].authorization).startsWith('Bearer '),
        'bearer auth')
})

test('worker classifies failures', async (t) => {
    type Case = {
        name:string
        reply:FakeReply
        kind:string
        over?:Partial<Settings>
    }
    const cases:Case[] = [
        { name: '500', reply: { status: 500 }, kind: 'device-error' },
        {
            name: 'timeout',
            reply: { content: code('x'), delayMs: 600 },
            kind: 'timeout',
            over: { timeoutMs: 100 }
        },
        {
            name: 'length',
            reply: { content: code('x'), finishReason: 'length' },
            kind: 'format-error'
        },
        {
            name: 'no block',
            reply: { content: 'sorry, no code' },
            kind: 'format-error'
        }
    ]
    for (const c of cases) {
        const fake = await startFakeOpenAI({
            models: ['m1'], replies: [c.reply]
        })
        const { root, input } = setup(fake.baseUrl, c.over)
        const res = await completionWorker().attempt(input)
        await fake.close()
        t.equal(res.kind, c.kind, c.name)
        t.equal(readFileSync(join(root, 'src/add.ts'), 'utf8'), 'ORIGINAL\n',
            `${c.name}: file untouched`)
    }

    const fake = await startFakeOpenAI({ models: ['m1'], replies: [] })
    const { root, input } = setup(fake.baseUrl)
    await fake.close()
    const res = await completionWorker().attempt(input)
    t.equal(res.kind, 'device-error', 'closed port')
    t.ok(/\bECONN[A-Z]+\b/.test(res.message),
        'the message names the cause code')
    t.ok(!res.message.includes(input.device.apiKey), 'no key in message')
    t.equal(readFileSync(join(root, 'src/add.ts'), 'utf8'), 'ORIGINAL\n')
})

test('worker reports abort as harness-error', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'],
        replies: [{ content: code('x'), delayMs: 500 }]
    })
    const { root, input } = setup(fake.baseUrl)
    const ac = new AbortController()
    input.signal = ac.signal
    setTimeout(() => ac.abort(), 50)
    const res = await completionWorker().attempt(input)
    await fake.close()
    t.equal(res.kind, 'harness-error')
    t.equal(readFileSync(join(root, 'src/add.ts'), 'utf8'), 'ORIGINAL\n')
})

test('worker reports a write failure as harness-error', async (t) => {
    const fake = await startFakeOpenAI({
        models: ['m1'], replies: [{ content: code('x') }]
    })
    const { root, input } = setup(fake.baseUrl)
    input.task = { ...task, edit: 'src/add.ts/inner.ts' }
    const res = await completionWorker().attempt(input)
    await fake.close()
    t.equal(res.kind, 'harness-error')
    t.equal(readFileSync(join(root, 'src/add.ts'), 'utf8'), 'ORIGINAL\n')
})
