'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCopyWorkspace, initLocalGitBaseline, removeCopyWorkspace } = require('../../app/server/workspace/copy-store');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');
const { getGitDiff } = require('../../app/server/workspace/git');

test('copy-store copies allowed files, skips secrets, and initializes local git diff baseline', async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-csrc-'));
  const dstRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-cdst-'));
  const dst = path.join(dstRoot, 'project');
  try {
    fs.writeFileSync(path.join(src, 'app.js'), 'console.log(1);\n');
    fs.writeFileSync(path.join(src, '.env'), 'SECRET=1\n');
    fs.mkdirSync(dst);
    const info = await createCopyWorkspace(src, dst);
    assert.equal(info.files, 1);
    assert.ok(info.skipped.includes('.env'));
    const base = await initLocalGitBaseline(dst);
    assert.equal(base.hasGitBaseline, true);
    fs.writeFileSync(path.join(dst, 'app.js'), 'console.log(2);\n');
    const diff = await getGitDiff(dst);
    assert.equal(diff.files.length, 1);
    assert.equal(diff.files[0].path, 'app.js');
    await assert.rejects(removeCopyWorkspace(dst),/越界/);
    await removeCopyWorkspace(dst,dstRoot);
    assert.equal(fs.existsSync(dst), false);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dstRoot, { recursive: true, force: true });
  }
});

test('empty workspace skips git init while preserving added-file inline diff, line counts, redaction, binary and large-file handling', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-empty-'));
  try {
    const wm = createWorkspaceManager({ workspacesDir: root });
    const ws = await wm.provision({ sessionId: 'empty123456' });
    assert.equal(ws.type, 'empty');
    assert.equal(ws.hasGitBaseline, false);
    assert.equal(fs.existsSync(path.join(ws.workDir, '.git')), false);

    // Internal handoff file must never leak into diff
    wm.syncInternalFile(ws, 'handoff.md', '# internal\n');
    fs.writeFileSync(path.join(ws.workDir, 'note.txt'), 'hello\nAuthorization: Bearer sk-FAKE_SECRET_TOKEN_999\n');
    fs.writeFileSync(path.join(ws.workDir, 'img.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    fs.writeFileSync(path.join(ws.workDir, 'big.txt'), 'line\n'.repeat(40));

    const names = await wm.getDiff(ws, { namesOnly: true });
    assert.equal(names.summary.total, 3);
    assert.ok(names.files.every((f) => !f.path.startsWith('.duorun')));

    const diff = await wm.getDiff(ws, { maxInlineBytes: 160 });
    const note = diff.files.find((f) => f.path === 'note.txt');
    assert.equal(note.status, 'A');
    assert.equal(note.additions, 2);
    assert.equal(note.tooLarge, false);
    assert.equal(note.unavailable, undefined);
    assert.match(note.patch, /\+hello/);
    assert.doesNotMatch(note.patch, /FAKE_SECRET_TOKEN_999/);

    const bin = diff.files.find((f) => f.path === 'img.bin');
    assert.equal(bin.binary, true);
    assert.equal(bin.patch, '');

    const big = diff.files.find((f) => f.path === 'big.txt');
    assert.equal(big.tooLarge, true);
    assert.equal(big.patch, '');

    const expanded = await wm.getDiff(ws, { file: 'big.txt', maxInlineBytes: 160 });
    assert.equal(expanded.files.length, 1);
    assert.equal(expanded.files[0].additions, 40);
    assert.match(expanded.files[0].patch, /\+line/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
