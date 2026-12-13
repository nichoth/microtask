import { test } from '@substrate-system/tapzero'
import {
    existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
    extensionSource, type ExtConfig
} from '../src/workers/pi-extension.js'
import { makeRepo } from './helpers/repo.js'

const KEY = 'sk-extension-never-shows-98765'

type Handler = (event:any, ctx?:any) => unknown

interface Loaded {
    providers:{ name:string, config:any }[]
    tools:any[]
    handlers:Record<string, Handler[]>
}

function config (root:string, over:Partial<ExtConfig> = {}):ExtConfig {
    return {
        baseUrl: 'http://127.0.0.1:1/v1',
        model: 'ornith-ai/x',
        root,
        edit: 'src/a.ts',
        check: 'true',
        checkTimeoutMs: 5000,
        turns: 20,
        temperature: 0.2,
        maxTokens: 16384,
        extraBody: {},
        reasoning: false,
        groupsFile: join(mkdtempSync(join(tmpdir(), 'ext-groups-')),
            'groups'),
        ...over
    }
}

let factory:((pi:any) => void)|null = null

async function load (cfg:ExtConfig):Promise<Loaded> {
    if (factory === null) {
        const dir = mkdtempSync(join(tmpdir(), 'ext-test-'))
        const file = join(dir, 'minitask-ext-test.ts')
        writeFileSync(file, extensionSource())
        factory = (await import(pathToFileURL(file).href)).default
        rmSync(dir, { recursive: true, force: true })
    }
    const loaded:Loaded = { providers: [], tools: [], handlers: {} }
    const api = {
        registerProvider (name:string, c:any) {
            loaded.providers.push({ name, config: c })
        },
        registerTool (def:any) { loaded.tools.push(def) },
        on (event:string, handler:Handler) {
            (loaded.handlers[event] ??= []).push(handler)
        }
    }
    process.env.MINITASK_EXT_CONFIG = JSON.stringify(cfg)
    try {
        factory!(api)
    } finally {
        delete process.env.MINITASK_EXT_CONFIG
    }
    return loaded
}

async function toolCall (
    ext:Loaded,
    toolName:string,
    input:Record<string, unknown>
):Promise<any> {
    let result:unknown
    for (const h of ext.handlers.tool_call ?? []) {
        result = await h({ toolName, toolCallId: 'c1', input }, {})
        if (result !== undefined) return result
    }
    return result
}

function repo ():string {
    return makeRepo({ 'src/a.ts': 'a\n', 'src/b.ts': 'b\n' })
}

test('blocks writes outside the edit file', async (t) => {
    const root = repo()
    const ext = await load(config(root))
    const other = await toolCall(ext, 'write',
        { path: 'other.ts', content: 'x' })
    t.equal(other?.block, true, 'write to other.ts is blocked')
    t.ok(typeof other?.reason === 'string' && other.reason.length > 0,
        'blocked write has a reason')
    t.equal(await toolCall(ext, 'write', { path: 'src/a.ts', content: 'x' }),
        undefined, 'write to the edit file passes')
    t.equal(await toolCall(ext, 'edit', { path: join(root, 'src/a.ts') }),
        undefined, 'edit by absolute path passes')
    const edit = await toolCall(ext, 'edit', { path: 'src/b.ts' })
    t.equal(edit?.block, true, 'edit of another file is blocked')
    const up = await toolCall(ext, 'write',
        { path: 'src/../../a.ts', content: 'x' })
    t.equal(up?.block, true, 'write outside the repo is blocked')
})

test('blocks writes and reads through a symlink', async (t) => {
    const root = repo()
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'outside-')))
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(outside, join(root, 'link'))
    symlinkSync(join(outside, 'gone.txt'), join(root, 'dangling'))
    const ext = await load(config(root))
    const write = await toolCall(ext, 'write',
        { path: 'link/a.ts', content: 'x' })
    t.equal(write?.block, true, 'write through a symlinked dir is blocked')
    const dangling = await toolCall(ext, 'write',
        { path: 'dangling', content: 'x' })
    t.equal(dangling?.block, true, 'write through a dangling link blocked')
    const read = await toolCall(ext, 'read', { path: 'link/secret.txt' })
    t.equal(read?.block, true, 'read through a symlinked dir is blocked')
})

test('blocks reads outside the repo', async (t) => {
    const ext = await load(config(repo()))
    const hosts = await toolCall(ext, 'read', { path: '/etc/hosts' })
    t.equal(hosts?.block, true, '/etc/hosts is blocked')
    t.equal(await toolCall(ext, 'read', { path: 'src/a.ts' }), undefined,
        'src/a.ts is readable')
})

test('blocks a read of a missing file', async (t) => {
    const ext = await load(config(repo()))
    const missing = await toolCall(ext, 'read', { path: 'src/new.ts' })
    t.equal(missing?.block, true, 'a missing file is blocked')
    t.ok(typeof missing?.reason === 'string' && missing.reason.length > 0,
        'blocked read has a reason')
    const nfd = await toolCall(ext, 'read', { path: 'caf\u00e9.ts' })
    t.equal(nfd?.block, true, 'a name Pi would retry as NFD is blocked')
    const curly = await toolCall(ext, 'read', { path: "it's.ts" })
    t.equal(curly?.block, true, 'a name Pi would retry curly is blocked')
})

