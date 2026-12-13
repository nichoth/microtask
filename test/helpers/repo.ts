import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

function git (cwd:string, ...args:string[]):void {
    execFileSync('git', args, { cwd, stdio: 'pipe' })
}

/**
 * Make a temp git repo with the given files and one commit.
 * Returns the absolute path.
 */
export function makeRepo (files:Record<string, string>):string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mr-repo-')))
    git(dir, 'init', '-q')
    git(dir, 'config', 'user.name', 'Test')
    git(dir, 'config', 'user.email', 'test@example.com')
    git(dir, 'config', 'commit.gpgsign', 'false')
    for (const [rel, content] of Object.entries(files)) {
        const full = join(dir, rel)
        mkdirSync(dirname(full), { recursive: true })
        writeFileSync(full, content)
    }
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'initial')
    return dir
}
