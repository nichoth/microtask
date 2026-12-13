import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Device } from './types.js'

export class DeviceError extends Error {
    constructor (message:string) {
        super(message)
        this.name = 'DeviceError'
    }
}

/**
 * The endpoint rule: TIINY_BASE_URL, else the device address from the
 * Tiiny CLI config. An address starting with a bracket is used as
 * written. Otherwise more than one colon is a bare IPv6 address (gets
 * brackets and an escaped zone), and one colon is host:port.
 */
export function resolveBaseUrl (
    env:NodeJS.ProcessEnv,
    home:string
):string|null {
    const fromEnv = env.TIINY_BASE_URL
    if (fromEnv) return fromEnv
    try {
        const cfg = JSON.parse(readFileSync(
            join(home, '.local', 'tiiny', 'config.json'), 'utf8'
        ))
        const addr = cfg?.deviceAddress
        if (typeof addr !== 'string' || addr.length === 0) return null
        const colons = addr.split(':').length - 1
        const host = !addr.startsWith('[') && colons > 1 ?
            `[${addr.replaceAll('%', '%25')}]` :
            addr
        return `http://${host}/v1`
    } catch {
        return null
    }
}

/**
 * Why a request did not reach the device: the error name, plus the
 * system error code of its cause (ECONNREFUSED, ENOTFOUND) when there
 * is one. Only a code-shaped value is shown, never a message.
 */
export function unreachable (e:unknown):string {
    const name = e instanceof Error ? e.name : 'Error'
    const code = (e as { cause?:{ code?:unknown } })?.cause?.code
    return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ?
        `cannot reach the device: ${name} (${code})` :
        `cannot reach the device: ${name}`
}

export async function listModels (
    dev:Device,
    timeoutMs:number,
    signal?:AbortSignal
):Promise<string[]> {
    let res:Response
    try {
        res = await fetch(`${dev.baseUrl.replace(/\/+$/, '')}/models`, {
            headers: { authorization: `Bearer ${dev.apiKey}` },
            signal: signal ?
                AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) :
                AbortSignal.timeout(timeoutMs)
        })
    } catch (e) {
        // An aborted request throws too; the caller checks the signal
        if (signal?.aborted) throw signal.reason
        throw new DeviceError(unreachable(e))
    }
    if (!res.ok) throw new DeviceError(`device answered ${res.status}`)
    try {
        const body = await res.json() as { data?:unknown }
        if (!Array.isArray(body.data)) {
            throw new DeviceError('model list has no data array')
        }
        return body.data.map(m => String((m as { id?:unknown }).id))
    } catch (e) {
        if (e instanceof DeviceError) throw e
        throw new DeviceError('unreadable model list')
    }
}

export type ModelChoice = { ok:true, id:string }|{ ok:false, ids:string[] }

export function chooseModel (
    ids:string[],
    requested:string|null
):ModelChoice {
    if (requested === null) {
        return ids.length === 1 ? { ok: true, id: ids[0] } : { ok: false, ids }
    }
    return ids.includes(requested) ? { ok: true, id: requested } :
        { ok: false, ids }
}

export async function deviceAlive (dev:Device):Promise<boolean> {
    try {
        await listModels(dev, 5000)
        return true
    } catch {
        return false
    }
}

const OPEN = /^ {0,3}(`{3,})[^`]*$/
const THINK_OPEN = '<think>'
const THINK_CLOSE = '</think>'

function closerFor (min:number):RegExp {
    return new RegExp(`^ {0,3}\`{${min},}\\s*$`)
}

// True when the first reasoning tag outside any fence is a lone close
// tag, as when the chat template puts the open tag in the prompt.
function startsInsideThink (lines:string[]):boolean {
    let closer:RegExp|null = null
    for (const line of lines) {
        if (closer) {
            if (closer.test(line)) closer = null
            continue
        }
        const open = OPEN.exec(line)
        if (open) {
            closer = closerFor(open[1].length)
            continue
        }
        const o = line.indexOf(THINK_OPEN)
        const c = line.indexOf(THINK_CLOSE)
        if (o === -1 && c === -1) continue
        return c !== -1 && (o === -1 || c < o)
    }
    return false
}

/**
 * The body of the last fenced block in a reply. Reasoning is dropped
 * only outside fences, so a file that mentions the think tags comes
 * back intact. A block closes only at a fence at least as long as its
 * opener.
 */
export function extractCode (reply:string):string|null {
    const lines = reply.split('\n')
    let inThink = startsInsideThink(lines)
    let closer:RegExp|null = null
    let body:string[] = []
    let last:string|null = null

    for (let line of lines) {
        if (inThink) {
            const c = line.indexOf(THINK_CLOSE)
            if (c === -1) continue
            inThink = false
            line = line.slice(c + THINK_CLOSE.length)
        } else if (closer) {
            if (closer.test(line)) {
                last = body.join('\n')
                closer = null
            } else {
                body.push(line)
            }
            continue
        }
        for (;;) {
            const o = line.indexOf(THINK_OPEN)
            if (o === -1) break
            const c = line.indexOf(THINK_CLOSE, o)
            if (c === -1) {
                line = line.slice(0, o)
                inThink = true
                break
            }
            line = line.slice(0, o) + line.slice(c + THINK_CLOSE.length)
        }
        const open = OPEN.exec(line)
        if (open) {
            closer = closerFor(open[1].length)
            body = []
        }
    }
    return last === null || last.trim() === '' ? null : last
}
