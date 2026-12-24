# DuoRun 启动与对话连接提速设计文档（方案 B）

- **日期**：2026-12-25
- **状态**：已批准并实现（v2.5.0）
- **目标版本**：`v2.5.0`（向后兼容的性能与体验增强）

## 1. 意图与背景（Intent & Why）

用户反馈打开 DuoRun 时的「连接过程」以及发送消息后的「启动对话过程」都很慢。源码核查定位到 4 类本机端可控瓶颈：
1. **串行多进程探测 + 开屏资源竞争**：`cli.js` 中 `probe()` 将 Antigravity 的 3 个子进程与 Codex 的 4 个子进程完全串行执行，且 `resolveTool()` 每次都重新扫磁盘 PATH；打开网页时前端同时触发 `GET /api/providers` 与 `POST /api/quota`，瞬间并发拉起 8–9 个重型子进程，引发 Windows Defender 实时扫描和 CPU/IO 拥塞。
2. **发送消息被全量双引擎探测与模型查询阻塞**：`runtime.js` 在每轮 `turn()` 开始前调用 `await registry.probeAll()`，只要任一引擎未探测完或 5 分钟缓存过期，单引擎对话就被另一引擎拖住；若选择了思考档位还会同步阻塞等待 `listModels()`。
3. **无持久化能力缓存 + 服务启动不预热 + 空白会话重基线**：重启服务后静态 `--help` 权限能力与模型目录全部重新探测；服务监听后坐等浏览器打开才开始探测；空白会话创建时仍执行 6 次 `git.exe` 子进程建空仓库。
4. **阶段反馈黑盒**：从环境校验、启动 CLI 进程到等待模型首字，前端全程仅显示「连接中」，无法区分本机耗时与云端等待。

本次改造目标：**在不改变官方 CLI 安全协议与隔离边界的前提下，将重复启动连接压至秒级（< 0.5s 命中缓存）、消除发消息前的跨引擎阻塞与空白会话冗余开销，并将真实连接阶段透明呈现给用户。**

## 2. 目标、非目标与反目标

### 目标（Goals）
- **服务启动即后台预热 + 路径缓存**：服务开始监听后立即在后台预热 CLI 路径与连接状态；进程内缓存 `resolveTool()` / `resolveStoreCodex()` 命中的可执行路径（失效自动重查）。
- **单引擎探测并发化**：`probe()` 内部将独立的版本、登录态、帮助与沙箱命令改为 `Promise.all` 并发执行。
- **持久化 SWR 能力与模型缓存**：将非敏感的 CLI 路径、文件指纹（`size:mtimeMs`）、版本、`--help` 权限能力与模型目录持久化至运行数据目录的 `provider-cache.json`。只要 CLI 二进制指纹未变，重启打开即刻命中缓存秒连，并在后台轻量复核登录态（每个引擎仅 1 次 `login status` 子进程）；发现变化则自动更新缓存并通过全局 SSE 通知前端刷新。
- **单引擎发消息解耦**：新增 `registry.probeOne(agent)`，`runtime.js` 发消息仅校验目标 `agent`，不再等待无关引擎；`listModels(agent)` 在存在同指纹磁盘缓存时走 SWR 立即返回，避免阻塞发消息。
- **错峰刷额度**：前端先完成 `providers` 展示就绪，再延后/顺序刷新 `quota`，避免开机瞬间多进程拥塞。
- **空白会话零 Git 阻塞**：`workspaceMode === 'isolated'` 且无 `sourceDir`（`type === 'empty'`）的空白工作区直接使用原生已支持的轻量文件清单基线（`{ hasGitBaseline: false, hashes: {} }`），省去 6 次 `git.exe` 子进程（差异清单依然自动忽略 `.duorun/`）。
- **连接阶段透明化**：推送非持久实时 `turn.stage` 事件，将消息卡片状态细分为 `检查环境` → `启动助手` → `等待首字` → `思考中 / 生成中`，并在 `turn.completed` 记录首字耗时（`timing.firstTokenMs`）供前端轻展示。

