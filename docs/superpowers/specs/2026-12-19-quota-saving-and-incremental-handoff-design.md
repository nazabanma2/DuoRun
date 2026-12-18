# DuoRun 省额度优化与增量交接设计文档

- **日期**：2026-12-19
- **状态**：待用户审批
- **目标版本**：`v2.2.0`（向后兼容的功能增强，按次版本规划）

## 1. 意图与背景（Intent & Why）

用户希望将 DuoRun 作为日常单助手长对话与双核接力协作台，核心担忧是“使用 DuoRun 执行任务会不会导致模型额度消耗暴增”，同时关切“跨助手切换时另一个助手能否顺畅衔接之前的聊天记录”。

现状代码核查发现两个直接导致冗余消耗与黑盒体验的根因：
1. **同助手续聊重复塞入全量历史**：`app/server/session/runtime.js` 目前以 `if (previous || input.handoffFromLast || roleHint)` 作为交接触发条件。只要会话发生过第 1 轮，哪怕后续一直是**同一助手**且底层通过 `--resume <threadId>` 正常续聊，依然每轮重写并附加全部历史交接记录（隔离模式诱导模型额外读 `.duorun/handoff.md`，直连模式直接将最高 20,000 字历史内联进本轮用户消息造成重复计费）。
2. **跨助手每次全量重放 + 消耗不可见 + 接力默认返修偏激进**：跨助手切换时从第 1 轮开始全量打包历史（包含对方早已读过的旧对话及本轮刚发出的当前用户消息）；CLI 返回的 `usage` 未在前端展示；双核接力默认 `maxRounds = 2`（最多自动连跑 7 轮）且界面缺少轮次预估提示。

本次改造目标：**在不损失跨助手记忆衔接的前提下，彻底消除同助手重复上下文浪费、实现跨助手增量交接、让每轮与整趟接力的真实 token 消耗透明可见，并为双核接力加上克制的轮次护栏。**

## 2. 目标、非目标与反目标

### 目标（Goals）
- **同助手续聊零冗余交接**：同一助手在有效 `threadId` 且支持续聊的前提下连续对话时，不再生成或附带交接记录。
- **跨助手精准增量交接**：为每个助手维护“已同步事件序号位点（`seenSeq`）”；切换助手或双核接力时，仅打包该助手未看过的新增对话（并排除本轮正在发送的当前用户消息，避免与 `prompt` 重复），同时保留最新方案、改动摘要、审查批注与测试证据。
- **断线/降级自动兜底**：当某助手首次加入会话、缺少 `threadId`、CLI 不支持 `--resume`（`supportsResume === false`）、或 Codex 续聊失败自动回退开启新线程时，自动提供带字符上限的历史交接上下文，确保衔接不断档。
- **每轮与接力用量透明**：将 CLI 返回的 `usage` 归一化后，在每条回复底部以轻量低对比度信息展示（输入 / 缓存命中 / 输出），并在双核接力完成胶囊中汇总本趟总轮次与总用量。
- **双核接力省流护栏**：将默认返修上限从 `2` 调整为 `1`（设计建议，仍支持 `0–5`），并在双核接力配置面板实时显示“当前配置预计轮次范围”。

### 非目标（Non-goals）
- 不调用额外的 LLM 做中间摘要压缩（避免反增额度与丢失代码细节）。
- 不强制篡改或自动降级用户手动选择的模型或思考档位。
- 不修改现有本机鉴权、隔离工作区/直连原目录安全边界或回写审批流程。
- 不估算美元金额（仅展示真实 token 数值与缓存命中，不做虚构费率换算）。

### 反目标（Anti-goals）
- **不可破坏跨助手衔接**：切换助手或旧线程恢复失败时，绝不允许对方“失忆”。
- **不可破坏架构分层**：`providers` 层严禁直接依赖 `session` 或 `workspace` 模块；回退交接必须通过 `runtime` 注入的纯回调完成。
- **不可引入虚假或异常显示**：当 CLI 未返回 `usage` 时前端必须静默隐藏用量区域，绝不显示 `0`、`NaN` 或占位噪音；前端模块严禁使用 `.innerHTML =`。

## 3. 备选方案与取舍（Approaches）

