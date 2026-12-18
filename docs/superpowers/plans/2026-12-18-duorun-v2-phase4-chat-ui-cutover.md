# DuoRun v2.0 — Phase 4: Chat-First Native ES Modules UI & `v2.0.0` Cutover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `app/ui/` into a zero-build native ES Modules Chat-First multi-session workbench preserving DuoRun's original SVG logo, BoardUI light/dark themes, and the v1.5.20 Full-Width Liquid Optical Conduit sidebar rack — then perform the clean `v2.0.0` cutover (`app/server/server.js` 3-line shim, remove obsolete v1 server files/tests, update `launch-fixture.cjs`, `.github/workflows/auto-release.yml`, `AGENTS.md`, `Start.cmd`, `README.txt`, `CHANGELOG.md`, `docs/GEMINI_HANDOFF.md`) and verify everything end-to-end before merging `feat/v2-chat-workbench` to `main`.

**Architecture:** Frontend splits cleanly into 4 CSS stylesheets (`styles/tokens.css`, `layout.css`, `connections.css`, `chat.css`) and 10 native `<script type="module">` modules (`modules/store.js`, `api.js`, `theme.js`, `ambient.js`, `markdown.js`, `sidebar.js`, `chat-view.js`, `composer.js`, `diff-drawer.js`, `main.js`). Pure state reducers in `store.js` are unit-tested directly without fragile DOM mocks.

**Tech Stack:** Native HTML5, CSS3, ES2022 Modules (`<script type="module">`), Fetch `ReadableStream` SSE client, Node.js `node:test`.

**Spec:** [docs/superpowers/specs/2026-12-18-duorun-v2-chat-workbench-design.md](../specs/2026-12-18-duorun-v2-chat-workbench-design.md)

## Global Constraints

- Zero third-party frontend libraries or bundlers; pure `<link rel="stylesheet">` and `<script type="module" src="/modules/main.js">`.
- Preserve original DuoRun SVG Logo (`width="36" height="36" viewBox="0 0 36 36"`), `app/ui/DuoRun.ico`, [docs/BOARDUI.md](../../../docs/BOARDUI.md) attribution, `BOARDUI-LICENSE.txt`, and the v1.5.20 `conn-dock` / `seam-svg` (`viewBox="0 0 238 36"`, `gradientUnits="userSpaceOnUse"`, `.seam-node`) Full-Width Liquid Optical Conduit visual & Windows `MinAnimate=0` compatibility (do NOT put core flow/conduit animations inside `@media(prefers-reduced-motion:reduce)` `animation:none`).
- Never use `innerHTML` with untrusted AI or file content; render Markdown and Diffs strictly via safe DOM text nodes (`textContent`).
- Keep `Start.cmd` strictly pure ASCII + CRLF (`title DuoRun v2.0.0`).
- Update `.github/workflows/auto-release.yml` to parse `const VERSION` from `app/server/shared/constants.js` before merging to `main` so GitHub Actions automatically tags and releases `v2.0.0`.
- Keep Windows `DuoRunAutoSync` paused; never consume live AI quota in tests.

## Review Focus

1. **XSS safety in streaming Markdown & Unified Diff**: Malicious AI replies or repo file contents containing `<img src=x onerror=alert(1)>` or `<script>` MUST render strictly as literal text, never executed DOM HTML. (Pinned in Task 2)
2. **Parallel session SSE cross-talk**: Switching active session in the sidebar while another session is streaming MUST update sidebar running badges cleanly without leaking text deltas from Session A into Session B's chat timeline. (Pinned in Task 1 & Task 4)
3. **Destructive session deletion & rollback conflict UX**: Deleting a session with unapplied changes MUST prompt explicit choice between "仅删记录保留 Worktree" (`keep`, default) and "连同 Worktree 与分支彻底删除" (`delete`); rollback returning `conflicts` MUST display the exact conflicting filenames without clearing the backup state. (Pinned in Task 3 & Task 4)
4. **Windows `MinAnimate=0` motion preservation & Light/Dark WCAG AA contrast**: Core conduit animations (`ringSpin`, `relayTravel`, `silkInner`, `silkOuter`, `seamRipple`) MUST NOT be disabled under `prefers-reduced-motion: reduce`; light/dark muted and semantic tokens from v1.5.20 MUST remain >= 4.5:1 contrast. (Pinned in Task 3)
5. **`Start.cmd` & `launch.ps1` end-to-end launch verification after v2 cutover**: Running `tests/launch.test.js` with the updated `tests/launch-fixture.cjs` (`GET /api/health`) MUST verify both `Start.cmd` and desktop tray shortcut launch, single-instance reuse, and clean shutdown on Windows. (Pinned in Task 5)

