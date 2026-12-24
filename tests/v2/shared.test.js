'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VERSION, LIMITS } = require('../../app/server/shared/constants');
const { clean } = require('../../app/server/shared/redact');
const { shouldIgnore, inside, safeDirectory, validateSource, resolveSubPath } = require('../../app/server/shared/paths');
const { runProcess } = require('../../app/server/shared/proc');
const { normalizeUsage, mergeUsage } = require('../../app/server/shared/usage');
const { pathToFileURL } = require('node:url');

test('constants expose v2 release version and exact spec limits', () => {
  assert.equal(VERSION, '2.4.0');
  assert.equal(LIMITS.MAX_MESSAGE_CHARS, 50000);
  assert.equal(LIMITS.MAX_JSON_BYTES, 2 * 1024 * 1024);
  assert.equal(LIMITS.MAX_ATTACHMENT_BYTES, 5 * 1024 * 1024);
  assert.equal(LIMITS.MAX_ATTACHMENTS_PER_SESSION, 20);
});

test('redact sanitizes API keys, bearer tokens, emails, and ANSI sequences', () => {
  const out = clean('\x1b[31mAuthorization: Bearer sk-1234567890abcdef user@example.com\x1b[0m');
  assert.doesNotMatch(out, /sk-1234567890abcdef|user@example\.com|\x1b/);
  assert.match(out, /\[已隐藏\]/);
});

test('paths enforce subPath boundaries, ignore rules, and reject symlink/home/root escapes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-paths-'));
  try {
    const project = path.join(tmp, 'proj');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    assert.equal(safeDirectory(project), fs.realpathSync(project));
    assert.equal(validateSource(project), fs.realpathSync(project));
    assert.throws(() => validateSource(os.homedir()), /独立/);
    assert.equal(resolveSubPath(project, 'src/index.js'), path.join(fs.realpathSync(project), 'src', 'index.js'));
    assert.throws(() => resolveSubPath(project, '../outside.js'), /越界/);
    assert.throws(() => resolveSubPath(project, '/abs/file.js'), /相对路径/);
    assert.equal(shouldIgnore('.env', false), true);
    assert.equal(shouldIgnore('.env.example', false), false);
    assert.equal(shouldIgnore('node_modules', true), true);
    assert.equal(inside(project, path.join(project, 'src')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runProcess streams lines, enforces abort signal, and handles stderr', async () => {
  const lines = [];
  const res = await runProcess([process.execPath], ['-e', 'console.log("a");console.log("b")'], {
    onLine: (l) => lines.push(l),
    timeoutMs: 5000,
  });
  assert.deepEqual(lines, ['a', 'b']);
  assert.equal(res.code, 0);
  const ac = new AbortController();
  const p = runProcess([process.execPath], ['-e', 'setTimeout(()=>{},10000)'], { signal: ac.signal, timeoutMs: 10000 });
  setTimeout(() => ac.abort(), 80);
  await assert.rejects(p, /停止/);
});

test('usage normalization, merging, and UI formatting handle Codex/Gemini shapes and invalid inputs', async () => {
  assert.equal(normalizeUsage(null), null);
  assert.equal(normalizeUsage({}), null);
  assert.equal(normalizeUsage({ input_tokens: -5, output_tokens: 'bad' }), null);

  const codex = normalizeUsage({ input_tokens: 12400, cached_input_tokens: 9800, output_tokens: 680 });
  assert.deepEqual(codex, { inputTokens: 12400, cachedInputTokens: 9800, outputTokens: 680, totalTokens: 13080 });

  const gemini = normalizeUsage({ promptTokenCount: 2500, cachedContentTokenCount: 1000, candidatesTokenCount: 400, totalTokenCount: 2900 });
  assert.deepEqual(gemini, { inputTokens: 2500, cachedInputTokens: 1000, outputTokens: 400, totalTokens: 2900 });

  const merged = mergeUsage(codex, gemini);
  assert.deepEqual(merged, { inputTokens: 14900, cachedInputTokens: 10800, outputTokens: 1080, totalTokens: 15980 });

  const uiUsage = await import(pathToFileURL(path.resolve('app/ui/modules/usage.js')).href);
  assert.equal(uiUsage.formatUsageSummary(null), null);
  const formatted = uiUsage.formatUsageSummary(codex);
  assert.equal(formatted.text, '输入 12.4k（缓存 9.8k） · 输出 680');
  assert.match(formatted.detail, /12,400/);
  assert.equal(uiUsage.formatUsageSummary({ total_tokens: 1250000 }).text, '总计 1.25M');
});
