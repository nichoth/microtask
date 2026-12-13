// Sum Claude token usage from Claude Code transcripts.
//
// Usage: node scripts/claude-usage.ts <session-id>...
//
// For each id, reads ~/.claude/projects/*/<id>.jsonl plus every .jsonl
// under ~/.claude/projects/*/<id>/ (subagents, nested workflows), and
// prints the totals as JSON.
//
// A forked or resumed session can replay its parent's lines with the
// same message ids. Ids are deduped across all files in one run, so pass
// every related session id, or measure from fresh sessions. Passing only
// the fork's id counts the replayed prefix as the fork's own spend.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface Usage {
    input:number
    cacheWrite:number
    cacheRead:number
    output:number
    messages:number
}

function num (value:unknown):number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function sumUsage (paths:string[]):Usage {
    const total:Usage = {
        input: 0, cacheWrite: 0, cacheRead: 0, output: 0, messages: 0
    }
    // Streamed messages repeat their usage, and a repeat may carry a
    // larger output count, so keep the field-wise max per id.
    const byId = new Map<string, Usage>()
    for (const path of paths) {
        for (const text of readFileSync(path, 'utf8').split('\n')) {
            if (!text.trim()) continue
            let record:any
            try {
                record = JSON.parse(text)
            } catch {
                continue
            }
            const message = record?.message
            const usage = message?.usage
            if (!usage || typeof usage !== 'object') continue
            const one:Usage = {
                input: num(usage.input_tokens),
                cacheWrite: num(usage.cache_creation_input_tokens),
                cacheRead: num(usage.cache_read_input_tokens),
                output: num(usage.output_tokens),
                messages: 1
            }
            const id = message.id
            const prev = typeof id === 'string' ? byId.get(id) : undefined
            if (typeof id === 'string' && !prev) {
                byId.set(id, one)
                continue
            }
            if (prev) {
                prev.input = Math.max(prev.input, one.input)
                prev.cacheWrite = Math.max(prev.cacheWrite, one.cacheWrite)
                prev.cacheRead = Math.max(prev.cacheRead, one.cacheRead)
                prev.output = Math.max(prev.output, one.output)
                continue
            }
            add(total, one)
        }
    }
    for (const one of byId.values()) add(total, one)
    return total
}

function add (total:Usage, one:Usage):void {
    total.input += one.input
    total.cacheWrite += one.cacheWrite
    total.cacheRead += one.cacheRead
    total.output += one.output
    total.messages += one.messages
}

function walk (dir:string, out:string[]):void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full, out)
        else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
            out.push(full)
        }
    }
}

const SESSION_ID = /^[A-Za-z0-9-]+$/

/** True for a session id that cannot name a path outside its folder. */
export function validSessionId (id:string):boolean {
    return SESSION_ID.test(id)
}

export function findTranscripts (id:string, home:string):string[] {
    const projects = join(home, '.claude', 'projects')
    if (!existsSync(projects)) return []
    const found:string[] = []
    for (const project of readdirSync(projects, { withFileTypes: true })) {
        if (!project.isDirectory()) continue
        const base = join(projects, project.name)
        const main = join(base, id + '.jsonl')
        if (existsSync(main)) found.push(main)
        const sub = join(base, id)
        if (existsSync(sub)) walk(sub, found)
    }
    return found.sort()
}

function main (ids:string[]):number {
    if (ids.length === 0) {
        console.error('usage: node scripts/claude-usage.ts <session-id>...')
        return 1
    }
    const bad = ids.find(id => !validSessionId(id))
    if (bad !== undefined) {
        console.error(`invalid session id: ${JSON.stringify(bad)}`)
        return 1
    }
    const paths:string[] = []
    for (const id of ids) {
        const found = findTranscripts(id, homedir())
        if (found.length === 0) {
            console.error(`unknown session id: ${id}`)
            return 1
        }
        paths.push(...found)
    }
    console.log(JSON.stringify(sumUsage(paths), null, 4))
    return 0
}

// Run only as the entry point. The basename check keeps a bundled test
// (whose own file is the entry) from running the CLI.
const entry = process.argv[1]
if (
    entry &&
    /^claude-usage\.[cm]?[jt]s$/.test(basename(entry)) &&
    import.meta.url === pathToFileURL(entry).href
) {
    process.exitCode = main(process.argv.slice(2))
}