---

## File Structure

- Create `app/ui/styles/tokens.css`, `app/ui/styles/layout.css`, `app/ui/styles/connections.css`, `app/ui/styles/chat.css`.
- Create `app/ui/modules/store.js`, `api.js`, `theme.js`, `ambient.js`, `markdown.js`, `sidebar.js`, `chat-view.js`, `composer.js`, `diff-drawer.js`, `main.js`.
- Replace `app/ui/index.html` with clean semantic Chat-First shell loading `styles/*.css` and `/modules/main.js`.
- Remove legacy `app/ui/ui.js`.
- Replace `app/server/server.js` with 3-line thin shim `require('./index').start()`.
- Remove legacy v1 server modules (`app/server/core.js`, `jobs.js`, `evidence.js`, `catalog.js`, `quota.js`, `cleanup.js`, `instance.js`, `redact.js`) and superseded v1 tests (`tests/selftest.js`, `tests/regression.test.js`, `tests/offline.test.js`, `tests/ui.test.js`, `tests/fixture.cjs`).
- Modify `tests/launch-fixture.cjs` (probe `GET /api/health` instead of `POST /state`).
- Modify `.github/workflows/auto-release.yml`, `AGENTS.md`, `Start.cmd`, `README.txt`, `CHANGELOG.md`, `docs/GEMINI_HANDOFF.md`.
- Create tests: `tests/v2/ui-store.test.js`, `tests/v2/ui-markdown-diff.test.js`, `tests/v2/ui-structure.test.js`.

---

### Task 1: Pure Frontend State Store & API/SSE Client (`modules/store.js`, `modules/api.js`)

**Files:**
- Create: `app/ui/modules/store.js`
- Create: `app/ui/modules/api.js`
- Test: `tests/v2/ui-store.test.js`

**Interfaces:**
- Consumes: Browser `fetch`, `ReadableStream`, `TextDecoder`, `sessionStorage`.
- Produces:
  - `store.js` (pure ES module, zero DOM dependency):
    - `createStore()`: `{ getState(), subscribe(fn), setSessions(list), selectSession(id), loadSessionDetail(detail), applyStreamEvent(sessionId, ev), setDiff(sessionId, diff), setProviders(info), setQuota(q), setModels(provider, cat) }`
  - `api.js`:
    - `createApiClient({ token })`: `{ get(path), post(path, body), del(path, body), uploadAttachment(sessionId, file), openStream(path, { lastEventId, signal, onEvent, onError }) }`

- [ ] **Step 1: Write the failing test in `tests/v2/ui-store.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

test('store isolates parallel session streams, tracks active connection conduit state, and handles plan/decision gates', async () => {
  const { createStore } = await import(pathToFileURL(path.resolve('app/ui/modules/store.js')).href);
  const store = createStore();
  store.setSessions([
    { id: 's1', title: 'A', status: 'idle', pendingGate: null },
    { id: 's2', title: 'B', status: 'idle', pendingGate: null },
  ]);
  store.selectSession('s1');
  store.loadSessionDetail({ meta: { id: 's1', title: 'A', status: 'idle', pendingGate: null }, events: [], attachments: [], backups: [] });

  // Stream event for s2 must NOT pollute s1's active timeline, only update s2 badge
  store.applyStreamEvent('s2', { type: 'turn.started', agent: 'codex', mode: 'dev' });
  assert.equal(store.getState().sessions.find((x) => x.id === 's2').status, 'running');
  assert.equal(store.getState().liveTurn, null);

  // Stream events for active s1 accumulate deltas and reflect conduit agent/direction
  store.applyStreamEvent('s1', { type: 'turn.started', agent: 'agy', mode: 'research', direction: 'down' });
  store.applyStreamEvent('s1', { type: 'text.delta', delta: '规划方案' });
  assert.equal(store.getState().liveTurn.text, '规划方案');
  assert.equal(store.getState().conduit.agent, 'agy');
  assert.equal(store.getState().conduit.direction, 'down');

  store.applyStreamEvent('s1', { type: 'plan.awaiting_approval', planText: '规划方案' });
  assert.equal(store.getState().activeMeta.pendingGate, 'plan');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/ui-store.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `app/ui/modules/store.js` and `app/ui/modules/api.js`**

- `store.js`: Pure immutable-style updates. Maintain `sessionsById`, `activeSessionId`, `eventsBySession`, `liveTurnsBySession` (so switching back to a running session immediately displays its accumulated stream!), `diffBySession`, `providers`, `quota`, `models`, and computed `conduit: { agent, direction, label }` driving the sidebar Liquid Optical Conduit.
- `api.js`: Extract `token` from `location.hash.slice(1)` into `sessionStorage.duokey` and scrub URL via `history.replaceState`. Always attach `X-DuoRun` header. Implement Fetch-SSE parser splitting `\n\n` frames, parsing `id:`, `event:`, `data:` lines, and auto-reconnecting with `Last-Event-Id` on transient disconnects (stopping on `403` or `AbortError`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/ui-store.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/ui/modules/store.js app/ui/modules/api.js tests/v2/ui-store.test.js
git commit -m "feat(v2): add pure frontend state store and Fetch-SSE API client"
```

