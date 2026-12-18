# DuoRun v2.0 — Phase 1: Foundation, Providers & Workspace Kernel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the L0–L3 backend foundation of DuoRun v2.0 (`shared/`, `platform/`, `providers/`, `workspace/`) with zero third-party dependencies, unified multi-turn `agy`/`codex` CLI adapters, shared stdio JSON-RPC client, tiered permissions, Git Worktree provisioning, non-destructive dependency env injection, unified diffing, and atomic workspace-to-source apply/rollback.

**Architecture:** Strictly unidirectional DAG (`L0 shared` ← `L1 platform`, `L2 providers`, `L3 workspace`). Every external side effect (child processes, git, filesystem paths) is injectable so 100% of unit and integration tests run offline (`DUORUN_OFFLINE=1`) without invoking live AI models or consuming quota. Existing v1 files (`app/server/server.js`, `core.js`, etc.) remain untouched during Phase 1 so the current app stays runnable on `feat/v2-chat-workbench`.

**Tech Stack:** Node.js 18+ built-in modules only (`node:fs`, `node:path`, `node:os`, `node:crypto`, `node:child_process`, `node:net`, `node:util`, `node:test`, `node:assert/strict`), Git 2.x CLI (for worktree/diff), Windows PowerShell 5.1 (folder picker & tray compat).

**Spec:** [docs/superpowers/specs/2026-12-18-duorun-v2-chat-workbench-design.md](../specs/2026-12-18-duorun-v2-chat-workbench-design.md)

## Global Constraints

- Zero third-party npm dependencies and zero build toolchain; pure CommonJS (`'use strict'`) for `app/server/**/*.js` on Node.js 18+.
- Never mutate or auto-commit the user's original project repository unless explicitly invoked via `applyChangesToSource` / `rollbackApply`; never create symlinks/junctions inside or pointing to the user's repository.
- All credential redaction (`clean()`) must sanitize values before truncation or persistence; never leak tokens, keys, cookies, or emails.
- Never call live AI accounts, never run `agy login` / `codex login`, and never consume real quota during automated tests (`DUORUN_OFFLINE=1`).
- Develop all Phase 1–4 commits on branch `feat/v2-chat-workbench`; do NOT bump `VERSION` in legacy `app/server/core.js` or merge to `main` until Phase 4 cutover.
- `app/server/providers/` must NEVER import from `session/`, `workspace/`, or `http/`; `app/server/workspace/` must NEVER import from `providers/`, `session/`, or `http/`.

## Review Focus

1. **Git sub-directory (`subPath`) escape**: When a user selects a subdirectory inside a larger Git repo (e.g. `repo/packages/app`), `getGitDiff`, `applyChangesToSource`, and `rollbackApply` MUST strictly filter and scope all paths under `subPath`, refusing any path outside `subPath` or containing `..` / symlinks. (Pinned in Task 7 & Task 9)
2. **Rollback collision after manual user edit**: If the user applies changes to their source working tree and then manually edits one of those files before clicking Rollback, `rollbackApply` MUST refuse to overwrite and return `{ ok: false, conflicts: [...] }` without altering any file. (Pinned in Task 9)
3. **Symlink / junction traversal during copy or apply**: Copy fallback and apply engine MUST reject symbolic links, NTFS junctions, and hard links (`nlink !== 1`) at source or destination boundaries. (Pinned in Task 1 & Task 9)
4. **Asymmetric CLI capability degradation**: If a CLI cannot enforce a security tightening flag (`research`/`review` read-only sandbox or `allowMcp=false`), `registry` MUST mark that capability unavailable (`hardBlocked: true`) with a Chinese reason; if a CLI lacks an optional capability expansion (`allowInstall` network flag), `registry` MUST allow soft degradation (`warning`) without blocking `dev` mode. (Pinned in Task 4 & Task 6)
5. **Concurrent apply to the same source repo**: Two parallel sessions calling `apply` against the same `sourceDir` simultaneously MUST serialize via `withRepoLock` so backups and writes never interleave. (Pinned in Task 7 & Task 9)

---

## File Structure

- Create `app/server/shared/constants.js` — `VERSION` (`'2.0.0'`), data directory roots (`~/.duorun/sessions`, `~/.duorun/workspaces`), legacy paths, size/count `LIMITS`.
- Create `app/server/shared/redact.js` — port of credential & VT control redactor `clean(input)`.
- Create `app/server/shared/paths.js` — `shouldIgnore`, `inside`, `tryRealpath`, `safeDirectory`, `validateSource`, `resolveSubPath`.
- Create `app/server/shared/proc.js` — `killTree`, `runProcess`, `resolveTool`, `resolveStoreCodex`.
- Create `app/server/platform/instance.js` — Windows named pipe single-instance guard (`acquire`).
- Create `app/server/platform/desktop.js` — `detectDesktopApps`, `openDesktopApp`, `openExplorer`.
- Create `app/server/platform/folder-picker.js` — Windows `IFileOpenDialog` PowerShell wrapper (`pickFolder`).
- Create `app/server/providers/jsonrpc-client.js` — shared stdio JSON-RPC client (`callStdioJsonRpc`).
- Create `app/server/providers/permissions.js` — tiered permission matrix (`buildAgyArgs`, `buildCodexArgs`, `buildSystemPrompt`, `MODES`).
- Create `app/server/providers/agy-provider.js` — Antigravity multi-turn (`--resume`, `stream-json`), model catalog, usage parser (`createAgyProvider`).
- Create `app/server/providers/codex-provider.js` — Codex multi-turn (`exec` / `exec resume`, `-i` images), `app-server` catalog & rate-limits (`createCodexProvider`).
- Create `app/server/providers/mock-provider.js` — deterministic offline streaming mock (`createMockProvider`).
- Create `app/server/providers/registry.js` — unified provider registry, capability probe, asymmetric degradation, caching (`createProviderRegistry`).
- Create `app/server/workspace/git.js` — Git repo detection, worktree add/remove, `.git/info/exclude`, scoped `git diff`, `withRepoLock`.
- Create `app/server/workspace/env-bridge.js` — non-destructive `NODE_PATH` / `.venv` `PATH` injection (`buildInjectedEnv`).
- Create `app/server/workspace/copy-store.js` — non-Git copy provisioning + local baseline git init (`createCopyWorkspace`, `initLocalGitBaseline`, `removeCopyWorkspace`).
- Create `app/server/workspace/apply-engine.js` — atomic apply to source working tree + pre-write backup manifest + conflict-checked rollback (`applyChangesToSource`, `rollbackApply`, `listBackups`).
- Create `app/server/workspace/manager.js` — unified `WorkspaceManager` facade (`createWorkspaceManager`).
- Create tests: `tests/v2/shared.test.js`, `tests/v2/providers.test.js`, `tests/v2/workspace-git.test.js`, `tests/v2/workspace-apply.test.js`.

