# DuoRun v2.5.0 Fast Connect & SWR Cache Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut DuoRun startup connection time to sub-second via fingerprint-verified persistent SWR caching, decouple single-agent message turns from cross-engine probing, eliminate 6 serial Git subprocesses on blank workspaces without losing diff previews, and surface granular real-time connection stages and first-token timing.

**Architecture:**
- Add process-level binary lookup cache, strict Windows Store Codex path priming, and `size:mtimeMs` binary fingerprinting in `shared/proc.js`; convert `providers/cli.js` to concurrent `Promise.all` probing plus 1-subprocess auth-only revalidation when binary fingerprints match.
- Add `providers/cache.js` for atomic `0o600` persistence (`provider-cache.json`) and upgrade `providers/registry.js` with synchronous startup SWR hydration, `probeOne(id, force)`, SWR `listModels()`, and async `warmup()` hooked into `app/server/index.js`.
- Extract pure-Node added-file unified diff generation into `workspace/git.js` and reuse it in `workspace/copy-store.js`'s `manifestDiff()` so `workspace/manager.js` skips `initLocalGitBaseline()` for `type === 'empty'` workspaces with zero diff-preview regression.
- Emit protocol-level transient `turn.ready` from providers, convert it to non-persisted `turn.stage` SSE events in `session/runtime.js` alongside `timing: { prepMs, launchMs, firstTokenMs, totalMs }` on `turn.completed`, preserve seq-dedup invariants in `app/ui/modules/store.js`, stagger quota fetch after providers in `main.js`, and render stage pills and first-token latency in `chat-view.js` / `usage.js`.

**Tech Stack:** Node.js (`node:test`, `node:fs`, `node:path`, `node:child_process`), Vanilla ESM frontend (zero build step, no `.innerHTML`), CSS design tokens.

**Spec:** [2026-12-25-fast-connect-swr-cache-design.md](../specs/2026-12-25-fast-connect-swr-cache-design.md)

## Global Constraints

- Strictly preserve layer boundaries verified by `tests/v2/cutover.test.js`: `shared` depends only on `node:*` and `./*`; `providers` and `workspace` depend only on `shared` and own layer; `session` depends only on `shared`, `providers`, `workspace`; `app/ui/modules/*.js` must never use `.innerHTML =`.
- Never expose local `bin` paths or `fingerprint` in `GET /api/providers` responses or logs; `provider-cache.json` must use `0o600` atomic write and never touch disk in `DUORUN_OFFLINE=1` or when `cacheFile` is omitted.
- Never run `clean()` on `bin` inside `provider-cache.json`; strictly validate Store Codex cached paths against `%ProgramFiles%\WindowsApps\OpenAI.Codex_*\app\resources\codex.exe` (non-symlink regular file, no `..`, `realpathSync` inside `WindowsApps`).
- Never write `turn.ready` or `turn.stage` into `events.jsonl` or assign them a `seq`.
- Never log in, call real AI models, or touch Windows `DuoRunAutoSync` during verification; all automated tests run under `$env:DUORUN_OFFLINE='1'; $env:DUORUN_NO_OPEN='1'`.

## Review Focus

1. Tampered or symlinked Store Codex paths in `provider-cache.json` must be rejected by `primeStoreCodex()`, and `GET /api/providers` must omit `bin` and `fingerprint` (pinned in Task 1 & Task 2).
2. Binary upgrades or deletions changing `size:mtimeMs` must invalidate hydrated disk probe and model caches and trigger full concurrent re-probing (pinned in Task 2).
3. Blank workspace (`type === 'empty'`) skipping `git init` must still ignore `.duorun/`, support `namesOnly`, compute unified diff + line counts with `clean()` redaction, mark binary files, and honor `maxInlineBytes`/`tooLarge` with single-file expansion (pinned in Task 3).
4. Antigravity resume turns (`conversation_id === req.threadId`) must still emit `turn.ready` so status transitions from `启动助手` to `等待首字` without persisting `turn.ready` or `turn.stage` into `events.jsonl` (pinned in Task 4).
5. Receiving a seq-less `turn.stage` event in `app/ui/modules/store.js` must not break sequenced-event deduplication (`seq <= lastSeq`), and `chat-view.js` / `usage.js` must format timing cleanly both with and without token usage (pinned in Task 5).

---

### Task 1: Binary Path Caching, Store Codex Boundary Priming & Concurrent / Auth-Only `cli.probe()`

