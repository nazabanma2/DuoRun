'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');

test('provision worktree, apply selected files to source working tree without git commit, and safely rollback', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-mgr-'));
  const repo = path.join(base, 'repo');
  const workspacesDir = path.join(base, 'workspaces');
  const backupsRoot = path.join(base, 'backups');
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
  execFileSync('git', ['init'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 't@local'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: repo });
  fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'v1\n');
  fs.writeFileSync(path.join(repo, 'sub', 'del.txt'), 'gone\n');
  execFileSync('git', ['add', '-A'], { cwd: repo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });
  const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

  try {
    const mgr = createWorkspaceManager({ workspacesDir });
    const ws = await mgr.provision({ sessionId: 'sess1234', sourceDir: path.join(repo, 'sub') });
    assert.equal(ws.type, 'worktree');
    assert.equal(ws.subPath, 'sub');

    fs.writeFileSync(path.join(ws.workDir, 'a.txt'), 'v2\n');
    fs.writeFileSync(path.join(ws.workDir, 'added.txt'), 'hi\n');
    fs.unlinkSync(path.join(ws.workDir, 'del.txt'));

    const applied = await mgr.apply(ws, { files: ['a.txt', 'added.txt', 'del.txt'], backupsRoot });
    assert.equal(applied.applied.length, 3);
    assert.equal(fs.readFileSync(path.join(repo, 'sub', 'a.txt'), 'utf8'), 'v2\n');
    assert.equal(fs.existsSync(path.join(repo, 'sub', 'added.txt')), true);
    assert.equal(fs.existsSync(path.join(repo, 'sub', 'del.txt')), false);
    // Must NOT auto-commit to source repo and MUST keep worktree intact!
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(), headBefore);
    assert.equal(fs.existsSync(ws.workDir), true);

    // Manual edit after apply must block rollback safely with conflict list
    fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'manual-user-edit\n');
    const blocked = await mgr.rollback(ws, { backupsRoot });
    assert.equal(blocked.ok, false);
    assert.deepEqual(blocked.conflicts, ['a.txt']);
    assert.equal(fs.readFileSync(path.join(repo, 'sub', 'a.txt'), 'utf8'), 'manual-user-edit\n');

    // Revert manual edit -> rollback succeeds atomically
    fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'v2\n');
    const rolled = await mgr.rollback(ws, { backupsRoot });
    assert.equal(rolled.ok, true);
    assert.equal(fs.readFileSync(path.join(repo, 'sub', 'a.txt'), 'utf8'), 'v1\n');
    assert.equal(fs.existsSync(path.join(repo, 'sub', 'added.txt')), false);
    assert.equal(fs.readFileSync(path.join(repo, 'sub', 'del.txt'), 'utf8'), 'gone\n');

    // Cleanup keep vs delete
    await mgr.cleanup(ws, { mode: 'keep' });
    assert.equal(fs.existsSync(ws.workDir), true);
    await mgr.cleanup(ws, { mode: 'delete' });
    assert.equal(fs.existsSync(ws.workDir), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('copy refuses traversal, hardlinks, junctions and stale concurrent previews', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'duorun-boundary-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const sourceDir = path.join(root,'src');
  fs.mkdirSync(sourceDir);
  const original = path.join(sourceDir,'original.txt');
  fs.writeFileSync(original,'before');
  const mgr = createWorkspaceManager({workspacesDir:path.join(root,'work')});
  const ws = await mgr.provision({sessionId:'one',sourceDir});
  const backupsRoot = path.join(root,'backups');
  const apply = (...files) => mgr.apply(ws,{files,backupsRoot,requirePreview:true});
  const changed = path.join(ws.workDir,'original.txt');
  fs.writeFileSync(changed,'after');
  await mgr.getDiff(ws,{preview:true});
  await assert.rejects(apply('../original.txt'));
  await assert.rejects(apply('.duorun/handoff.md'));
  fs.linkSync(original,path.join(sourceDir,'alias'));
  await assert.rejects(apply('original.txt'),/链接/);
  fs.unlinkSync(path.join(sourceDir,'alias'));
  fs.symlinkSync(sourceDir,path.join(ws.workDir,'link'),'junction');
  await assert.rejects(apply('link/original.txt'),/链接/);
  fs.writeFileSync(original,'human');
  await assert.rejects(apply('original.txt'),/重新/);
  assert.equal(fs.readFileSync(original,'utf8'),'human');
  assert.deepEqual(mgr.listBackups(backupsRoot),[]);
  fs.writeFileSync(original,'before');
  const results = await Promise.allSettled([apply('original.txt'),apply('original.txt')]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length,1);
  assert.equal(mgr.listBackups(backupsRoot).length,1);
});
