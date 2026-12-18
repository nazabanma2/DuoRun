# DuoRun v2.0「Chat-First 双 AI 协作工作台」架构与模块边界设计规格书

> **日期**：2026-12-18  
> **版本目标**：`v2.0.0`（破坏性架构升级，对应 [架构审查报告](file:///C:/Users/oobe/.gemini/antigravity/brain/68d653b2-4436-4efc-a771-4580b7ea772d/architectural_review_duorun.md) 全部 10 项痛点）  
> **状态**：已完成 Builder Check 复核与关键决策定案，待用户最终审批后进入 `writing-plans`  

---

## 1. 意图与为什么（Intent & Why）

用户希望 DuoRun 能够真正实现类似日常使用 **Antigravity** 或 **Codex** 的**问题解决与结果产出**体验：既能像原生客户端一样在多轮对话中实时讨论、澄清、探索代码、流式观察过程、中途纠偏并直接产出可用成果，又能发挥双引擎（Antigravity 与 Codex）的互补能力（例如一键让另一位助手接手实施或独立交叉审查）。

旧版 `v1.5.x` 无法满足这一目标的根本原因在于：它是围绕**单发批处理表单 + 硬编码三段瀑布 + 强复制无依赖沙箱 + 1 秒截断轮询**构建的。v2.0 将彻底重构前后端交互范式与底层模块边界，将其升级为 **Chat-First 多会话并行协作工作台**。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
1. **原生级多轮对话闭环**：每个会话持久化绑定工作区与双引擎会话 ID（Antigravity `conversation_id`、Codex `thread_id`），支持任意多轮追问、中途停止、随时切换发言引擎，以及「双核接力（规划 → 人工审批/批注 → 实施 → 审查）」模式。
2. **可用且无断层的工作区与交付闭环**：Git 仓库默认使用 **Git Worktree 隔离分支**，通过非破坏性环境变量注入复用原仓依赖（无需复制 `node_modules`/`.venv`），提供**行级 Unified Diff 预览**与**勾选/一键合并回原项目**；非 Git 目录自动回退独立副本模式并同样支持 Diff 与勾选回写。
3. **按任务模式分级授权**：打破“Antigravity 只能纯文本看文件、Codex 强制跑单测且禁装依赖”的僵硬限制，提供 `只读调研` / `开发执行` / `独立审查` 三档权限模式，配独立的 `MCP 开关`、`允许安装依赖开关`、`验证门禁模式`（无门禁 / 自动测试 / 人工确认）。
4. **多会话并行 + 实时全量流式观测**：彻底消除全局单任务槽与 500 字截断轮询，改为按会话独立并发运行 + 基于 `fetch` 的 SSE 实时事件流，完整展示思考过程、工具调用卡片、命令实时滚动输出与文件变更。
5. **清晰可演进的模块化边界**：拆解 `core.js`（694 行）与 `server.js`（544 行）上帝模块，建立严格单向 DAG 依赖的 6 个后端领域包与零构建原生 ES Module 前端架构。

### 非目标（Non-Goals）
- 不引入第三方运行时依赖、前端构建工具链（React/Vue/Vite/Webpack）或外部数据库服务；继续坚持 **Node.js 18+ 原生模块 + 原生 HTML/CSS/ES Modules**。
- 不支持远程多人联机、公网暴露或云端账号托管；仍为纯本机 `127.0.0.1` 私有桌面工作台。
- 不替换或伪造官方 CLI 登录流程，不绕过官方权限或自动消耗未授权额度。
- 不在 v2.0 首个交付周期内重写 Windows 托盘启动器脚本（`scripts/launch.ps1` 与 `Start.cmd` 保持兼容复用）。

### 反目标（Anti-Goals — 即使技术上跑通也算失败的情况）
- **绝不静默改坏原项目**：任何面向原项目主目录的写入（合并分支 / 回写文件）都必须经过用户查看 Diff 后显式点击确认。
- **绝不退化回“失忆式单发”**：同会话内连续向同一引擎发消息时，必须复用真实上下文（原生会话 ID 优先，降级时注入完整结构化摘要），不得每次重新全盘摸黑扫目录。
- **绝不为了安全校验误杀正常人机协同**：用户在会话暂停或回合间隙手动编辑工作区文件后，系统必须将其接纳为当前工作区状态并继续流转，绝不再报错终止。
- **绝不丢弃现有高定视觉资产**：保留原 DuoRun SVG Logo、favicon、[BoardUI](file:///c:/Users/oobe/Desktop/DuoRun/docs/BOARDUI.md) 浅/深双主题设计语言及 v1.5.20 侧栏「全宽液态丝绸光桥」视觉体系。

---

## 3. 架构约束与 `AGENTS.md` 边界更新

| 约束维度 | v2.0 策略 | 说明 |
| :--- | :--- | :--- |
| **本机安全防线** | **严格保留** | 随机回环端口、`X-DuoRun` 48-hex 随机令牌、`Host`/`Origin` 严格校验、CSP 响应头、`redact.js` 全链路凭证脱敏、命名管道单实例锁。 |
| **任务隔离与原项目保护** | **升级演进** | 由“强制全量复制隔离”升级为“Git Worktree 隔离分支（默认）+ 非 Git 独立副本回退”，原项目主目录始终只读，仅在用户审核 Diff 确认后受控合并/应用。 |
| **串行执行限制** | **显式放开（用户已批准路线 C）** | 放开旧版全局单任务串行队列限制，支持**多会话并行执行**；单会话内回合严格串行，同一 Git 仓库的“合并回原项目”操作由仓库级互斥锁串行保护。需在实施阶段同步更新 `AGENTS.md`。 |
| **离线可测试性** | **严格保留** | 全部新增模块均通过依赖注入支持 100% 离线测试（`DUORUN_OFFLINE=1`），不登录、不发起真实模型调用。 |
| **旧版数据兼容** | **只读归档保留（建议默认决策）** | v2 会话数据存储于全新 `~/.duorun/sessions/`；旧版 `~/.duorun-jobs/` 与 `~/DuoRun-Projects/` 不迁移不删除，在侧栏底部提供折叠的「旧版历史（v1 只读）」入口用于查阅和打开旧目录。 |

---

## 4. 方案对比与已选路线（Approaches）

在头脑风暴阶段对比了三条可行路线：

1. **路线 A（渐进演进：多轮对话 + 可选工作流）**：在旧任务流骨架上分 3 阶段叠加对话、Worktree 和 SSE。优点是渐进低风险，缺点是受旧任务流 DOM 与状态模型牵绊，界面形态容易变成“表单 + 聊天”缝合怪。
2. **路线 B（轻量化打通卡点）**：仅加模式开关、Diff 回写和规划暂停点，不做真正多轮会话。改造成本最低，但无法达到日常原生 Antigravity/Codex 的连续问题解决体验。
3. **路线 C（已选定）：彻底重构为「Chat-First 多会话并行协作台」**：
   - **整体形态**：以多会话对话工作台为核心，彻底重写前后端交互模型并放开旧串行约束。
   - **工作区策略**：Git 仓库默认 **Git Worktree 隔离分支**（保留/注入原仓依赖，行级 Diff 预览 + 一键合并回原项目），非 Git 目录自动回退独立副本并支持行级 Diff 与勾选回写。
   - **权限策略**：按回合/模式**分级授权**（`只读调研` / `开发执行` / `独立审查` + 独立 `MCP` 与 `允许安装依赖` 开关），双引擎角色可自由切换与互换。

**选择理由**：路线 C 从根本上对齐了“日常直接用 Antigravity/Codex 解题与交付”的目标，结合 Worktree 与分级授权，在不牺牲本机安全底线的前提下彻底消除旧架构的全部 10 项痛点。

---

## 5. 全新模块边界划分与依赖 DAG

### 5.1 后端目录结构（6 大领域包，严格单向 DAG，零循环依赖）

```text
app/server/
├── server.js                 # 3 行薄转发入口（require('./index').start()），零改动兼容 scripts/launch.ps1
├── index.js                  # 进程启动入口（单实例锁、装配容器、优雅退出）
├── shared/                   # L0 纯基础设施（Ce = 0，无业务依赖）
│   ├── constants.js          # VERSION、路径常量、默认上限（文本 50k 字符 / JSON 2MB / 单附件 5MB）
│   ├── redact.js             # 沿用原凭证与控制字符脱敏（原 redact.js）
│   ├── paths.js              # 路径校验、validateSource、safeDirectory、inside、subPath 边界校验
│   └── proc.js               # 子进程 spawn、行流式回调、超时、Windows killTree
├── platform/                 # L1 操作系统/桌面适配（仅依赖 shared）
│   ├── instance.js           # 沿用原 Windows 命名管道单实例锁
│   ├── desktop.js            # 探测与拉起 Antigravity / Codex 桌面端、Explorer
│   └── folder-picker.js      # Windows IFileOpenDialog（从原 server.js 抽出）
├── providers/                # L2 双 AI 引擎协议适配层（仅依赖 shared）
│   ├── jsonrpc-client.js     # 共享 stdio JSON-RPC 客户端（消除 catalog/quota 重复）
│   ├── permissions.js        # 分级权限矩阵 -> CLI 参数映射（research/dev/review + MCP/install）
│   ├── agy-provider.js       # Antigravity 适配器（stream-json + --resume + 额度/模型）
│   ├── codex-provider.js     # Codex 适配器（exec / exec resume + -i 图片 + app-server 元数据）
│   ├── registry.js           # Provider 注册表、能力探活、降级判定、缓存与角色路由
│   └── mock-provider.js      # 离线演示与确定性测试用 Mock Provider
├── workspace/                # L3 工作区、依赖环境、Diff、回写与撤销层（仅依赖 shared）
│   ├── git.js                # Git 命令封装（仓探测、worktree 增删、subPath 作用域 Diff、仓库级互斥锁）
│   ├── env-bridge.js         # 非破坏性依赖环境注入（NODE_PATH / .venv/Scripts / PATH）
│   ├── copy-store.js         # 非 Git 目录独立副本创建、忽略规则与本地临时 Git 差异追踪
│   ├── apply-engine.js       # 受控补丁/文件回写到原项目工作区 + 写入前原子备份与一键撤销（rollback）
│   ├── manager.js            # 统一 WorkspaceFacade（Worktree/Copy 生命周期、Diff、Apply、Rollback、安全清理）
│   └── legacy-cleanup.js     # 仅服务旧版 v1 只读历史的安全查看边界
├── session/                  # L4 多会话存储、并行编排与核验层（依赖 shared, providers, workspace）
│   ├── store.js              # 新版存储（~/.duorun/sessions/<id>/meta.json + events.jsonl + attachments/ + backups/）
│   ├── legacy-reader.js      # 只读扫描旧版 ~/.duorun-jobs 与 ~/DuoRun-Projects
│   ├── evidence.js           # 沿用并解耦原测试命令核验（作为 relay 可选验证策略）
│   ├── handoff.js            # 跨引擎上下文桥接（工作区 .duorun/handoff.md + 附件同步）
│   ├── runtime.js            # 单会话运行时 SessionRuntime（单会话串行回合、规划审批/人工决策挂起、取消）
│   └── manager.js            # 多会话并行管理器 SessionManager（并发调度、事件广播给 SSE）
└── http/                     # L5 本机 HTTP 服务与 SSE 传输层（依赖 L0–L4）
    ├── security.js           # Host/Origin/X-DuoRun Token/CSP、JSON 2MB 限流、独立二进制 5MB 上传限流
    ├── sse.js                # 基于 fetch ReadableStream 的实时事件流推送（心跳 + Last-Event-Id 重放）
    ├── routes-meta.js        # /api/health, /api/providers, /api/models, /api/quota, /api/pick, /api/legacy
    ├── routes-sessions.js    # /api/sessions CRUD、删除(含清理策略)、发消息、审批规划/决策、停止、附件上传
    ├── routes-workspace.js   # /api/sessions/:id/diff, /apply, /rollback, /open-desktop, /browse
    └── server.js             # HTTP Server 装配、静态资源路由与统一错误处理
```

### 5.2 模块依赖关系图（强制单向分层约束）

```mermaid
flowchart TD
  HTTP["L5: http/ (路由 · 安全 · SSE)"] --> SESSION["L4: session/ (多会话并行运行时 · 存储 · 编排)"]
  HTTP --> PROVIDERS["L2: providers/ (双 CLI 适配器 · 权限矩阵 · JSON-RPC)"]
  HTTP --> WORKSPACE["L3: workspace/ (Worktree · Copy · Diff · Apply)"]
  HTTP --> PLATFORM["L1: platform/ (桌面端拉起 · 选目录 · 单实例锁)"]
  SESSION --> PROVIDERS
  SESSION --> WORKSPACE
  SESSION --> SHARED["L0: shared/ (constants · redact · paths · proc)"]
  PROVIDERS --> SHARED
  WORKSPACE --> SHARED
  PLATFORM --> SHARED
```

**边界铁律**：
- `providers/` **严禁**直接访问会话存储或 HTTP 对象，只接收标准 `TurnRequest` 并回调标准化 `AgentStreamEvent`。
- `workspace/` **严禁**知晓 AI 引擎或 Prompt 概念，只负责目录、Git Worktree、依赖环境变量、Unified Diff 与受控合并/回写。
- `session/` **严禁**拼装原始 CLI 参数或解析 `http.IncomingMessage`，通过注入的 `ProviderRegistry` 与 `WorkspaceManager` 驱动业务（天然 100% 可离线单测）。
- `http/` **严禁**包含业务逻辑或直接读写会话文件，只做鉴权、参数校验、调用服务层与流式编码。

### 5.3 前端模块化结构（零构建工具，原生 ES Modules）

```text
app/ui/
├── index.html                # 纯净语义 HTML 骨架（约 250 行）
├── styles/
│   ├── tokens.css            # BoardUI 浅/深双主题变量、排版与圆角系统
│   ├── layout.css            # 三栏/双栏响应式布局（会话侧栏 + 聊天主区 + 可折叠 Diff 抽屉）
│   ├── connections.css       # 侧栏「本机连接」全宽液态丝绸光桥 + 双额度仪表盘（完整保留 v1.5.20 视觉）
│   └── chat.css              # 对话消息气泡、思考过程折叠卡、工具调用/命令流终端块、行级 Diff 视图
└── modules/
    ├── main.js               # 入口引导、快捷键（Ctrl+K / Ctrl+Enter / Ctrl+N）与组件挂载
    ├── api.js                # 带 X-DuoRun 的 HTTP 封装 + Fetch-SSE 流式读取器（自动重连与重放）
    ├── store.js              # 纯状态容器（多会话列表、当前会话事件、活跃运行集、未读状态、Diff 状态）
    ├── theme.js              # 浅/深/自动主题切换 + View Transition 圆形扩散
    ├── ambient.js            # 动态点阵 Canvas + 光标泛光
    ├── markdown.js           # 安全纯文本/Markdown 渲染器（代码块复制、表格、列表）
    ├── sidebar.js            # 并行会话列表（带实时运行徽标）、双引擎连接与额度卡片、v1 旧历史折叠区
    ├── chat-view.js          # 多轮对话时间轴、实时流式思考/工具/命令块、规划审批交互卡片、一键移交按钮
    ├── composer.js           # 底部多行输入框（支持 50k 字符、拖拽/粘贴图片、引擎选择、模式与权限开关）
    └── diff-drawer.js        # 右侧可折叠产物与行级 Diff 面板（按文件勾选回写 / Git 一键合并回原分支）
```

---

## 6. 核心子系统精确设计

### 6.1 工作区策略：Git Worktree 优先 + 依赖注入 + Diff & 回写

1. **自动策略判定（创建会话时）**：
   - 无源项目路径 → `empty` 模式（在 `~/.duorun/workspaces/<sessionId>/` 建空白目录，自动 `git init` 以便追踪 Diff）。
   - 有源项目路径，且 `git -C <source> rev-parse --show-toplevel` 成功 → **`worktree` 模式（默认）**：
     - 检测原仓是否存在未提交改动（dirty working tree）：若是，创建基于 `HEAD` 的独立分支 `duorun/<shortId>` 并在会话提示中告知（若用户勾选“带入当前未提交修改”，则额外同步未提交的普通文件补丁到 worktree，不改动原仓）。
     - 执行 `git -C <repoRoot> worktree add -b duorun/<shortId> <wtDir> HEAD`。
     - 若原项目位于仓库子目录，记录相对子路径 `subPath` 并把工作目录定位到 `<wtDir>/<subPath>`。
   - 非 Git 目录 → 自动回退 **`copy` 模式**：复制至 `~/.duorun/workspaces/<sessionId>/project`（仍过滤 `.git`/敏感私钥/链接，保存轻量 `base` 副本树或使用初始化本地临时 Git 仓库追踪行级 Diff！**构建者决策点已锁定**：在 `copy` 模式下，复制完成后立即在副本内执行 `git init && git add -A && git commit -m "duorun:base"`——只要本机有 Git，就能用完全统一的 `git diff` 引擎零成本获得行级补丁，彻底免去维护重型 SHA-256 快照与自研 Myers diff 的复杂度！若极端环境无 Git 则降级到文件清单对比）。
2. **零复制依赖环境复用（`env-bridge.js`）**：
   - 启动任何 AI 进程时，读取原项目的只读环境特征并注入子进程 `env`（不创建符号链接/联接，零安全风险）：
     - 若原项目存在 `node_modules`，向子进程追加 `NODE_PATH=<source>/node_modules` 并将 `<source>/node_modules/.bin` 追加至 `PATH` 尾部；
     - 若原项目存在 `.venv/Scripts` 或 `venv/Scripts`，将其追加至 `PATH` 并设 `VIRTUAL_ENV`；
   - 这样 Worktree 与副本内的 `node --test` / `npm test` / `pytest` 开箱即用，且绝不污染原项目依赖。
3. **行级 Diff、受控回写工作区与一键撤销（Deliverable Loop — 已与用户定案）**：
   - **子目录边界（`subPath`）**：若用户指定的源目录是 Git 仓库的子目录，Diff 计算、文件勾选与回写目标均**严格限定在 `subPath` 作用域内**，绝不越界列出或修改仓库中 `subPath` 以外的文件。
   - **Diff 预览（`GET /api/sessions/:id/diff`）**：返回变更文件列表（状态、增删行数、单文件 Unified Diff；单文件 >200KB 默认折叠按需加载），排除 `.duorun/` 内部目录（已写入 worktree/副本的 `.git/info/exclude`）。
   - **回写到原项目工作区（`POST /api/sessions/:id/apply`）**：
     - 统一采用**应用变更到原项目工作区（不自动执行 `git commit`，由用户检视后再自行提交）**，同时**保留 Worktree 与 `duorun/<shortId>` 分支**以便在当前会话继续多轮迭代。
     - 执行前获取该原项目路径对应的**进程内仓库级互斥锁**（防多会话并发踩踏）。
     - 对用户勾选的全部/部分变更文件执行路径安全与符号链接校验；写入前先将原项目对应文件的当前内容（以及“原不存在”的新增标记）原子备份至 `~/.duorun/sessions/<id>/backups/<applyId>/`，记录 `manifest.json`（含回写后各文件 SHA-256 指纹），再将工作区变更原子落盘至原项目工作区（支持新增、修改、删除）。
   - **一键撤销最近一次回写（`POST /api/sessions/:id/rollback`）**：
     - 读取最近一次未撤销的 `backups/<applyId>/manifest.json`；
     - **防误覆盖校验**：逐文件比对原项目当前 SHA-256 与回写完成时的指纹；若用户回写后又手动改过原项目中的任何受影响文件，**拒绝静默覆盖并返回冲突文件清单**，不强制破坏人工改动；
     - 校验全部一致时，原子恢复被修改/删除的原文件、移除该次回写新增的文件，并标记该备份已撤销。
4. **会话删除与 Worktree / 分支清理策略（工程定案）**：
   - 删除会话接口 `DELETE /api/sessions/:id` 支持显式参数 `cleanupWorkspace: 'keep' | 'delete'`（前端在检测到该会话存在未回写改动或人工修改时强制弹出二次确认选择）：
     - `'keep'`（默认安全值）：仅删除会话元数据与事件日志，保留 Worktree 目录与 `duorun/<shortId>` 分支（或 Copy 目录），防止误丢成果；
     - `'delete'`（显式二次确认）：先确认该会话未在运行中，安全执行 `git worktree remove --force <wtDir>` + `git branch -D duorun/<shortId>`（或安全移除 `~/.duorun/workspaces/<id>` 独立副本），绝不触碰原项目目录。
5. **人工编辑友好**：
   - 用户随时可以在桌面端或编辑器里手动修改 Worktree/工作区文件；下一次向 AI 提问或点击刷新 Diff 时直接以当前真实文件系统状态为准，**永不因人工改文件而报错阻断**。

### 6.2 双引擎分级权限矩阵与原生多轮会话（`providers/`）

#### 统一 `AgentProvider` 接口
```js
// 每个 Provider 实现以下契约（纯异步，不碰 HTTP/磁盘会话）
interface AgentProvider {
  id: 'agy' | 'codex';
  probe(): Promise<ProbeResult>;
  listModels(refresh?: boolean): Promise<ModelCatalog>;
  getQuota(refresh?: boolean): Promise<QuotaSnapshot>;
  runTurn(req: TurnRequest, onEvent: (ev: StreamEvent) => void): Promise<TurnResult>;
}
```

#### 分级授权矩阵（已基于本机 `agy --help` / `codex --help` 实测校验并与用户定案）

| 权限模式 | Antigravity (`agy`) 参数映射 | Codex (`codex`) 参数映射 | 系统提示词约束 |
| :--- | :--- | :--- | :--- |
| **`research`（只读调研 / 问答）** | `--mode=plan --sandbox --settings '{"permissions":{"deny":[写/删文件, run_command, command, mcp(若关)]}}'` | `-a never -s read-only -C <dir> exec --json` | 只读分析与输出答案/方案，不修改项目文件 |
| **`review`（独立审查）** | `--mode=plan --sandbox --settings '{"permissions":{"deny":[写/删文件, run_command, command, mcp(若关)]}}'` | `-a never -s read-only -C <dir> exec --json` | 只读核查代码改动与测试结果，输出结构化结论与返修建议 |
| **`dev`（开发执行）** | **固定 `--mode=auto --sandbox`**（隔离 Worktree 沙箱内默认允许编辑文件与执行终端命令，不做逐条命令审批弹窗）；`allowMcp=false` 时 `--settings` 仅 deny `mcp` | `-a never -s workspace-write -C <dir> exec --json`；`allowInstall=true` 且 CLI 支持时追加 `-c sandbox_workspace_write.network_access=true`；支持 `-i <image>` 附图 | 允许在工作区内改码、执行命令与验证；按 `allowInstall` 开关决定是否允许安装依赖 |

> **关键开关与降级底线（工程定案）**：
> - `allowMcp`（布尔，默认 `false`）：显式开启才允许引擎调用本机 MCP 工具；关闭时 `agy` 通过 `--settings` 禁用 `mcp`，`codex` 通过 `-c mcp_servers={}` 清空外部 MCP。
> - `allowInstall`（布尔，默认 `false`）：开启时允许在隔离工作区内按需装包，并在 Codex 支持时放开沙箱联网配置。
> - **CLI 不支持时的不对称降级底线**：
>   - **安全收紧项**（如 `research`/`review` 强制只读边界、`allowMcp=false` 强制禁用 MCP）：若 `registry.js` 探测到本机 CLI 无法保证强制生效，则**硬禁用对应受限模式/开关并向前端说明具体原因**，不静默放宽安全边界；
>   - **能力放开项**（如 `allowInstall=true` 对应的沙箱联网开关）：若本机 CLI 不支持对应配置键，则向前端展示清晰提示并**软降级为仅放开提示词约束**，不阻断用户继续开发。
> - `verifyPolicy`（`'none' | 'auto-test' | 'manual'`，默认 `'none'`）：**仅作用于 `relay`（双核接力）模式**，决定实施→审查闭环的验收门槛（`direct` 自由对话模式不设强制门禁）。

#### 原生多轮会话延续与跨引擎切换
- **同引擎续聊**：
  - Antigravity：首轮捕获 `init` 事件中的 `conversation_id` 持久化到 `session.threads.agy`；后续回合传 `--resume <conversation_id>`，直接继承完整多轮对话记忆。
  - Codex：取消 `--ephemeral`，首轮捕获 `thread.started` 事件中的 `thread_id` 持久化到 `session.threads.codex`；后续回合执行 `codex -a never -s <sandbox> -C <dir> exec resume --json --skip-git-repo-check <thread_id> -`（若当前回合权限档位变更导致 CLI 拒绝复用原线程，自动携带结构化交接摘要开启新线程并通知前端）。
- **跨引擎切换 / 双核接力（Context Bridge）**：
  - 当用户在会话里从 Antigravity 切换到 Codex（或反向切换）时，无需强行截断成 2000 字：`handoff.js` 将最新对话增量、规划方案与 `git diff --stat` 完整写入 `<workDir>/.duorun/handoff.md`（加入 `.git/info/exclude` 防污染 Diff），并在新回合 prompt 中提供精炼摘要 + 提示引擎直接读取完整交接文件。

### 6.3 多会话并行运行时与双核协作模式（`session/`）

每个会话拥有独立的 `SessionRuntime` 实例，互不干扰、支持多会话同时执行：

- **两种对话编排策略（随时在同一个会话内切换）**：
  1. **`direct`（自由多轮对话 — 默认）**：用户选定 `Antigravity` 或 `Codex` + 权限模式（`research` / `dev` / `review`），发送消息后直接流式对话并实时落地文件改动；随时点击消息底部快捷操作「交给另一助手实施」或「交给另一助手审查」无缝跨引擎接力。
  2. **`relay`（双核接力闭环 — 已与用户定案）**：可自由配置主从角色（默认 Antigravity 规划/审查 + Codex 实施，也支持**角色互换**）、返修轮次上限 `maxRounds`（0–5，默认 2）与验收策略 `verifyPolicy`（`'none' | 'auto-test' | 'manual'`）：
     - **阶段 1（规划）**：规划师在 `research` 模式下产出完整方案，并写入 `<workDir>/.duorun/plan.md`。
     - **人工审批门禁（`plan.awaiting_approval`）**：规划完成后**默认暂停等待用户审批**，用户在聊天卡片上可选择「批准实施」「附批注修改方案（重新规划）」或「取消接力」。
     - **阶段 2–3（实施 ↔ 交叉审查自动返修闭环）**：批准后由实施者（`dev` 模式）编码验证，再交审查者（`review` 模式）交叉核查；审查输出结构化 `PASS` 且满足 `verifyPolicy`（`'auto-test'` 需通过 `evidence.js` 校验，`'none'` 直接放行）时自然完成；若输出 `FIX` 且未达 `maxRounds` 上限，自动将审查意见写入 `.duorun/handoff.md` 并触发下一轮返修。
     - **温和人工决策挂起（`relay.awaiting_decision`）**：当遇到以下 3 种情形之一时，**绝不强行报错中止**，而是进入 `awaiting_decision` 暂停态，由用户在聊天卡片点击「继续返修一轮」「接受当前成果」或直接发消息追问：
       1. `verifyPolicy === 'manual'` 且完成本轮实施与审查；
       2. 审查者回复缺少规范的 `PASS/FIX/BLOCKED` 结构化标记；
       3. 返修已达 `maxRounds` 上限仍未通过审查。
- **持久化模型（`~/.duorun/sessions/<sessionId>/`）**：
  - `meta.json`：轻量元数据（标题、源项目、工作区类型与分支、当前引擎、模式配置、`threads: { agy, codex }`、挂起状态 `pendingGate: null | 'plan' | 'decision'`、创建时间、更新时间），原子写盘。
  - `events.jsonl`：追加写入的事件日志（用户消息、引擎思考与回答、工具调用明细、命令实时输出、系统通知、规划审批/人工决策卡片、回写与撤销记录），免去每次重写大 JSON。
  - `attachments/` 与跨沙箱同步（工程定案）：通过独立二进制接口 `POST /api/sessions/:id/attachments` 上传（单文件上限 **5 MB**、单会话最多 **20** 个；普通 JSON API 请求体上限维持 **2 MB**，文本消息上限 **50,000 字符**）。上传后同时安全复制一份至 `<workDir>/.duorun/attachments/<safeName>`（已加入 `.git/info/exclude` 绝不污染 Diff），Codex 通过 `-i <path>` 原生附图，Antigravity 在沙箱内直接读取 `<workDir>/.duorun/attachments/<safeName>`（文本日志直接读、图片附带相对路径供原生读图工具读取）。
  - `backups/<applyId>/`：每次回写原项目前的原子文件备份与 `manifest.json` 指纹，专供 `/rollback` 一键安全撤销。

### 6.4 实时传输与鉴权（`http/`）

- 沿用 `X-DuoRun` 令牌与 `Host`/`Origin` 校验，**不把令牌放进 URL Query**。
- 实时流接口 `POST /api/sessions/:id/stream`（或 `GET` + `fetch()` 带 `X-DuoRun` Header）：返回 `Content-Type: text/event-stream; charset=utf-8`，支持 `Last-Event-Id` 断线续传与 15 秒心跳注释，彻底淘汰 1 秒全量 HTTP 轮询。
- 标准化 SSE 事件帧：`turn.started`、`text.delta`、`thinking.delta`、`tool.started`、`tool.completed`、`command.started`、`command.output`、`command.completed`、`plan.awaiting_approval`、`relay.awaiting_decision`、`diff.updated`、`turn.completed`、`turn.error`。

### 6.5 Chat-First 界面线框草图（视觉延续 BoardUI + 液态丝绸光桥）

```text
+---------------------------------------------------------------------------------------------------+
| [Logo] DuoRun v2.0  双 AI 协作工作台            [Ctrl+K] [浅色 | 深色 | 自动]                     |
+-----------------------+-----------------------------------------------+---------------------------+
| [＋ 新建会话]          | 会话标题 · [Worktree: duorun/a1b2] [打开桌面端] | [产物与差异 (3) ×]        |
|                       |-----------------------------------------------|---------------------------|
| 会话列表 (支持并行)     |                                               |  ~ app/server/core.js +42 |
| ● 修复登录态刷新 [运行] |  [用户] 帮我分析下登录过期后为什么没自动重连...   |  + app/ui/diff.js    +118 |
| ○ 优化首页排版  [待确认]|                                               |  - old.js             -15 |
| ○ 代码架构审计  [完成]  |  [Antigravity · 调研]                         |---------------------------|
|                       |  ▸ 思考与只读探查 (3 次读文件 · 折叠)           |  @@ -12,6 +12,18 @@       |
| ▸ 旧版历史 (v1 只读)   |  完整 Markdown 回答（无 1500 字截断）...       |  - old line               |
|                       |  [交给 Codex 实施] [继续追问]                   |  + new line               |
|-----------------------|                                               |                           |
| 本机连接 [开发中 ↓]    |  [Codex · 开发]  ● 实时流式输出中...           |  [勾选全选]               |
| +-------------------+ |  ▸ 命令: node --test (实时滚动输出 · 退出码 0)  |  [应用选中文件回原项目]    |
| | [A] Antigravity   | |  已完成修复并补充了 3 条回归用例...             |  [撤销上次安全回写]        |
| | 5h 88% | 周 62%   | |  [交给 Antigravity 审查]                       |                           |
| +-------------------+ |-----------------------------------------------|                           |
|   ≈≈≈ 液态丝绸光桥 ≈≈≈ | [引擎: Antigravity▾ | Codex | 双核接力]        |                           |
| +-------------------+ | [模式: 调研 | 开发 | 审查] [MCP] [装依赖] [附图] |                           |
| | [C] Codex         | | +-------------------------------------------+ |                           |
| | 5h 100% | 周 65%  | | | 输入问题、追问、或粘贴报错/截图 (Ctrl+Enter)| |                           |
| +-------------------+ | +-------------------------------------------+ |                           |
| [重检] [刷新额度]      |                                   [停止/发送] |                           |
+-----------------------+-----------------------------------------------+---------------------------+
```

- 侧栏「本机连接」完整保留 v1.5.20 备受认可的**内嵌托盘 + 双节点独立流光卡 + 5h/周双进度条 + 全宽液态丝绸光桥**，并根据当前选中会话正在执行的引擎及跨引擎接力方向实时联动！

---

## 7. 拆分为 4 个独立可交付子项目与发版收口策略（供 `writing-plans` 规划）

由于路线 C 覆盖后端内核、工作区、实时协议与前端重构，全部开发将在独立开发分支 **`feat/v2-chat-workbench`** 上按 4 个递进子项目推进（不提前污染 `main` 也不误触发 `Auto Release`）；每个子项目均有完整的离线回归测试：

1. **子项目 1（Foundation & Workspace Kernel）**：建立 `shared/`、`platform/`、`providers/`（含共享 `StdioJsonRpcClient`、分级权限矩阵与不对称降级探活、`agy`/`codex` 原生多轮适配与 `MockProvider`）和 `workspace/`（Git Worktree + `subPath` 边界 + 依赖环境注入 + Copy-Git 统一 Diff + `apply-engine.js` 补丁回写原仓工作区与原子备份撤销 + 仓库级互斥锁 + 会话删除清理）。
2. **子项目 2（Multi-Session Runtime & Storage）**：建立 `session/`（`meta.json` + `events.jsonl` + `attachments/` + `backups/` 存储、多会话并行 `SessionManager`、`SessionRuntime`、`direct` 与 `relay` 状态机含 `plan.awaiting_approval` / `relay.awaiting_decision`、`.duorun/handoff.md` 跨引擎桥接与附件同步、可选测试门禁、v1 只读历史读取）。
3. **子项目 3（HTTP v2 API & Fetch-SSE Streaming）**：建立 `http/`（鉴权中间件、JSON 2MB / 独立附件 5MB 限流、全套 `/api/sessions` / `/api/workspace` / `/api/meta` 路由含 `/apply` 与 `/rollback`、Fetch-SSE 实时流推送与 `Last-Event-Id` 重放），并接入 `app/server/index.js`。
4. **子项目 4（Chat-First Modular UI & `v2.0.0` 统一切换收口）**：
   - 将前端重构为原生 ES Modules（并行会话侧栏、多轮对话时间轴、流式思考/命令块、规划审批与人工决策卡片、底部多模 Composer、右侧行级 Diff 抽屉含回写与一键撤销、保留 v1.5.20 液态丝绸光桥与双主题视觉、底部 v1 只读历史入口）。
   - **入口与 CI 收口（工程定案）**：
     - 将 `app/server/server.js` 替换为 3 行薄转发入口 `require('./index').start()`，**零改动复用 `scripts/launch.ps1` 与 `Start.cmd`**；
     - 彻底移除旧 v1 巨型 `app/server/core.js` / `jobs.js` / `catalog.js` / `quota.js` / `cleanup.js` 及已废弃的旧 v1 单测，补齐覆盖 v2 全链路的新离线测试套件并更新 `tests/launch-fixture.cjs` 改为探测 `/api/health`；
     - 同步更新 `.github/workflows/auto-release.yml`（改为从 `app/server/shared/constants.js` 解析 `const VERSION`）、`AGENTS.md`（同步放开并行会话与 Worktree 策略）、`README.txt`、`CHANGELOG.md`、`Start.cmd`、`docs/GEMINI_HANDOFF.md`；
     - 全套离线测试通过后合入 `main` 并触发正式发布 **`v2.0.0`**。

---

## 8. 留给实现者自行决定的范围（Left to the Builder）

- 单文件 Diff 超过 200KB 时的具体分片阈值与前端虚拟/折叠细节。
- `events.jsonl` 单文件过大时是否按 5MB 自动滚动归档，以及内存中保留的最近事件条数上限。
- 前端 CSS 局部动画曲线微调、命令面板（`Ctrl+K`）新增的会话检索条目排序规则。
- 子项目 1–3 期间，旧 `app/server/server.js` 保持可运行，直到子项目 4 完整验收后统一切换默认启动入口，确保开发过程中 DuoRun 始终可用。
