import {
    createServer,
    type IncomingMessage,
    type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'

export type FakeReply = {
    status?:number
    content?:string
    finishReason?:string
    completionTokens?:number
    delayMs?:number
    toolCall?:{ name:string, args:object }
}

export type FakeServer = {
    baseUrl:string
    requests:any[]
    headers:IncomingMessage['headers'][]
    close():Promise<void>
}

function readBody (req:IncomingMessage):Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks:Buffer[] = []
        req.on('data', c => chunks.push(c))
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        req.on('error', reject)
    })
}

function usage (reply:FakeReply) {
    const n = reply.completionTokens ?? 1
    return { prompt_tokens: 1, completion_tokens: n, total_tokens: n + 1 }
}

function finishOf (reply:FakeReply):string {
    return reply.finishReason ??
        (reply.toolCall ? 'tool_calls' : 'stop')
}

function jsonBody (reply:FakeReply, model:string) {
    const message:Record<string, unknown> = {
        role: 'assistant',
        content: reply.content ?? null
    }
    if (reply.toolCall) {
        message.tool_calls = [{
            id: 'call_1',
            type: 'function',
            function: {
                name: reply.toolCall.name,
                arguments: JSON.stringify(reply.toolCall.args)
            }
        }]
    }
    return {
        id: 'chatcmpl-fake',
        object: 'chat.completion',
        created: 0,
        model,
        choices: [{
            index: 0,
            message,
            finish_reason: finishOf(reply)
        }],
        usage: usage(reply)
    }
}

function sse (res:ServerResponse, reply:FakeReply, model:string):void {
    res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache'
    })
    const send = (delta:object, finish:string|null, extra?:object) => {
        const chunk = {
            id: 'chatcmpl-fake',
            object: 'chat.completion.chunk',
            created: 0,
            model,
            choices: [{ index: 0, delta, finish_reason: finish }],
            ...extra
        }
        res.write('data: ' + JSON.stringify(chunk) + '\n\n')
    }
    send({ role: 'assistant', content: '' }, null)
    if (reply.content) send({ content: reply.content }, null)
    if (reply.toolCall) {
        send({
            tool_calls: [{
                index: 0,
                id: 'call_1',
                type: 'function',
                function: {
                    name: reply.toolCall.name,
                    arguments: JSON.stringify(reply.toolCall.args)
                }
            }]
        }, null)
    }
    send({}, finishOf(reply), { usage: usage(reply) })
    res.write('data: [DONE]\n\n')
    res.end()
}

export async function startFakeOpenAI (
    opts:{ models:string[], replies:FakeReply[], holdModels?:boolean }
):Promise<FakeServer> {
    const replies = [...opts.replies]
    const requests:any[] = []
    const headers:IncomingMessage['headers'][] = []

    const server = createServer(async (req, res) => {
        try {
            const url = (req.url ?? '').split('?')[0]
            if (req.method === 'GET' && url === '/v1/models') {
                // Accept the request and never answer it
                if (opts.holdModels) return
                res.writeHead(200, { 'content-type': 'application/json' })
                res.end(JSON.stringify({
                    object: 'list',
                    data: opts.models.map(id => ({ id, object: 'model' }))
                }))
                return
            }
            if (req.method === 'POST' && url === '/v1/chat/completions') {
                const raw = await readBody(req)
                let body:any
                try {
                    body = JSON.parse(raw)
                } catch {
                    body = { unparsed: raw }
                }
                requests.push(body)
                headers.push(req.headers)
                const reply = replies.shift()
                if (!reply) {
                    res.writeHead(500, { 'content-type': 'application/json' })
                    res.end(JSON.stringify({ error: { message: 'no reply' } }))
                    return
                }
                if (reply.delayMs) {
                    await new Promise(r => setTimeout(r, reply.delayMs))
                }
                if (reply.status && reply.status !== 200) {
                    res.writeHead(reply.status, {
                        'content-type': 'application/json'
                    })
                    res.end(JSON.stringify({ error: { message: 'fake error' } }))
                    return
                }
                const model = String(body.model ?? opts.models[0] ?? 'fake')
                if (body.stream) {
                    sse(res, reply, model)
                } else {
                    res.writeHead(200, { 'content-type': 'application/json' })
                    res.end(JSON.stringify(jsonBody(reply, model)))
                }
                return
            }
            res.writeHead(404)
            res.end()
        } catch {
            if (!res.headersSent) res.writeHead(500)
            res.end()
        }
    })

    await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve)
    })
    const port = (server.address() as AddressInfo).port

    return {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        requests,
        headers,
        close () {
            return new Promise<void>((resolve) => {
                server.closeAllConnections()
                server.close(() => resolve())
            })
        }
    }
}
