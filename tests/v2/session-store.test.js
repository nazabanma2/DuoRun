'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionStore } = require('../../app/server/session/store');
const { readLegacyHistory } = require('../../app/server/session/legacy-reader');

test('session store persists meta atomically, replays events by seq, and sanitizes attachments', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-store-'));
  try {
    const store = createSessionStore(dir);
    const meta = store.create({ id: 'a'.repeat(32), title: '测试会话', status: 'idle', pendingGate: null, threads: { agy: null, codex: null }, workspace: null });
    assert.equal(store.readMeta(meta.id).title, '测试会话');

    const e1 = store.appendEvent(meta.id, { type: 'user.message', text: 'Bearer sk-1234567890abcdef' });
    const e2 = store.appendEvent(meta.id, { type: 'turn.completed', text: 'done' });
    assert.equal(e1.seq, 1);
    assert.equal(e2.seq, 2);
    assert.doesNotMatch(e1.text, /sk-1234567890abcdef/);
    assert.equal(store.readEvents(meta.id, 1).length, 1);
    assert.equal(store.readEvents(meta.id, 1)[0].seq, 2);

    const att = store.saveAttachment(meta.id, { filename: '../../截 图.png', mime: 'image/png', buffer: Buffer.from('PNGDATA') });
    assert.equal(att.isImage, true);
    assert.doesNotMatch(att.safeName, /\.\.|[\\/]/);
    assert.equal(fs.existsSync(att.absPath), true);
    assert.throws(() => store.saveAttachment(meta.id, { filename: 'big.bin', mime: 'application/octet-stream', buffer: Buffer.alloc(5 * 1024 * 1024 + 1) }), /5 MB/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy-reader lists v1 .duorun-jobs records read-only without mutating files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-leg-'));
  try {
    const jobsDir = path.join(tmp, 'jobs');
    const projectsDir = path.join(tmp, 'projects');
    fs.mkdirSync(jobsDir);
    const id = '1'.repeat(32);
    fs.writeFileSync(path.join(jobsDir, `${id}.json`), JSON.stringify({
      id, created: 1000, input: { task: '旧任务目标' }, view: { phase: '审查通过', dir: '', projectDir: '', changes: { total: 2 } },
    }));
    const list = readLegacyHistory({ jobsDir, projectsDir });
    assert.equal(list.length, 1);
    assert.equal(list[0].title, '旧任务目标');
    assert.equal(list[0].source, 'v1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