在讨论阶段评估了 3 种方案：
- **方案 A：仅做底层静默瘦身**（同助手免交接 + 跨助手增量交接 + 默认返修上限调低）。改动最轻、界面零变化，但无法让用户直观看到每轮到底花了多少 token。
- **方案 B：底层瘦身 + 用量透明与接力省流护栏（用户选定）**。在方案 A 基础上，将后端已采集的 `usage` 以极克制的轻量样式展示到消息卡片与接力汇总中，并在接力配置区动态提示预计轮次。既根治隐形浪费，又让花费从黑盒变明账。
- **方案 C：激进自动压缩**（中间轻量模型摘要 + 自动降档）。中短对话反而因多调一次模型更费额度，且违背用户主动选择的模型/档位，已放弃。

## 4. 详细设计

### 4.1 精准交接触发与续聊回退兜底（后端）

1. **会话元数据扩展（`meta.seenSeq`）**：
   - 在新建会话 `meta` 中初始化 `seenSeq: { agy: 0, codex: 0 }`（老会话读取时若缺失，按 `{ agy: 0, codex: 0 }` 兼容处理）。
   - 每当某助手 `agent` 的 `turn.completed` 事件写入并获得 `savedEvent.seq` 后，更新 `meta.seenSeq[agent] = savedEvent.seq` 并持久化。
   - 当某助手首次发言、或 `meta.threads[agent]` 被清空/重置时，该助手下一次被调用视为“需要历史重建”，不按增量裁剪，而是按上限打包近期历史。

2. **交接触发判定（`runtime.js`）**：
   - 定义当前回合是否可走“免交接同助手续聊”：
     - `previous === agent`（上一轮正是当前助手）
     - `!roleHint`（非双核接力角色回合）
     - `!input.handoffFromLast`（用户未显式点击「交给对方」）
     - `!!meta.threads[agent]`（当前助手已绑定有效官方线程）
     - 对应 CLI 未声明 `supportsResume === false`（从 `registry.getSnapshot()[agent]?.capabilities` 读取）
   - 满足以上全部条件时：**跳过 `writeHandoffFile`**，`req.handoffFileRel` 与 `req.handoffSummary` 均为空。
   - **续聊回退兜底回调（保持分层解耦）**：
     - 无论当前回合原本是跳过交接还是仅带增量交接，`runtime.js` 均向 `req` 传入惰性函数 `req.resolveFallbackHandoff = async () => ({ handoffFileRel, handoffSummary })`（内部按全量重建模式打包受上限控制的历史交接上下文）。
     - 在 `codex-provider.js` 触发“旧线程无法恢复，开启新线程重试”分支，或 `agy-provider.js` 检测到 `noResume`（`caps.supportsResume === false`）时，统一调用 `await req.resolveFallbackHandoff()` 升级为全量历史交接后再发起调用，确保断线/无续聊能力时绝不失忆。
     - `providers` 层不感知 `store`、`workspaceManager` 或 `handoff.js`，严格遵守分层约束。

### 4.2 增量交接内容构造（`handoff.js`）

1. **消息筛选与去重**：
   - 仅收集 `['user.message', 'turn.completed', 'relay.note']` 事件。
   - **排除本轮当前消息**：`runtime.js` 记录本轮写入的 `user.message` 的 `seq`（或在发送单轮消息时传入 `excludeSeq`），构建交接记录时排除该条消息，防止本轮 `prompt` 在“交接记录”和“用户消息”两处重复出现。
   - **增量模式**（`sinceSeq > 0` 且当前助手已有有效 `threadId`）：只保留 `e.seq > sinceSeq` 的事件，头部注明“以下是自你上次发言以来的增量交接记录”。若过滤后无新增消息但仍有 `planText` / `diffSummary` / `reviewFeedback` / `evidenceText`，仍输出这些状态区块；若全部为空则不写冗余提示。
   - **全量重建模式**（首次发言 / 无 `threadId` / 续聊失败回退）：收集全部历史消息，并按总字符预算截断。

2. **统一字符预算（设计建议，可调整）**：
   - 新增可配置上限 `MAX_HANDOFF_CHARS = 16000`（直连模式内联与隔离模式写入 `.duorun/handoff.md` 均受控，防止超长会话撑爆上下文）。
   - 超限时优先保留：`# 标题`、`## 方案`、`## 工作区变动`、`## 审查与批注`、`## 测试证据` 以及**最新的对话消息（从尾部向前保留）**，在被省略的早期对话处插入一行简短提示（如 `（更早的 N 条历史消息已省略以节省额度）`）。
   - 隔离模式继续写入 `.duorun/handoff.md` 并提示 `请先读取 .duorun/handoff.md，核对当前文件后继续。`；直连模式继续将精简后的交接内容内联进 `handoffSummary`（不污染原项目目录）。

### 4.3 用量归一化与接力汇总（后端 + 前端）