### 非目标（Non-goals）
- 不改造 Codex 走实验性 `app-server` 常驻对话 RPC（保留稳定的 `codex exec` 沙箱协议）。
- 不绕过或降低任何只读/沙箱/MCP 权限校验门禁。
- 不将真实密钥、Token、Cookie、环境变量或额度数据写入磁盘缓存文件。

### 反目标（Anti-goals）
- **严禁缓存过期/被删 CLI 的陈旧能力**：每次命中磁盘缓存前必须实时校验可执行文件存在且 `size:mtimeMs` 指纹一致；若文件缺失或变更，立即废弃缓存并执行全量并发探测。
- **严禁违反分层架构**：`providers` 层仅依赖 `shared` 和本层，不反向依赖 `session` 或 `workspace`；测试注入 `providers` 或 `DUORUN_OFFLINE=1` 时不读写真实用户目录的缓存文件。
- **严禁将高频 `turn.stage` 写入 `events.jsonl`**：阶段事件仅走实时广播，不膨胀持久化日志且不影响 `Last-Event-Id` 断线重放。

## 3. 备选方案与取舍（Approaches）

讨论中对比了 3 个方案：
- **方案 A（仅内存并发瘦身）**：改并发探测、单引擎解耦、错峰刷额度，但无持久化缓存，每次重启仍需数秒重探，且无阶段细分。
- **方案 B（用户选定：SWR 秒连缓存 + 单引擎解耦 + 空白会话提速 + 分段阶段透明）**：兼顾开机秒连、发消息零阻塞、空白会话毫秒级创建与耗时透明，且 100% 沿用稳定 CLI 协议。
- **方案 C（方案 B + Codex 常驻对话 RPC）**：需依赖实验性 RPC 且存在跨目录沙箱隔离风险，对 Antigravity 无效，已暂缓。

## 4. 详细设计

### 4.1 路径缓存与探测并发化（`proc.js` + `cli.js`）
1. **`app/server/shared/proc.js`**：
   - 增加进程级 `toolCache`（`Map<string, string[]>`），`resolveTool(name)` 命中后先检查缓存路径是否仍存在且为常规文件，存在直接返回，避免每次 `query()` 重复遍历数十个 PATH 目录。
   - 新增 `primeStoreCodex(exePath)`（*设计决策*）：供启动缓存预填 Windows Store 版 Codex 路径，避免每次重启再拉起 `powershell.exe Get-AppxPackage`。严格施加信任边界：仅在 Windows 平台接受无 `..` 跳转、前缀位于 `%ProgramFiles%\WindowsApps\OpenAI.Codex_`、后缀为 `\app\resources\codex.exe`、`lstatSync` 为常规文件且非符号链接、且 `realpathSync` 仍在 `WindowsApps` 内的路径；校验未通过则静默忽略，回退异步 `resolveStoreCodex()`。
   - 新增 `fileFingerprint(bin)`：同步计算主可执行文件（以及 `[node, script.js]` 场景下脚本文件）的 `size:mtimeMs` 字符串；任一文件不可读返回 `''`。
   - 导出 `clearToolCache()` 供测试与强制「重新检测」使用（同时清空 `toolCache` 与 `cachedStoreCodex`）。
2. **`app/server/providers/cli.js`**：
   - `probe(opts = {})` 保持对外返回结构 `{ ok, version, auth, authLabel, text, capabilities }` **完全不变**（绝不将本机 `bin` 路径或 `fingerprint` 暴露给 `GET /api/providers` 或前端）。
   - 新增内部元数据辅助 `binMeta()`（返回 `{ bin, fingerprint }`）与 `seedCapabilities(caps)`（启动命中磁盘缓存时同步回填，避免 `cli.caps()` 再次触发探测）。
   - `probe(opts = {})` 支持传入 `{ force, cachedProbe }`（来自磁盘同指纹静态缓存）：
     - **快速轻量复核模式**（`!opts.force && cachedProbe?.ok && cachedProbe.capabilities && cachedProbe.fingerprint === currentFp`）：仅运行 `login --status` / `login status`（1 个子进程！），复核登录态未变化则沿用缓存的 `version` 与 `capabilities`，将单次复核进程数从 3–4 个降为 **1 个**。
     - **全量并发模式**（首次运行、指纹变更或 `force === true`）：使用 `Promise.all` 并发执行：
       - Antigravity：`--version`、`login --status`、`--help`（3 个并发）；
       - Codex：`--version`、`login status`、`exec --help`、`sandbox --help`（4 个并发）。
   - `bin(force)` 在成功解析后缓存结果，仅在文件失效或 `force === true` 时重新解析。