**Files:**
- Modify: `app/server/shared/proc.js`
- Modify: `app/server/providers/cli.js`
- Modify: `app/server/providers/agy-provider.js`
- Modify: `app/server/providers/codex-provider.js`
- Test: `tests/v2/shared.test.js`, `tests/v2/providers.test.js`

**Interfaces:**
- Produces (`shared/proc.js`):
  - `fileFingerprint(bin: string[]): string`
  - `primeStoreCodex(exePath: string, opts?: { programFiles?: string, platform?: string }): boolean`
  - `clearToolCache(): void`
- Produces (`providers/cli.js` + provider exports):
  - `cli.probe(opts?: boolean | { force?: boolean, cachedProbe?: { ok: boolean, version: string, capabilities: object, fingerprint: string } }): Promise<ProbeResult>`
  - `cli.binMeta(): Promise<{ bin: string[], fingerprint: string }>`
  - `cli.syncFingerprint(): string`
  - `cli.seedCapabilities(caps: object): void`
  - Providers expose `getBinMeta`, `syncFingerprint`, `seedCapabilities` alongside `id`, `probe`, `listModels`, `getQuota`, `runTurn`.

- [ ] **Step 1: Write failing tests in `tests/v2/shared.test.js` and `tests/v2/providers.test.js`**
  - In `tests/v2/shared.test.js`: test `fileFingerprint(bin)` returns stable `size:mtimeMs` string and changes when file content/mtime changes, returns `''` for missing files; test `primeStoreCodex()` rejects paths outside `WindowsApps\OpenAI.Codex_*\app\resources\codex.exe`, paths containing `..`, and non-existent files, and accepts a valid temp-root simulated `WindowsApps\OpenAI.Codex_1.0\app\resources\codex.exe` when `programFiles` and `platform: 'win32'` are supplied; test `clearToolCache()` clears cached Store Codex.
  - In `tests/v2/providers.test.js`:
    - Test `cli.probe()` executes `--version`, `login`, `--help` (`sandbox --help` for codex) concurrently via `Promise.all` (verified by overlapping in-flight counter > 1).
    - Test `cli.probe({ cachedProbe })` with matching real-file `fingerprint` executes ONLY 1 subprocess (`login --status` / `login status`) and preserves `version` and `capabilities`.
    - Test `cli.probe({ force: true, cachedProbe })` ignores `cachedProbe` and runs all commands; `cli.probe()` does NOT clobber seeded `capabilities` while an async probe is in-flight.

- [ ] **Step 2: Run targeted tests to verify they fail**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/shared.test.js tests/v2/providers.test.js`
  - Expected: FAIL (`fileFingerprint is not a function` / concurrent probe assertion fails).

- [ ] **Step 3: Implement `shared/proc.js` and `providers/cli.js` (+ provider method exports)**
  - `app/server/shared/proc.js`: add `toolCache` Map checked at start of `resolveTool(name)` (validating `fs.statSync(f).isFile()` on cached paths), `fileFingerprint(bin)` hashing `size:mtimeMs` for all entries in `bin` (joining with `|` when `[node, script.js]`), `primeStoreCodex(exePath, opts)` with strict `WindowsApps\OpenAI.Codex_*\app\resources\codex.exe` + `lstatSync` non-symlink + `realpathSync` containment checks, and `clearToolCache()`.
  - `app/server/providers/cli.js`: update `probe(opts)` to run `Promise.all` concurrently on full probe and auth-only single subprocess when `!force && cachedProbe?.ok && cachedProbe.capabilities && fp && cachedProbe.fingerprint === fp`; keep public probe shape `{ ok, version, auth, authLabel, text, capabilities }` without `bin` or `fingerprint`; only assign `capabilities = failed` on error (never clobbering seeded caps mid-flight); add `binMeta()`, `syncFingerprint()`, `seedCapabilities(caps)`.
  - `app/server/providers/agy-provider.js` and `codex-provider.js`: expose `getBinMeta: cli.binMeta`, `syncFingerprint: cli.syncFingerprint`, `seedCapabilities: cli.seedCapabilities`.

- [ ] **Step 4: Run targeted tests to verify they pass**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/shared.test.js tests/v2/providers.test.js`
  - Expected: PASS.

---

### Task 2: Persistent SWR Disk Cache (`providers/cache.js`), Single-Engine `probeOne()` & Startup `warmup()`

