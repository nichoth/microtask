export type RunnerName = 'microtask'|'minitask'
export type TaskStatus = 'pending'|'done'|'escalated'

export interface Task {
    id:string
    goal:string
    edit:string          // repo-relative
    context:string[]     // repo-relative, [] when absent
    check:string
    status:TaskStatus    // 'pending' when absent in the file
}

export interface FileOptions {
    attempts?:number
    temperature?:number
    maxTokens?:number
    timeout?:number        // seconds
    checkTimeout?:number   // seconds
    promptBudget?:number   // tokens
    extraBody?:Record<string, unknown>
    thinking?:string
    turns?:number
}

export interface TaskFile {
    path:string            // absolute
    tasks:Task[]
    options:FileOptions
}

export interface Settings {
    attempts:number
    temperature:number
    maxTokens:number
    timeoutMs:number
    checkTimeoutMs:number
    promptBudget:number
    extraBody:Record<string, unknown>
    thinking:string|null
    turns:number
}

export interface Device { baseUrl:string, apiKey:string }

export interface FileSnap { path:string, content:string|null }
export interface LastFailure { code:string|null, output:string }
export interface PromptParts {
    goal:string
    edit:FileSnap
    context:FileSnap[]
    last:LastFailure|null
}

export type WorkerKind =
    'finished'|'format-error'|'timeout'|'harness-error'|'device-error'
export type SessionEnd = 'stop'|'turn-cap'|'timeout'|'harness-error'

export interface AttemptStats {
    seconds:number
    outputTokens:number|null
    turns?:number
    sessionEnd?:SessionEnd
    runChecks?:number
}

export interface WorkerResult {
    kind:WorkerKind
    stats:AttemptStats
    message:string
}

/**
 * What a running attempt is doing, for the status line. A field left
 * out keeps its last value.
 */
export interface Progress {
    turn?:number
    runChecks?:number
    activity?:string
}

/** Shows the running attempt. Supplied only when there is a terminal. */
export interface StatusSink {
    begin(task:string, attempt:number):void
    update(p:Progress):void
    end():void
}

export interface WorkerInput {
    root:string
    task:Task
    parts:PromptParts
    model:string
    device:Device
    settings:Settings
    signal:AbortSignal
    progress?:(p:Progress) => void
}

export interface Worker {
    runner:RunnerName
    attempt(input:WorkerInput):Promise<WorkerResult>
}

export type LogReason =
    WorkerKind|'check-failed'|'stray-files'|'unreadable'|'over-budget'|
    'unchanged'

export interface LogRecord {
    time:string
    runner:RunnerName
    task:string
    feature?:string
    attempt:number
    seconds:number
    outputTokens:number|null
    tokensPerSecond:number|null
    result:'pass'|'fail'|'device-error'|'over-budget'|'harness-error'
    reason:LogReason
    checkExit:number|null
    turns?:number
    sessionEnd?:SessionEnd
    runChecks?:number
}
