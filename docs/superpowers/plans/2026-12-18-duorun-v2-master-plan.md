# DuoRun v2.0 架构重构与改造实施总控计划（GPT 交接手册）

> **致执行工程师 / GPT**：本项目已完成全面架构审查与设计规格定稿。请严格按本总控手册与 4 份分阶段计划逐任务执行（TDD 先写失败测试 → 最小实现 → 跑通验收 → 按阶段提交）。

**Goal:** 将 DuoRun 从 `v1.5.20` 单发批处理瀑布壳子，彻底重构为 **Chat-First 多会话并行双 AI 协作工作台（`v2.0.0`）**，支持原生多轮对话、Git Worktree 隔离与零复制依赖复用、行级 Diff 与安全回写/一键撤销、分级授权、Fetch-SSE 全量实时流式观测及零构建原生 ES Modules 前端。

**Architecture:** 后端拆解 `core.js` / `server.js` 为 6 个严格单向 DAG 领域包（`shared/` → `platform/`, `providers/`, `workspace/` → `session/` → `http/`），前端拆分为 4 份 CSS + 10 个原生 ES Modules（保留原 DuoRun Logo、BoardUI 浅/深双主题与 `v1.5.20` 全宽液态丝绸光桥）。

**Tech Stack:** Node.js 18+ 原生模块（零第三方 npm 依赖）、原生 HTML5 / CSS3 / ES2022 Modules、Git 2.x CLI、Windows PowerShell 5.1。

**Spec:** [docs/superpowers/specs/2026-12-18-duorun-v2-chat-workbench-design.md](../specs/2026-12-18-duorun-v2-chat-workbench-design.md)

---

## 1. 启动前必读铁律（Global Constraints）

1. **开发分支纪律**：开工第一步必须从 `main` 切出开发分支 `feat/v2-chat-workbench`，全部 Phase 1–4 在该分支逐步提交；**严禁在 Phase 4 全部收口通过前合并 `main` 或提前修改旧 `app/server/core.js` 版本号**（避免误触发 `.github/workflows/auto-release.yml`）。
2. **零依赖 & 纯离线测试**：禁止引入 `package.json` 第三方依赖或前端打包工具；全部测试在 PowerShell 中以 `$env:DUORUN_OFFLINE='1'; $env:DUORUN_NO_OPEN='1'` 离线运行，**严禁调用真实 AI 模型或消耗真实额度**。
3. **安全与非破坏性底线**：
   - 保留本机回环 `127.0.0.1:0`、`X-DuoRun` 48-hex 随机令牌、`Host`/`Origin` 校验、严格 CSP、`redact.js` 凭证脱敏与命名管道单实例锁；令牌绝不进入 URL Query。
   - **回写原项目（`/apply`）仅应用变更到原仓库工作区，绝不自动 `git commit`**，保留 Worktree 以便继续同会话迭代；回写前自动原子备份，撤销（`/rollback`）时校验 SHA-256 防覆盖用户回写后的手动编辑。
   - 保持 Windows `DuoRunAutoSync` 暂停；`Start.cmd` 严格保持纯 ASCII + CRLF。
4. **保留高定视觉资产**：保留原 DuoRun SVG Logo（`width="36" height="36" viewBox="0 0 36 36"`）、`DuoRun.ico`、[docs/BOARDUI.md](../../../docs/BOARDUI.md) 许可及 `v1.5.20` 侧栏「全宽液态丝绸光桥」（`viewBox="0 0 238 36"`、`gradientUnits="userSpaceOnUse"`、`.seam-node`，且在 Windows `MinAnimate=0` / `prefers-reduced-motion: reduce` 下核心流光动画保持活跃）。
5. **严格分层依赖（禁止反向引用）**：
   - `L0 shared/` (`Ce=0`) ← `L1 platform/`, `L2 providers/`, `L3 workspace/` ← `L4 session/` ← `L5 http/`。

---

## 2. 四阶段分步执行清单与验收门禁

请按顺序逐阶段完成；**每个 Phase 验收命令全绿并提交后再开启下一个 Phase**：

