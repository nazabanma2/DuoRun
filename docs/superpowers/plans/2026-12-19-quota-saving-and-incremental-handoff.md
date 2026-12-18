# DuoRun 省额度优化与增量交接实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 消除同助手续聊重复上下文浪费、实现跨助手增量交接与续聊回退兜底、在前后端打通真实 token 用量展示与双核接力轮次护栏，并以 `v2.2.0` 发布。

**Architecture:** 严格维持 `shared -> providers/workspace -> session -> http` 单向分层；`providers` 层不依赖 `session`，续聊失败/无续聊能力时通过 `req.resolveFallbackHandoff()` 惰性回调升级为带上限的历史交接；前端零构建原生 ES Module，严禁 `.innerHTML =`。

**Tech Stack:** Node.js (`node:test`, `node:assert/strict`), Vanilla ES Modules + CSS Variables, Windows PowerShell 5.1.

**Spec:** [2026-12-19-quota-saving-and-incremental-handoff-design.md](../specs/2026-12-19-quota-saving-and-incremental-handoff-design.md)

## Global Constraints

- 零第三方依赖、零构建步骤、`app/ui/modules/*.js` 严禁 `.innerHTML =`。
- `providers` 层严禁 require `session` 或 `workspace` 模块。
- 未经明确授权不调用真实模型或消耗真实额度，全部验收走 `DUORUN_OFFLINE=1`。
- 兼容老会话 `meta.json`（缺失 `seenSeq`）与历史 `events.jsonl`（任意原始 `usage` 格式或 `null`）。
- 发布 `v2.2.0` 时同步 `app/server/shared/constants.js`、`README.txt`、`Start.cmd`（纯 ASCII + CRLF）、`app/ui/index.html`、`CHANGELOG.md`、`docs/GEMINI_HANDOFF.md`、`tests/v2/shared.test.js`，按文件显式暂存提交并核验 Auto Release。

## Review Focus

1. **老会话缺少 `meta.seenSeq`**：升级后继续在旧会话切换助手，不应报错，应按 `{ agy: 0, codex: 0 }` 兼容处理。
2. **本轮当前消息重复**：单助手切换或接力时，本轮刚写入的 `user.message` 已通过 `req.prompt` 发送，必须通过 `excludeSeq` 从交接记录中排除，不得重复出现两次。
3. **续聊失败回退不失忆**：同助手续聊（原本跳过交接）或跨助手增量交接遇到 Codex `thread not found` 自动重建线程或 Agy `supportsResume === false` 时，必须调用 `req.resolveFallbackHandoff()` 升级为全量历史交接。
4. **超长历史截断安全**：`handoff.js` 截断超长对话时保留 `# 标题`、`## 方案`、`## 工作区变动`、`## 审查与批注`、`## 测试证据` 及最新尾部消息，不破坏 UTF-16 代理对，且总长度不超过 `16000` 字符预算（除非单个固定状态块本身超过预算，此时仅对历史消息区裁剪）。
5. **异常/缺失 `usage` 安全渲染**：CLI 返回 `null`、空对象、字符串或负数时，`normalizeUsage` 必须返回 `null`，前端不渲染 `.msg-usage` 且不出现 `NaN` 或 `0`。

---

### Task 1: 用量归一化与格式化模块（前后端）

**Files:**
- Create: `app/server/shared/usage.js`
- Create: `app/ui/modules/usage.js`
- Modify: `tests/v2/shared.test.js`

**Interfaces:**
- `app/server/shared/usage.js` exports:
  - `normalizeUsage(raw)` -> `{ inputTokens: number|null, cachedInputTokens: number|null, outputTokens: number|null, totalTokens: number|null } | null`
  - `mergeUsage(acc, raw)` -> normalized summed object or `null`
- `app/ui/modules/usage.js` exports:
  - `normalizeUsage(raw)`
  - `formatTokenCount(n)` -> string (`680`, `12.4k`, `1.25M`)
  - `formatUsageSummary(raw)` -> `{ text: string, detail: string } | null`

- [ ] **Step 1: 创建 `app/server/shared/usage.js` 与 `app/ui/modules/usage.js`**
  实现 OpenAI/Codex (`input_tokens`, `cached_input_tokens`, `output_tokens`, `total_tokens`, `input_tokens_details.cached_tokens`) 与 Gemini/Claude (`promptTokenCount`, `cachedContentTokenCount`, `candidatesTokenCount`, `totalTokenCount`, `inputTokens`, `outputTokens`, `cacheReadInputTokens`) 全量兼容解析，以及累加与紧凑中文格式化。
- [ ] **Step 2: 在 `tests/v2/shared.test.js` 增加用量归一化、合并与非法输入测试**
- [ ] **Step 3: 运行 `node --test tests/v2/shared.test.js` 验证通过**

---

### Task 2: 精准免交接、增量交接与续聊回退兜底（后端）

**Files:**
- Modify: `app/server/session/handoff.js`
- Modify: `app/server/session/runtime.js`
- Modify: `app/server/session/manager.js`
- Modify: `app/server/providers/agy-provider.js`
- Modify: `app/server/providers/codex-provider.js`
- Modify: `app/server/providers/mock-provider.js`
- Modify: `tests/v2/session-handoff.test.js`
- Modify: `tests/v2/session-runtime.test.js`
- Modify: `tests/v2/providers.test.js`

