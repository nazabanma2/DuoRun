# DuoRun v2.0 — Phase 2: Multi-Session Parallel Runtime, Storage & Relay Orchestration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the L4 `app/server/session/` layer supporting concurrent multi-session execution, append-only `events.jsonl` persistence, attachment dual-sync into `<workDir>/.duorun/attachments/`, cross-engine `.duorun/handoff.md` context bridging, both `direct` multi-turn chat and `relay` (plan approval + auto-fix loop + gentle `awaiting_decision` pause) orchestration, optional test-evidence gating, and read-only legacy v1 history browsing.

**Architecture:** Each session owns an isolated `SessionRuntime` instance managed by `SessionManager`, eliminating all v1 global singletons (`state`, `active`, `controller`, `blocked`). Sessions run in parallel across independent workspaces while serializing turns within a single session. All I/O to CLI providers and workspaces goes strictly through injected `ProviderRegistry` and `WorkspaceManager` interfaces from Phase 1.

**Tech Stack:** Node.js 18+ built-in modules (`node:fs`, `node:path`, `node:crypto`, `node:events`, `node:test`, `node:assert/strict`).

**Spec:** [docs/superpowers/specs/2026-12-18-duorun-v2-chat-workbench-design.md](../specs/2026-12-18-duorun-v2-chat-workbench-design.md)

## Global Constraints

- Zero third-party dependencies; pure CommonJS (`'use strict'`).
- `app/server/session/` may import ONLY from `shared/`, `providers/`, and `workspace/` — NEVER from `http/` or legacy v1 modules.
- Text message limit is `50,000` chars; attachment limit is `5 MB` per file and `20` files per session.
- Manual user edits inside a session's workspace between turns or pauses MUST NEVER cause an error or abort resumption.
- Unrecognized review verdicts, exhausted `maxRounds`, or `verifyPolicy === 'manual'` MUST enter `awaiting_decision` pause state rather than throwing a fatal error.
- All automated tests run 100% offline with `MockProvider` and temp directories (`DUORUN_DATA_DIR`).

## Review Focus

1. **Same-session concurrent turn race**: Sending two messages simultaneously to the same session MUST be rejected with a clear busy error (`409` / `会话正在运行中`), while sending messages to two *different* sessions MUST execute truly in parallel. (Pinned in Task 4 & Task 5)
2. **Crash/restart recovery of persisted sessions**: When `SessionManager` boots from disk with a session whose `meta.json` was left in `status: 'running'` (process crash), it MUST cleanly reset status to `'idle'` (or preserve `pendingGate` if awaiting approval/decision) without losing `events.jsonl` or `threads`. (Pinned in Task 1 & Task 5)
3. **Relay `awaiting_decision` non-fatal pause on missing verdict / `manual` / maxRounds**: All three conditions MUST pause cleanly with `pendingGate: 'decision'` and allow the user to either trigger one more fix round or accept the outcome. (Pinned in Task 4)
4. **Attachment cross-sandbox sync & filename sanitization**: Uploading `../../evil.png` or Chinese filenames MUST sanitize to a safe unique filename in both `~/.duorun/sessions/<id>/attachments/` and `<workDir>/.duorun/attachments/` without path traversal or Diff pollution. (Pinned in Task 1 & Task 3)
5. **Delete active session guard & default safe workspace keep**: Deleting a currently running session MUST be rejected until cancelled; deleting an idle session without explicit `cleanupWorkspace: 'delete'` MUST default to `'keep'` so worktrees/branches are never silently destroyed. (Pinned in Task 5)

---

## File Structure

- Create `app/server/session/store.js` — `meta.json` atomic save, `events.jsonl` append & cursor replay, `attachments/` storage, `backups/` path provider (`createSessionStore`).
- Create `app/server/session/legacy-reader.js` — read-only reader for v1 `~/.duorun-jobs` and `~/DuoRun-Projects` (`readLegacyHistory`, `resolveLegacyOpenDir`).
- Create `app/server/session/evidence.js` — decoupled optional test command verifier (`isTestCommand`, `invalidSummary`, `testEvidence`).
- Create `app/server/session/handoff.js` — cross-engine `.duorun/handoff.md` writer, attachment sync, and tolerant verdict parser (`writeHandoffFile`, `syncSessionAttachments`, `parseStructuredVerdict`).
- Create `app/server/session/runtime.js` — single-session `SessionRuntime` implementing `direct` multi-turn and `relay` (plan → approval gate → implement ↔ review → decision gate) (`createSessionRuntime`).
- Create `app/server/session/manager.js` — multi-session parallel `SessionManager` + event pub/sub for SSE (`createSessionManager`).
- Create tests: `tests/v2/session-store.test.js`, `tests/v2/session-handoff.test.js`, `tests/v2/session-runtime.test.js`, `tests/v2/session-manager.test.js`.