| 阶段 | 详细实施计划文档 | 核心交付物 | 阶段验收命令（PowerShell） |
| :---: | :--- | :--- | :--- |
| **准备** | 本手册 §3 | 从 `main` 建立 `feat/v2-chat-workbench` 分支 | `git branch --show-current` → `feat/v2-chat-workbench` |
| **Phase 1** | [phase1-foundation-workspace.md](./2026-12-18-duorun-v2-phase1-foundation-workspace.md) | `shared/`、`platform/`、`providers/`（共享 JSON-RPC + 分级权限 + `agy`/`codex` 多轮适配）、`workspace/`（Worktree + 依赖注入 + Copy-Git Diff + Apply/Rollback + 仓库互斥锁） | `$env:DUORUN_OFFLINE='1'; node --test tests/v2/shared.test.js tests/v2/platform.test.js tests/v2/jsonrpc.test.js tests/v2/permissions.test.js tests/v2/providers.test.js tests/v2/registry.test.js tests/v2/workspace-*.test.js` |
| **Phase 2** | [phase2-session-runtime.md](./2026-12-18-duorun-v2-phase2-session-runtime.md) | `session/`（`meta.json`+`events.jsonl`+`attachments/`+`backups/`、多会话并行 `SessionManager`、`SessionRuntime`、`direct` 与 `relay` 审批/温和决策状态机、`.duorun/handoff.md`、v1 只读历史） | `$env:DUORUN_OFFLINE='1'; node --test tests/v2/session-*.test.js` |
| **Phase 3** | [phase3-http-sse-api.md](./2026-12-18-duorun-v2-phase3-http-sse-api.md) | `http/`（安全鉴权、JSON 2MB / 二进制附件 5MB 独立限流、全套 `/api/*` 路由、Fetch-SSE 实时流与 `Last-Event-Id` 重放）+ `app/server/index.js` | `$env:DUORUN_OFFLINE='1'; node --test tests/v2/http-*.test.js tests/v2/app-entry.test.js` |
| **Phase 4** | [phase4-chat-ui-cutover.md](./2026-12-18-duorun-v2-phase4-chat-ui-cutover.md) | `app/ui/styles/*.css` + `app/ui/modules/*.js` + Chat-First `index.html`；`app/server/server.js` 3 行薄入口；清理旧 v1 文件/测试；更新 `launch-fixture.cjs`、`auto-release.yml`、`AGENTS.md`、`Start.cmd`、文档并合并发布 `v2.0.0` | `$env:DUORUN_OFFLINE='1'; $env:DUORUN_NO_OPEN='1'; node --test tests/v2/*.test.js tests/launch.test.js` |

---

## 3. 开工初始化命令（PowerShell）

```powershell
git status --short
git checkout main
git pull --ff-only origin main
git checkout -b feat/v2-chat-workbench
```

---

## 4. 跨阶段关键接口契约速查表（确保零签名漂移）

| 层级与模块 | 核心导出符号（各阶段必须严格一致） |
| :--- | :--- |
| `shared/constants.js` | `VERSION` (`'2.0.0'`), `APP_ROOT`, `DATA_ROOT`, `SESSIONS_DIR`, `WORKSPACES_DIR`, `LEGACY_JOBS_DIR`, `LEGACY_PROJECTS_DIR`, `LIMITS` |
| `providers/registry.js` | `createProviderRegistry({ providers, offline })` → `{ get, probeAll, listModels, getQuota, supports, getSnapshot }` |
| `workspace/manager.js` | `createWorkspaceManager({ workspacesDir })` → `{ provision, getDiff, inspectDirty, apply, rollback, listBackups, cleanup, buildEnv, syncInternalFile, browseSource }` |
| `session/store.js` | `createSessionStore(sessionsDir)` → `{ create, readMeta, saveMeta, listMetas, deleteSessionDir, appendEvent, readEvents, saveAttachment, listAttachments, getBackupsDir }` |
| `session/manager.js` | `createSessionManager({ store, registry, workspaceManager, legacyReader })` → `{ createSession, listSessions, getSession, deleteSession, sendDirectTurn, startRelay, approvePlan, resolveDecision, cancelSession, subscribe, subscribeGlobal, getEventsSince, hasActiveRuns, shutdownAll }` |
| `http/server.js` | `createHttpServer({ token, offline, uiDir, sessionManager, providerRegistry, workspaceManager, legacyReader, desktop, folderPicker })` |
| `app/server/index.js` | `createApp(opts)`, `start()`（由 `app/server/server.js` 3 行薄入口调用） |

---

## 5. 给 GPT / Codex 的直接交接启动指令模板

你可以直接将下面这段话复制发给 GPT（建议按 Phase 1 → 2 → 3 → 4 逐阶段执行并验收）：

> 请先完整阅读仓库根目录的 `AGENTS.md`、架构设计规格书 `docs/superpowers/specs/2026-12-18-duorun-v2-chat-workbench-design.md` 以及总控计划 `docs/superpowers/plans/2026-12-18-duorun-v2-master-plan.md`。  
> 确认当前处于开发分支 `feat/v2-chat-workbench` 后，严格按照 `docs/superpowers/plans/2026-12-18-duorun-v2-phase1-foundation-workspace.md`（完成后再依次执行 phase2 → phase3 → phase4）逐 Task 实施：  
> 1. 每个 Task 先写失败测试并运行确认失败，再写最小实现至测试全绿，然后按文件提交；  
> 2. 严禁引入第三方依赖、严禁调用真实 AI 模型或消耗额度，全部测试使用 `$env:DUORUN_OFFLINE='1'` 离线通过；  
> 3. 完成当前 Phase 全部 Task 后，运行该 Phase 验收门禁命令并汇报测试结果、文件清单和任何偏差，等待我确认后再进入下一 Phase。