### 4.2 持久化 SWR 缓存与单引擎按需探测（`providers/cache.js` + `providers/registry.js`）
1. **新增 `app/server/providers/cache.js`**（仅依赖 `node:fs`、`node:path`、`shared/paths`、`shared/redact`）：
   - 读写 `cacheFile`（生产默认 `path.join(dataDir, 'provider-cache.json')`，`offline` 模式或未提供 `cacheFile` 时为纯内存无盘操作，隔离测试不触碰用户目录）。
   - 原子写入（写 `.tmp` 后 `renameSync`，权限 `0o600`），解析失败自动忽略回退空缓存，绝不阻塞启动。
   - **字段白名单与脱敏策略**（*设计决策*）：
     - `probe` 字段仅持久化白名单 `{ ok, version, auth, authLabel, text, capabilities }`（均经 `clean()` 脱敏），`models.items` 仅持久化 `catalogBuilder` 产出的已脱敏项。
     - `bin` 数组仅作为本机路径索引存放在权限 `0o600` 的 `provider-cache.json` 中（与 `sessions/*/meta.json` 中的 `workspace.sourceDir` 同级，不对 `bin` 执行 `clean()` 以免误伤含特殊字符的 Windows 用户名路径），**严格仅限服务端内部用于指纹校验与 Store 版 Codex 边界预填，绝不出现在 `GET /api/providers` 响应或日志中**。
   - 缓存结构：
     ```json
     {
       "schemaVersion": 1,
       "providers": {
         "agy": { "bin": ["..."], "fingerprint": "size:mtimeMs", "probe": { ... }, "probeAt": 0, "models": { "items": [...], "at": 0 } },
         "codex": { "bin": ["..."], "fingerprint": "size:mtimeMs", "probe": { ... }, "probeAt": 0, "models": { "items": [...], "at": 0 } }
       }
     }
     ```
2. **升级 `app/server/providers/registry.js`**：
   - 接收 `{ providers, offline, cacheFile, onProvidersUpdated }`，`createProviderRegistry()` 保持**同步构造**。
   - 启动水合：
     - 读取 `cacheFile`；若 `codex.bin?.[0]` 存在，先调用 `primeStoreCodex(entry.bin[0])` 校验并预填（非法或已升级失效的路径自动被拒）。
     - 对每个默认引擎同步调用 `resolveTool(id)` 与 `fileFingerprint(bin)`（由于 Store Codex 已通过边界校验预填，同步即可命中，零 `powershell.exe` 开销）；若指纹一致、`probe.ok === true` 且 `Date.now() - probeAt < 24h`，直接水合为初始 SWR 快照，并同步调用 `provider.seedCapabilities?.(probe.capabilities)`。
     - 首次启动或指纹变更未命中时跳过水合，交由后续异步 `warmup()` / `probeOne()` 全量探测。
   - **新增 `probeOne(id, force = false)`**：
     - 独立按引擎键 `'probe:' + id` 缓存（TTL 5 分钟）与请求合并（同引擎并发调用合并为 1 次）。
     - 当 `force === false` 且存在有效磁盘 SWR 快照且本进程尚未后台复核过该引擎时：**立即返回缓存快照**，同时在后台异步跑一次轻量复核（`provider.probe({ cachedProbe })`）；若复核结果较快照有变化（如登录失效或版本升级），更新内存与磁盘缓存并触发 `onProvidersUpdated?.()`（由 `index.js` 桥接到 `sm.notifyProviders()` 推送全局 SSE）。
     - 当 `force === true`（用户点「重新检测」）时，先调用 `clearToolCache()`，跳过 SWR 缓存执行全量并发探测并刷新磁盘缓存。
     - `probeAll(force = false)` 改为并发调用 `probeOne('agy', force)` 与 `probeOne('codex', force)`，完全复用单引擎缓存与合并逻辑；`getSnapshot()` 汇总各引擎当前最新探测状态。
   - **`listModels(id, refresh = false)` SWR 加速**：
     - 内存有效直接返回；若内存未命中但磁盘有同指纹非空模型缓存（24h 内）且 `!refresh`，立即返回磁盘缓存并后台静默刷新；强制 `refresh = true` 时同步刷新并写回磁盘。
   - **新增 `warmup()`**：在 `app/server/index.js` 的 `start()`（正式启动流程监听就绪后）异步调用，不阻塞启动与浏览器拉起，且不干扰单测 `createApp()` 的隔离行为。

