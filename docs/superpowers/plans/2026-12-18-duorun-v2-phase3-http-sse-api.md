# DuoRun v2.0 — Phase 3: HTTP v2 API, Security, Attachment Upload & Fetch-SSE Streaming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the L5 `app/server/http/` layer and `app/server/index.js` entry point exposing authenticated REST endpoints for sessions, workspace Diff/Apply/Rollback, binary attachment uploads (5 MB), legacy v1 read-only history, and Fetch-SSE real-time streaming with `Last-Event-Id` replay and 15-second heartbeats — without leaking the `X-DuoRun` bearer token into URL query strings.

**Architecture:** Thin, declarative HTTP routers (`routes-meta.js`, `routes-sessions.js`, `routes-workspace.js`) backed by centralized `security.js` (Host/Origin/Token/CSP/body limiters) and `sse.js` (per-session and global streams). All business logic delegates strictly to injected `SessionManager`, `ProviderRegistry`, `WorkspaceManager`, and `platform/` modules from Phases 1–2. `app/server/index.js` wires single-instance lock, `--desktop` tray stdin protocol (`open`/`exit`), and graceful shutdown.

**Tech Stack:** Node.js 18+ built-in `node:http`, `node:crypto`, `node:readline`, `node:fs`, `node:path`, `node:test`, `node:assert/strict`.

**Spec:** [docs/superpowers/specs/2026-12-18-duorun-v2-chat-workbench-design.md](../specs/2026-12-18-duorun-v2-chat-workbench-design.md)

## Global Constraints

- Zero third-party dependencies; pure CommonJS (`'use strict'`).
- Security boundaries MUST remain intact: bind strictly to `127.0.0.1:0`, require exact `Host`, `Origin` (on mutating/API calls), and `X-DuoRun` 48-hex token header; NEVER accept `token` in URL query parameters; preserve strict CSP (`default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`).
- Split body limits strictly per spec: JSON APIs max `2 MB` (`LIMITS.MAX_JSON_BYTES`); binary attachment upload endpoint `POST /api/sessions/:id/attachments` max `5 MB` (`LIMITS.MAX_ATTACHMENT_BYTES`).
- Preserve `scripts/launch.ps1` exit-code contract in `app/server/index.js`: exit `2` on instance lock failure, `3` on browser open failure, `1` on startup failure; in `--desktop` mode ignore `exit` stdin command while `sessionManager.hasActiveRuns()` is true.
- Do NOT overwrite legacy `app/server/server.js` yet (that cutover happens cleanly in Phase 4 after the new frontend is ready).

## Review Focus

1. **CSRF / cross-origin SSE theft**: Every `/api/*` endpoint — including `GET /api/health`, `GET /api/sessions/:id/diff`, `POST /api/sessions/:id/stream`, and `POST /api/sessions/:id/attachments` — MUST verify `Host === host` AND `X-DuoRun === token` (plus `Origin === 'http://' + host` on `POST`/`DELETE`), rejecting missing/wrong tokens with `403`. (Pinned in Task 1 & Task 4)
2. **Oversized JSON vs 5 MB binary attachment isolation**: A `3 MB` JSON POST to `/api/sessions/:id/messages` MUST fail with `413` (`内容过长`), whereas a `4 MB` PNG upload to `POST /api/sessions/:id/attachments` MUST succeed, and a `6 MB` upload MUST fail with `413`. (Pinned in Task 1 & Task 3)
3. **SSE client disconnect & `Last-Event-Id` replay**: Aborting an SSE fetch response MUST immediately unsubscribe the listener and clear the heartbeat timer (zero memory leaks); reconnecting with `Last-Event-Id: <seq>` MUST replay only persisted events with `seq > <seq>` before streaming live deltas. (Pinned in Task 2)
4. **Static asset path traversal**: Static file serving for `/`, `/styles/*`, `/modules/*`, `/DuoRun.ico` MUST block `..`, encoded `%2e%2e`, and non-UI paths with `403`/`404`. (Pinned in Task 4)
5. **Tray `--desktop` exit guard**: Sending `exit\n` on stdin in `--desktop` mode while any session is actively running MUST NOT terminate the process; once all sessions finish, `exit\n` MUST gracefully close the server and exit `0`. (Pinned in Task 5)

---