test('blocks tools other than read, write, edit and run_check', async (t) => {
    const ext = await load(config(repo()))
    for (const name of ['bash', 'grep', 'find', 'ls', 'custom']) {
        const res = await toolCall(ext, name, { path: 'src/a.ts' })
        t.equal(res?.block, true, name + ' is blocked')
    }
    t.equal(await toolCall(ext, 'run_check', {}), undefined,
        'run_check passes')
})

test('run_check runs the task check', async (t) => {
    const root = repo()
    const ext = await load(config(root, {
        check: 'touch ran.marker; echo checking; exit 3'
    }))
    const tool = ext.tools.find(x => x.name === 'run_check')
    t.ok(tool, 'run_check is registered')
    const res = await tool.execute('c1', {}, new AbortController().signal,
        () => {}, {})
    const text = res.content.map((c:any) => c.text).join('\n')
    t.ok(existsSync(join(root, 'ran.marker')), 'check ran in the repo')
    t.ok(text.includes('3'), 'result shows the exit code')
    t.ok(text.includes('checking'), 'result shows the output')
})

test('run_check runs without the API key', async (t) => {
    const ext = await load(config(repo(), {
        check: 'printenv TIINY_API_KEY; echo ran'
    }))
    const tool = ext.tools.find(x => x.name === 'run_check')
    process.env.TIINY_API_KEY = KEY
    let text:string
    try {
        const res = await tool.execute('c1', {},
            new AbortController().signal, () => {}, {})
        text = res.content.map((c:any) => c.text).join('\n')
    } finally {
        delete process.env.TIINY_API_KEY
    }
    t.ok(text.includes('ran'), 'the result has the check output')
    t.ok(!text.includes(KEY), 'the check output has no key')
})

test('run_check kills a hanging check at its timeout', async (t) => {
    const root = repo()
    const ext = await load(config(root, {
        check: 'sleep 30 & sleep 30',
        checkTimeoutMs: 300
    }))
    const tool = ext.tools.find(x => x.name === 'run_check')
    const start = Date.now()
    const res = await tool.execute('c1', {}, new AbortController().signal,
        () => {}, {})
    t.ok(Date.now() - start < 5000, 'returns soon after the timeout')
    t.ok(res.content.length > 0, 'returns a result')
})

function groupLines (file:string):string[] {
    return existsSync(file) ?
        readFileSync(file, 'utf8').split('\n').filter(l => l !== '') :
        []
}

test('run_check records a running check, then its end', async (t) => {
    const root = repo()
    const cfg = config(root, {
        check: 'while [ ! -f go ]; do sleep 0.05; done; exit 4'
    })
    const ext = await load(cfg)
    const tool = ext.tools.find(x => x.name === 'run_check')
    const pending = tool.execute('c1', {}, new AbortController().signal,
        () => {}, {})
    const end = Date.now() + 10000
    while (groupLines(cfg.groupsFile).length === 0 && Date.now() < end) {
        await new Promise(resolve => setTimeout(resolve, 20))
    }
    const [first] = groupLines(cfg.groupsFile)
    t.ok(/^start [0-9]+$/.test(first), 'a start line while it runs')
    t.equal(groupLines(cfg.groupsFile).length, 1, 'no end line yet')
    writeFileSync(join(root, 'go'), '')
    const res = await pending
    const text = res.content.map((c:any) => c.text).join('\n')
    t.ok(text.includes('4'), 'the exit code is unchanged')
    const id = first.split(' ')[1]
    t.deepEqual(groupLines(cfg.groupsFile), [`start ${id}`, `end ${id}`],
        'the end is recorded with the same id')
})

test('sets temperature and merges extraBody', async (t) => {
    const ext = await load(config(repo(), {
        extraBody: { top_k: 20 }
    }))
    const [h] = ext.handlers.before_provider_request
    const out:any = await h({
        payload: {
            model: 'm',
            messages: [],
            temperature: 1,
            max_completion_tokens: 99
        }
    }, {})
    t.equal(out.temperature, 0.2, 'temperature set')
    t.equal(out.top_k, 20, 'extra key merged')
    t.equal(out.max_tokens, 16384, 'output limit set')
    t.equal(out.max_completion_tokens, undefined, 'one output limit')
    t.deepEqual(out.messages, [], 'payload kept')
})

test('aborts at the turn cap', async (t) => {
    const ext = await load(config(repo(), { turns: 3 }))
    let aborts = 0
    const ctx = { abort: () => { aborts++ } }
    const run = async () => {
        for (const h of ext.handlers.turn_end) await h({}, ctx)
    }
    await run()
    await run()
    t.equal(aborts, 0, 'no abort before the cap')
    await run()
    t.equal(aborts, 1, 'third turn_end aborts')
})

test('registers the provider without the key value', async (t) => {
    process.env.TIINY_API_KEY = KEY
    try {
        const ext = await load(config(repo(), { reasoning: true }))
        t.equal(ext.providers.length, 1, 'one provider')
        t.equal(ext.providers[0].name, 'tiiny', 'named tiiny')
        const model = ext.providers[0].config.models[0]
        t.equal(model.id, 'ornith-ai/x', 'model id intact')
        t.equal(model.reasoning, true, 'reasoning from config')
        t.ok(!JSON.stringify(ext.providers).includes(KEY), 'no key value')
    } finally {
        delete process.env.TIINY_API_KEY
    }
})

test('the source is a standalone module', (t) => {
    const src = extensionSource()
    t.ok(!/from '\.\.?\//.test(src), 'no relative imports')
})