---

### Task 2: Safe Markdown & Unified Diff Parser/Renderer (`modules/markdown.js`, `modules/diff-drawer.js`)

**Files:**
- Create: `app/ui/modules/markdown.js`
- Create: `app/ui/modules/diff-drawer.js`
- Test: `tests/v2/ui-markdown-diff.test.js`

**Interfaces:**
- Consumes: DOM factory (`document.createElement`), `api.js`, `store.js`.
- Produces:
  - `markdown.js`: `{ parseMarkdownBlocks(text: string): Block[], renderMarkdown(doc, text: string): HTMLElement }` (supports headings, fenced code blocks with language tag & copy button, ordered/unordered lists, tables, inline code, bold, and safe text-only rendering).
  - `diff-drawer.js`: `{ parseUnifiedDiff(patch: string): Array<{ type: 'hunk'|'add'|'del'|'ctx', oldLine?: number, newLine?: number, text: string }>, mountDiffDrawer({ root, store, api }) }`.

- [ ] **Step 1: Write the failing test in `tests/v2/ui-markdown-diff.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

test('markdown parser treats HTML/script tags as literal text and parses fenced code blocks', async () => {
  const { parseMarkdownBlocks } = await import(pathToFileURL(path.resolve('app/ui/modules/markdown.js')).href);
  const blocks = parseMarkdownBlocks('### 标题\n<script>alert(1)</script>\n```js\nconst a = 1;\n```');
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'paragraph');
  assert.equal(blocks[1].text, '<script>alert(1)</script>');
  assert.equal(blocks[2].type, 'code');
  assert.equal(blocks[2].lang, 'js');
});

test('parseUnifiedDiff computes exact old/new line numbers for hunks, additions, and deletions', async () => {
  const { parseUnifiedDiff } = await import(pathToFileURL(path.resolve('app/ui/modules/diff-drawer.js')).href);
  const lines = parseUnifiedDiff('@@ -10,2 +10,3 @@\n keep\n-old\n+new1\n+new2\n');
  assert.equal(lines[0].type, 'hunk');
  assert.deepEqual(lines[1], { type: 'ctx', oldLine: 10, newLine: 10, text: 'keep' });
  assert.deepEqual(lines[2], { type: 'del', oldLine: 11, newLine: null, text: 'old' });
  assert.deepEqual(lines[3], { type: 'add', oldLine: null, newLine: 11, text: 'new1' });
  assert.deepEqual(lines[4], { type: 'add', oldLine: null, newLine: 12, text: 'new2' });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/ui-markdown-diff.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `markdown.js` and `diff-drawer.js`**

- `markdown.js`: Zero `innerHTML`. Build all DOM nodes via `textContent`. Include copy-to-clipboard button on fenced code blocks.
- `diff-drawer.js`: Render file list with per-file checkboxes, status badges (`+`/`~`/`-`), `+N / -M` counters, expandable per-file line-numbered unified diff view (fetching large >200KB files on demand via `GET /api/sessions/:id/diff?file=...`), primary button「应用选中文件回原项目」(`POST /apply`), secondary button「撤销上次安全回写」(`POST /rollback`), and clear conflict modal/alert listing any manually edited files returned by rollback.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/ui-markdown-diff.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/ui/modules/markdown.js app/ui/modules/diff-drawer.js tests/v2/ui-markdown-diff.test.js
git commit -m "feat(v2): add safe Markdown renderer and interactive unified Diff drawer"
```