**Interfaces:**
- `writeHandoffFile(manager, ws, { title, planText, recentMessages, diffSummary, reviewFeedback, evidenceText, incremental, maxChars })` -> `{ relPath, summary }`
- `req.resolveFallbackHandoff`: `async () => ({ handoffFileRel: string, handoffSummary: string })`
- `relay.completed` event payload: `{ outcome, turns, usage }`
- `startRelay` default `maxRounds = 1`

- [ ] **Step 1: 升级 `app/server/session/handoff.js`**
  新增 `MAX_HANDOFF_CHARS = 16000`（默认预算），支持 `incremental` 标注与尾部优先消息裁剪（保留方案/改动/审查/测试区块 + 最新消息 + 省略提示），安全处理 UTF-16 代理对。
- [ ] **Step 2: 升级 `app/server/session/manager.js` 与 `app/server/session/runtime.js`**
  - 初始化 `seenSeq: { agy: 0, codex: 0 }`（老会话自动兜底）。
  - 同助手续聊（`previous === agent && !roleHint && !input.handoffFromLast && meta.threads[agent] && caps?.supportsResume !== false`）跳过 `writeHandoffFile`。
  - 跨助手/接力时按 `sinceSeq = meta.threads[agent] ? (meta.seenSeq?.[agent] || 0) : 0` 做增量过滤，并排除本轮 `excludeSeq`（当前刚写入的 `user.message`）。
  - 始终挂载 `req.resolveFallbackHandoff` 惰性回调（内部执行全量重建模式，不传 `sinceSeq`）。
  - `turn.completed` 持久化 `meta.seenSeq[agent] = saved.seq`；接力期间在 `meta.relayState` 累计 `turnCount` 与 `usageTotals`，`relay.completed` 输出 `{ outcome, turns, usage }`。
  - `startRelay` 默认 `maxRounds` 由 `2` 调整为 `1`。
- [ ] **Step 3: 升级 `agy-provider.js`、`codex-provider.js` 与 `mock-provider.js`**
  - `agy-provider.js`：`noResume` 时调用 `await req.resolveFallbackHandoff?.()` 合并 `handoffFileRel`/`handoffSummary` 后再构建 `buildSystemPrompt`。
  - `codex-provider.js`：旧线程无法恢复回退开启新线程时，调用 `await req.resolveFallbackHandoff?.()` 合并后重试（并清除 `resolveFallbackHandoff` 防止递归重复调用）。
  - `mock-provider.js`：默认返回模拟 `usage: { input_tokens: 1240, cached_input_tokens: 680, output_tokens: 320 }`（自定义 responder 仍可覆盖）。
- [ ] **Step 4: 补齐 `session-handoff.test.js`、`session-runtime.test.js`、`providers.test.js` 回归测试并运行验证**

---

### Task 3: 前端用量透明展示与双核接力省流护栏

**Files:**
- Modify: `app/ui/modules/chat-view.js`
- Modify: `app/ui/modules/composer.js`
- Modify: `app/ui/index.html`
- Modify: `app/ui/styles/chat.css`
- Modify: `tests/v2/ui-structure.test.js`

- [ ] **Step 1: 在 `app/ui/modules/chat-view.js` 渲染单轮用量与接力汇总**
  - 导入 `formatUsageSummary` from `./usage.js`。
  - `turn.completed` 时若有有效用量，在 `.msg-foot` 中插入 `.msg-usage` 轻量标签（带精确 `title`）。
  - `relay.completed` 时将 `turns` 与格式化后的 `usage` 拼入分割胶囊文案。
- [ ] **Step 2: 在 `app/ui/index.html` 与 `app/ui/modules/composer.js` 增加接力省流护栏**
  - `#rounds` 默认 `value="1"`，提示 `<small id="relay-hint">`。
  - 监听 `rounds` 的 `input`/`change` 与 `verify` 变化，实时更新 `#relay-hint` 预计轮次文案。
- [ ] **Step 3: 在 `app/ui/styles/chat.css` 补充 `.msg-usage` 轻量样式（适配深浅主题与窄屏换行）**
- [ ] **Step 4: 在 `tests/v2/ui-structure.test.js` 与新/现有前端测试中验证 `usage.js` 渲染与 `#relay-hint` / `#rounds` 默认值**

---

### Task 4: 全量验收、隔离浏览器检查与 `v2.2.0` 发布

**Files:**
- Modify: `app/server/shared/constants.js`
- Modify: `README.txt`
- Modify: `Start.cmd`（纯 ASCII + CRLF）
- Modify: `app/ui/index.html`
- Modify: `CHANGELOG.md`
- Modify: `docs/GEMINI_HANDOFF.md`
- Modify: `tests/v2/shared.test.js`

- [ ] **Step 1: 同步全部 `v2.2.0` 版本文件与更新说明**
- [ ] **Step 2: 运行完整离线测试套件 `$env:DUORUN_OFFLINE='1'; $env:DUORUN_NO_OPEN='1'; node --test tests/v2/*.test.js tests/launch.test.js`**
- [ ] **Step 3: 启动隔离数据离线预览服务，使用浏览器子代理验收单轮用量标签、接力汇总胶囊、默认返修上限与动态轮次提示，验收后终止预览服务**
- [ ] **Step 4: 按文件显式 `git add`、核对 `git status` 与 `git diff --stat`、提交推送 `origin main`，核验 GitHub Actions `Auto Release` 与 `v2.2.0` 正式 Release**
