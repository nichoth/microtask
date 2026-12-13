import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { extractCode, unreachable } from '../core/device.js'
import { MICRO_SYSTEM_PROMPT, renderTaskPrompt } from '../core/prompt.js'
import type {
    Worker, WorkerInput, WorkerKind, WorkerResult
} from '../core/types.js'

export function completionWorker ():Worker {
    return { runner: 'microtask', attempt }
}

async function attempt (input:WorkerInput):Promise<WorkerResult> {
    const { settings, device } = input
    const start = performance.now()
    let outputTokens:number|null = null
    const done = (kind:WorkerKind, message:string):WorkerResult => ({
        kind,
        message,
        stats: { seconds: (performance.now() - start) / 1000, outputTokens }
    })

    const timeout = AbortSignal.timeout(settings.timeoutMs)
    const signal = AbortSignal.any([input.signal, timeout])
    const failed = (e:unknown):WorkerResult => {
        if (input.signal.aborted) return done('harness-error', 'aborted')
        if (timeout.aborted) return done('timeout', 'request timed out')
        return done('device-error', unreachable(e))
    }

    let body:any
    input.progress?.({ activity: 'waiting for model' })
    try {
        const res = await fetch(
            `${device.baseUrl.replace(/\/+$/, '')}/chat/completions`,
            {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    authorization: `Bearer ${device.apiKey}`
                },
                body: JSON.stringify({
                    model: input.model,
                    messages: [
                        { role: 'system', content: MICRO_SYSTEM_PROMPT },
                        {
                            role: 'user',
                            content: renderTaskPrompt(input.parts, 'microtask')
                        }
                    ],
                    temperature: settings.temperature,
                    max_tokens: settings.maxTokens,
                    ...settings.extraBody,
                    stream: false
                }),
                signal
            }
        )
        if (!res.ok) {
            await res.body?.cancel()
            return done('device-error', `device answered ${res.status}`)
        }
        const raw = await res.text()
        try {
            body = JSON.parse(raw)
        } catch {
            return done('format-error', 'reply was not JSON')
        }
    } catch (e) {
        return failed(e)
    }

    const tokens = body?.usage?.completion_tokens
    outputTokens = typeof tokens === 'number' ? tokens : null
    const choice = body?.choices?.[0]
    const content = choice?.message?.content
    if (choice?.finish_reason === 'length') {
        return done('format-error', 'reply was cut off at the token limit')
    }
    const code = typeof content === 'string' ? extractCode(content) : null
    if (code === null) return done('format-error', 'no code block in reply')

    const file = join(input.root, input.task.edit)
    try {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, code.endsWith('\n') ? code : `${code}\n`)
    } catch (e) {
        const errno = (e as NodeJS.ErrnoException).code ?? 'unknown'
        return done('harness-error', `cannot write the edit file: ${errno}`)
    }
    return done('finished', 'wrote the edit file')
}
