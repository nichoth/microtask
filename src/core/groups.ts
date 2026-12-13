/**
 * The child-group registry: every process group the runner owns.
 * The exit hook is installed once, on first use. It runs synchronously
 * (nothing asynchronous runs during process exit) and sends SIGKILL to
 * every group still registered.
 */
import { readFileSync } from 'node:fs'

const groups = new Set<number>()
const files = new Set<string>()
let hooked = false

function kill (pgid:number):void {
    try {
        process.kill(-pgid, 'SIGKILL')
    } catch { /* group already gone */ }
}

/**
 * Kill the groups a groups file records as started and not finished.
 * Lines are `start <pgid>` or `end <pgid>`. Other lines, such as one cut
 * short by a kill, are skipped. An id of 1 or less is never used, since
 * it is negated and passed to kill.
 */
export function killRecorded (file:string):void {
    let text:string
    try {
        text = readFileSync(file, 'utf8')
    } catch {
        return
    }
    const running = new Set<number>()
    for (const line of text.split('\n')) {
        const m = /^(start|end) ([0-9]+)$/.exec(line)
        if (m === null) continue
        const id = Number(m[2])
        if (!Number.isSafeInteger(id) || id <= 1) continue
        if (m[1] === 'start') running.add(id)
        else running.delete(id)
    }
    for (const id of running) kill(id)
}

function killAll ():void {
    for (const pgid of groups) kill(pgid)
    groups.clear()
    // Read after the leaders are dead, so no new check can start
    for (const file of files) killRecorded(file)
    files.clear()
}

export interface GroupHandle {
    /** The group is finished. Stop tracking it. */
    done:() => void
}

/** Track a process group, by the pid of its leader. */
export function addGroup (pgid:number):GroupHandle {
    if (!hooked) {
        hooked = true
        process.on('exit', killAll)
    }
    groups.add(pgid)
    return { done: () => { groups.delete(pgid) } }
}

/**
 * Track a groups file, written by checks the runner does not spawn. At
 * exit the groups it records as running are killed, after the registered
 * groups (which include the process that writes it).
 */
export function addGroupsFile (path:string):GroupHandle {
    if (!hooked) {
        hooked = true
        process.on('exit', killAll)
    }
    files.add(path)
    return { done: () => { files.delete(path) } }
}