---

### Task 3: Modular Stylesheets & Semantic Chat-First HTML Shell (`styles/*.css`, `index.html`)

**Files:**
- Create: `app/ui/styles/tokens.css`
- Create: `app/ui/styles/layout.css`
- Create: `app/ui/styles/connections.css`
- Create: `app/ui/styles/chat.css`
- Modify: `app/ui/index.html`
- Test: `tests/v2/ui-structure.test.js`

**Interfaces:**
- Consumes: BoardUI design tokens and v1.5.20 connection conduit CSS/SVG verbatim.
- Produces: Clean Chat-First 3-pane HTML skeleton (`aside` sidebar + `section.chat-pane` main conversation & composer + collapsible `aside.diff-drawer`) with exact DOM IDs consumed by Task 4 UI modules.

- [ ] **Step 1: Write the failing test in `tests/v2/ui-structure.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('v2 UI preserves DuoRun logo, BoardUI themes, v1.5.20 liquid silk conduit, and zero-build ES module shell', () => {
  const html = fs.readFileSync(path.resolve('app/ui/index.html'), 'utf8');
  const tokens = fs.readFileSync(path.resolve('app/ui/styles/tokens.css'), 'utf8');
  const connCss = fs.readFileSync(path.resolve('app/ui/styles/connections.css'), 'utf8');

  assert.match(html, /<title>DuoRun v2\.0\.0/);
  assert.match(html, /<svg width="36" height="36" viewBox="0 0 36 36"/);
  assert.match(html, /<script type="module" src="\/modules\/main\.js"><\/script>/);
  assert.match(html, /class="seam-svg" viewBox="0 0 238 36"/);
  assert.match(html, /id="seamStreamGrad" gradientUnits="userSpaceOnUse"/);
  assert.match(html, /class="seam-node"/);
  assert.match(html, /class="brand-logo"[\s\S]*alt="Gemini"/);
  assert.match(html, /class="brand-logo"[\s\S]*alt="Codex"/);
  assert.match(html, /id="chat-timeline"/);
  assert.match(html, /id="composer-input"/);
  assert.match(html, /id="diff-drawer"/);
  assert.match(html, /id="legacy-history"/);
  assert.match(tokens, /--text-muted:#636366/);
  assert.match(tokens, /--indigo-text:#9E9CFF/);
  assert.match(connCss, /@keyframes relayTravel/);
  assert.match(connCss, /@keyframes silkInner/);
  assert.doesNotMatch(connCss, /@media\(prefers-reduced-motion:reduce\)[\s\S]*\.seam-stream[\s\S]*animation:\s*none/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/v2/ui-structure.test.js`
Expected: FAIL because `app/ui/styles/tokens.css` does not exist yet.

- [ ] **Step 3: Implement `styles/*.css` and update `app/ui/index.html`**