---

### Task 1: Shared Foundation (`shared/constants.js`, `redact.js`, `paths.js`, `proc.js`)

**Files:**
- Create: `app/server/shared/constants.js`
- Create: `app/server/shared/redact.js`
- Create: `app/server/shared/paths.js`
- Create: `app/server/shared/proc.js`
- Test: `tests/v2/shared.test.js`

**Interfaces:**
- Consumes: Node built-ins only (`node:fs`, `node:path`, `node:os`, `node:child_process`, `node:util`).
- Produces:
  - `constants.js`: `{ VERSION, APP_ROOT, WIN, DATA_ROOT, SESSIONS_DIR, WORKSPACES_DIR, LEGACY_JOBS_DIR, LEGACY_PROJECTS_DIR, LIMITS }` where `LIMITS = { MAX_MESSAGE_CHARS: 50000, MAX_JSON_BYTES: 2*1024*1024, MAX_ATTACHMENT_BYTES: 5*1024*1024, MAX_ATTACHMENTS_PER_SESSION: 20, MAX_DIFF_INLINE_BYTES: 200*1024, MAX_COPY_FILES: 10000, MAX_COPY_BYTES: 250*1024*1024 }`.
  - `redact.js`: `{ clean(input: unknown): string }`.
  - `paths.js`: `{ shouldIgnore(name: string, isDir?: boolean): boolean, inside(parent: string, child: string): boolean, tryRealpath(p: string): string|null, safeDirectory(dir: string): string, validateSource(source: string): string, resolveSubPath(baseDir: string, relPath: string): string }`.
  - `proc.js`: `{ killTree(child): void, runProcess(bin: string[], args: string[], opts?: { cwd?: string, stdin?: string, signal?: AbortSignal, timeoutMs?: number, onLine?: (line: string)=>void, onStderrLine?: (line: string)=>void, env?: NodeJS.ProcessEnv, maxBytes?: number }): Promise<{ out: string, err: string, code: number }>, resolveTool(name: string): string[]|null, resolveStoreCodex(): Promise<string[]|null> }`.

- [ ] **Step 1: Write the failing test in `tests/v2/shared.test.js`**

```js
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

test('constants expose v2.0.0 and exact spec limits', () => {
  assert.equal(VERSION, '2.0.0');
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/shared.test.js`
Expected: FAIL with `Cannot find module '../../app/server/shared/constants'`.

- [ ] **Step 3: Implement `constants.js`, `redact.js`, `paths.js`, and `proc.js`**

- `constants.js`: Define `VERSION = '2.0.0'`, `APP_ROOT = path.resolve(__dirname, '../../..')`, `DATA_ROOT = path.join(os.homedir(), '.duorun')`, `SESSIONS_DIR = path.join(DATA_ROOT, 'sessions')`, `WORKSPACES_DIR = path.join(DATA_ROOT, 'workspaces')`, `LEGACY_JOBS_DIR = path.join(os.homedir(), '.duorun-jobs')`, `LEGACY_PROJECTS_DIR = path.join(os.homedir(), 'DuoRun-Projects')`, and `LIMITS`. Allow overriding `DATA_ROOT` via `process.env.DUORUN_DATA_DIR` for isolated test runs.
- `redact.js`: Copy the proven redactor logic from `app/server/redact.js` verbatim so zero coverage is lost.
- `paths.js`: Port `shouldIgnore`, `inside`, `tryRealpath`, `safeDirectory`, `validateSource` from `app/server/core.js` (update `validateSource` to also block `DATA_ROOT`), and add `resolveSubPath(baseDir, relPath)` which normalizes slashes, rejects absolute/drive paths, rejects `.` or `..` segments, verifies `inside(realBase, resolved)`, and ensures no existing parent segment is a symlink/junction.
- `proc.js`: Port `killTree`, `resolveTool`, `resolveStoreCodex`, and generalize `run` into `runProcess(bin, args, opts)` supporting both `onLine` (stdout) and `onStderrLine` (stderr) plus returning `{ out, err, code }` (throwing on non-zero exit unless `opts.allowNonZero === true`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/shared.test.js`
Expected: PASS (4 passed, 0 failed).

- [ ] **Step 5: Commit**

```powershell
git add app/server/shared tests/v2/shared.test.js
git commit -m "feat(v2): add shared foundation modules (constants, redact, paths, proc)"
```

---

### Task 2: Platform Adapters (`platform/instance.js`, `desktop.js`, `folder-picker.js`)

**Files:**
- Create: `app/server/platform/instance.js`
- Create: `app/server/platform/desktop.js`
- Create: `app/server/platform/folder-picker.js`
- Test: `tests/v2/platform.test.js`

**Interfaces:**
- Consumes: `shared/constants.js`, `shared/paths.js`, `shared/proc.js`, `shared/redact.js`.
- Produces:
  - `instance.js`: `{ acquire(mode: 'normal'|'offline', start: ()=>Promise<boolean>, reopen: ()=>Promise<void>, fail: (code: number)=>void): net.Server }`.
  - `desktop.js`: `{ detectDesktopApps(): { agy: boolean, agyPath: string, codex: boolean, codexPkg: string }, openDesktopApp(kind: 'agy'|'codex', projectDir: string): void, openExplorer(dir: string): void }`.
  - `folder-picker.js`: `{ pickFolder(initialDir?: string): Promise<string> }`.

- [ ] **Step 1: Write the failing test in `tests/v2/platform.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectDesktopApps, openDesktopApp } = require('../../app/server/platform/desktop');
const { pickFolder } = require('../../app/server/platform/folder-picker');
const { acquire } = require('../../app/server/platform/instance');