## File Structure

- Create `app/server/http/security.js` — security headers, token/Origin/Host guard, `readJsonBody(req, maxBytes)`, `readBinaryBody(req, maxBytes)` (`createSecurity`).
- Create `app/server/http/sse.js` — Fetch-SSE writer with `Last-Event-Id` replay, 15s keepalive heartbeat, clean unsubscribe (`handleSessionStream`, `handleGlobalStream`).
- Create `app/server/http/routes-meta.js` — `/api/health`, `/api/providers`, `/api/providers/detect`, `/api/models`, `/api/quota`, `/api/pick`, `/api/legacy`, `/api/legacy/open`.
- Create `app/server/http/routes-sessions.js` — `/api/sessions` CRUD, `DELETE /api/sessions/:id`, `POST .../messages`, `POST .../relay`, `POST .../approve-plan`, `POST .../resolve-decision`, `POST .../cancel`, `POST .../attachments`, `POST .../stream`.
- Create `app/server/http/routes-workspace.js` — `GET /api/sessions/:id/diff`, `POST .../apply`, `POST .../rollback`, `POST .../open-desktop`, `POST .../open-dir`, `POST /api/workspace/browse`.
- Create `app/server/http/server.js` — static file server (for `app/ui/` ES modules & CSS) + API route dispatcher + unified redacted error responder (`createHttpServer`).
- Create `app/server/index.js` — application container assembly (`createApp`, `start`) compatible with `scripts/launch.ps1`.
- Create tests: `tests/v2/http-security-sse.test.js`, `tests/v2/http-api.test.js`.

---

### Task 1: HTTP Security Middleware & Dual Body Limiters (`http/security.js`)

**Files:**
- Create: `app/server/http/security.js`
- Test: `tests/v2/http-security-sse.test.js`

**Interfaces:**
- Consumes: `shared/constants.js` (`LIMITS`), `shared/redact.js`.
- Produces:
  - `createSecurity({ getHost: ()=>string, token: string })`:
    - `applyHeaders(res): void`
    - `verifyApiRequest(req): { ok: boolean, status?: number, error?: string }`
    - `readJsonBody(req, maxBytes?: number): Promise<object>` (defaults to `LIMITS.MAX_JSON_BYTES`, throws `{ status: 413 }` on overflow, `{ status: 400 }` on invalid JSON)
    - `readBinaryBody(req, maxBytes?: number): Promise<Buffer>` (defaults to `LIMITS.MAX_ATTACHMENT_BYTES`, throws `{ status: 413 }` on overflow)
    - `replyJson(res, status: number, payload: object): void`

- [ ] **Step 1: Write the failing test in `tests/v2/http-security-sse.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createSecurity } = require('../../app/server/http/security');

test('security rejects bad Host, bad Origin, missing token, and enforces separate JSON/binary limits', async () => {
  const sec = createSecurity({ getHost: () => '127.0.0.1:4567', token: 'a'.repeat(48) });
  assert.equal(sec.verifyApiRequest({ method: 'GET', headers: { host: 'evil.com', 'x-duorun': 'a'.repeat(48) } }).status, 403);
  assert.equal(sec.verifyApiRequest({ method: 'POST', headers: { host: '127.0.0.1:4567', origin: 'http://evil.com', 'x-duorun': 'a'.repeat(48) } }).status, 403);
  assert.equal(sec.verifyApiRequest({ method: 'GET', headers: { host: '127.0.0.1:4567', 'x-duorun': 'a'.repeat(48) } }).ok, true);

  const bigJson = Readable.from([Buffer.alloc(1024, 97)]);
  await assert.rejects(() => sec.readJsonBody(bigJson, 512), (e) => e.status === 413);

  const okBin = Readable.from([Buffer.from('PNG123')]);
  const buf = await sec.readBinaryBody(okBin, 1024);
  assert.equal(buf.toString(), 'PNG123');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/http-security-sse.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `app/server/http/security.js`**

Verify `req.headers.host === getHost()`, `req.headers['x-duorun'] === token` (constant-time `crypto.timingSafeEqual` on equal-length buffers), and on `POST`/`DELETE`/`PUT` require `req.headers.origin === 'http://' + getHost()`. Set CSP permitting `style-src 'self' 'unsafe-inline'` and `img-src 'self' data: blob:` (for local pasted screenshot previews) while keeping `script-src 'self'`, `frame-ancestors 'none'`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/http-security-sse.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/http/security.js tests/v2/http-security-sse.test.js
git commit -m "feat(v2): add HTTP security guard with separate JSON and binary body limits"
```