### 4.3 空白会话零 Git 阻塞且保留差异行内预览（`workspace/manager.js` + `workspace/copy-store.js` + `workspace/git.js`）
- 在 `workspace/manager.js` 的 `provision()` 中，当 `!info.isGit && !src`（即 `type === 'empty'` 空白工作区）时：
  - 直接创建 `ws.workDir = ensureDirectory(ws.wtRoot)`，设置 `ws.hasGitBaseline = false; ws.hashes = Object.create(null);` 并立即返回。
  - **不再调用 `initLocalGitBaseline(ws.workDir)`**（省掉 6 个串行 `git.exe` 子进程），创建耗时从 ~2s 降至 < 2ms。
- **保留空白会话差异抽屉的行数统计与行内代码预览**（*设计决策*）：
  - 抽离 `git.js` 中已有的纯 Node 新增文件 unified diff 生成逻辑 `buildAddedFileDiff(abs, name, limit, opts)`（无需任何 `git.exe` 调用，沿用二进制检测、`16MB` 硬上限、`maxInlineBytes`/`tooLarge` 单文件展开与 `clean()` 脱敏规则）。
  - 增强 `copy-store.js` 的 `manifestDiff(workDir, hashes, opts)`：
    - 当 `opts.namesOnly` 为 `true` 时仅返回 `{ path, status }`，不读取文件内容；
    - 当 `status === 'A'`（空白工作区的所有新建文件）时，调用 `buildAddedFileDiff()` 生成完整的 `additions`、`binary`、`tooLarge` 与 `patch`，保证空白会话在「查看产物与差异」抽屉中的行数统计与行内预览体验**零退化**；
    - 仅在无 Git 基线的修改/删除文件场景保留 `unavailable: true`。
- 选择了本机普通文件夹（`type === 'copy'`）与 Git 仓库（`type === 'worktree'`）保持原行为完全不变。

