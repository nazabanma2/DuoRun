'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildAgyArgs, buildCodexArgs, buildSystemPrompt } = require('../../app/server/providers/permissions');

test('agy maps research/review to --mode=plan with deny list and dev to --mode=auto --sandbox', () => {
  const res = buildAgyArgs({ prompt: 'hi', workDir: 'C:\\wt', mode: 'research', allowMcp: false, threadId: 'conv-1' });
  assert.ok(res.args.includes('--mode=plan'));
  assert.ok(res.args.includes('--sandbox'));
  assert.ok(res.args.includes('--resume'));
  assert.ok(res.args.includes('conv-1'));
  const settings = JSON.parse(res.args[res.args.indexOf('--settings') + 1]);
  assert.ok(settings.permissions.deny.includes('mcp'));
  assert.ok(settings.permissions.deny.includes('write_to_file'));
  assert.ok(settings.permissions.deny.includes('run_command'));

  const dev = buildAgyArgs({ prompt: 'fix', workDir: 'C:\\wt', mode: 'dev', allowMcp: true, effort: 'high' });
  assert.ok(dev.args.includes('--mode=auto'));
  assert.ok(dev.args.includes('--sandbox'));
  assert.ok(dev.args.includes('--effort'));
  assert.ok(!dev.args.includes('--settings'));
});

test('codex maps read-only/workspace-write, resume, images, MCP block, and soft-degrades network flag', () => {
  const r = buildCodexArgs({
    prompt: 'check', workDir: 'C:\\wt', mode: 'research', allowMcp: false,
    attachments: [{ absPath: 'C:\\wt\\.duorun\\attachments\\a.png', relPath: '.duorun/attachments/a.png', isImage: true }],
  }, { supportsNetworkToggle: false, supportsMcpConfig: true });
  assert.ok(r.args.includes('read-only'));
  assert.ok(r.args.includes('mcp_servers={}'));
  assert.ok(r.args.includes('-i'));
  assert.ok(!r.args.includes('--ephemeral'));

  const dev = buildCodexArgs({
    prompt: 'build', workDir: 'C:\\wt', mode: 'dev', allowMcp: false, allowInstall: true, threadId: 'thr-9',
  }, { supportsNetworkToggle: false, supportsMcpConfig: true });
  assert.ok(dev.args.includes('workspace-write'));
  assert.ok(dev.args.includes('resume'));
  assert.ok(dev.args.includes('thr-9'));
  assert.equal(dev.warnings.length, 1);

  assert.throws(() => buildCodexArgs({ prompt: 'x', workDir: 'C:\\wt', mode: 'research', allowMcp: false }, { supportsReadOnly: false }), /只读/);
});

test('system prompt omits 1500-char cap and reflects allowInstall and handoffFileRel', () => {
  const p = buildSystemPrompt({ prompt: 'x', workDir: 'C:\\wt', mode: 'dev', allowInstall: true, handoffFileRel: '.duorun/handoff.md' });
  assert.doesNotMatch(p, /限 1500 字/);
  assert.match(p, /\.duorun\/handoff\.md/);
  assert.match(p, /允许在当前工作区内按需安装依赖/);

  const direct = buildSystemPrompt({
    prompt: '生成图', workDir: 'C:\\proj', mode: 'dev', workspaceType: 'direct',
    attachments: [{ name: 'note.md', inlineText: '重要说明' }],
  });
  assert.match(direct, /当前绑定的项目目录内编辑/);
  assert.match(direct, /未经用户明确要求禁止提交/);
  assert.doesNotMatch(direct, /禁止改动原项目/);
  assert.match(direct, /附件 note\.md 内容：\n重要说明/);
});