---

### Task 1: Session Persistence Store & Legacy v1 Read-Only Reader (`store.js`, `legacy-reader.js`)

**Files:**
- Create: `app/server/session/store.js`
- Create: `app/server/session/legacy-reader.js`
- Test: `tests/v2/session-store.test.js`

**Interfaces:**
- Consumes: `shared/constants.js`, `shared/paths.js`, `shared/redact.js`.
- Produces:
  - `createSessionStore(sessionsDir?)`:
    - `create(meta): SessionMeta` (creates dir `0o700`, `attachments/`, `backups/`, atomic `meta.json`)
    - `readMeta(id): SessionMeta|null`
    - `saveMeta(meta): void` (atomic write temp + rename)
    - `listMetas(): SessionMeta[]` (sorted by `updatedAt` desc)
    - `deleteSessionDir(id): void`
    - `appendEvent(id, event): StoredEvent` (assigns monotonic `seq`, `ts`, redacts text/tail, appends JSONL line)
    - `readEvents(id, afterSeq?: number): StoredEvent[]`
    - `saveAttachment(id, { filename, mime, buffer }): AttachmentMeta` (`{ id, name, safeName, mime, size, isImage, absPath }`)
    - `listAttachments(id): AttachmentMeta[]`
    - `getBackupsDir(id): string`
  - `legacy-reader.js`:
    - `readLegacyHistory({ jobsDir?, projectsDir? }): Array<{ id, title, phase, updatedAt, dir, projectDir, changesTotal, source: 'v1' }>`
    - `resolveLegacyOpenDir(id, kind: 'dir'|'projectDir', opts?): string`

- [ ] **Step 1: Write the failing test in `tests/v2/session-store.test.js`**

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/session-store.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `session/store.js` and `session/legacy-reader.js`**

- `store.js`: Validate `id` against `/^[a-f0-9]{32}$/`. Maintain per-session `lastSeq` cache initialized from `events.jsonl` line count on first read. Redact string fields via `clean()` before writing. Enforce `LIMITS.MAX_ATTACHMENT_BYTES` and `LIMITS.MAX_ATTACHMENTS_PER_SESSION`, sanitizing attachment names to `<attId>-<safeBasename><ext>`.
- `legacy-reader.js`: Read-only scan of `LEGACY_JOBS_DIR` (`*.json` and `*.recycled.json`) and `LEGACY_PROJECTS_DIR` (`任务元数据.json`), deduplicated by `id`, sorted newest first; never writes or renames legacy files.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/session-store.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/session/store.js app/server/session/legacy-reader.js tests/v2/session-store.test.js
git commit -m "feat(v2): add append-only session store and read-only legacy v1 reader"
```

---

### Task 2: Optional Evidence Verifier & Cross-Engine Context Handoff (`evidence.js`, `handoff.js`)

**Files:**
- Create: `app/server/session/evidence.js`
- Create: `app/server/session/handoff.js`
- Test: `tests/v2/session-handoff.test.js`

**Interfaces:**
- Consumes: `shared/redact.js`, `workspace/manager.js`, `session/store.js`.
- Produces:
  - `evidence.js`: `{ isTestCommand(cmd: string): boolean, invalidSummary(output: string): boolean, testEvidence(work: { commands?: Array, changedAfterTest?: boolean }): { passed: boolean, reason: string, evidence: string } }`.
  - `handoff.js`:
    - `writeHandoffFile(workspaceManager, ws, payload: { title, planText?, recentMessages, diffSummary?, reviewFeedback?, evidenceText? }): { relPath: string, summary: string }`
    - `syncSessionAttachments(workspaceManager, ws, store, sessionId, attachmentIds: string[]): Array<{ id, relPath, absPath, mime, isImage }>`
    - `parseStructuredVerdict(text: string): 'PASS'|'FIX'|'TESTED'|'RETRY'|'BLOCKED'|''`

- [ ] **Step 1: Write the failing test in `tests/v2/session-handoff.test.js`**

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/session-handoff.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `session/evidence.js` and `session/handoff.js`**

- `evidence.js`: Port `app/server/evidence.js` and include `passed: !reason` in the return object.
- `handoff.js`:
  - `writeHandoffFile`: writes clean full-fidelity Markdown to `.duorun/handoff.md` (and `.duorun/plan.md` when `planText` provided) via `workspaceManager.syncInternalFile`, returning `{ relPath: '.duorun/handoff.md', summary }` where `summary` is a compact pointer (<1200 chars) instructing the next agent to read `.duorun/handoff.md`.
  - `syncSessionAttachments`: reads each requested `attachmentId` from `store`, copies bytes into `<workDir>/.duorun/attachments/<safeName>` via `syncInternalFile`, returns array of `{ id, relPath, absPath, mime, isImage }`.
  - `parseStructuredVerdict`: checks fenced JSON `{"verdict":"..."}` first, then `<verdict>...</verdict>`, then falls back to legacy last-line marker parsing.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/session-handoff.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/session/evidence.js app/server/session/handoff.js tests/v2/session-handoff.test.js
git commit -m "feat(v2): add optional test evidence verifier and cross-engine context handoff"
```

