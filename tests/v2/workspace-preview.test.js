'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');
const { applyChangesToSource } = require('../../app/server/workspace/apply-engine');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'duorun-preview-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const sourceDir = path.join(root,'source'), backupsRoot = path.join(root,'backups');
  fs.mkdirSync(sourceDir);
  const name = '信件 1.txt', source = path.join(sourceDir,name);
  fs.writeFileSync(source,'before\n');
  const wm = createWorkspaceManager({workspacesDir:path.join(root,'ws')});
  const ws = await wm.provision({sessionId:'preview',sourceDir});
  const work = path.join(ws.workDir,name);
  fs.writeFileSync(work,'updated\n');
  const review = (opts={}) => wm.getDiff(ws,{preview:true,...opts});
  const apply = previewId => wm.apply(ws,{files:[name],backupsRoot,previewId});
  return {wm,ws,source,work,sourceDir,backupsRoot,name,review,apply};
}

test('expanding a file cannot rebind an existing preview to a manual edit', async t => {
  const {wm,source,backupsRoot,name,review,apply} = await fixture(t);
  const {previewId} = await review();
  fs.writeFileSync(source,'manual\n');
  await assert.rejects(review({file:name,previewId}), {status:409});
  await assert.rejects(review({file:name}), /重新/);
  await assert.rejects(apply(previewId), /重新/);
  assert.equal(fs.readFileSync(source,'utf8'),'manual\n');
  assert.deepEqual(wm.listBackups(backupsRoot),[]);
  const next = await review();
  await assert.rejects(review({file:name,previewId}), {status:409});
  await assert.rejects(apply(previewId), /重新/);
  await assert.rejects(apply(), /重新/);
  await apply(next.previewId);
  assert.equal(fs.readFileSync(source,'utf8'),'updated\n');
});

test('reviewing large files requires opening the unchanged file under the current preview', async t => {
  const {name,work,review,apply} = await fixture(t);
  await assert.rejects(apply(), /重新/);
  const {previewId,files} = await review({maxInlineBytes:2});
  assert.ok(files[0].tooLarge);
  await assert.rejects(apply(previewId), /重新/);
  const opened = await review({file:name,previewId,maxInlineBytes:2});
  assert.equal(opened.previewId,previewId);
  assert.match(opened.files[0].patch,/\+updated/);
  fs.writeFileSync(work,'changed again\n');
  await assert.rejects(review({file:name,previewId}), {status:409});
  await assert.rejects(apply(previewId), /重新/);
  fs.writeFileSync(work,'updated\n');
  await apply(previewId);
  await assert.rejects(review({file:name,previewId}), {status:409});
});

test('a discarded preview cannot be revived by a delayed comparison', async t => {
  const {wm,ws,review,apply} = await fixture(t);
  const pending = review();
  await wm.cleanup(ws,{mode:'keep'});
  await assert.rejects(pending, {status:409});
  await assert.rejects(apply(), /重新/);
});

test('worktree bytes are rechecked after asynchronous apply verification', async t => {
  const {sourceDir,source,work,ws,name,backupsRoot} = await fixture(t);
  await assert.rejects(applyChangesToSource({sourceDir,workDir:ws.workDir,files:[name],backupsRoot}),/预览/);
  await assert.rejects(applyChangesToSource({sourceDir,workDir:ws.workDir,files:[name],backupsRoot,
    async verify() { fs.writeFileSync(work,'changed while waiting\n'); }
  }), /变化/);
  assert.equal(fs.readFileSync(source,'utf8'),'before\n');
  assert.equal(fs.existsSync(backupsRoot),false);
});