**Files:**
- Create: `app/server/providers/cache.js`
- Modify: `app/server/providers/registry.js`
- Modify: `app/server/index.js`
- Test: `tests/v2/registry.test.js`, `tests/v2/http-api.test.js`

**Interfaces:**
- Consumes: `fileFingerprint`, `primeStoreCodex`, `clearToolCache`, `resolveTool` from `shared/proc.js`; `provider.probe`, `provider.getBinMeta`, `provider.syncFingerprint`, `provider.seedCapabilities`.
- Produces (`providers/cache.js`):
  - `createProviderCache(cacheFile?: string): { read(): Record<string, object>, writeProvider(id: string, patch: object): void }`
- Produces (`providers/registry.js`):
  - `createProviderRegistry({ providers, offline, cacheFile, onProvidersUpdated })` returns `{ get, probeOne, probeAll, getSnapshot, getQuota, listModels, supports, permission, warmup }`.

- [ ] **Step 1: Write failing tests in `tests/v2/registry.test.js` and `tests/v2/http-api.test.js`**
  - In `tests/v2/registry.test.js`:
    - Test `probeOne('agy')` resolves immediately without waiting for a deliberately hanging `codex.probe()`.
    - Test SWR disk cache hydration: first registry writes `provider-cache.json` (with `0o600`/atomic file, whitelisted fields, raw `bin`); second registry with same `cacheFile` and matching `syncFingerprint()` returns cached probe immediately on `probeOne()`, calls `seedCapabilities()`, triggers 1 background lightweight revalidation (`cachedProbe` passed), and invokes `onProvidersUpdated()` when auth/text changes.
    - Test fingerprint mismatch invalidation: changing `syncFingerprint()` on second registry discards cached probe & models and executes full probe.
    - Test SWR `listModels()` returns cached non-empty models immediately on matching fingerprint and refreshes in background; `refresh = true` awaits fresh models.
    - Test `offline: true` never creates or writes `cacheFile`.
  - In `tests/v2/http-api.test.js`: assert `GET /api/providers` `tools.agy` and `tools.codex` contain no `bin` or `fingerprint` properties.

- [ ] **Step 2: Run targeted tests to verify they fail**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/registry.test.js tests/v2/http-api.test.js`
  - Expected: FAIL (`reg.probeOne is not a function`).

- [ ] **Step 3: Implement `providers/cache.js`, `providers/registry.js`, and wire `app/server/index.js`**
  - `app/server/providers/cache.js`: depends only on `node:fs`, `node:path`, `../shared/paths`, `../shared/redact`. Whitelist-sanitizes `probe` (`ok`, `version`, `auth`, `authLabel`, `text`, `capabilities`) and `models` (`items`, `at`); stores `bin` (array of strings) and `fingerprint` raw; atomic write via `.tmp` + `renameSync` with `mode: 0o600`.
  - `app/server/providers/registry.js`: synchronous startup hydration from `cacheFile` (calling `primeStoreCodex` for cached codex binary when `!providers`, checking `syncFingerprint()` + 24h TTL `86400000` ms, seeding `capabilities`); per-engine `probeOne(id, force)` with 5-min hot TTL, request coalescing, 1-shot background SWR revalidation & `onProvidersUpdated` trigger; `probeAll(force)` delegating to `Promise.all([probeOne('agy', force), probeOne('codex', force)])`; SWR `listModels(id, refresh)`; `warmup()` calling `probeAll(false).catch(() => {})`.
  - `app/server/index.js`: wire `cacheFile: (!offline && !opts.providers) ? path.join(dataDir, 'provider-cache.json') : ''` and `onProvidersUpdated: () => sm?.notifyProviders()` (using late-bound `let sm` before `createSessionManager`); invoke `app.providerRegistry.warmup()` in `start()` right after `app.startListen()` succeeds.

- [ ] **Step 4: Run targeted tests to verify they pass**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/registry.test.js tests/v2/http-api.test.js tests/v2/app-entry.test.js`
  - Expected: PASS.

---

### Task 3: Blank Workspace Zero-Git Provisioning with Preserved Added-File Diff Preview

**Files:**
- Modify: `app/server/workspace/git.js`
- Modify: `app/server/workspace/copy-store.js`
- Modify: `app/server/workspace/manager.js`
- Test: `tests/v2/workspace-copy.test.js`, `tests/v2/workspace-apply.test.js`