---

### Task 2: Fetch-SSE Real-Time Streaming Handler (`http/sse.js`)

**Files:**
- Create: `app/server/http/sse.js`
- Modify: `tests/v2/http-security-sse.test.js`

**Interfaces:**
- Consumes: `session/manager.js`.
- Produces:
  - `handleSessionStream(req, res, { sessionManager, sessionId, heartbeatMs? }): void`
  - `handleGlobalStream(req, res, { sessionManager, heartbeatMs? }): void`
  - Frame wire format: `id: <seq>\nevent: <type>\ndata: <json>\n\n` (for persisted events with `seq`), `event: <type>\ndata: <json>\n\n` (for transient stream deltas), and `: ping\n\n` every `heartbeatMs` (default `15000`).

- [ ] **Step 1: Append failing SSE replay & disconnect tests to `tests/v2/http-security-sse.test.js`**

```js
test('handleSessionStream replays persisted events after Last-Event-Id, forwards live deltas, and unsubscribes on close', () => {
  const { EventEmitter } = require('node:events');
  const { handleSessionStream } = require('../../app/server/http/sse');
  let unsubscribed = false, listener = null;
  const fakeMgr = {
    getEventsSince: (id, after) => [{ seq: 2, type: 'turn.completed', text: 'old' }].filter((e) => e.seq > after),
    subscribe: (id, fn) => { listener = fn; return () => { unsubscribed = true; }; },
  };
  const req = Object.assign(new EventEmitter(), { headers: { 'last-event-id': '1' } });
  const chunks = [];
  const res = {
    writeHead() {},
    write(c) { chunks.push(c); },
    end() {},
  };
  handleSessionStream(req, res, { sessionManager: fakeMgr, sessionId: 's1', heartbeatMs: 60000 });
  listener({ type: 'text.delta', delta: 'live' });
  req.emit('close');
  const raw = chunks.join('');
  assert.match(raw, /id: 2\nevent: turn\.completed/);
  assert.match(raw, /event: text\.delta\ndata: \{"type":"text\.delta","delta":"live"\}/);
  assert.equal(unsubscribed, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/http-security-sse.test.js`
Expected: FAIL with `Cannot find module '../../app/server/http/sse'`.

- [ ] **Step 3: Implement `app/server/http/sse.js`**

