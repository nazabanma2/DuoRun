'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isTestCommand, testEvidence } = require('../../app/server/session/evidence');
const { writeHandoffFile, syncSessionAttachments, parseStructuredVerdict } = require('../../app/server/session/handoff');
const { createSessionStore } = require('../../app/server/session/store');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');

test('evidence checks real test runs and rejects fake listings', () => {
  assert.equal(isTestCommand('node --test tests/a.test.js'), true);
  assert.equal(isTestCommand('Test-Path ./a.js'), false);
  assert.equal(testEvidence({ commands: [{ command: 'node --test', code: 0, tail: '3 passed' }] }).passed, true);
  assert.equal(testEvidence({ commands: [{ command: 'node --test', code: 0, tail: '3 passed' }], changedAfterTest: true }).passed, false);
});

test('parseStructuredVerdict supports JSON block, XML verdict tag, and legacy last-line marker', () => {
  assert.equal(parseStructuredVerdict('审查完成\n```json\n{"verdict":"PASS"}\n```'), 'PASS');
  assert.equal(parseStructuredVerdict('存在边界问题\n<verdict>FIX</verdict>'), 'FIX');
  assert.equal(parseStructuredVerdict('全部通过\n**PASS**'), 'PASS');
  assert.equal(parseStructuredVerdict('没有给出明确结论的一段话'), '');
});

test('writeHandoffFile writes full untruncated context under .duorun/handoff.md excluded from diff', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-ho-'));
  try {
    const mgr = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
    const ws = await mgr.provision({ sessionId: 'abcd1234' });
    const longPlan = '步骤详情\n' + 'A'.repeat(6000);
    const out = writeHandoffFile(mgr, ws, { title: '演示', planText: longPlan, recentMessages: [{ who: 'user', text: '需求' }] });
    assert.equal(out.relPath, '.duorun/handoff.md');
    const written = fs.readFileSync(path.join(ws.workDir, out.relPath), 'utf8');
    assert.ok(written.includes('A'.repeat(6000)));
    const diff = await mgr.getDiff(ws);
    assert.equal(diff.summary.total, 0);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('direct workspace inlines handoff and small text attachments without polluting sourceDir, while writing image attachments on demand', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-direct-ho-'));
  try {
    const sourceDir = path.join(base, 'user-folder');
    fs.mkdirSync(sourceDir);
    const mgr = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
    const store = createSessionStore(path.join(base, 'sessions'));
    const sid = 'a'.repeat(32);
    const ws = await mgr.provision({ sessionId: sid, sourceDir, workspaceMode: 'direct' });
    store.create({ id: sid, title: '直连测试', workspace: ws, status: 'idle', threads: {}, pendingGate: null });

    const out = writeHandoffFile(mgr, ws, { title: '直连', planText: '方案正文', recentMessages: [{ who: 'user', text: '生成图片' }] });
    assert.equal(out.relPath, '');
    assert.match(out.summary, /方案正文/);
    assert.equal(fs.existsSync(path.join(sourceDir, '.duorun')), false);

    const txt = store.saveAttachment(sid, { filename: 'note.md', mime: 'text/markdown', buffer: Buffer.from('hello world') });
    const syncedTxt = syncSessionAttachments(mgr, ws, store, sid, [txt.id]);
    assert.equal(syncedTxt[0].inlineText, 'hello world');
    assert.equal(syncedTxt[0].relPath, '');
    assert.equal(fs.existsSync(path.join(sourceDir, '.duorun')), false);

    const img = store.saveAttachment(sid, { filename: 'ref.png', mime: 'image/png', buffer: Buffer.from([137, 80, 78, 71]) });
    const syncedImg = syncSessionAttachments(mgr, ws, store, sid, [img.id]);
    assert.match(syncedImg[0].relPath, /^\.duorun\/attachments\//);
    assert.equal(fs.existsSync(syncedImg[0].absPath), true);
    assert.ok(syncedImg[0].absPath.startsWith(fs.realpathSync(sourceDir)));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('writeHandoffFile marks incremental handoff and trims oldest messages under maxChars without breaking surrogate pairs', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-inc-ho-'));
  try {
    const mgr = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
    const ws = await mgr.provision({ sessionId: 'c'.repeat(32) });
    const out = writeHandoffFile(mgr, ws, {
      title: '增量裁剪',
      planText: '核心方案内容',
      diffSummary: 'M app.js',
      incremental: true,
      maxChars: 240,
      recentMessages: [
        { who: 'user', text: '很早的第一条消息_' + 'X'.repeat(180) },
        { who: 'agy', text: '很早的回复_' + 'Y'.repeat(180) },
        { who: 'user', text: '最新一条关键消息🚀完成' },
      ],
    });
    assert.match(out.summary, /增量交接记录/);
    const written = fs.readFileSync(path.join(ws.workDir, out.relPath), 'utf8');
    assert.match(written, /核心方案内容/);
    assert.match(written, /M app\.js/);
    assert.match(written, /最新一条关键消息🚀完成/);
    assert.match(written, /更早的 2 条历史消息已省略以节省额度/);
    assert.doesNotMatch(written, /很早的第一条消息/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