**Interfaces:**
- Produces (`workspace/git.js`): `buildAddedFileDiff(abs: string, name: string, limit: number, opts?: { file?: string }): DiffFileEntry`
- Consumes (`workspace/copy-store.js`): `buildAddedFileDiff` from `./git` inside `manifestDiff(workDir, hashes, opts)`.

- [ ] **Step 1: Write failing tests in `tests/v2/workspace-copy.test.js`**
  - Test `wm.provision({ sessionId, workspaceMode: 'isolated' })` (empty workspace, no `sourceDir`) creates `type: 'empty'`, `hasGitBaseline: false`, NO `.git` directory, and `hashes: {}`.
  - Test adding a text file (with a fake secret `API_KEY=FAKE_SECRET_VAL`), a binary file (`Buffer.from([0, 1, 2])`), an oversized text file (`> maxInlineBytes`), and `.duorun/handoff.md`:
    - `getDiff(ws, { namesOnly: true })` returns only the 3 user files (excludes `.duorun/handoff.md`), without reading patches.
    - `getDiff(ws, { maxInlineBytes: 64 })` returns unified diff `patch` and `additions > 0` for the small text file (with `FAKE_SECRET_VAL` redacted), `binary: true` with empty patch for the binary file, and `tooLarge: true` with empty patch for the oversized file.
    - `getDiff(ws, { file: 'big.txt', maxInlineBytes: 64 })` expands the oversized file's `patch` inline.

- [ ] **Step 2: Run targeted tests to verify they fail**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/workspace-copy.test.js`
  - Expected: FAIL (`hasGitBaseline` is `true` / `.git` exists / `manifestDiff` returns `unavailable: true`).

- [ ] **Step 3: Implement `buildAddedFileDiff`, enhanced `manifestDiff`, and empty-workspace fast path**
  - `app/server/workspace/git.js`: extract `buildAddedFileDiff(abs, name, limit, opts)` from `getGitDiff` lines 125-145 and export it; reuse it inside `getGitDiff`.
  - `app/server/workspace/copy-store.js`: update `manifestDiff(workDir, hashes, opts = {})` to support `opts.namesOnly` and call `buildAddedFileDiff()` for `status === 'A'` (guarding `resolveSubPath(workDir, name)` and `lstatSync(abs).isFile()`). Keep `unavailable: true` only for non-Git `M`/`D` files.
  - `app/server/workspace/manager.js`: in `provision()`, when `!info.isGit && !src`, set `ws.workDir = ensureDirectory(ws.wtRoot); ws.hasGitBaseline = false; ws.hashes = Object.create(null);` without calling `initLocalGitBaseline()`.

- [ ] **Step 4: Run targeted tests to verify they pass**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/workspace-copy.test.js tests/v2/workspace-apply.test.js tests/v2/workspace-git.test.js`
  - Expected: PASS.

---

### Task 4: Protocol-Level `turn.ready`, Single-Engine `runtime.js` & Transient `turn.stage` + `timing`

**Files:**
- Modify: `app/server/providers/agy-provider.js`
- Modify: `app/server/providers/codex-provider.js`
- Modify: `app/server/providers/mock-provider.js`
- Modify: `app/server/session/runtime.js`
- Test: `tests/v2/providers.test.js`, `tests/v2/session-runtime.test.js`

**Interfaces:**
- Produces (providers): emit `{ type: 'turn.ready' }` once per turn upon first protocol ready frame (`agy`: `event === 'init'`, including resume turns where `id === threadId`; `codex`: `thread.started` or `turn.started`; `mock`: right before first work).
- Produces (`session/runtime.js`):
  - Calls `registry.probeOne(agent)` instead of `registry.probeAll()`.
  - Broadcasts non-persisted (no `seq`, not written to `events.jsonl`) `{ type: 'turn.stage', sessionId, agent, stage: 'preparing'|'launching'|'waiting', label: '检查环境'|'启动助手'|'等待首字' }`.
  - Intercepts `ev.type === 'turn.ready'` (never persisted to `events.jsonl`) to emit `stage: 'waiting'` and record `readyAt`.
  - Attaches `timing: { prepMs, launchMs, firstTokenMs, totalMs }` to `turn.completed`.

