'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isTestCommand, testEvidence } = require('../../app/server/session/evidence');
const { writeHandoffFile, parseStructuredVerdict } = require('../../app/server/session/handoff');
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
