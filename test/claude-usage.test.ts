import { test } from '@substrate-system/tapzero'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    findTranscripts, sumUsage, validSessionId
} from '../scripts/claude-usage.js'

function line (id:string|null, u:number[]):string {
    const [input, cacheWrite, cacheRead, output] = u
    return JSON.stringify({
        type: 'assistant',
        message: {
            ...(id === null ? {} : { id }),
            usage: {
                input_tokens: input,
                cache_creation_input_tokens: cacheWrite,
                cache_read_input_tokens: cacheRead,
                output_tokens: output
            }
        }
    })
}

const dir = mkdtempSync(join(tmpdir(), 'mr-usage-'))

test('sums usage, counts a repeated id once, skips junk', (t) => {
    const file = join(dir, 'a.jsonl')
    writeFileSync(file, [
        line('m1', [1, 10, 100, 1000]),
        'not json at all',
        JSON.stringify({ type: 'user', message: { content: 'x' } }),
        line('m1', [1, 10, 100, 1000]),
        line('m2', [2, 20, 200, 2000]),
        ''
    ].join('\n'))
    t.deepEqual(sumUsage([file]), {
        input: 3, cacheWrite: 30, cacheRead: 300, output: 3000, messages: 2
    })
})

test('repeats of one id use the max of each field', (t) => {
    const file = join(dir, 'd.jsonl')
    writeFileSync(file, [
        line('g1', [1, 10, 100, 5]),
        line('g1', [1, 10, 100, 50]),
        line('g1', [1, 10, 100, 20])
    ].join('\n'))
    const total = sumUsage([file])
    t.equal(total.output, 50)
    t.equal(total.messages, 1)
})

test('lines without an id each count; ids dedupe across files', (t) => {
    const a = join(dir, 'b.jsonl')
    const b = join(dir, 'c.jsonl')
    writeFileSync(a, [
        line(null, [1, 0, 0, 1]),
        line(null, [1, 0, 0, 1]),
        line('shared', [5, 0, 0, 5])
    ].join('\n'))
    writeFileSync(b, line('shared', [5, 0, 0, 5]))
    const total = sumUsage([a, b])
    t.equal(total.messages, 3)
    t.equal(total.input, 7)
    t.equal(total.output, 7)
})

test('findTranscripts includes nested subagent folders', (t) => {
    const home = mkdtempSync(join(tmpdir(), 'mr-home-'))
    const proj = join(home, '.claude', 'projects', '-some-project')
    const nested = join(proj, 'sess1', 'subagents', 'workflows', 'wf_1')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(proj, 'sess1.jsonl'), '')
    writeFileSync(join(proj, 'other.jsonl'), '')
    writeFileSync(join(proj, 'sess1', 'subagents', 'agent-a.jsonl'), '')
    writeFileSync(join(nested, 'agent-b.jsonl'), '')
    writeFileSync(join(nested, 'agent-b.meta.json'), '{}')
    const found = findTranscripts('sess1', home)
    t.equal(found.length, 3)
    t.ok(found.every((p) => p.endsWith('.jsonl')))
    t.equal(findTranscripts('nope', home).length, 0)
})

test('validSessionId accepts ids and rejects paths', (t) => {
    t.ok(validSessionId('sess1'), 'a plain id')
    t.ok(validSessionId('0b6c3f2e-1d2a-4f5b-9c8d-7e6f5a4b3c2d'), 'a uuid')
    for (const bad of ['', '/', '..', '.', 'a/b', '../x', 'a b']) {
        t.ok(!validSessionId(bad), JSON.stringify(bad) + ' rejected')
    }
})

test('the script exits 1 on a path-like id before reading', (t) => {
    const home = mkdtempSync(join(tmpdir(), 'mr-home-'))
    const proj = join(home, '.claude', 'projects', '-p')
    mkdirSync(proj, { recursive: true })
    writeFileSync(join(proj, 'sess1.jsonl'), line('m1', [1, 1, 1, 1]))
    const script = join(process.cwd(), 'scripts', 'claude-usage.ts')
    const res = spawnSync(process.execPath, [script, '..'], {
        env: { ...process.env, HOME: home },
        encoding: 'utf8'
    })
    t.equal(res.status, 1, 'exit 1')
    t.equal(res.stdout, '', 'no totals printed')
    t.ok(res.stderr.length > 0, 'an error on stderr')
})
