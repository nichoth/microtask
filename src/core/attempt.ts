import {
    existsSync, mkdirSync, readFileSync, renameSync, rmSync,
    writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'

export interface AttemptRecord {
    edit:string
    original:string|null
}

function recordPath (root:string):string {
    return join(root, '.microtask', 'attempt.json')
}

/** Save the edit file's original content before a worker touches it. */
export function beginAttempt (root:string, edit:string):AttemptRecord {
    const file = join(root, edit)
    const rec:AttemptRecord = {
        edit,
        original: existsSync(file) ? readFileSync(file, 'utf8') : null
    }
    mkdirSync(dirname(recordPath(root)), { recursive: true })
    const tmp = recordPath(root) + '.tmp'
    writeFileSync(tmp, JSON.stringify(rec))
    renameSync(tmp, recordPath(root))
    return rec
}

export function restoreFile (root:string, rec:AttemptRecord):void {
    const file = join(root, rec.edit)
    if (rec.original === null) {
        rmSync(file, { force: true })
    } else if (readCurrent(file) !== rec.original) {
        // Writing the same content can fail, as for a read-only file
        writeFileSync(file, rec.original)
    }
}

function readCurrent (file:string):string|null {
    try {
        return readFileSync(file, 'utf8')
    } catch {
        return null
    }
}

export function endAttempt (root:string):void {
    rmSync(recordPath(root), { force: true })
}

/** Restore the file from a crashed run's record, if there is one. */
export function recoverCrashed (root:string):AttemptRecord|null {
    if (!existsSync(recordPath(root))) return null
    let rec:AttemptRecord
    try {
        rec = JSON.parse(readFileSync(recordPath(root), 'utf8'))
        if (typeof rec.edit !== 'string') throw new Error('bad record')
    } catch {
        // A crash mid-write: nothing trustworthy to restore
        endAttempt(root)
        return null
    }
    restoreFile(root, rec)
    endAttempt(root)
    return rec
}