- Extract light/dark WCAG AA tokens + BoardUI segmented/chip/button primitives from v1 `index.html` into `styles/tokens.css`.
- Move the exact v1.5.20 `.connections` / `.conn-dock` / `.core-slot` / `.conn-seam` Full-Width Liquid Optical Conduit styles into `styles/connections.css` (preserving Windows `MinAnimate=0` animations).
- Build `styles/layout.css` (sticky frosted glass topbar, 284px left sidebar with parallel sessions + folded v1 legacy history + bottom connections rack, fluid center chat pane with sticky bottom composer, toggleable 400px right Diff drawer, responsive collapse below 1180px).
- Build `styles/chat.css` (user/agent message cards, collapsible thinking & tool-call timeline blocks, streaming terminal command output blocks, interactive Plan Approval & Relay Decision cards, unified diff syntax rows, composer toolbar with engine/mode/MCP/install/attachment controls).
- Rewrite `app/ui/index.html` as a clean ~260-line semantic shell linking the 4 stylesheets, preserving the inline base64 Gemini/Codex brand logos, original SVG DuoRun logo, `#bg-wave`, `.bg-aurora`, `#cursor-glow`, `Ctrl+K` command palette, and loading `/modules/main.js`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/v2/ui-structure.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add app/ui/styles app/ui/index.html tests/v2/ui-structure.test.js
git commit -m "feat(v2): build modular CSS architecture and Chat-First HTML shell"
```

---

### Task 4: Interactive Chat-First Frontend Modules (`theme.js`, `ambient.js`, `sidebar.js`, `chat-view.js`, `composer.js`, `main.js`)

**Files:**
- Create: `app/ui/modules/theme.js`
- Create: `app/ui/modules/ambient.js`
- Create: `app/ui/modules/sidebar.js`
- Create: `app/ui/modules/chat-view.js`
- Create: `app/ui/modules/composer.js`
- Create: `app/ui/modules/main.js`
- Delete: `app/ui/ui.js`

**Interfaces:**
- Consumes: `modules/store.js`, `modules/api.js`, `modules/markdown.js`, `modules/diff-drawer.js`.
- Produces: Complete interactive Chat-First frontend wired to all Phase 3 HTTP v2 + Fetch-SSE APIs.

- [ ] **Step 1: Implement `theme.js` and `ambient.js`**

Port the circular View Transition theme switcher (`light`/`dark`/`auto` with keyboard arrow support) and `#bg-wave` Canvas + `#cursor-glow` pointer sheen from v1 `ui.js` into focused ES modules.

- [ ] **Step 2: Implement `sidebar.js`**

Render:
- 「＋ 新建会话」button opening clean inline/modal session creation (optional project folder picker via `/api/pick`, Git Worktree auto-badge, optional "带入原仓未提交改动" checkbox).
- Parallel session list with live running pulse badges, pending-approval amber badges, unread indicator, and delete menu enforcing two-choice confirmation when workspace has changes (`keep` vs `delete`).
- Collapsible 「旧版历史（v1 只读）」section populated from `GET /api/legacy` with safe open folder/desktop buttons.
- Bottom「本机连接」rack driving `#connections` `dataset.agent` / `dataset.direction` / `#connection-stage`, dual 5h/week quota meters, 「重新检测」and 「刷新额度」.

- [ ] **Step 3: Implement `chat-view.js` and `composer.js`**

- `chat-view.js`: Render full persisted `events` plus live streaming `liveTurn` (thinking collapsible block, tool call badges, live command stdout terminal card, streaming Markdown answer), per-message quick handoff buttons（「交给 Codex 实施」/「交给 Antigravity 审查」）, and interactive inline action cards for `plan.awaiting_approval`（批准实施 / 附批注修改 / 取消）and `relay.awaiting_decision`（再返修一轮 / 接受当前成果）.
- `composer.js`: Multi-line auto-growing textarea (up to 50,000 chars, `Ctrl+Enter` send), clipboard paste & drag-and-drop image/file attachment upload to `POST /api/sessions/:id/attachments` with thumbnail chips, engine selector (`Antigravity` / `Codex` / `双核接力`), mode selector (`调研` / `开发` / `审查`), model & effort pickers (respecting capability warnings), explicit `[MCP]` & `[装依赖]` switches, Relay config popover (role swap planner/implementer, `maxRounds`, `verifyPolicy`: `无门禁`/`自动测试`/`人工确认`), and Send/Stop toggle.

- [ ] **Step 4: Implement `main.js` & remove legacy `app/ui/ui.js`**

Wire `createStore()`, `createApiClient()`, global SSE stream (`/api/events/stream`), per-session SSE stream switching, `Ctrl+K` command palette (switching sessions, themes, quota refresh, diff toggle), and initial boot (`GET /api/providers`, `GET /api/sessions`, `POST /api/quota`). Remove `app/ui/ui.js`.

- [ ] **Step 5: Verify structure & store tests pass and commit**

Run: `node --test tests/v2/ui-*.test.js`
Expected: PASS (0 failures).

```powershell
git add app/ui/modules app/ui/index.html
git rm app/ui/ui.js
git commit -m "feat(v2): complete Chat-First ES Modules frontend workbench"
```

---

### Task 5: `v2.0.0` Cutover, Cleanup, CI & Launch Verification