test('platform modules export expected contracts and guard invalid inputs', () => {
  assert.equal(typeof acquire, 'function');
  assert.equal(typeof pickFolder, 'function');
  const apps = detectDesktopApps();
  assert.equal(typeof apps.agy, 'boolean');
  assert.equal(typeof apps.codex, 'boolean');
  assert.throws(() => openDesktopApp('unknown', process.cwd()), /未知|仅支持/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/platform.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `instance.js`, `desktop.js`, and `folder-picker.js`**

- `instance.js`: Port `app/server/instance.js` keeping the exact named pipe hash derived from `LEGACY_PROJECTS_DIR.toLowerCase()` so v2 shares the same single-instance lock namespace with v1 and prevents duplicate instances.
- `desktop.js`: Port `desktopApps`, `openDesktop`, and `openExplorer` (`explorer.exe`) from `app/server/core.js` & `server.js`, using `safeDirectory` before launching.
- `folder-picker.js`: Extract the 55-line Windows `IFileOpenDialog` PowerShell C# script verbatim from `app/server/server.js:355-415` into `pickFolder(initialDir)`, adding an internal `picking` guard that throws `'文件夹选择窗口已打开，请在桌面或任务栏查看'` on concurrent calls.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/platform.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/platform tests/v2/platform.test.js
git commit -m "feat(v2): extract platform adapters (instance lock, desktop launcher, folder picker)"
```

---

### Task 3: Shared Stdio JSON-RPC Client (`providers/jsonrpc-client.js`)

**Files:**
- Create: `app/server/providers/jsonrpc-client.js`
- Test: `tests/v2/jsonrpc.test.js`

**Interfaces:**
- Consumes: `shared/proc.js` (`killTree`).
- Produces:
  - `callStdioJsonRpc(bin: string[], args: string[], handler: (send: (obj)=>void, msg: object)=>boolean|'done'|void, opts?: { cwd?: string, timeoutMs?: number, maxBytes?: number, initMessage?: object }): Promise<void>` — spawns stdio server, handles line buffering, enforces byte cap (default `2MB`) and timeout, tears down cleanly with `killTree` on error/timeout.

- [ ] **Step 1: Write the failing test in `tests/v2/jsonrpc.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { callStdioJsonRpc } = require('../../app/server/providers/jsonrpc-client');

test('callStdioJsonRpc completes multi-step handshake and enforces timeout/size cap', async () => {
  const script = `
    const rl = require('readline').createInterface({ input: process.stdin });
    rl.on('line', (l) => {
      const m = JSON.parse(l);
      if (m.id === 1) console.log(JSON.stringify({ id: 1, result: { ok: true } }));
      if (m.id === 2) console.log(JSON.stringify({ id: 2, result: { items: ['m1'] } }));
    });
  `;
  let got = null;
  await callStdioJsonRpc([process.execPath], ['-e', script], (send, msg) => {
    if (msg.id === 1) { send({ method: 'initialized', params: {} }); send({ id: 2, method: 'model/list', params: {} }); }
    else if (msg.id === 2) { got = msg.result.items; return 'done'; }
  }, { initMessage: { id: 1, method: 'initialize', params: {} }, timeoutMs: 5000 });
  assert.deepEqual(got, ['m1']);

  await assert.rejects(
    callStdioJsonRpc([process.execPath], ['-e', 'setTimeout(()=>{},10000)'], () => {}, { timeoutMs: 120 }),
    /超时/
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/jsonrpc.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `callStdioJsonRpc` in `app/server/providers/jsonrpc-client.js`**

Unify the duplicated stdio JSON-RPC boilerplate from legacy `catalog.js:32-107` and `quota.js:99-154`. Ignore notifications (`msg.method && msg.id === undefined`), close `stdin` when `handler` returns `'done'`, resolve on process exit or immediately after `'done'` drain.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/jsonrpc.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/providers/jsonrpc-client.js tests/v2/jsonrpc.test.js
git commit -m "feat(v2): add shared stdio JSON-RPC client for provider metadata queries"
```

---

### Task 4: Tiered Permission Matrix (`providers/permissions.js`)

**Files:**
- Create: `app/server/providers/permissions.js`
- Test: `tests/v2/permissions.test.js`

**Interfaces:**
- Consumes: `shared/redact.js`.
- Produces:
  - `MODES = Object.freeze(['research', 'dev', 'review'])`.
  - `validateModelId(id: string): void`, `validateEffort(effort: string): void`.
  - `buildAgyArgs(req: TurnRequest, caps?: ProviderCapabilities): { args: string[], warnings: string[] }`.
  - `buildCodexArgs(req: TurnRequest, caps?: ProviderCapabilities): { args: string[], warnings: string[] }`.
  - `buildSystemPrompt(req: TurnRequest): string`.
  - `TurnRequest` shape: `{ prompt: string, workDir: string, mode: 'research'|'dev'|'review', allowMcp?: boolean, allowInstall?: boolean, model?: string, effort?: string, threadId?: string, attachments?: Array<{ relPath: string, absPath: string, mime: string, isImage: boolean }>, handoffSummary?: string, handoffFileRel?: string, roleHint?: 'planner'|'implementer'|'reviewer'|null }`.

- [ ] **Step 1: Write the failing test in `tests/v2/permissions.test.js`**

```js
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/permissions.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `app/server/providers/permissions.js`**

Implement exact CLI argument mapping per Spec §6.2:
- Antigravity `research`/`review`: `--mode=plan`, `--sandbox`, `--settings` denying `write_to_file`, `replace_file_content`, `multi_replace_file_content`, `sed_file`, `notebook_edit`, `notebook_execution`, `delete_knowledge`, `command`, `run_command` (plus `mcp` when `!allowMcp`).
- Antigravity `dev`: `--mode=auto`, `--sandbox`; include `--settings {"permissions":{"deny":["mcp"]}}` only when `!allowMcp`. Include `--resume <threadId>`, `--model <model>`, `--effort <effort>`, `--input-format stream-json --output-format stream-json`.
- Codex: Top-level `-a never -s <read-only|workspace-write> -C <workDir>` (+ `-c mcp_servers={}` when `!allowMcp`, `-c sandbox_workspace_write.network_access=true` when `mode==='dev' && allowInstall && caps.supportsNetworkToggle!==false`, `-c model_reasoning_effort=...`, `-m <model>`), followed by either `exec --json --color never --skip-git-repo-check [-i <img...>] -` or `exec resume --json --skip-git-repo-check [-i <img...>] <threadId> -`.
- Asymmetric degradation: throw explicit Chinese errors if `caps.supportsReadOnly === false` on `research`/`review`, or if `!allowMcp && caps.supportsMcpConfig === false`; push a Chinese warning (do NOT throw) if `allowInstall && caps.supportsNetworkToggle === false`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/permissions.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/providers/permissions.js tests/v2/permissions.test.js
git commit -m "feat(v2): add tiered permission matrix and CLI flag builder"
```

---

### Task 5: Antigravity & Codex Multi-Turn Providers (`agy-provider.js`, `codex-provider.js`)

**Files:**
- Create: `app/server/providers/agy-provider.js`
- Create: `app/server/providers/codex-provider.js`
- Test: `tests/v2/providers.test.js`

**Interfaces:**
- Consumes: `shared/proc.js`, `shared/redact.js`, `shared/constants.js`, `providers/jsonrpc-client.js`, `providers/permissions.js`.
- Produces:
  - `createAgyProvider(deps?)` and `createCodexProvider(deps?)` each returning an `AgentProvider`:
    - `id: 'agy' | 'codex'`
    - `probe(): Promise<{ ok: boolean, version: string, auth: 'ok'|'no'|'unknown'|'none', authLabel: string, text: string, capabilities: { supportsReadOnly: boolean, supportsMcpConfig: boolean, supportsNetworkToggle: boolean, reasons: string[] } }>`
    - `listModels(refresh?: boolean): Promise<{ items: Array<{ id, name, efforts?, family? }>, at: number, error?: string }>`
    - `getQuota(refresh?: boolean): Promise<object>`
    - `runTurn(req: TurnRequest, onEvent: (ev: StreamEvent)=>void, signal?: AbortSignal): Promise<{ text: string, threadId: string|null, commands: Array<{ command, code, tail, invalid? }>, usage: object|null, changedAfterTest: boolean, warnings: string[] }>`
  - Standardized `StreamEvent` types emitted via `onEvent`: `{ type: 'text.delta', delta }`, `{ type: 'thinking.delta', delta }`, `{ type: 'tool.started', name, input? }`, `{ type: 'tool.completed', name }`, `{ type: 'command.started', command }`, `{ type: 'command.output', chunk }`, `{ type: 'command.completed', command, code, tail }`, `{ type: 'thread.bound', threadId }`.

- [ ] **Step 1: Write the failing test in `tests/v2/providers.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAgyProvider } = require('../../app/server/providers/agy-provider');
const { createCodexProvider } = require('../../app/server/providers/codex-provider');

test('agy-provider parses init conversation_id, text_delta, tool steps, and final result', async () => {
  const fakeEvents = [
    JSON.stringify({ event: 'init', conversation_id: 'agy-conv-42' }),
    JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'read_file' } }),
    JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: '你好' } }),
    JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '你好世界', usage: { input_tokens: 10, output_tokens: 5 } } }),
  ];
  const agy = createAgyProvider({
    resolveBin: async () => ['fake-agy'],
    runProcess: async (bin, args, opts) => {
      for (const l of fakeEvents) opts.onLine?.(l);
      return { out: fakeEvents.join('\n'), err: '', code: 0 };
    },
  });
  const seen = [];
  const res = await agy.runTurn({ prompt: 'hi', workDir: process.cwd(), mode: 'research' }, (ev) => seen.push(ev));
  assert.equal(res.threadId, 'agy-conv-42');
  assert.equal(res.text, '你好世界');
  assert.ok(seen.some((e) => e.type === 'text.delta' && e.delta === '你好'));
  assert.ok(seen.some((e) => e.type === 'tool.started' && e.name === 'read_file'));
});

