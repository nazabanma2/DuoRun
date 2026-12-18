# 直连原目录模式与打开工作区修复实施计划

**Goal:** 为 DuoRun 新增可选的 `direct`（直连原目录）会话模式（默认仍为隔离工作区），同时修复 Windows 下「打开工作区」按钮无响应并清晰展示/打开原目录与工作区，合并未提交的 Antigravity 默认思考修复发布 `v2.1.0`。

**Architecture:** 复用既有分层（`shared` → `platform`/`providers`/`workspace` → `session` → `http` → `app/ui`）。在 `workspace/manager.js` 扩展 `type: 'direct'`、`internal/` 内部文件目录、`validate` 导出及防误删/禁回写保护；在 `session/handoff.js`、`runtime.js` 与 `providers/permissions.js` 中对 `direct` 模式内联交接上下文与文本小附件并更新开发提示词；在 `platform/desktop.js` 与 `http` 路由修复 `openExplorer` 异步启动及 `target: 'source' | 'work'`；在前端补全模式选择、顶栏双入口、Toast 反馈与删除/差异保护。

**Tech Stack:** Node.js 18+（零第三方依赖）、原生 ES Modules 与 CSS、`node:test` 离线回归测试、Windows PowerShell / Explorer。

**Spec:** [2026-12-19-direct-workspace-and-open-dir-design.md](../specs/2026-12-19-direct-workspace-and-open-dir-design.md)

## Global Constraints
- 零第三方依赖、零构建步骤、`app/ui/modules/*.js` 严禁 `.innerHTML =`。
- 分层依赖不变：`shared` 不依赖业务；`platform`/`providers`/`workspace` 只依赖 `shared` 和本层；`session` 经注入编排；`http` 负责传输。
- `direct` 模式仍须执行完整 `validateSource()` 与目录重叠检查；禁止在用户原目录执行 `git init` 或写入 `handoff.md`/`plan.md`；删除 `direct` 会话绝不删除 `sourceDir`。
- 保留本地已有的 4 个未提交修改（`model-menu.js` 默认思考修复），一并纳入 `v2.1.0` 发布。
- 版本锚点同步：`app/server/shared/constants.js`、`README.txt`、`Start.cmd`（纯 ASCII + CRLF）、`app/ui/index.html`（标题与 `#ver`）、`CHANGELOG.md`、`docs/GEMINI_HANDOFF.md`、`AGENTS.md`（注明经授权的可选直连模式）。

## Review Focus
1. `direct` 会话执行 `cleanup(ws, { mode: 'delete' })` 时，若 `sourceDir` 已存在重要文件，必须原封不动保留且仅清理 `DATA_ROOT/workspaces/<id>` 内部容器。
2. `direct` 会话在 `saveAttachment` 时上传文本小文件（`<= 32 KiB`）不应在 `sourceDir` 创建 `.duorun/`；上传图片/大文件才按需写入 `sourceDir/.duorun/attachments/`。
3. `openExplorer` 启动失败时，HTTP 接口应返回 `400/500` 错误而非静默 `{ ok: true }`；`routes-meta.js` 旧版历史打开目录也须 `await`。
4. 空白工作区调用 `target: 'source'` 时必须拒绝并给出清晰中文错误，不能静默回退成其他目录。
5. 前端新建会话弹窗 `#source` 为空时选择 `direct` 须被禁用/自动切回 `isolated`；删除 `direct` 会话时须禁用彻底删除工作区选项。

---

### Task 1: Workspace `direct` 模式与安全保护
- Files: `app/server/workspace/manager.js`
- Test: `tests/v2/workspace-apply.test.js`
- Interfaces:
  - `provision({ sessionId, sourceDir = '', bringDirty = false, workspaceMode = 'isolated', signal })`
  - `validate(ws)` (exported on manager)
  - `syncInternalFile(ws, name, content, opts = {})` (`opts.inWorkDir === true` forces `ws.workDir/.duorun/<name>`)
  - `getDiff` returns `{ files: [], summary: { total: 0, added: 0, modified: 0, deleted: 0 }, direct: true }` for `direct`
  - `apply`/`rollback` throw `直连原目录模式不支持回写或撤销`
  - `cleanup` with `mode: 'delete'` only removes `container(ws.sessionId)` (if exists), never `sourceDir`, returns `{ cleaned: false, protected: true }`