1. **用量归一化纯函数**：
   - 后端与前端共享一致的口径（后端 `app/server/shared/usage.js` 用于 `relay.completed` 汇总；前端 `app/ui/modules/usage.js` 用于兼容渲染新旧历史事件中的原始 `usage`）：
   - 识别并归一化主流字段：
     - `inputTokens`：`input_tokens ?? prompt_tokens ?? promptTokenCount ?? inputTokens`
     - `cachedInputTokens`：`cached_input_tokens ?? cache_read_input_tokens ?? cachedContentTokenCount ?? cacheReadInputTokens ?? input_tokens_details?.cached_tokens ?? prompt_tokens_details?.cached_tokens`
     - `outputTokens`：`output_tokens ?? completion_tokens ?? candidatesTokenCount ?? outputTokens`
     - `totalTokens`：`total_tokens ?? totalTokenCount ?? totalTokens`（若缺失且有输入/输出则自动求和）
   - 若所有字段均无法提取为有效非负整数，返回 `null`。
   - 格式化规则（设计建议）：
     - `< 1000` 原样展示整数；`>= 1000` 展示一位小数 `k`（如 `12.4k`），`>= 1,000,000` 展示两位小数 `M`。
     - 文本格式：`输入 12.4k（缓存 9.8k）· 输出 680`（无缓存字段时省略括号部分；仅 `totalTokens` 可用时展示 `总计 13.1k`）。

2. **单轮与双核接力展示**：
   - **单轮回复（`chat-view.js`）**：在回复卡片 `.msg-foot` 中新增轻量低对比度标签 `.msg-usage`（放在操作按钮与复制按钮之间，或紧贴复制按钮左侧，窄屏自动换行不抢占按钮），`title` 显示精确 token 明细；无有效 `usage` 时不插入该节点。
   - **双核接力汇总（`runtime.js` + `chat-view.js`）**：
     - `meta.relayState` 累计本趟接力的 `turnCount` 与各轮归一化后的 `usageTotals`（跨暂停审批/返修持续累加）。
     - `relay.completed` 事件附带 `turns` 与 `usage`（若各轮均无 usage 则 `usage: null`）。
     - 前端在「双核接力已完成」分割胶囊中展示：`双核接力已完成 · 共 3 轮 · 输入 28.5k（缓存 19.2k）· 输出 2.1k`（无 usage 时仅展示 `双核接力已完成 · 共 3 轮`）。
   - **离线模拟支持**：`mock-provider.js` 默认返回可控的模拟 `usage`（如 `{ input_tokens: 1240, cached_input_tokens: 680, output_tokens: 320 }`），便于离线 UI 验证与自动化回归测试。

### 4.4 双核接力省流护栏（前后端）

1. **默认返修上限调整（设计建议，可调整）**：
   - `app/ui/index.html` 中 `#rounds` 的默认值由 `2` 改为 `1`（范围仍为 `0–5`）。
   - `app/server/session/runtime.js` 中 `startRelay` 的缺省 `maxRounds` 同步由 `2` 改为 `1`。
2. **动态轮次预估提示（`composer.js` + `index.html`）**：
   - 给 `#relay-controls` 下方的 `<small>` 增加 `id="relay-hint"`，在 `rounds` 或 `verify` 变化时动态更新：
     - 当 `verify === 'manual'`：`另一位助手负责实施。当前配置最多 3 轮（审查后等待你人工验收），方案默认等待你的批准后再执行。`
     - 当 `maxRounds === 0`：`另一位助手负责实施。当前配置最多 3 轮（审查后直接暂停，不自动返修），方案默认等待你的批准后再执行。`
     - 当 `maxRounds >= 1`：`另一位助手负责实施。当前配置预计 3–${3 + maxRounds * 2} 轮（最多自动返修 ${maxRounds} 次），方案默认等待你的批准后再执行。`

## 5. 留给实施阶段的细节（What's Left to the Builder）

- CSS 令牌与深浅主题下 `.msg-usage` 的具体颜色、字号与响应式排布（需保持低视觉干扰，与现有 `.msg-foot`、`.msg-copy` 风格协调）。
- `handoff.js` 截断算法的具体实现与边界单测（确保 UTF-16 代理对/中文字符不被截断成乱码，且不破坏现有测试对 `.duorun/handoff.md` 的断言）。
- 完整离线测试回归与版本发布文件同步（`constants.js`、`Start.cmd`、`README.txt`、`app/ui/index.html`、`CHANGELOG.md`、`docs/GEMINI_HANDOFF.md`、`tests/v2/shared.test.js`）。
