import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * Real path of the nearest existing ancestor plus the missing rest.
 * Returns null on a dangling symlink or any error but "not found".
 */
function nearestRealpath (path:string):string|null {
    let current = path
    const rest:string[] = []
    for (;;) {
        try {
            return join(realpathSync.native(current), ...rest.reverse())
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
                return null
            }
            try {
                lstatSync(current)
                return null  // exists, so a dangling symlink
            } catch { /* really missing, walk up */ }
            const parent = dirname(current)
            if (parent === current) return null
            rest.push(current.slice(parent.length + 1))
            current = parent
        }
    }
}

function insideRoot (root:string, abs:string):string|null {
    const rel = relative(root, abs)
    if (rel === '' || rel === '..' || rel.startsWith('..' + sep) ||
        isAbsolute(rel)) return null
    return rel
}

function isReserved (rel:string):boolean {
    const first = rel.split(sep)[0]
    const lower = first.toLowerCase()
    return lower === '.git' || lower === '.microtask'
}

/**
 * Resolve a repo-relative path to an absolute one, or null when it is
 * unsafe: absolute, outside the root (also through symlinks), inside
 * .git or .microtask, the root itself, or the task file.
 */
export function safeRepoPath (
    root:string,
    rel:string,
    taskFile:string
):string|null {
    if (rel === '' || isAbsolute(rel)) return null
    const abs = resolve(root, rel)
    const lexical = insideRoot(root, abs)
    if (lexical === null || isReserved(lexical)) return null

    const realRoot = realpathSync.native(root)
    const realAbs = nearestRealpath(abs)
    if (realAbs === null) return null
    const real = insideRoot(realRoot, realAbs)
    if (real === null || isReserved(real)) return null

    const task = resolve(taskFile).toLowerCase()
    if (abs.toLowerCase() === task) return null
    const realTask = nearestRealpath(resolve(taskFile))
    if (realTask !== null && realAbs.toLowerCase() ===
        realTask.toLowerCase()) return null
    return abs
}

/**
 * True when any existing part of the repo-relative path, a directory
 * or the file itself, is a symlink. Only parts below the root are
 * looked at, so a root reached through a symlink is fine.
 */
export function hasSymlinkInPath (root:string, rel:string):boolean {
    let current = root
    for (const part of rel.split(/[\\/]/)) {
        if (part === '' || part === '.') continue
        current = join(current, part)
        try {
            if (lstatSync(current).isSymbolicLink()) return true
        } catch {
            return false  // missing, so nothing deeper exists
        }
    }
    return false
}