test('codex-provider captures thread_id, streams reasoning/commands/text, and supports resume fallback', async () => {
  const fakeEvents = [
    JSON.stringify({ type: 'thread.started', thread_id: 'codex-thr-99' }),
    JSON.stringify({ type: 'turn.started' }),
    JSON.stringify({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'node --test' } }),
    JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'node --test', exit_code: 0, aggregated_output: '2 passed' } }),
    JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: '修复完成' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 8 } }),
  ];
  const codex = createCodexProvider({
    resolveBin: async () => ['fake-codex'],
    runProcess: async (bin, args, opts) => {
      for (const l of fakeEvents) opts.onLine?.(l);
      return { out: fakeEvents.join('\n'), err: '', code: 0 };
    },
  });
  const seen = [];
  const res = await codex.runTurn({ prompt: 'fix', workDir: process.cwd(), mode: 'dev' }, (ev) => seen.push(ev));
  assert.equal(res.threadId, 'codex-thr-99');
  assert.equal(res.text, '修复完成');
  assert.equal(res.commands.length, 1);
  assert.equal(res.commands[0].code, 0);
  assert.ok(seen.some((e) => e.type === 'command.completed' && e.code === 0));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/providers.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `agy-provider.js` and `codex-provider.js`**

- `agy-provider.js`:
  - `probe()`: checks `--version`, `login --status`, and `--help` for `--mode`, `--sandbox`, `--settings`, `--resume` to populate `capabilities`.
  - `listModels()`: runs `agy models`, applies family-level grouping (ported from legacy `catalog.js:families`).
  - `getQuota()`: runs `agy usage`, parses Gemini/Claude 5h + weekly quotas (ported from legacy `quota.js:parseAgyUsage`).
  - `runTurn()`: sends NDJSON `{ event: 'user', message: { content: fullPrompt } }\n` over stdin (attaching relative paths under `.duorun/attachments/` for attachments), emits real-time `StreamEvent`s without 500-char truncation, captures `conversation_id` from `init` or `result`.
