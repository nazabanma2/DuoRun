'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createSessionStore } = require('../../app/server/session/store');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');
const { createProviderRegistry } = require('../../app/server/providers/registry');
const { createMockProvider } = require('../../app/server/providers/mock-provider');
const { createSessionManager } = require('../../app/server/session/manager');
const { createHttpServer } = require('../../app/server/http/server');

test('end-to-end HTTP v2 lifecycle: create session, upload 5MB-capable attachment, stream SSE turn, inspect diff, apply & rollback', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-http-'));
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 't@local'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: repo });
  fs.writeFileSync(path.join(repo, 'hello.js'), 'module.exports = 1;\n');
  execFileSync('git', ['add', '-A'], { cwd: repo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });

  const token = 'f'.repeat(48);
  const store = createSessionStore(path.join(base, 'sessions'));
  const wm = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
  const reg = createProviderRegistry({
    providers: {
      agy: createMockProvider('agy'),
      codex: createMockProvider('codex', (req, emit) => {
        fs.writeFileSync(path.join(req.workDir, 'hello.js'), 'module.exports = 2;\n');
        emit({ type: 'text.delta', delta: '已更新' });
        return { text: '已更新 hello.js', threadId: 'c1', commands: [], usage: null, changedAfterTest: false, warnings: [] };
      }),
    },
  });
  const sm = createSessionManager({ store, registry: reg, workspaceManager: wm });
  const server = createHttpServer({ token, offline: true, uiDir: path.join(__dirname, '../../app/ui'), sessionManager: sm, providerRegistry: reg, workspaceManager: wm });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { 'X-DuoRun': token, Origin: origin, 'Content-Type': 'application/json' };

  try {
    // Unauthorized request must return 403; static traversal must fail with 403/404; vendored Motion ESM is served cleanly
    assert.equal((await fetch(`${origin}/api/health`)).status, 403);
    assert.ok([403, 404].includes((await fetch(`${origin}/modules/../../server/index.js`)).status));
    assert.ok([403, 404].includes((await fetch(`${origin}/vendor/../server/index.js`)).status));
    const motionRes = await fetch(`${origin}/vendor/motion.js`);
    assert.equal(motionRes.status, 200);
    assert.match(motionRes.headers.get('content-type') || '', /text\/javascript/);
    assert.match(await motionRes.text(), /motiondivision\/motion/);
    const h = await fetch(`${origin}/api/health`, { headers: { 'X-DuoRun': token } });
    assert.equal(h.status, 200);
    assert.equal((await h.json()).offline, true);
    const provRes = await (await fetch(`${origin}/api/providers`, { headers: { 'X-DuoRun': token } })).json();
    assert.equal('bin' in provRes.tools.agy, false);
    assert.equal('fingerprint' in provRes.tools.agy, false);
    assert.equal('bin' in provRes.tools.codex, false);
    assert.equal('fingerprint' in provRes.tools.codex, false);

    // Create session bound to git repo -> auto worktree
    const created = await (await fetch(`${origin}/api/sessions`, { method: 'POST', headers: hdrs, body: JSON.stringify({ title: '修bug', sourceDir: repo }) })).json();
    const sid = created.meta.id;
    assert.equal(created.meta.workspace.type, 'worktree');

    // Oversized JSON (>2MB) must fail with 413; 4MB binary upload succeeds; >5MB fails with 413
    const overJson = await fetch(`${origin}/api/sessions/${sid}/messages`, {
      method: 'POST', headers: hdrs, body: JSON.stringify({ text: 'x'.repeat(2.1 * 1024 * 1024), agent: 'codex', mode: 'dev' }),
    });
    assert.equal(overJson.status, 413);
    const overBin = await fetch(`${origin}/api/sessions/${sid}/attachments`, {
      method: 'POST',
      headers: { 'X-DuoRun': token, Origin: origin, 'Content-Type': 'image/png', 'X-File-Name': 'huge.png' },
      body: Buffer.alloc(5 * 1024 * 1024 + 16),
    });
    assert.equal(overBin.status, 413);
    const attRes = await fetch(`${origin}/api/sessions/${sid}/attachments`, {
      method: 'POST',
      headers: { 'X-DuoRun': token, Origin: origin, 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('错误截图.png') },
      body: Buffer.alloc(4 * 1024 * 1024, 65),
    });
    assert.equal(attRes.status, 201);
    const { attachment } = await attRes.json();

    // Start Fetch-SSE stream and send direct turn
    const ac = new AbortController();
    const deadline = setTimeout(()=>ac.abort(),10000);
    deadline.unref();
    const ssePromise = (async () => {
      const r = await fetch(`${origin}/api/sessions/${sid}/stream`, { method: 'POST', headers: hdrs, body: '{}', signal: ac.signal });
      const reader = r.body.getReader();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += Buffer.from(value).toString('utf8');
        if (buf.includes('event: turn.completed')) { ac.abort(); break; }
      }
      return buf;
    })();
    await new Promise((r) => setTimeout(r, 30));
    const msgRes = await fetch(`${origin}/api/sessions/${sid}/messages`, {
      method: 'POST', headers: hdrs,
      body: JSON.stringify({ text: '把值改成2', agent: 'codex', mode: 'dev', attachmentIds: [attachment.id] }),
    });
    assert.equal(msgRes.status, 202);
    const sseRaw = await ssePromise.catch(() => '');
    clearTimeout(deadline);
    assert.match(sseRaw, /event: text\.delta/);

    // Check Diff, Apply, and Rollback
    const diff = await (await fetch(`${origin}/api/sessions/${sid}/diff`, { headers: { 'X-DuoRun': token } })).json();
    assert.equal(diff.files.length, 1);
    assert.equal(diff.canUndo, false);
    assert.equal(Object.hasOwn(diff, 'events'), false);
    const diffUrl = origin + '/api/sessions/' + sid + '/diff';
    const expired = await fetch(diffUrl + '?file=hello.js&previewId=expired', {headers:hdrs});
    assert.equal(expired.status, 409);
    const expanded = await (await fetch(diffUrl + '?file=hello.js&previewId=' + diff.previewId, {headers:hdrs})).json();
    assert.equal(expanded.previewId, diff.previewId);
    assert.match(diff.files[0].patch, /\+module\.exports = 2;/);

    assert.equal((await fetch(origin+'/api/sessions/'+sid+'/apply',{method:'POST',headers:hdrs,body:'{}'})).status,400);
    assert.equal(fs.readFileSync(path.join(repo,'hello.js'),'utf8'),'module.exports = 1;\n');
    const applyRes = await (await fetch(`${origin}/api/sessions/${sid}/apply`, { method: 'POST', headers: hdrs, body: JSON.stringify({ files: ['hello.js'], confirm: true }) })).json();
    assert.equal(applyRes.applied.length, 1);
    assert.equal((await (await fetch(diffUrl, {headers:hdrs})).json()).canUndo, true);
    assert.equal(fs.readFileSync(path.join(repo, 'hello.js'), 'utf8'), 'module.exports = 2;\n');

    const rbRes = await (await fetch(`${origin}/api/sessions/${sid}/rollback`, { method: 'POST', headers: hdrs, body: JSON.stringify({ confirm: true }) })).json();
    assert.equal(rbRes.ok, true);
    assert.equal((await (await fetch(diffUrl, {headers:hdrs})).json()).canUndo, false);
    assert.equal(fs.readFileSync(path.join(repo, 'hello.js'), 'utf8'), 'module.exports = 1;\n');
  } finally {
    server.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('HTTP direct session creation and open-desktop target routing enforce safety and return opened dir', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-http-direct-'));
  const folder = path.join(base, '素材目录');
  fs.mkdirSync(folder);
  const opened = [];
  const token = 'e'.repeat(48);
  const store = createSessionStore(path.join(base, 'sessions'));
  const wm = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
  const reg = createProviderRegistry({ providers: { agy: createMockProvider('agy'), codex: createMockProvider('codex') } });
  const sm = createSessionManager({ store, registry: reg, workspaceManager: wm });
  const stubDesktop = {
    detectDesktopApps: () => ({ agy: false, codex: false }),
    openDesktopApp: () => {},
    openExplorer: async dir => { opened.push(dir); },
  };
  const server = createHttpServer({ token, offline: true, uiDir: path.join(__dirname, '../../app/ui'), sessionManager: sm, providerRegistry: reg, workspaceManager: wm, desktop: stubDesktop });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { 'X-DuoRun': token, Origin: origin, 'Content-Type': 'application/json' };
  try {
    const direct = await (await fetch(`${origin}/api/sessions`, { method: 'POST', headers: hdrs, body: JSON.stringify({ title: '素材', sourceDir: folder, workspaceMode: 'direct' }) })).json();
    assert.equal(direct.meta.workspace.type, 'direct');
    const openWork = await (await fetch(`${origin}/api/sessions/${direct.meta.id}/open-desktop`, { method: 'POST', headers: hdrs, body: JSON.stringify({ kind: 'explorer', target: 'source' }) })).json();
    assert.equal(openWork.ok, true);
    assert.equal(openWork.dir, fs.realpathSync(folder));
    assert.equal(opened.at(-1), fs.realpathSync(folder));

    const blank = await (await fetch(`${origin}/api/sessions`, { method: 'POST', headers: hdrs, body: JSON.stringify({ title: '空白' }) })).json();
    const blankSrc = await fetch(`${origin}/api/sessions/${blank.meta.id}/open-desktop`, { method: 'POST', headers: hdrs, body: JSON.stringify({ kind: 'explorer', target: 'source' }) });
    assert.equal(blankSrc.status, 400);

    const diffRes = await (await fetch(`${origin}/api/sessions/${direct.meta.id}/diff`, { headers: { 'X-DuoRun': token } })).json();
    assert.equal(diffRes.direct, true);
    const applyRes = await fetch(`${origin}/api/sessions/${direct.meta.id}/apply`, { method: 'POST', headers: hdrs, body: JSON.stringify({ files: ['a.txt'], confirm: true }) });
    assert.equal(applyRes.status, 400);
  } finally {
    server.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
