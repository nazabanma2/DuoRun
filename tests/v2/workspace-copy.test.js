'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCopyWorkspace, initLocalGitBaseline, removeCopyWorkspace } = require('../../app/server/workspace/copy-store');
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
