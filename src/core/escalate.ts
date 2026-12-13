import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fenced } from './prompt.js'
import type { RunnerName, Task } from './types.js'

export interface EscalationInput {
    runner:RunnerName
    task:Task
    lastCode:string|null
    lastOutput:string
    attempts:number
    feature:string|null
    /** Repo-relative. */
    taskFile:string
}

/** One shell word, safe to paste. */
function quoted (s:string):string {
    return `'${s.replaceAll("'", "'\\''")}'`
}

/**
 * Write a note that is enough to finish the task by hand. Returns its
 * repo-relative path. Each feature has its own directory, so two specs
 * can use the same task id.
 */
export function writeEscalation (root:string, e:EscalationInput):string {
    const dir = ['.microtask/escalations', e.feature]
        .filter(Boolean).join('/')
    const rel = `${dir}/${e.task.id}.md`
    const { task } = e
    const flag = e.feature === null ?
        `--tasks ${quoted(e.taskFile)}` :
        `--spec ${e.feature}`
    const files = `${quoted(task.edit)} ${quoted(e.taskFile)}`
    const context = task.context.length === 0 ?
        ['(none)'] :
        task.context.map(p => `- ${p}`)
    const lines = [
        `# Escalated task: ${task.id}`,
        '',
        `Runner: ${e.runner}. Attempts made: ${e.attempts}.`,
        '',
        '## Goal',
        '',
        task.goal,
        '',
        '## Files',
        '',
        `Edit file: ${task.edit}`,
        '',
        'Context files:',
        '',
        ...context,
        '',
        '## Check',
        '',
        fenced(task.check),
        '',
        '## Last attempt',
        '',
        e.lastCode === null ? '(no code)' : fenced(e.lastCode),
        '',
        '## Last output',
        '',
        fenced(e.lastOutput),
        '',
        '## How to finish',
        '',
        'Work from the repository root.',
        '',
        `1. Change ${task.edit} until the check above passes.`,
        `2. Set the status of task \`${task.id}\` to \`done\` in ` +
            `\`${e.taskFile}\`.`,
        '3. Commit the edit file and the task file together. Git may ' +
            'ignore the task file, so it is added with `-f`.',
        '',
        '```sh',
        `git add -- ${quoted(task.edit)}`,
        `git add -f -- ${quoted(e.taskFile)}`,
        `git commit -m ${quoted(`microtask: ${task.id}`)} -- ${files}`,
        '```',
        '',
        'Tasks blocked by this one run on the next run: ' +
            `\`${e.runner} run ${flag}\`.`,
        ''
    ]
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, rel), lines.join('\n'))
    return rel
}
