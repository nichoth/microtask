import { existsSync } from 'node:fs'
import { posix, relative } from 'node:path'
import { dirtyPaths, isIgnored } from './git.js'
import { runCheck } from './check.js'
import { hasSymlinkInPath, safeRepoPath } from './paths.js'
import {
    estimateTokens, MICRO_SYSTEM_PROMPT, MINI_SYSTEM_PROMPT,
    readPromptParts, renderTaskPrompt
} from './prompt.js'
import type {
    RunnerName, Settings, Task, TaskFile
} from './types.js'

export interface Report {
    errors:string[]
    warnings:string[]
}

export interface RedReport {
    alreadyPassing:string[]
    notChecked:string[]
    strays:string[]
}

const MAX_EDIT_LINES = 300

export function validateTasks (
    root:string,
    file:TaskFile,
    settings:Settings,
    runner:RunnerName
):Report {
    const errors:string[] = []
    const warnings:string[] = []
    const system = runner === 'microtask' ?
        MICRO_SYSTEM_PROMPT :
        MINI_SYSTEM_PROMPT
    const earlierEdits = new Set<string>()

    for (const task of file.tasks) {
        let safe = true
        const editAbs = safeRepoPath(root, task.edit, file.path)
        if (editAbs === null) {
            errors.push(`task ${task.id}: unsafe edit path ${task.edit}`)
            safe = false
        } else {
            if (hasSymlinkInPath(root, task.edit)) {
                errors.push(
                    `task ${task.id}: edit path ${task.edit} goes ` +
                    'through a symlink. Use the real path'
                )
                safe = false
            }
            if (isIgnored(root, relative(root, editAbs))) {
                errors.push(
                    `task ${task.id}: git ignores the edit file ` +
                    `${task.edit}, so the runner cannot commit it. ` +
                    'Change .gitignore so it no longer matches'
                )
                safe = false
            }
        }
        for (const rel of task.context) {
            const abs = safeRepoPath(root, rel, file.path)
            if (abs === null) {
                errors.push(
                    `task ${task.id}: unsafe context path ${rel}`
                )
                safe = false
            } else if (!existsSync(abs) && !earlierEdits.has(abs)) {
                errors.push(
                    `task ${task.id}: context file ${rel} does not ` +
                    'exist and is not the edit file of an earlier task'
                )
            }
        }
        if (editAbs !== null) earlierEdits.add(editAbs)
        if (!safe) continue

        let parts
        try {
            parts = readPromptParts(root, task, null)
        } catch (err) {
            errors.push(
                `task ${task.id}: cannot read a file: ` +
                (err as Error).message
            )
            continue
        }
        const editText = parts.edit.content
        if (editText !== null &&
            editText.split('\n').length > MAX_EDIT_LINES) {
            warnings.push(
                `task ${task.id}: edit file ${task.edit} is over ` +
                `${MAX_EDIT_LINES} lines`
            )
        }
        const tokens = estimateTokens(system) +
            estimateTokens(renderTaskPrompt(parts, runner))
        if (tokens > settings.promptBudget) {
            warnings.push(
                `task ${task.id}: estimated prompt of ${tokens} tokens ` +
                `is over the budget of ${settings.promptBudget}`
            )
        }
    }
    return { errors, warnings }
}

export async function redCheck (
    root:string,
    file:TaskFile,
    settings:Settings,
    signal?:AbortSignal
):Promise<RedReport> {
    const report:RedReport = {
        alreadyPassing: [], notChecked: [], strays: []
    }
    let stopped = false
    for (const task of file.tasks) {
        if (task.status !== 'pending') continue
        if (stopped || !contextReady(root, file, task)) {
            report.notChecked.push(task.id)
            continue
        }
        const res = await runCheck(
            task.check, root, settings.checkTimeoutMs, signal
        )
        if (res.aborted) {
            report.notChecked.push(task.id)
            stopped = true
            continue
        }
        if (res.exitCode === 0 && !res.timedOut) {
            report.alreadyPassing.push(task.id)
        }
        const strays = dirtyPaths(root)
        if (strays.length > 0) {
            report.strays = strays
            stopped = true
        }
    }
    return report
}

function contextReady (root:string, file:TaskFile, task:Task):boolean {
    if (safeRepoPath(root, task.edit, file.path) === null) return false
    return task.context.every((rel) => {
        const abs = safeRepoPath(root, rel, file.path)
        return abs !== null && existsSync(abs)
    })
}

/**
 * Pending tasks built on the edit file of an escalated task, or of a
 * task that is itself blocked. Tasks are walked in file order.
 */
export function blockedIds (tasks:Task[]):Set<string> {
    const broken = new Set(
        tasks.filter(t => t.status === 'escalated').map(t => norm(t.edit))
    )
    const out = new Set<string>()
    for (const task of tasks) {
        if (task.status !== 'pending') continue
        if (broken.has(norm(task.edit)) ||
            task.context.some(rel => broken.has(norm(rel)))) {
            out.add(task.id)
            broken.add(norm(task.edit))
        }
    }
    return out
}

function norm (rel:string):string {
    return posix.normalize(rel)
}
