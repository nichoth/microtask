import { test } from '@substrate-system/tapzero'
import {
    existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync,
    writeFileSync, chmodSync
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeRepo } from './helpers/repo.js'
import { safeRepoPath } from '../src/core/paths.js'
import {
    commitPaths, dirtyPaths, isIgnored, repoRoot
} from '../src/core/git.js'
import { runCheck } from '../src/core/check.js'
import {
    beginAttempt, endAttempt, recoverCrashed, restoreFile
} from '../src/core/attempt.js'

function gitOut (cwd:string, ...args:string[]):string {
    return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

function alive (pid:number):boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

test('safeRepoPath rejects escapes', (t) => {
    const root = makeRepo({ 'src/a.ts': 'x' })
    const outside = mkdtempSync(join(tmpdir(), 'mr-out-'))
    symlinkSync(outside, join(root, 'link'))
    const taskFile = join(root, 'microtask.tasks.json')
    const check = (rel:string) => safeRepoPath(root, rel, taskFile)

    t.equal(check('../x'), null, 'parent escape')
    t.equal(check('/etc/x'), null, 'absolute')
    t.equal(check('.git/config'), null, 'git dir')
    t.equal(check('.microtask/log.jsonl'), null, 'state dir')
    t.equal(check('microtask.tasks.json'), null, 'task file')
    t.equal(check('link/x'), null, 'symlinked parent')
    symlinkSync(join(root, 'nonexistent-target'), join(root, 'dang'))
    t.equal(check('dang'), null, 'dangling link')
    t.equal(check('dang/x'), null, 'under dangling link')
    t.equal(check('.GIT/hooks/pre-commit'), null, 'git dir, other case')
    t.equal(check('.MicroTask/x'), null, 'state dir, other case')
    t.equal(check('MICROTASK.tasks.json'), null, 'task file, other case')
    t.equal(check(''), null, 'empty')
    t.equal(check('.'), null, 'root itself')
    t.equal(check('src/a.ts'), join(root, 'src/a.ts'), 'good path')
})

test('dirtyPaths ignores .microtask', (t) => {
    const root = makeRepo({ 'a.txt': 'a' })
    mkdirSync(join(root, '.microtask'))
    writeFileSync(join(root, '.microtask/a'), 'x')
    writeFileSync(join(root, 'b.txt'), 'b')
    t.deepEqual(dirtyPaths(root), ['b.txt'])
    t.equal(repoRoot(join(root, '.microtask')), root, 'repoRoot')
})

test('repoRoot throws outside a repo', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'mr-norepo-'))
    let threw = false
    try {
        repoRoot(dir)
    } catch {
        threw = true
    }
    t.ok(threw)
})

test('commitPaths commits only named paths', (t) => {
    const root = makeRepo({ seed: 's' })
    writeFileSync(join(root, 'a'), 'a')
    writeFileSync(join(root, 'b'), 'b')
    const res = commitPaths(root, ['a'], 'add a')
    t.ok(res.ok, 'ok')
    t.deepEqual(dirtyPaths(root), ['b'], 'b still dirty')
    t.equal(gitOut(root, 'show', '--name-only', '--format=', 'HEAD').trim(),
        'a', 'only a committed')
})

test('isIgnored matches ignore rules, tracked or not', (t) => {
    const root = makeRepo({
        '.gitignore': 'tmp/\nsome/*\n!some/kept/\n',
        'tmp/kept': 'k',
        'some/kept/a': 'a'
    })
    gitOut(root, 'add', '-f', 'tmp/kept')
    gitOut(root, 'commit', '-q', '-m', 'force-add')
    writeFileSync(join(root, 'tmp/new'), 'n')
    t.equal(isIgnored(root, 'tmp/new'), true, 'ignored, untracked')
    t.equal(isIgnored(root, 'tmp/missing'), true, 'ignored, missing')
    t.equal(isIgnored(root, 'tmp/kept'), true, 'ignored but tracked')
    t.equal(isIgnored(root, 'some/other'), true, 'ignored by glob')
    t.equal(isIgnored(root, 'some/kept/a'), false, 'negated')
    t.equal(isIgnored(root, 'other'), false, 'not ignored')
})

test('commitPaths reports a rejecting hook', (t) => {
    const root = makeRepo({ seed: 's' })
    const hook = join(root, '.git/hooks/pre-commit')
    writeFileSync(hook, '#!/bin/sh\necho nope\nexit 1\n')
    chmodSync(hook, 0o755)
    writeFileSync(join(root, 'a'), 'a')
    const res = commitPaths(root, ['a'], 'add a')
    t.equal(res.ok, false, 'not ok')
    t.equal(gitOut(root, 'diff', '--cached', '--name-only').trim(), 'a',
        'change stays staged')
})

test('commitPaths force-adds only the forced paths', (t) => {
    const root = makeRepo({ '.gitignore': 'tmp/\n' })
    mkdirSync(join(root, 'tmp'))
    writeFileSync(join(root, 'tmp/a'), 'a')
    writeFileSync(join(root, 'tmp/b'), 'b')

    const refused = commitPaths(root, ['tmp/b'], 'add b', ['tmp/a'])
    t.equal(refused.ok, false, 'an ignored plain path is refused')
    t.equal(!refused.ok && refused.staged, false, 'nothing staged')

    writeFileSync(join(root, 'c'), 'c')
    t.ok(commitPaths(root, ['c'], 'add a and c', ['tmp/a']).ok, 'ok')
    t.equal(gitOut(root, 'show', '--name-only', '--format=', 'HEAD'),
        'c\ntmp/a\n', 'both committed')
})

