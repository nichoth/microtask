import { spawnSync } from 'node:child_process'

function git (cwd:string, args:string[]) {
    return spawnSync('git', args, { cwd, encoding: 'utf8' })
}

export function repoRoot (cwd:string):string {
    const res = git(cwd, ['rev-parse', '--show-toplevel'])
    if (res.status !== 0) {
        throw new Error('not a git repository: ' + cwd)
    }
    return res.stdout.trim()
}

/** Repo-relative paths with changes, ignoring .microtask/. */
export function dirtyPaths (root:string):string[] {
    const res = git(root, [
        'status', '--porcelain', '-z', '--untracked-files=all'
    ])
    if (res.status !== 0) {
        throw new Error('git status failed: ' + res.stderr)
    }
    const entries = res.stdout.split('\0').filter(Boolean)
    const out:string[] = []
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        const status = entry.slice(0, 2)
        out.push(entry.slice(3))
        // Renames and copies are followed by the original path
        if (status.includes('R') || status.includes('C')) i++
    }
    return out.filter(p => p !== '.microtask' &&
        !p.startsWith('.microtask/'))
}

/**
 * True when the repo-relative path matches an ignore rule, tracked or
 * not. `git add` refuses a tracked file under an ignored directory too.
 */
export function isIgnored (root:string, rel:string):boolean {
    const res = git(root, ['check-ignore', '-q', '--no-index', '--', rel])
    if (res.status === 0) return true
    if (res.status === 1) return false
    throw new Error('git check-ignore failed: ' + res.stderr)
}

/** True when the index holds a change to any of the paths. */
function isStaged (root:string, paths:string[]):boolean {
    return git(root, ['diff', '--cached', '--quiet', '--', ...paths])
        .status === 1
}

/**
 * Commit the paths, and nothing else. Those in `forced` are added even
 * when git ignores them; an ignored path in `paths` alone is refused.
 */
export function commitPaths (
    root:string,
    paths:string[],
    message:string,
    forced:string[] = []
):{ ok:true }|{ ok:false, output:string, staged:boolean } {
    const all = [...paths, ...forced]
    const fail = (res:ReturnType<typeof git>) => ({
        ok: false as const,
        output: res.stdout + res.stderr,
        staged: isStaged(root, all)
    })

    // `git add` with no paths only prints a hint
    if (paths.length > 0) {
        const add = git(root, ['add', '--', ...paths])
        if (add.status !== 0) return fail(add)
    }
    if (forced.length > 0) {
        const add = git(root, ['add', '-f', '--', ...forced])
        if (add.status !== 0) return fail(add)
    }
    // With paths given, commit takes only those paths from the index
    const commit = git(root, ['commit', '-m', message, '--', ...all])
    if (commit.status !== 0) return fail(commit)
    return { ok: true }
}