Write `200` headers (`Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`), flush initial `: connected\n\n`, replay `sessionManager.getEventsSince(sessionId, afterSeq)` (avoiding duplicate seq if live listener fired during replay), attach heartbeat timer (`unref()`), and clean up listener + timer on `req.on('close')` and `res.on('close')`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/http-security-sse.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/http/sse.js tests/v2/http-security-sse.test.js
git commit -m "feat(v2): add Fetch-SSE streaming handler with Last-Event-Id replay"
```

---

### Task 3: REST API Routers (`routes-meta.js`, `routes-sessions.js`, `routes-workspace.js`)

**Files:**
- Create: `app/server/http/routes-meta.js`
- Create: `app/server/http/routes-sessions.js`
- Create: `app/server/http/routes-workspace.js`
- Create: `app/server/http/server.js`
- Test: `tests/v2/http-api.test.js`

**Interfaces:**
- Consumes: `shared/constants.js`, `shared/paths.js`, `shared/redact.js`, `platform/*`, `providers/registry.js`, `workspace/manager.js`, `session/manager.js`, `http/security.js`, `http/sse.js`.
- Produces:
  - `createHttpServer({ token, offline, uiDir, sessionManager, providerRegistry, workspaceManager, legacyReader, desktop, folderPicker })` → `http.Server` (with helper `getHost()`).
  - Exact Route Table:
    - **Static GET**: `/`, `/DuoRun.ico`, `/styles/<file>.css`, `/modules/<file>.js` (no auth required so initial browser load works; strict MIME + traversal check).
    - **Meta API**:
      - `GET /api/health` → `{ ok: true, version, offline, activeRuns }`
      - `GET /api/providers` → `{ tools, desktop, offline, capabilities }`
      - `POST /api/providers/detect` → triggers `providerRegistry.probeAll(true)`
      - `POST /api/models` `{ provider, refresh }` → model catalog
      - `POST /api/quota` `{ refresh }` → dual quota snapshot
      - `POST /api/pick` `{ initial }` → `{ path }`
      - `GET /api/legacy` → `{ items }` (v1 read-only history)
      - `POST /api/legacy/open` `{ id, kind: 'dir'|'projectDir'|'agy'|'codex' }` → opens legacy folder/desktop
      - `POST /api/events/stream` → global SSE stream (`session.updated`, `providers.updated`)
    - **Session API**:
      - `GET /api/sessions` → `{ sessions }`
      - `POST /api/sessions` `{ title?, sourceDir?, bringDirty?, defaultAgent?, defaultMode? }` → `201 { meta }`
      - `GET /api/sessions/:id` → `{ meta, events, attachments, backups }`
      - `DELETE /api/sessions/:id` `{ cleanupWorkspace?: 'keep'|'delete' }` → `{ deleted, workspaceCleaned }`
      - `POST /api/sessions/:id/messages` `{ text, agent, mode, allowMcp, allowInstall, model, effort, attachmentIds, handoffFromLast }` → `202 { started: true }`
      - `POST /api/sessions/:id/relay` `{ text, planner, implementer, reviewer, maxRounds, verifyPolicy, requirePlanApproval, allowMcp, allowInstall, models, attachmentIds }` → `202 { started: true }`
      - `POST /api/sessions/:id/approve-plan` `{ action: 'approve'|'revise'|'cancel', note? }` → `200 { ok: true }`
      - `POST /api/sessions/:id/resolve-decision` `{ action: 'fix'|'accept'|'cancel', note? }` → `200 { ok: true }`
      - `POST /api/sessions/:id/cancel` → `200 { ok: true }`
      - `POST /api/sessions/:id/attachments` (binary body, headers `X-File-Name` URI-encoded, `Content-Type`, max 5 MB) → `201 { attachment }`
      - `POST /api/sessions/:id/stream` → Fetch-SSE stream for session `:id`
    - **Workspace API**:
      - `GET /api/sessions/:id/diff` (optional `?file=<rel>`) → `{ files, summary }`
      - `POST /api/sessions/:id/apply` `{ files: string[], confirm: true }` → `{ applyId, applied }`
      - `POST /api/sessions/:id/rollback` `{ applyId?, confirm: true }` → `{ ok, restored?, removed?, conflicts? }`
      - `POST /api/sessions/:id/open-desktop` `{ kind: 'agy'|'codex'|'explorer' }` → `{ ok: true }`
      - `POST /api/workspace/browse` `{ source, relDir? }` → directory listing

- [ ] **Step 1: Write the failing integration test in `tests/v2/http-api.test.js`**

```js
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
    // Unauthorized request must return 403; static traversal must fail with 403/404
    assert.equal((await fetch(`${origin}/api/health`)).status, 403);
    assert.ok([403, 404].includes((await fetch(`${origin}/modules/../../server/index.js`)).status));
    const h = await fetch(`${origin}/api/health`, { headers: { 'X-DuoRun': token } });
    assert.equal(h.status, 200);
    assert.equal((await h.json()).offline, true);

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
      body: Buffer.alloc(3 * 1024 * 1024, 65),
    });
    assert.equal(attRes.status, 201);
    const { attachment } = await attRes.json();

    // Start Fetch-SSE stream and send direct turn
    const ac = new AbortController();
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
    assert.match(sseRaw, /event: text\.delta/);

    // Check Diff, Apply, and Rollback
    const diff = await (await fetch(`${origin}/api/sessions/${sid}/diff`, { headers: { 'X-DuoRun': token } })).json();
    assert.equal(diff.files.length, 1);
    assert.match(diff.files[0].patch, /\+module\.exports = 2;/);

    const applyRes = await (await fetch(`${origin}/api/sessions/${sid}/apply`, { method: 'POST', headers: hdrs, body: JSON.stringify({ files: ['hello.js'], confirm: true }) })).json();
    assert.equal(applyRes.applied.length, 1);
    assert.equal(fs.readFileSync(path.join(repo, 'hello.js'), 'utf8'), 'module.exports = 2;\n');

    const rbRes = await (await fetch(`${origin}/api/sessions/${sid}/rollback`, { method: 'POST', headers: hdrs, body: JSON.stringify({ confirm: true }) })).json();
    assert.equal(rbRes.ok, true);
    assert.equal(fs.readFileSync(path.join(repo, 'hello.js'), 'utf8'), 'module.exports = 1;\n');
  } finally {
    server.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/http-api.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `routes-meta.js`, `routes-sessions.js`, `routes-workspace.js`, and `http/server.js`**

- Static asset handler in `http/server.js`: serve only whitelisted extensions (`.html`, `.css`, `.js`, `.ico`, `.svg`, `.png`) inside `uiDir` after `resolveSubPath(uiDir, rel)` verification.
- `POST /api/sessions/:id/messages`, `/relay`, `/approve-plan`, `/resolve-decision`: validate inputs synchronously, kick off the async runtime turn (catching errors into `turn.error` event + log), and immediately return `202` so the client receives real-time progress via SSE.
- Require `confirm === true` on `/apply` and `/rollback`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/http-api.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/http tests/v2/http-api.test.js
git commit -m "feat(v2): implement HTTP v2 REST routers, binary attachment upload, and Fetch-SSE"
```

---

### Task 4: V2 Process Entry Point (`app/server/index.js`)

**Files:**
- Create: `app/server/index.js`
- Test: `tests/v2/app-entry.test.js`

**Interfaces:**
- Consumes: `shared/constants.js`, `platform/instance.js`, `platform/desktop.js`, `platform/folder-picker.js`, `providers/registry.js`, `workspace/manager.js`, `session/store.js`, `session/legacy-reader.js`, `session/manager.js`, `http/server.js`.
- Produces:
  - `createApp(opts?: { offline?, dataDir?, uiDir?, providers? }): { server, token, sessionManager, providerRegistry, workspaceManager, startListen(): Promise<{ host, url }>, shutdown(): void }`
  - `handleDesktopCommand(cmd: string, handlers: { hasActiveRuns: ()=>boolean, open: ()=>void, shutdown: ()=>void }): void`
  - `start(): void` (CLI bootstrapper handling `--desktop`, named pipe lock, `rundll32.exe` browser launch, tray stdin `open`/`exit`, and exit codes `1`/`2`/`3`).

- [ ] **Step 1: Write the failing test in `tests/v2/app-entry.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../../app/server/index');

test('createApp wires full v2 stack cleanly in offline mode and serves /api/health', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-app-'));
  const app = createApp({ offline: true, dataDir });
  try {
    const { host } = await app.startListen();
    const res = await fetch(`http://${host}/api/health`, { headers: { 'X-DuoRun': app.token } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.version, '2.0.0');
    assert.equal(body.offline, true);
    assert.equal(app.sessionManager.hasActiveRuns(), false);
  } finally {
    app.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('desktop tray exit handler refuses exit while sessions are running and allows exit when idle', () => {
  const { handleDesktopCommand } = require('../../app/server/index');
  let closed = false;
  handleDesktopCommand('exit', { hasActiveRuns: () => true, open: () => {}, shutdown: () => { closed = true; } });
  assert.equal(closed, false);
  handleDesktopCommand('exit', { hasActiveRuns: () => false, open: () => {}, shutdown: () => { closed = true; } });
  assert.equal(closed, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/app-entry.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `app/server/index.js`**

Assemble all L0–L5 components cleanly via constructor injection. In `start()`, preserve the exact `--desktop` stdin `open` / `exit` handling (`if (cmd === 'exit' && !app.sessionManager.hasActiveRuns()) shutdown()`), `DUORUN_NO_OPEN` skip, and `rundll32.exe url.dll,FileProtocolHandler http://<host>/#<token>` launch contract required by `scripts/launch.ps1`.

- [ ] **Step 4: Run full Phase 1–3 test suite**

Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/*.test.js`
Expected: PASS (all Phase 1–3 tests green, 0 failures).

- [ ] **Step 5: Commit**

```powershell
git add app/server/index.js tests/v2/app-entry.test.js
git commit -m "feat(v2): add modular v2 app bootstrapper compatible with Windows tray launcher"
```