---

### Task 3: Single-Session Runtime — Direct Multi-Turn & Relay State Machine (`runtime.js`)

**Files:**
- Create: `app/server/session/runtime.js`
- Test: `tests/v2/session-runtime.test.js`

**Interfaces:**
- Consumes: `shared/constants.js`, `shared/redact.js`, `providers/registry.js`, `workspace/manager.js`, `session/store.js`, `session/evidence.js`, `session/handoff.js`.
- Produces:
  - `createSessionRuntime({ meta, store, registry, workspaceManager, onBroadcast })`:
    - `isRunning(): boolean`
    - `getMeta(): SessionMeta`
    - `sendDirectTurn({ text, agent: 'agy'|'codex', mode: 'research'|'dev'|'review', allowMcp?, allowInstall?, model?, effort?, attachmentIds?, handoffFromLast? }): Promise<void>`
    - `startRelay({ text, planner: 'agy'|'codex', implementer: 'agy'|'codex', reviewer?: 'agy'|'codex', maxRounds?: number, verifyPolicy?: 'none'|'auto-test'|'manual', requirePlanApproval?: boolean, allowMcp?, allowInstall?, models?, attachmentIds? }): Promise<void>`
    - `approvePlan({ action: 'approve'|'revise'|'cancel', note?: string }): Promise<void>`
    - `resolveDecision({ action: 'fix'|'accept'|'cancel', note?: string }): Promise<void>`
    - `cancel(): void`

