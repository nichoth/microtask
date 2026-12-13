import {
    cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync,
    realpathSync, rmSync, statSync, symlinkSync
} from 'node:fs'
import { dirname, join, relative } from 'node:path'

export type SkillResult = {
    name:string
    target:string
    action:'installed'|'linked'|'unchanged'|'replaced'|'conflict'
}

/** Relative paths of every file under `dir`, sorted. */
function files (dir:string):string[] {
    const out:string[] = []
    const walk = (d:string) => {
        for (const entry of readdirSync(d, { withFileTypes: true })) {
            const full = join(d, entry.name)
            if (entry.isDirectory()) walk(full)
            else out.push(relative(dir, full))
        }
    }
    walk(dir)
    return out.sort()
}

function sameTree (a:string, b:string):boolean {
    if (!statSync(b).isDirectory()) return false
    const fa = files(a)
    const fb = files(b)
    if (fa.length !== fb.length) return false
    return fa.every((f, i) => f === fb[i] &&
        readFileSync(join(a, f)).equals(readFileSync(join(b, f))))
}

/**
 * Copy each skill directory under `from` into `to`. A skill already in
 * `to` with other content is a conflict, left as it is, unless `force`.
 */
export function installSkills (
    from:string,
    to:string,
    force:boolean
):SkillResult[] {
    const names = readdirSync(from, { withFileTypes: true })
        .filter(e => e.isDirectory())
        .map(e => e.name)
        .sort()
    return names.map(name => {
        const src = join(from, name)
        const target = join(to, name)
        if (!existsSync(target)) {
            cpSync(src, target, { recursive: true })
            return { name, target, action: 'installed' }
        }
        if (sameTree(src, target)) {
            return { name, target, action: 'unchanged' }
        }
        if (!force) return { name, target, action: 'conflict' }
        rmSync(target, { recursive: true, force: true })
        cpSync(src, target, { recursive: true })
        return { name, target, action: 'replaced' }
    })
}

function present (path:string):boolean {
    try {
        lstatSync(path)
        return true
    } catch {
        return false
    }
}

function sameFile (a:string, b:string):boolean {
    try {
        return realpathSync(a) === realpathSync(b)
    } catch {
        return false
    }
}

/**
 * For each installed skill, put a relative symlink to it in `dir`, so an
 * agent that reads only `dir` finds it. A path in `dir` that already
 * resolves to the skill is left as it is, which covers `dir` itself
 * being a link to the skills' directory. Anything else in the way is a
 * conflict, unless `force`.
 */
export function linkSkills (
    skills:SkillResult[],
    dir:string,
    force:boolean
):SkillResult[] {
    return skills.map(({ name, target: skill }) => {
        const target = join(dir, name)
        if (sameFile(target, skill)) {
            return { name, target, action: 'unchanged' }
        }
        const exists = present(target)
        if (exists && !force) return { name, target, action: 'conflict' }
        if (exists) rmSync(target, { recursive: true, force: true })
        mkdirSync(dir, { recursive: true })
        symlinkSync(relative(dirname(target), skill), target, 'dir')
        return { name, target, action: exists ? 'replaced' : 'linked' }
    })
}
