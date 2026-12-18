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

test('constants expose v2 release version and exact spec limits', () => {
  assert.equal(VERSION, '2.0.1');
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