- [ ] **Step 1: Write the failing test in `tests/v2/session-runtime.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionStore } = require('../../app/server/session/store');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');
const { createProviderRegistry } = require('../../app/server/providers/registry');
const { createMockProvider } = require('../../app/server/providers/mock-provider');
const { createSessionRuntime } = require('../../app/server/session/runtime');

test('direct multi-turn preserves provider threadId, streams deltas, and supports manual workspace edits between turns', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-rt-'));
  try {
    const store = createSessionStore(path.join(base, 'sessions'));
    const wm = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
    const ws = await wm.provision({ sessionId: 'b'.repeat(32) });
    const meta = store.create({ id: 'b'.repeat(32), title: '对话', status: 'idle', pendingGate: null, threads: { agy: null, codex: null }, workspace: ws });
    const seenReqs = [];
    const reg = createProviderRegistry({
      providers: {
        agy: createMockProvider('agy', (req, emit) => {
          seenReqs.push(req);
          emit({ type: 'text.delta', delta: '回复' });
          return { text: '完整回复', threadId: req.threadId || 'agy-t1', commands: [], usage: null, changedAfterTest: false, warnings: [] };
        }),
        codex: createMockProvider('codex'),
      },
    });
    const events = [];
    const rt = createSessionRuntime({ meta, store, registry: reg, workspaceManager: wm, onBroadcast: (ev) => events.push(ev) });

    await rt.sendDirectTurn({ text: '第一轮问题', agent: 'agy', mode: 'research' });
    assert.equal(rt.getMeta().threads.agy, 'agy-t1');
    // Simulate manual user edit in workspace — must NOT block next turn
    fs.writeFileSync(path.join(ws.workDir, 'manual.txt'), 'user edit\n');
    await rt.sendDirectTurn({ text: '第二轮追问', agent: 'agy', mode: 'dev' });
    assert.equal(seenReqs[1].threadId, 'agy-t1');
    assert.ok(events.some((e) => e.type === 'diff.updated'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('relay pauses for plan approval, supports role swap, and enters gentle awaiting_decision on ambiguous verdict', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-relay-'));
  try {
    const store = createSessionStore(path.join(base, 'sessions'));
    const wm = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
    const ws = await wm.provision({ sessionId: 'c'.repeat(32) });
    const meta = store.create({ id: 'c'.repeat(32), title: '接力', status: 'idle', pendingGate: null, threads: { agy: null, codex: null }, workspace: ws });
    let reviewCalls = 0;
    const reg = createProviderRegistry({
      providers: {
        agy: createMockProvider('agy', (req) => ({ text: '实施方案完成', threadId: 'a1', commands: [], usage: null, changedAfterTest: false, warnings: [] })),
        codex: createMockProvider('codex', (req) => {
          if (req.roleHint === 'planner') return { text: '1. 规划方案', threadId: 'c1', commands: [], usage: null, changedAfterTest: false, warnings: [] };
          reviewCalls++;
          // First review omits structured verdict -> must pause gently, NOT throw!
          return { text: reviewCalls === 1 ? '我看了代码觉得差不多' : '确认无误\n<verdict>PASS</verdict>', threadId: 'c1', commands: [], usage: null, changedAfterTest: false, warnings: [] };
        }),
      },
    });
    const broadcast = [];
    const rt = createSessionRuntime({ meta, store, registry: reg, workspaceManager: wm, onBroadcast: (e) => broadcast.push(e) });

    // Role swap: Codex plans & reviews, Antigravity implements!
    await rt.startRelay({ text: '实现特性', planner: 'codex', implementer: 'agy', reviewer: 'codex', maxRounds: 2, verifyPolicy: 'none', requirePlanApproval: true });
    assert.equal(rt.getMeta().pendingGate, 'plan');
    assert.ok(broadcast.some((e) => e.type === 'plan.awaiting_approval'));

    await rt.approvePlan({ action: 'approve' });
    assert.equal(rt.getMeta().pendingGate, 'decision');
    assert.ok(broadcast.some((e) => e.type === 'relay.awaiting_decision'));

    await rt.resolveDecision({ action: 'fix', note: '再补个校验' });
    assert.equal(rt.getMeta().pendingGate, null);
    assert.equal(rt.getMeta().status, 'idle');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/session-runtime.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `app/server/session/runtime.js`**

- Guard against re-entrant runs (`if (running) throw Object.assign(Error('当前会话正在运行中'), { status: 409 })`).
- Validate `text.length <= LIMITS.MAX_MESSAGE_CHARS`.
- Persist user message event, sync requested attachments via `syncSessionAttachments`, pass `env: workspaceManager.buildEnv(ws)` to `provider.runTurn`.
- When switching from one agent to the other (`meta.lastAgent && meta.lastAgent !== agent` or `handoffFromLast`), write `.duorun/handoff.md` via `writeHandoffFile` so the incoming agent gets full context without truncation.
- After any `dev` turn (or `relay` implementation turn), emit `diff.updated` with current `workspaceManager.getDiff(ws)` summary.
- Persist `relayState` inside `meta` so `plan.awaiting_approval` and `relay.awaiting_decision` survive server restarts cleanly.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/session-runtime.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/session/runtime.js tests/v2/session-runtime.test.js
git commit -m "feat(v2): implement SessionRuntime with direct multi-turn and relay state machine"
```

---

### Task 4: Multi-Session Parallel Manager (`manager.js`)

**Files:**
- Create: `app/server/session/manager.js`
- Test: `tests/v2/session-manager.test.js`