**Files:**
- Modify: `app/server/server.js` (replace with 3-line shim to `./index.js`)
- Delete: `app/server/core.js`, `app/server/jobs.js`, `app/server/evidence.js`, `app/server/catalog.js`, `app/server/quota.js`, `app/server/cleanup.js`, `app/server/instance.js`, `app/server/redact.js`
- Delete: `tests/selftest.js`, `tests/regression.test.js`, `tests/offline.test.js`, `tests/ui.test.js`, `tests/fixture.cjs`
- Modify: `tests/launch-fixture.cjs` (verify `GET /api/health` instead of `POST /state`)
- Modify: `.github/workflows/auto-release.yml` (parse `VERSION` from `app/server/shared/constants.js`)
- Modify: `Start.cmd` (pure ASCII + CRLF, `title DuoRun v2.0.0`)
- Modify: `AGENTS.md`, `README.txt`, `CHANGELOG.md`, `docs/GEMINI_HANDOFF.md`

**Interfaces:**
- Consumes: `app/server/index.js`, `scripts/launch.ps1`.
- Produces: Complete, self-contained `DuoRun v2.0.0` ready to merge to `main` and trigger GitHub `Auto Release`.

- [ ] **Step 1: Replace `app/server/server.js` with 3-line thin shim and update `tests/launch-fixture.cjs`**

`app/server/server.js`:
```js
'use strict';
require('./index').start();
```
In `tests/launch-fixture.cjs`: update line 27 from `fetch(url.origin+'/state', { method: 'POST', ... })` to `fetch(url.origin+'/api/health', { headers: { 'X-DuoRun': url.hash.slice(1) } })` verifying `res.status === 200` and `(await res.json()).offline === true`.

- [ ] **Step 2: Remove superseded v1 server modules and v1 test files**

```powershell
git rm app/server/core.js app/server/jobs.js app/server/evidence.js app/server/catalog.js app/server/quota.js app/server/cleanup.js app/server/instance.js app/server/redact.js
git rm tests/selftest.js tests/regression.test.js tests/offline.test.js tests/ui.test.js tests/fixture.cjs
```

- [ ] **Step 3: Update CI workflow, `Start.cmd`, `AGENTS.md`, `README.txt`, `CHANGELOG.md`, and `docs/GEMINI_HANDOFF.md`**

- `.github/workflows/auto-release.yml`: update step `Parse version` to read `app/server/shared/constants.js` instead of `app/server/core.js`.
- `Start.cmd`: update `title DuoRun v2.0.0` (verify ASCII=true, CRLF=true).
- `AGENTS.md`: update v2 architecture rules (multi-session parallel execution, Git Worktree default isolation, new `node --test tests/v2/*.test.js tests/launch.test.js` test command, version file `app/server/shared/constants.js`).
- `README.txt` & `CHANGELOG.md`: add `## [2.0.0] - <YYYY-MM-DD>` release notes covering the Chat-First multi-session architecture, Git Worktree & Diff/Apply/Rollback workflow, tiered permissions, and modular codebase.
- `docs/GEMINI_HANDOFF.md`: update handoff baseline to `v2.0.0`.

- [ ] **Step 4: Run full v2 offline & Windows launch verification suite**

Run:
```powershell
$env:DUORUN_OFFLINE='1'
$env:DUORUN_NO_OPEN='1'
node --test tests/v2/*.test.js tests/launch.test.js
node -e "const fs=require('fs'),s=fs.readFileSync('Start.cmd','utf8');if(!/^[\x00-\x7f]*$/.test(s)||!(/\r\n/.test(s)&&!/(?<!\r)\n/.test(s)))process.exit(1);console.log('Start.cmd OK')"
```
Expected: All v2 unit/integration tests AND `tests/launch.test.js` (`Start.cmd` + desktop shortcut + single-instance reuse) PASS with 0 failures; `Start.cmd OK`.

- [ ] **Step 5: Commit cutover on `feat/v2-chat-workbench`, merge to `main`, push & verify Auto Release**

```powershell
git add app/server/server.js tests/launch-fixture.cjs .github/workflows/auto-release.yml Start.cmd AGENTS.md README.txt CHANGELOG.md docs/GEMINI_HANDOFF.md
git commit -m "feat!: complete DuoRun v2.0.0 Chat-First multi-session workbench cutover"
git checkout main
git merge --no-ff feat/v2-chat-workbench -m "Merge feat/v2-chat-workbench: release DuoRun v2.0.0"
git push origin main
```
Then verify GitHub Actions `Auto Release` succeeds and publishes non-draft Release `v2.0.0` pointing to the pushed commit.