- [ ] **Step 1: Write failing tests in `tests/v2/providers.test.js` and `tests/v2/session-runtime.test.js`**
  - In `tests/v2/providers.test.js`: verify `agy` emits `turn.ready` on `{ event: 'init', conversation_id: 'same-id' }` even when `req.threadId === 'same-id'` (resume turn, no duplicate `thread.bound`); verify `codex` emits `turn.ready` once when both `thread.started` and `turn.started` arrive.
  - In `tests/v2/session-runtime.test.js`:
    - Test `sendDirectTurn` with `agent: 'agy'` succeeds even if `codex.probe()` never resolves (single-engine decoupling via `probeOne`).
    - Test broadcast receives `turn.stage` events (`preparing` → `launching` → `waiting`) with NO `seq`, `store.readEvents()` contains ZERO `turn.stage` and ZERO `turn.ready` entries, and `turn.completed` includes non-negative integer `timing: { prepMs, launchMs, firstTokenMs, totalMs }`.

- [ ] **Step 2: Run targeted tests to verify they fail**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/providers.test.js tests/v2/session-runtime.test.js`
  - Expected: FAIL (no `turn.ready` / `turn.stage` / `timing`, or single-engine test hangs/fails).

- [ ] **Step 3: Implement provider `turn.ready` and `session/runtime.js` stages + `timing`**
  - `agy-provider.js`: track `let readySent = false`; on `e.event === 'init'` (when `!readySent`), set `readySent = true` and `onEvent({ type: 'turn.ready' })`.
  - `codex-provider.js`: track `let readySent = false`; on `e.type === 'thread.started' || e.type === 'turn.started'` (when `!readySent`), set `readySent = true` and `emit({ type: 'turn.ready' })`.
  - `mock-provider.js`: emit `{ type: 'turn.ready' }` once right after `thread.bound`.
  - `session/runtime.js`:
    - Add `transient(type, data = {}) { onBroadcast({ ...data, type, sessionId: id }); }`.
    - Track `turnStartAt = Date.now()`, `launchAt = 0`, `readyAt = 0`, `firstTokenAt = 0`.
    - Emit `transient('turn.stage', { agent, stage: 'preparing', label: '检查环境' })` before `await registry.probeOne(agent)`.
    - Record `launchAt = Date.now()` and emit `transient('turn.stage', { agent, stage: 'launching', label: '启动助手' })` right before `provider.runTurn`.
    - Inside `runTurn` callback:
      - If `ev.type === 'turn.ready'`: record `if (!readyAt) readyAt = Date.now()`; if `!firstTokenAt`, emit `transient('turn.stage', { agent, stage: 'waiting', label: '等待首字' })`; `return` (do NOT persist!).
      - If `!firstTokenAt && ['text.delta', 'thinking.delta', 'tool.started', 'command.started'].includes(ev.type)`: `firstTokenAt = Date.now()`.
    - On `turn.completed`: include `timing: { prepMs: Math.max(0, Math.round(launchAt - turnStartAt)), launchMs: readyAt ? Math.max(0, Math.round(readyAt - launchAt)) : 0, firstTokenMs: firstTokenAt ? Math.max(0, Math.round(firstTokenAt - turnStartAt)) : 0, totalMs: Math.max(0, Math.round(Date.now() - turnStartAt)) }`.

- [ ] **Step 4: Run targeted tests to verify they pass**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/providers.test.js tests/v2/session-runtime.test.js`
  - Expected: PASS.

---

### Task 5: Frontend Staggered Boot, Safe Transient `turn.stage` Store Handling & Latency Display

**Files:**
- Modify: `app/ui/modules/store.js`
- Modify: `app/ui/modules/main.js`
- Modify: `app/ui/modules/usage.js`
- Modify: `app/ui/modules/chat-view.js`
- Test: `tests/v2/ui-store.test.js`, `tests/v2/shared.test.js`

**Interfaces:**
- Produces (`app/ui/modules/usage.js`):
  - `formatTimingSummary(timing): { text: string, detail: string } | null`
- Modifies (`app/ui/modules/store.js`): handles `turn.stage` on `liveTurnsBySession` without pushing seq-less events into `events` or breaking `lastSeq` deduplication.

