import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
    FileSnap, LastFailure, PromptParts, RunnerName, Task
} from './types.js'

export const MICRO_SYSTEM_PROMPT = [
    'You write code for one small task.',
    'You are given a goal, some files, and the file to write.',
    'Reply with exactly one fenced code block.',
    'The block must hold the complete new content of that file.',
    'Do not explain. Do not write anything else.'
].join('\n')

export const MINI_SYSTEM_PROMPT = [
    'You write code for one small task.',
    'You are given a goal, some files, and the file to change.',
    'Tools: read, edit, write, run_check.',
    'Change only the file named as the edit file.',
    'run_check runs the task check and shows its output.',
    'Stop when the check passes, or when you can make no more progress.'
].join('\n')

export function estimateTokens (text:string):number {
    return Math.ceil(text.length / 4)
}

export function lastLines (text:string, n:number):string {
    const lines = text.split('\n')
    return lines.length <= n ? text : lines.slice(-n).join('\n')
}

function readSnap (root:string, rel:string):FileSnap {
    try {
        return { path: rel, content: readFileSync(join(root, rel), 'utf8') }
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
            return { path: rel, content: null }
        }
        throw e
    }
}

export function readPromptParts (
    root:string,
    task:Task,
    last:LastFailure|null
):PromptParts {
    return {
        goal: task.goal,
        edit: readSnap(root, task.edit),
        context: task.context.map(rel => readSnap(root, rel)),
        last
    }
}

// A fence longer than any backtick run inside the text
export function fenced (text:string):string {
    let longest = 0
    for (const run of text.match(/`+/g) ?? []) {
        longest = Math.max(longest, run.length)
    }
    const fence = '`'.repeat(Math.max(3, longest + 1))
    return `${fence}\n${text}\n${fence}`
}

function section (label:string, text:string):string {
    return `${label}\n${fenced(text)}`
}

export function renderTaskPrompt (
    parts:PromptParts,
    runner:RunnerName
):string {
    // Order from most to least shared: the device caches a prompt
    // prefix, and the context files are often the same across a spec's
    // tasks, while the goal differs. A retry adds only to the end.
    const out:string[] = []

    for (const file of parts.context) {
        if (file.content === null) continue
        out.push(section(`File ${file.path}:`, file.content))
    }

    if (parts.edit.content === null) {
        out.push(
            `Edit file: ${parts.edit.path}\n` +
            'This file is new. It does not exist yet.' +
            (runner === 'minitask' ? ' Create it with write.' : '')
        )
    } else {
        out.push(section(
            `Edit file ${parts.edit.path}:`,
            parts.edit.content
        ))
    }

    out.push(`Goal:\n${parts.goal}`)

    if (parts.last) {
        out.push(
            'The previous attempt failed. ' +
            'Fix it. Do not repeat the same mistake.'
        )
        if (parts.last.code !== null) {
            out.push(section('Previous attempt:', parts.last.code))
        }
        out.push(section('Test output:', parts.last.output))
    }

    out.push(runner === 'microtask' ?
        'Reply with exactly one fenced code block holding the complete ' +
            `new content of ${parts.edit.path}. Nothing else.` :
        `Change only ${parts.edit.path}. Use run_check to test it. ` +
            'Stop when the check passes, or when you can make no more ' +
            'progress.')

    return out.join('\n\n')
}