**Interfaces:**
- Consumes: `shared/constants.js`, `session/store.js`, `session/runtime.js`, `session/legacy-reader.js`, `workspace/manager.js`, `providers/registry.js`.
- Produces:
  - `createSessionManager({ store, registry, workspaceManager, legacyReader? })`:
    - `createSession({ title?, sourceDir?, bringDirty?, defaultAgent?, defaultMode? }): Promise<SessionMeta>`
    - `listSessions(): SessionSummary[]`
    - `getSession(id): { meta: SessionMeta, events: StoredEvent[], attachments: AttachmentMeta[], backups: BackupMeta[] }`
    - `deleteSession(id, { cleanupWorkspace?: 'keep'|'delete' }): Promise<{ deleted: boolean, workspaceCleaned: boolean }>`
    - `sendDirectTurn(id, opts): Promise<void>` (starts turn asynchronously or returns start ack; emits events to subscribers)
    - `startRelay(id, opts): Promise<void>`
    - `approvePlan(id, opts): Promise<void>`
    - `resolveDecision(id, opts): Promise<void>`
    - `cancelSession(id): void`
    - `subscribe(id, listener: (ev)=>void): () => void`
    - `subscribeGlobal(listener: (ev)=>void): () => void`
    - `getEventsSince(id, afterSeq: number): StoredEvent[]`
    - `hasActiveRuns(): boolean`
    - `shutdownAll(): void`

- [ ] **Step 1: Write the failing test in `tests/v2/session-manager.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionStore } = require('../../app/server/session/store');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');
const { createProviderRegistry } = require('../../app/server/providers/registry');
const { createMockProvider } = require('../../app/server/providers/mock-provider');
const { createSessionManager } = require('../../app/server/session/manager');

test('SessionManager runs two sessions truly in parallel, blocks deleting running session, and recovers crashed running state on reboot', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-sm-'));
  try {
    const store = createSessionStore(path.join(base, 'sessions'));
    const wm = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
    let activeNow = 0, peakActive = 0;
    const reg = createProviderRegistry({
      providers: {
        agy: createMockProvider('agy', async () => {
          activeNow++;
          peakActive = Math.max(peakActive, activeNow);
          await new Promise((r) => setTimeout(r, 60));
          activeNow--;
          return { text: 'ok', threadId: 't', commands: [], usage: null, changedAfterTest: false, warnings: [] };
        }),
        codex: createMockProvider('codex'),
      },
    });
    const mgr = createSessionManager({ store, registry: reg, workspaceManager: wm });
    const s1 = await mgr.createSession({ title: 'S1' });
    const s2 = await mgr.createSession({ title: 'S2' });

    const p1 = mgr.sendDirectTurn(s1.id, { text: 'a', agent: 'agy', mode: 'research' });
    const p2 = mgr.sendDirectTurn(s2.id, { text: 'b', agent: 'agy', mode: 'research' });
    assert.equal(mgr.hasActiveRuns(), true);
    await assert.rejects(() => mgr.deleteSession(s1.id, { cleanupWorkspace: 'delete' }), /运行中/);
    await Promise.all([p1, p2]);
    assert.equal(peakActive, 2);

    // Default delete keeps workspace safely
    const delRes = await mgr.deleteSession(s1.id, {});
    assert.equal(delRes.workspaceCleaned, false);
    assert.equal(fs.existsSync(s1.workspace.workDir), true);

    // Simulate process crash leaving s2 status='running' on disk
    const crashed = store.readMeta(s2.id);
    crashed.status = 'running';
    store.saveMeta(crashed);
    const rebooted = createSessionManager({ store, registry: reg, workspaceManager: wm });
    assert.equal(rebooted.getSession(s2.id).meta.status, 'idle');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/session-manager.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `app/server/session/manager.js`**

- On initialization, load all metas from `store.listMetas()`. Any meta with `status === 'running'` is recovered to `status = meta.pendingGate ? 'waiting' : 'idle'` and saved.
- Keep `runtimes = new Map()` and per-session + global subscriber sets so SSE streams receive both per-session deltas and global sidebar badges (`session.updated`).
- `deleteSession`: reject if `runtime.isRunning()`; default `cleanupWorkspace = 'keep'`; clean workspace via `workspaceManager.cleanup` only when explicitly `'delete'`; remove session directory via `store.deleteSessionDir(id)`.
- `shutdownAll()`: calls `cancel()` on all active runtimes.

- [ ] **Step 4: Run test to verify it passes & run full Phase 1+2 test suite**

Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/*.test.js`
Expected: PASS (all Phase 1 + Phase 2 tests green).

- [ ] **Step 5: Commit**

```powershell
git add app/server/session/manager.js tests/v2/session-manager.test.js
git commit -m "feat(v2): implement multi-session parallel SessionManager with crash recovery"
```
