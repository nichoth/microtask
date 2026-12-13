import type { FileOptions, RunnerName, Settings } from './types.js'

export interface FlagOverrides {
    attempts?:number
    timeout?:number   // seconds
    turns?:number
}

export function defaultSettings (runner:RunnerName):Settings {
    const mini = runner === 'minitask'
    return {
        attempts: mini ? 2 : 3,
        temperature: 0.2,
        maxTokens: 16384,
        timeoutMs: mini ? 900000 : 600000,
        checkTimeoutMs: 120000,
        promptBudget: 6000,
        extraBody: {},
        thinking: null,
        turns: 20
    }
}

export function resolveSettings (
    runner:RunnerName,
    file:FileOptions,
    flags:FlagOverrides
):Settings {
    const base = defaultSettings(runner)
    const timeout = flags.timeout ?? file.timeout
    return {
        attempts: flags.attempts ?? file.attempts ?? base.attempts,
        temperature: file.temperature ?? base.temperature,
        maxTokens: file.maxTokens ?? base.maxTokens,
        timeoutMs: timeout === undefined ? base.timeoutMs : timeout * 1000,
        checkTimeoutMs: file.checkTimeout === undefined ?
            base.checkTimeoutMs :
            file.checkTimeout * 1000,
        promptBudget: file.promptBudget ?? base.promptBudget,
        extraBody: file.extraBody ?? base.extraBody,
        thinking: file.thinking ?? base.thinking,
        turns: flags.turns ?? file.turns ?? base.turns
    }
}