- `codex-provider.js`:
  - `probe()`: checks `--version`, `login status`, `exec --help`, `sandbox --help` to detect `supportsReadOnly`, `supportsMcpConfig`, `supportsNetworkToggle`.
  - `listModels()` & `getQuota()`: both reuse `callStdioJsonRpc` against `codex app-server --listen stdio://` (`model/list` and `account/rateLimits/read`), with session JSONL fallback + expired-reset check from legacy `quota.js:readCodexQuota`.
  - `runTurn()`: streams JSONL events (`thread.started`, `reasoning`, `command_execution`, `file_change`, `agent_message`, `turn.completed`), emits standardized `StreamEvent`s, preserves `thread_id`. If `req.threadId` fails specifically with resume/session-not-found error, retry once cleanly without `threadId` using `handoffSummary` and emit a warning.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/providers.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/providers/agy-provider.js app/server/providers/codex-provider.js tests/v2/providers.test.js
git commit -m "feat(v2): implement multi-turn agy and codex provider adapters"
```

---

### Task 6: Mock Provider & Provider Registry (`mock-provider.js`, `registry.js`)

**Files:**
- Create: `app/server/providers/mock-provider.js`
- Create: `app/server/providers/registry.js`
- Test: `tests/v2/registry.test.js`

**Interfaces:**
- Consumes: `providers/agy-provider.js`, `providers/codex-provider.js`, `providers/permissions.js`.
- Produces:
  - `createMockProvider(id: 'agy'|'codex', responder?: Function): AgentProvider`.
  - `createProviderRegistry({ providers?, offline? })`: `{ get(id), probeAll(force?), listModels(id, refresh?), getQuota(refresh?), supports(id, model, effort), getSnapshot() }`.

- [ ] **Step 1: Write the failing test in `tests/v2/registry.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMockProvider } = require('../../app/server/providers/mock-provider');
const { createProviderRegistry } = require('../../app/server/providers/registry');