- [ ] **Step 1: Write failing tests in `tests/v2/ui-store.test.js`**
  - Test `store.applyStreamEvent(id, { type: 'turn.stage', agent: 'agy', stage: 'waiting', label: '等待首字' })`:
    - Updates `state.liveTurn.stage === 'waiting'` and `state.liveTurn.stageLabel === '等待首字'`.
    - Does NOT push `turn.stage` into `state.events`.
    - Subsequent duplicate sequenced event with `seq <= lastSeq` is STILL deduplicated.
  - Test `formatTimingSummary({ prepMs: 35, launchMs: 850, firstTokenMs: 1840, totalMs: 4210 })` returns `{ text: '首字 1.8s', detail: '准备 35ms · 启动 0.9s · 首字 1.8s · 共 4.2s' }`, handles `< 1000ms` (e.g. `firstTokenMs: 420` → `首字 0.4s` or `首字 420ms`), and returns `null` for missing/zero timing.

- [ ] **Step 2: Run targeted tests to verify they fail**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/ui-store.test.js`
  - Expected: FAIL (`formatTimingSummary` not exported / `turn.stage` pushed into `events`).

- [ ] **Step 3: Implement `store.js`, `main.js`, `usage.js`, and `chat-view.js`**
  - `app/ui/modules/store.js`: in `applyStreamEvent(id, e)`: handle `e.type === 'turn.stage'` by updating `liveTurnsBySession` (`stage`, `stageLabel`) and calling `notify('turn.stage', id)` directly without pushing to `events`.
  - `app/ui/modules/main.js`: stagger boot so `sidebar.providers().finally(() => sidebar.quota())` runs providers first and quota immediately after providers settle (non-blocking for `sessions()`).
  - `app/ui/modules/usage.js`: export `formatDuration(ms)` and `formatTimingSummary(timing)` (`firstTokenMs > 0` → `首字 X.Xs` or `首字 Nms`; full `detail` joins non-zero `准备`, `启动`, `首字`, `共`).
  - `app/ui/modules/chat-view.js`:
    - In `store.subscribe`: when `type === 'turn.stage'` and `current && !current.hasText && !current.thinking && !current.tools && s.liveTurn?.stageLabel`, call `setStatus(current, 'is-live', s.liveTurn.stageLabel)`.
    - In `turn.completed` footer `.msg-foot-meta`: render combined or standalone `.msg-usage` showing usage + `首字 X.Xs` (if `usageInfo` and `timingInfo` both exist, join text with `' · '` and join `title` lines with `'\n'`; if only `timingInfo` exists, render `.msg-usage` with timing text and `title: '耗时：' + timingInfo.detail`).

- [ ] **Step 4: Run targeted tests to verify they pass**
  - Run: `$env:DUORUN_OFFLINE='1'; node --test tests/v2/ui-store.test.js tests/v2/cutover.test.js`
  - Expected: PASS.

---

### Task 6: Version Bump (`v2.5.0`), Full Offline Verification, Isolated Browser QA & Release

**Files:**
- Modify: `app/server/shared/constants.js` (`VERSION = '2.5.0'`)
- Modify: `README.txt`
- Modify: `Start.cmd` (ASCII + CRLF)
- Modify: `app/ui/index.html`
- Modify: `CHANGELOG.md`
- Modify: `docs/GEMINI_HANDOFF.md`
- Modify: `tests/v2/shared.test.js` (if VERSION constant asserted)

- [ ] **Step 1: Sync all `v2.5.0` release metadata files & changelog**
  - Update the 6 version/release files while preserving ASCII + CRLF on `Start.cmd`.

- [ ] **Step 2: Run full offline test suite + `Start.cmd` check**
  - Run: `$env:DUORUN_OFFLINE='1'; $env:DUORUN_NO_OPEN='1'; node --test tests/v2/*.test.js tests/launch.test.js`
  - Expected: 100% PASS (0 failures).

- [ ] **Step 3: Run isolated offline preview server + Browser subagent E2E QA**
  - Launch isolated offline preview script in artifact `scratch/`, verify with `browser` subagent:
    - Version badge shows `v2.5.0`.
    - Blank session creation is instant and opens cleanly.
    - Sending a message shows live status transitions and displays `首字 ...` alongside usage on completion with full timing tooltip.
    - Console errors = 0, uncaught page errors = 0.
  - Kill preview server immediately via `manage_task`.

- [ ] **Step 4: Inspect `git status` & `git diff --stat`, stage explicitly by path, commit, push `origin main`, and verify GitHub Actions `Auto Release` & `v2.5.0` Release**
  - Verify `origin/main` and tag `v2.5.0` point to the same commit and the GitHub Release is published (not draft).