test('commitPaths says when a failed add left a change staged', (t) => {
    const root = makeRepo({ seed: 's' })
    writeFileSync(join(root, 'a'), 'a')
    const res = commitPaths(root, ['a'], 'add a', ['missing'])
    t.equal(res.ok, false, 'not ok')
    t.equal(!res.ok && res.staged, true, 'a is staged')
    t.equal(gitOut(root, 'diff', '--cached', '--name-only'), 'a\n')
})

test('runCheck passes, fails, times out', async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'mr-check-'))
    const pass = await runCheck('true', cwd, 5000)
    t.equal(pass.exitCode, 0)
    t.equal(pass.timedOut, false)
    const fail = await runCheck('echo hi; echo err >&2; exit 3', cwd, 5000)
    t.equal(fail.exitCode, 3)
    t.ok(fail.output.includes('hi') && fail.output.includes('err'),
        'combined output')
    const slow = await runCheck('sleep 60', cwd, 300)
    t.equal(slow.timedOut, true)
    t.equal(slow.aborted, false)
})

test('runCheck honours an abort signal', async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'mr-check-'))
    const pre = new AbortController()
    pre.abort()
    const early = await runCheck('touch ran', cwd, 5000, pre.signal)
    t.equal(early.aborted, true)
    t.equal(existsSync(join(cwd, 'ran')), false, 'not spawned')

    const ctl = new AbortController()
    setTimeout(() => ctl.abort(), 200)
    const res = await runCheck('sleep 60', cwd, 30000, ctl.signal)
    t.equal(res.aborted, true)
    t.equal(res.timedOut, false)
})

test('runCheck kills the process group', async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'mr-check-'))
    const res = await runCheck(
        'sleep 60 & echo $! > pid; wait', cwd, 300
    )
    t.equal(res.timedOut, true)
    const pid = Number(readFileSync(join(cwd, 'pid'), 'utf8').trim())
    const deadline = Date.now() + 3000
    while (alive(pid) && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 50))
    }
    t.equal(alive(pid), false, 'child is dead')
})

test('attempt round trip', (t) => {
    const root = makeRepo({ 'src/a.ts': 'one\ntwo\n' })
    const rec = beginAttempt(root, 'src/a.ts')
    t.equal(rec.original, 'one\ntwo\n')
    writeFileSync(join(root, 'src/a.ts'), 'changed')
    restoreFile(root, rec)
    t.equal(readFileSync(join(root, 'src/a.ts'), 'utf8'), 'one\ntwo\n')
    endAttempt(root)
    t.equal(existsSync(join(root, '.microtask/attempt.json')), false)

    const fresh = beginAttempt(root, 'src/new.ts')
    t.equal(fresh.original, null)
    writeFileSync(join(root, 'src/new.ts'), 'made')
    restoreFile(root, fresh)
    t.equal(existsSync(join(root, 'src/new.ts')), false)
    endAttempt(root)
})

test('recoverCrashed restores after a crash', (t) => {
    const root = makeRepo({ 'a.ts': 'orig' })
    t.equal(recoverCrashed(root), null, 'nothing to recover')
    beginAttempt(root, 'a.ts')
    writeFileSync(join(root, 'a.ts'), 'broken')
    const rec = recoverCrashed(root)
    t.equal(rec?.edit, 'a.ts')
    t.equal(readFileSync(join(root, 'a.ts'), 'utf8'), 'orig')
    t.equal(recoverCrashed(root), null, 'second call')
})

async function waitDead (pid:number):Promise<boolean> {
    const deadline = Date.now() + 4000
    while (alive(pid) && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 50))
    }
    return !alive(pid)
}

test('runCheck stops children left after a normal exit', async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'mr-check-'))
    const res = await runCheck('sleep 60 & echo $! > pid; exit 0', cwd, 5000)
    t.equal(res.exitCode, 0)
    const pid = Number(readFileSync(join(cwd, 'pid'), 'utf8').trim())
    t.ok(await waitDead(pid), 'leftover child is dead')
})

test('runCheck kills a child that ignores SIGTERM', async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'mr-check-'))
    const res = await runCheck(
        '(trap "" TERM; sleep 60 & echo $! > pid; wait) & wait', cwd, 300
    )
    t.equal(res.timedOut, true)
    const pid = Number(readFileSync(join(cwd, 'pid'), 'utf8').trim())
    t.ok(await waitDead(pid), 'stubborn child is dead')
})

test('recoverCrashed ignores a truncated record', (t) => {
    const root = makeRepo({ 'a.ts': 'orig' })
    mkdirSync(join(root, '.microtask'), { recursive: true })
    const rec = join(root, '.microtask/attempt.json')
    writeFileSync(rec, '{"edit":"a.ts","orig')
    t.equal(recoverCrashed(root), null)
    t.equal(existsSync(rec), false, 'record removed')
    t.equal(readFileSync(join(root, 'a.ts'), 'utf8'), 'orig')
})