test('registry caches models/quota, supports offline mock providers, and validates model efforts', async () => {
  const reg = createProviderRegistry({
    offline: false,
    providers: { agy: createMockProvider('agy'), codex: createMockProvider('codex') },
  });
  const probed = await reg.probeAll();
  assert.equal(probed.agy.ok, true);
  assert.equal(probed.codex.ok, true);
  const cat = await reg.listModels('codex', false);
  assert.ok(cat.items.length > 0);
  const q = await reg.getQuota(false);
  assert.equal(q.codex.ok, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/registry.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `mock-provider.js` and `registry.js`**

- `mock-provider.js`: deterministic streaming provider emitting `thinking.delta`, `text.delta`, optional `command.*` events, and stable `threadId` (`mock-<id>-<seq>`), usable for offline mode and all Phase 2–4 tests.
- `registry.js`: manages 5-minute model cache and 3-minute quota cache with in-flight deduplication (`pending` Map), exposes `getSnapshot()` for `/api/providers`. When `offline: true`, defaults to `MockProvider` for demo turns while marking `probeAll()` tools as `离线模式`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/registry.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/providers/mock-provider.js app/server/providers/registry.js tests/v2/registry.test.js
git commit -m "feat(v2): add mock provider and unified provider registry"
```

---

### Task 7: Git Worktree Engine & Dependency Env Bridge (`workspace/git.js`, `env-bridge.js`)

**Files:**
- Create: `app/server/workspace/git.js`
- Create: `app/server/workspace/env-bridge.js`
- Test: `tests/v2/workspace-git.test.js`

**Interfaces:**
- Consumes: `shared/proc.js`, `shared/paths.js`, `shared/constants.js`.
- Produces:
  - `git.js`:
    - `detectGitRepo(sourceDir: string): Promise<{ isGit: boolean, repoRoot?: string, subPath?: string, branch?: string, isDirty?: boolean }>`
    - `createWorktree(repoRoot: string, branchName: string, wtDir: string): Promise<void>`
    - `removeWorktree(repoRoot: string, wtDir: string, branchName?: string): Promise<void>`
    - `ensureExclude(workDir: string, patterns: string[]): Promise<void>`
    - `getGitDiff(workDir: string, subPath?: string, opts?: { maxInlineBytes?: number, file?: string }): Promise<{ files: Array<{ path, status: 'A'|'M'|'D'|'R', additions, deletions, binary, tooLarge, patch }>, summary: { total, added, modified, deleted } }>`
    - `withRepoLock(repoKey: string, fn: ()=>Promise<T>): Promise<T>`
  - `env-bridge.js`:
    - `buildInjectedEnv(sourceDir: string, baseEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv`

- [ ] **Step 1: Write the failing test in `tests/v2/workspace-git.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { detectGitRepo, createWorktree, removeWorktree, ensureExclude, getGitDiff, withRepoLock } = require('../../app/server/workspace/git');
const { buildInjectedEnv } = require('../../app/server/workspace/env-bridge');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-git-'));
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  fs.mkdirSync(path.join(dir, 'packages', 'app'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'root.txt'), 'root\n');
  fs.writeFileSync(path.join(dir, 'packages', 'app', 'index.js'), 'const x = 1;\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
  return dir;
}

test('worktree creation, subPath-scoped diff, .duorun exclusion, and cleanup work cleanly', async () => {
  const repo = makeTempRepo();
  const wtRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-wt-'));
  const wtDir = path.join(wtRoot, 'wt1');
  try {
    const info = await detectGitRepo(path.join(repo, 'packages', 'app'));
    assert.equal(info.isGit, true);
    assert.equal(info.subPath, 'packages/app');

    await createWorktree(info.repoRoot, 'duorun/test01', wtDir);
    await ensureExclude(wtDir, ['.duorun/']);
    fs.mkdirSync(path.join(wtDir, '.duorun'), { recursive: true });
    fs.writeFileSync(path.join(wtDir, '.duorun', 'handoff.md'), 'internal');
    fs.writeFileSync(path.join(wtDir, 'root.txt'), 'outside-subpath\n');
    fs.writeFileSync(path.join(wtDir, 'packages', 'app', 'index.js'), 'const x = 2;\n');
    fs.writeFileSync(path.join(wtDir, 'packages', 'app', 'new.js'), 'export default 1;\n');

    const diff = await getGitDiff(wtDir, 'packages/app');
    const paths = diff.files.map((f) => f.path).sort();
    assert.deepEqual(paths, ['index.js', 'new.js']);
    assert.match(diff.files.find((f) => f.path === 'index.js').patch, /\+const x = 2;/);
    assert.equal(diff.summary.total, 2);

    await removeWorktree(info.repoRoot, wtDir, 'duorun/test01');
    assert.equal(fs.existsSync(wtDir), false);
  } finally {
    fs.rmSync(wtRoot, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('withRepoLock serializes concurrent critical sections on the same repo', async () => {
  const order = [];
  await Promise.all([
    withRepoLock('repo-a', async () => { order.push('1-start'); await new Promise((r) => setTimeout(r, 40)); order.push('1-end'); }),
    withRepoLock('repo-a', async () => { order.push('2-start'); order.push('2-end'); }),
  ]);
  assert.deepEqual(order, ['1-start', '1-end', '2-start', '2-end']);
});

test('buildInjectedEnv injects existing node_modules and .venv without mutating source', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-env-'));
  try {
    fs.mkdirSync(path.join(src, 'node_modules', '.bin'), { recursive: true });
    fs.mkdirSync(path.join(src, '.venv', 'Scripts'), { recursive: true });
    const env = buildInjectedEnv(src, { PATH: 'C:\\Windows\\System32' });
    assert.ok(env.NODE_PATH.includes(path.join(src, 'node_modules')));
    assert.ok(env.PATH.includes(path.join(src, '.venv', 'Scripts')));
    assert.equal(env.VIRTUAL_ENV, path.join(src, '.venv'));
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/workspace-git.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `workspace/git.js` and `workspace/env-bridge.js`**

- `git.js`:
  - `detectGitRepo`: runs `git -C <dir> rev-parse --show-toplevel` and `git status --porcelain`; computes normalized POSIX `subPath` via `path.relative(repoRoot, realSource)`.
  - `ensureExclude`: resolves the worktree's real `git-common-dir` / `git-dir` via `git rev-parse --git-path info/exclude` and appends missing patterns idempotently so `.duorun/` never leaks into `git status` or `git diff`.
  - `getGitDiff`: uses `git status --porcelain -uall -- <subPath>` to include both tracked modifications and untracked new files; strips the `subPath/` prefix from returned relative paths; generates unified patches (`git diff -- <file>` for tracked, synthetic `--- /dev/null` / `+++ b/<file>` patch for untracked text files); flags files exceeding `maxInlineBytes` (200KB) as `tooLarge: true` with empty `patch` unless specifically requested by `opts.file`.
  - `withRepoLock`: Promise chain Map keyed by lowercase normalized `repoKey`.
- `env-bridge.js`: checks `node_modules`, `node_modules/.bin`, `.venv/Scripts` (or `.venv/bin`), `venv/Scripts` inside `sourceDir` and appends them to `NODE_PATH`, `PATH`, and `VIRTUAL_ENV` on a cloned env object.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/workspace-git.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/workspace/git.js app/server/workspace/env-bridge.js tests/v2/workspace-git.test.js
git commit -m "feat(v2): add Git worktree engine, subPath-scoped diff, and env bridge"
```

---

### Task 8: Non-Git Copy Store (`workspace/copy-store.js`)

**Files:**
- Create: `app/server/workspace/copy-store.js`
- Test: `tests/v2/workspace-copy.test.js`

**Interfaces:**
- Consumes: `shared/paths.js`, `shared/constants.js`, `shared/proc.js`, `workspace/git.js` (`ensureExclude`).
- Produces:
  - `createCopyWorkspace(sourceDir: string, targetDir: string, signal?: AbortSignal): Promise<{ files: number, bytes: number, skipped: string[] }>`
  - `initLocalGitBaseline(workDir: string): Promise<{ hasGitBaseline: boolean }>`
  - `removeCopyWorkspace(targetDir: string): Promise<void>`

- [ ] **Step 1: Write the failing test in `tests/v2/workspace-copy.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCopyWorkspace, initLocalGitBaseline, removeCopyWorkspace } = require('../../app/server/workspace/copy-store');
const { getGitDiff } = require('../../app/server/workspace/git');

test('copy-store copies allowed files, skips secrets, and initializes local git diff baseline', async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-csrc-'));
  const dstRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-cdst-'));
  const dst = path.join(dstRoot, 'project');
  try {
    fs.writeFileSync(path.join(src, 'app.js'), 'console.log(1);\n');
    fs.writeFileSync(path.join(src, '.env'), 'SECRET=1\n');
    fs.mkdirSync(dst);
    const info = await createCopyWorkspace(src, dst);
    assert.equal(info.files, 1);
    assert.ok(info.skipped.includes('.env'));
    const base = await initLocalGitBaseline(dst);
    assert.equal(base.hasGitBaseline, true);
    fs.writeFileSync(path.join(dst, 'app.js'), 'console.log(2);\n');
    const diff = await getGitDiff(dst);
    assert.equal(diff.files.length, 1);
    assert.equal(diff.files[0].path, 'app.js');
    await removeCopyWorkspace(dst);
    assert.equal(fs.existsSync(dst), false);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dstRoot, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/workspace-copy.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `app/server/workspace/copy-store.js`**

Port safe sliced copy from `core.js:copySteps` (respecting `shouldIgnore`, symlink rejection, `LIMITS.MAX_COPY_FILES` / `MAX_COPY_BYTES`). In `initLocalGitBaseline`, run `git init`, set local repo-only `user.name`/`user.email` (`DuoRun`/`local@duorun`), `ensureExclude(workDir, ['.duorun/'])`, `git add -A`, and `git commit --allow-empty -m duorun:base` (gracefully returning `{ hasGitBaseline: false }` if `git` is absent). In `removeCopyWorkspace`, assert `targetDir` is inside `WORKSPACES_DIR` (or explicit allowed test root) before `fs.rmSync`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/workspace-copy.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/server/workspace/copy-store.js tests/v2/workspace-copy.test.js
git commit -m "feat(v2): add copy-store fallback with local git diff baseline"
```

---

### Task 9: Apply & Rollback Engine + Unified Workspace Manager (`apply-engine.js`, `manager.js`)

**Files:**
- Create: `app/server/workspace/apply-engine.js`
- Create: `app/server/workspace/manager.js`
- Test: `tests/v2/workspace-apply.test.js`

**Interfaces:**
- Consumes: `shared/paths.js`, `shared/constants.js`, `workspace/git.js`, `workspace/env-bridge.js`, `workspace/copy-store.js`.
- Produces:
  - `apply-engine.js`:
    - `applyChangesToSource({ sourceDir, workDir, subPath?, files, backupsRoot }): Promise<{ applyId, applied: Array<{ path, op: 'A'|'M'|'D' }>, backupDir }>`
    - `rollbackApply({ sourceDir, subPath?, backupsRoot, applyId? }): Promise<{ ok: boolean, applyId: string, restored?: string[], removed?: string[], conflicts?: string[] }>`
    - `listBackups(backupsRoot: string): Array<{ applyId, createdAt, rolledBack, count }>`
  - `manager.js`:
    - `createWorkspaceManager({ workspacesDir? })`:
      - `provision({ sessionId, sourceDir?, bringDirty? }): Promise<WorkspaceDescriptor>` (`{ type: 'worktree'|'copy'|'empty', sourceDir, repoRoot, subPath, branchName, wtRoot, workDir, createdAt }`)
      - `getDiff(ws, opts?): Promise<DiffResult>`
      - `inspectDirty(ws): Promise<{ hasChanges: boolean, total: number }>`
      - `apply(ws, { files, backupsRoot }): Promise<ApplyResult>`
      - `rollback(ws, { backupsRoot, applyId? }): Promise<RollbackResult>`
      - `listBackups(backupsRoot): Array<{ applyId, createdAt, rolledBack, count }>`
      - `cleanup(ws, { mode: 'keep'|'delete' }): Promise<{ cleaned: boolean }>`
      - `buildEnv(ws, baseEnv?): NodeJS.ProcessEnv`
      - `syncInternalFile(ws, relUnderDuorun: string, contentOrBuffer: string|Buffer): string`
      - `browseSource(sourceDir: string, relDir?: string): { source: string, relDir: string, entries: Array<{ name, rel, isDir, size }>, truncated: boolean }`

- [ ] **Step 1: Write the failing test in `tests/v2/workspace-apply.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');

test('provision worktree, apply selected files to source working tree without git commit, and safely rollback', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-mgr-'));
  const repo = path.join(base, 'repo');
  const workspacesDir = path.join(base, 'workspaces');
  const backupsRoot = path.join(base, 'backups');
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
  execFileSync('git', ['init'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 't@local'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: repo });
  fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'v1\n');
  fs.writeFileSync(path.join(repo, 'sub', 'del.txt'), 'gone\n');
  execFileSync('git', ['add', '-A'], { cwd: repo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });
  const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

  try {
    const mgr = createWorkspaceManager({ workspacesDir });
    const ws = await mgr.provision({ sessionId: 'sess1234', sourceDir: path.join(repo, 'sub') });
    assert.equal(ws.type, 'worktree');
    assert.equal(ws.subPath, 'sub');

    fs.writeFileSync(path.join(ws.workDir, 'a.txt'), 'v2\n');
    fs.writeFileSync(path.join(ws.workDir, 'added.txt'), 'hi\n');
    fs.unlinkSync(path.join(ws.workDir, 'del.txt'));

    const applied = await mgr.apply(ws, { files: ['a.txt', 'added.txt', 'del.txt'], backupsRoot });
    assert.equal(applied.applied.length, 3);
    assert.equal(fs.readFileSync(path.join(repo, 'sub', 'a.txt'), 'utf8'), 'v2\n');
    assert.equal(fs.existsSync(path.join(repo, 'sub', 'added.txt')), true);
    assert.equal(fs.existsSync(path.join(repo, 'sub', 'del.txt')), false);
    // Must NOT auto-commit to source repo and MUST keep worktree intact!
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(), headBefore);
    assert.equal(fs.existsSync(ws.workDir), true);

    // Manual edit after apply must block rollback safely with conflict list
    fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'manual-user-edit\n');
    const blocked = await mgr.rollback(ws, { backupsRoot });
    assert.equal(blocked.ok, false);
    assert.deepEqual(blocked.conflicts, ['a.txt']);
    assert.equal(fs.readFileSync(path.join(repo, 'sub', 'a.txt'), 'utf8'), 'manual-user-edit\n');

    // Revert manual edit -> rollback succeeds atomically
    fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'v2\n');
    const rolled = await mgr.rollback(ws, { backupsRoot });
    assert.equal(rolled.ok, true);
    assert.equal(fs.readFileSync(path.join(repo, 'sub', 'a.txt'), 'utf8'), 'v1\n');
    assert.equal(fs.existsSync(path.join(repo, 'sub', 'added.txt')), false);
    assert.equal(fs.readFileSync(path.join(repo, 'sub', 'del.txt'), 'utf8'), 'gone\n');

    // Cleanup keep vs delete
    await mgr.cleanup(ws, { mode: 'keep' });
    assert.equal(fs.existsSync(ws.workDir), true);
    await mgr.cleanup(ws, { mode: 'delete' });
    assert.equal(fs.existsSync(ws.workDir), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/workspace-apply.test.js`
Expected: FAIL with `Cannot find module`.

- [ ] **Step 3: Implement `workspace/apply-engine.js` and `workspace/manager.js`**

- `apply-engine.js`:
  - Validates every requested relative path via `resolveSubPath` on both `workDir` and `sourceDir` (rejecting symlinks, `..`, `.duorun/*`, and `nlink !== 1`).
  - Runs inside `withRepoLock(sourceDir, ...)`.
  - Computes SHA-256 of every source file before write, copies originals into `backupsRoot/<applyId>/files/<rel>`, records `existed: boolean`, writes changes from `workDir` (or deletes on `'D'`), records post-apply SHA-256 `afterHash` (or `null` for `'D'`) in `manifest.json`.
  - `rollbackApply`: locates latest non-rolled-back manifest (or explicit `applyId`), verifies every affected file's current hash in `sourceDir` equals `afterHash` (missing matches `null`); if ANY mismatch exists, returns `{ ok: false, applyId, conflicts }` without modifying disk; otherwise atomically restores originals and marks `manifest.rolledBack = true`.
- `manager.js`:
  - Orchestrates `detectGitRepo` → `worktree` (default) vs `copy` vs `empty`, supports `bringDirty` by copying tracked/untracked non-ignored modified files from source to worktree without touching source, writes `.duorun/` to `.git/info/exclude`, exposes `syncInternalFile` (always under `<workDir>/.duorun/`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/workspace-apply.test.js`
Expected: PASS.

- [ ] **Step 5: Run full Phase 1 verification & commit**

Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/*.test.js`
Expected: All Phase 1 tests PASS with 0 failures; legacy tests remain unaffected.

```powershell
git add app/server/workspace/apply-engine.js app/server/workspace/manager.js tests/v2/workspace-apply.test.js
git commit -m "feat(v2): implement apply/rollback engine and unified workspace manager"
```
