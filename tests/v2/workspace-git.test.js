'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { detectGitRepo, createWorktree, removeWorktree, ensureExclude, getGitDiff, withRepoLock } = require('../../app/server/workspace/git');
const { buildInjectedEnv } = require('../../app/server/workspace/env-bridge');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-git-'));
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  fs.mkdirSync(path.join(dir, 'packages', 'app'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'root.txt'), 'root\n');
  fs.writeFileSync(path.join(dir, 'packages', 'app', 'index.js'), 'const x = 1;\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
  return dir;
}

test('worktree creation, subPath-scoped diff, .duorun exclusion, and cleanup work cleanly', async () => {
  const repo = makeTempRepo();
  const wtRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-wt-'));
  const wtDir = path.join(wtRoot, 'wt1');
  try {
    const info = await detectGitRepo(path.join(repo, 'packages', 'app'));
    assert.equal(info.isGit, true);
    assert.equal(info.subPath, 'packages/app');

    await createWorktree(info.repoRoot, 'duorun/test01', wtDir);
    await ensureExclude(wtDir, ['.duorun/']);
    fs.mkdirSync(path.join(wtDir, '.duorun'), { recursive: true });
    fs.writeFileSync(path.join(wtDir, '.duorun', 'handoff.md'), 'internal');
    fs.writeFileSync(path.join(wtDir, 'root.txt'), 'outside-subpath\n');
    fs.writeFileSync(path.join(wtDir, 'packages', 'app', 'index.js'), 'const x = 2;\n');
    fs.writeFileSync(path.join(wtDir, 'packages', 'app', 'new.js'), 'export default 1;\n');

    const diff = await getGitDiff(wtDir, 'packages/app');
    const paths = diff.files.map((f) => f.path).sort();
    assert.deepEqual(paths, ['index.js', 'new.js']);
    assert.match(diff.files.find((f) => f.path === 'index.js').patch, /\+const x = 2;/);
    assert.equal(diff.summary.total, 2);

    await removeWorktree(info.repoRoot, wtDir, 'duorun/test01');
    assert.equal(fs.existsSync(wtDir), false);
  } finally {
    fs.rmSync(wtRoot, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('withRepoLock serializes concurrent critical sections on the same repo', async () => {
  const order = [];
  await Promise.all([
    withRepoLock('repo-a', async () => { order.push('1-start'); await new Promise((r) => setTimeout(r, 40)); order.push('1-end'); }),
    withRepoLock('repo-a', async () => { order.push('2-start'); order.push('2-end'); }),
  ]);
  assert.deepEqual(order, ['1-start', '1-end', '2-start', '2-end']);
});

test('buildInjectedEnv injects existing node_modules and .venv without mutating source', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-env-'));
  try {
    fs.mkdirSync(path.join(src, 'node_modules', '.bin'), { recursive: true });
    fs.mkdirSync(path.join(src, '.venv', 'Scripts'), { recursive: true });
    const env = buildInjectedEnv(src, { PATH: 'C:\\Windows\\System32' });
    assert.ok(env.NODE_PATH.includes(path.join(src, 'node_modules')));
    assert.ok(env.PATH.includes(path.join(src, '.venv', 'Scripts')));
    assert.equal(env.VIRTUAL_ENV, path.join(src, '.venv'));
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
  }
});