### Task 2: Session 交接、附件策略与 Provider 提示词
- Files: `app/server/session/handoff.js`, `app/server/session/manager.js`, `app/server/session/runtime.js`, `app/server/providers/permissions.js`
- Test: `tests/v2/session-handoff.test.js`, `tests/v2/permissions.test.js`
- Interfaces:
  - `writeHandoffFile(manager, ws, payload)`: for `direct`, writes full text to `internal/handoff.md`, returns `{ relPath: '', summary: inlineText }` (truncated cleanly at 20,000 chars keeping newest section note).
  - `syncSessionAttachments(manager, ws, store, id, ids)`: for `direct`, text files `<= 32768` bytes return `{ id, relPath: '', inlineText: clean(...), name, mime, isImage: false }`; binary/image or larger files write via `{ inWorkDir: true }` to `sourceDir/.duorun/attachments/<safeName>`.
  - `createSession` passes `workspaceMode`.
  - `runtime.js` includes `workspaceType: ws.type` in `req`.
  - `permissions.js` `buildSystemPrompt(req)`: adjusts `dev` wording for `req.workspaceType === 'direct'` and appends `inlineText` attachments cleanly.

### Task 3: 修复 `openExplorer` 与 HTTP 双入口路由
- Files: `app/server/platform/desktop.js`, `app/server/http/routes-workspace.js`, `app/server/http/routes-meta.js`
- Test: `tests/v2/platform.test.js`, `tests/v2/http-api.test.js`
- Interfaces:
  - `openExplorer(dir)` returns Promise resolving on `spawn` (with `windowsHide: false` and `child.unref()`) and rejecting on `error`.
  - `POST /api/sessions/:id/open-desktop` & `open-dir`: accept `body.target` (`'work' | 'source'`), validate via `workspaceManager.validate(ws)`, await `desktop.openExplorer(dir)`, return `{ ok: true, dir, target }`.
  - `routes-meta.js` awaits `desktop.openExplorer(dir)`.

### Task 4: 前端 UI 改造与反馈闭环
- Files: `app/ui/index.html`, `app/ui/modules/sidebar.js`, `app/ui/modules/chat-view.js`, `app/ui/modules/diff-drawer.js`, `app/ui/styles/layout.css`
- Test: `tests/v2/ui-structure.test.js`
- Details:
  - `#new-session`: add `workspaceMode` `.radio-card` options (`isolated` default, `direct` disabled when `#source` empty); hide/disable `#bring-dirty` when `direct`.
  - `#delete-dialog`: for `direct`, hide/disable `cleanup=delete` option and explain original folder is safe.
  - Chat header: clickable `#workspace-label` showing origin folder clearly; amber tone for `direct`; `#open-source` button when `ws.sourceDir && ws.type !== 'direct'`; toast feedback with opened path on `#open-dir`/`#open-source`/`#workspace-label`.
  - Diff drawer: clear `direct` state message with disabled actions.

### Task 5: 文档、版本 `v2.1.0`、全套回归、实机验收与发布
- Files: `AGENTS.md`, `README.txt`, `Start.cmd`, `app/server/shared/constants.js`, `app/ui/index.html`, `CHANGELOG.md`, `docs/GEMINI_HANDOFF.md`, `tests/v2/shared.test.js`, `tests/v2/cutover.test.js`, `tests/v2/app-entry.test.js`
- Verify: `$env:DUORUN_OFFLINE='1'; $env:DUORUN_NO_OPEN='1'; node --test tests/v2/*.test.js tests/launch.test.js`, isolated browser check of new-session/direct/isolated/header/diff/delete flows, then stage explicit files, commit, push `origin main`, and verify `v2.1.0` tag + GitHub Release.