### 4.4 发消息单引擎解耦、协议级阶段推送与耗时统计（`runtime.js` + `agy-provider.js` + `codex-provider.js` + `mock-provider.js` + 前端）
1. **单引擎解耦与精确阶段契约（*设计决策*）**：
   - `app/server/session/runtime.js`：将 `await registry.probeAll()` 改为 `await registry.probeOne(agent)`（仅检测即将运行的这一个引擎，另一引擎慢或未登录均不阻塞）。
   - 新增非持久化瞬态广播辅助 `transient(type, data)`：直接调用 `onBroadcast({ ...data, type, sessionId: id })`（不写入 `events.jsonl`、不分配 `seq`）。
   - 在 `agy-provider.js`、`codex-provider.js`、`mock-provider.js` 中，当 CLI 输出首个协议就绪帧（`agy` 的 `event === 'init'`、`codex` 的 `thread.started` / `turn.started`、`mock` 启动就绪）时，每轮最多发出一次瞬态事件 `{ type: 'turn.ready' }`（即使续聊轮次 `threadId` 未变化也会发出）。
   - `runtime.js` 在 `runTurn` 回调中拦截 `ev.type === 'turn.ready'`（**不落盘到 `events.jsonl`**），将其转为 `transient('turn.stage', { agent, stage: 'waiting', label: '等待首字' })` 并记录 `readyAt`。这样 Windows 上 CLI 冷启动 + Defender 扫描的 1–3 秒会准确归属到「启动助手」，而「等待首字」准确反映云端首字响应。
   - 完整 3 阶段瞬态广播序列：
     - 校验权限/模型前：`transient('turn.stage', { agent, stage: 'preparing', label: '检查环境' })`
     - 即将调用 `provider.runTurn` 前：`transient('turn.stage', { agent, stage: 'launching', label: '启动助手' })`
     - 收到 CLI `turn.ready` 后（且尚未收到首个流式内容前）：`transient('turn.stage', { agent, stage: 'waiting', label: '等待首字' })`
   - **耗时基准定义**（*设计决策*）：记录 `turnStartAt`、`launchAt`、`readyAt`、`firstTokenAt`（首个 `text.delta` / `thinking.delta` / `tool.started` / `command.started` 到达时刻），在 `turn.completed` 事件中附带 `timing`（均四舍五入为非负整数毫秒）：
     - `prepMs = launchAt - turnStartAt`（本机环境校验与交接准备耗时）
     - `launchMs = readyAt ? readyAt - launchAt : 0`（CLI 进程冷启动就绪耗时）
     - `firstTokenMs = firstTokenAt ? firstTokenAt - turnStartAt : 0`（从发起回合到首字/首动作的端到端感知耗时）
     - `totalMs = Date.now() - turnStartAt`（整轮总耗时）
2. **前端分段状态展示与错峰加载（`chat-view.js` + `main.js` + `usage.js`）**：
   - `app/ui/modules/main.js`：开屏先 `await sidebar.providers()` 让顶栏「本机已连接」与侧栏快速就绪，再错峰触发 `sidebar.quota()`（不再与首次探测同秒抢占 CPU/Defender 扫描）。
   - `app/ui/modules/chat-view.js` + `app/ui/modules/usage.js`：
     - 监听 `turn.stage` 事件实时更新 `.msg-status` 胶囊文本（`检查环境` → `启动助手` → `等待首字`），一旦收到思考/工具/命令/正文流则沿用原有 `思考中` / `调用工具` / `执行命令` / `生成中`。
     - 在回复卡片底部 `.msg-usage` 中（或无 usage 时单独作为轻量灰字）追加简洁耗时提示：展示 `首字 X.Xs`（`firstTokenMs > 0`），鼠标悬停 `title` 展示完整明细（如 `准备 20ms · 启动 0.9s · 首字 2.1s · 共 4.5s`）。

## 5. 留给实施阶段的细节（What's Left to the Builder）

- 磁盘缓存 TTL 常量（默认 24 小时，仅对指纹未变的同一 CLI 生效）与 `provider-cache.json` 白名单脱敏单元测试。
- `app/server/providers/agy-provider.js` / `codex-provider.js` 在 `registry.probeOne()` 已完成或已通过磁盘缓存回填 `capabilities` 时，`cli.caps()` 直接命中，避免二次重复调用 `probe()`。
- 回归测试覆盖：`probeOne` 单引擎解耦（慢引擎不阻塞快引擎）、`probe()` 并发与轻量复核、`provider-cache.json` SWR 命中/指纹失效重测/Store Codex 路径边界拦截/`GET /api/providers` 不泄露 `bin`、空白工作区跳过 `git init` 且保留新增文件行数与行内预览（含大文件/二进制/脱敏且 `.duorun/` 不进入 diff）、`turn.ready`/`turn.stage` 不写入 `events.jsonl` 且续聊轮次正常触发与 `timing` 透传、以及 `v2.5.0` 版本同步与隔离浏览器验收。
