# DuoRun v2.5.1 开发交接

先读 [AGENTS.md](../AGENTS.md)、[README.txt](../README.txt) 和 [本轮架构复核](ARCHITECTURE_REVIEW.md)。从仓库根目录核对本地状态、远端 main 和版本标签。DuoRunAutoSync 保持禁用。发布以当前 AGENTS.md 和 Auto Release 工作流为准。

## 当前接手点

- 服务装配在 [index.js](../app/server/index.js)。[runtime.js](../app/server/session/runtime.js) 管理会话串行、接力与审批，[turn.js](../app/server/session/turn.js) 管理单次调用、上下文和计时。停止和重启共用 settleRun，有待审批事项时保留接力状态。
- [refresh-slot.js](../app/server/providers/refresh-slot.js) 合并同一项检测。页面可先显示缓存，真正发送要通过 prepareTurn 和启动前的 checkTurn。新检测接管等候者，旧结果不能覆盖磁盘。仅用注入的模拟助手测试账号状态。
- [event-log.js](../app/server/session/event-log.js) 只在内存记录序号和字节偏移。日志格式不变，禁止重写历史。元数据、内部文件、缓存与回写共用 [atomic-file.js](../app/server/shared/atomic-file.js)，会话存储不再引用回写引擎。
- [preview.js](../app/server/workspace/preview.js) 管理每个会话的当前预览。GET 差异清单返回 previewId 和 canUndo。展开文件时带上同一 previewId，回写时把 previewId、files 和 confirm 放到请求体。遇到 409 重新展示差异，不能替用户自动确认。兼容旧客户端仅在首份无歧义的预览允许省略编号。直连模式禁止回写和撤销。
- [handoff-text.js](../app/server/session/handoff-text.js) 在脱敏后限制交接正文长度，包含直连提示。附件和当前提示词另计。测试证据判定在 [evidence.js](../app/server/session/evidence.js)，不凭 PASS 或 TESTED 字样自动放行。

## 历史开发阶段

v2.0.0 从 `4585bf5`（v1.5.20）在 `feat/v2-chat-workbench` 开发。[总计划](superpowers/plans/2026-12-18-duorun-v2-master-plan.md) 和 [架构设计](superpowers/specs/2026-12-18-duorun-v2-chat-workbench-design.md) 记录当时的切换过程。下表是历史验收数据。

| 阶段 | 代码和边界 | 离线验收 |
| --- | --- | --- |
| 1 | `app/server/shared`、`platform`、`providers`、`workspace`。沿用用户级管道锁，复用 CLI 会话、权限矩阵和 JSON-RPC。Git 工作树或隔离副本，仓库级回写锁。 | 首轮 20 项，切换前另跑 v1 共 79 项 |
| 2 | `app/server/session`。一个会话同一时间只执行一个回合，不同会话并行。审批、决策和双引擎线程 ID 落盘，重启不自动调用助手。 | 9 项，累计 29 项 |
| 3 | `app/server/http` 和 `app/server/index.js`。回环鉴权、2 MiB JSON、5 MiB 附件、Fetch-SSE 和按序号重放。 | 5 项，累计 34 项 |
| 4 | `app/ui/modules` 和 `styles`。原生模块、主题、光桥、对话、接力审批和差异抽屉。旧入口改为转发，Windows 脚本沿用。 | 完整测试 53/53，含两项 Windows 启动测试 |

- 版本源为 [constants.js](../app/server/shared/constants.js)。同步 README、Start.cmd 的 ASCII 和 CRLF、标题、徽章与 CHANGELOG。发布工作流读取新版本源，推送 main 前按 AGENTS 核验远端，避免重复发布。
- 默认新数据根目录为用户目录下的 `.duorun`。每个会话在 `sessions` 里保存元数据、事件、附件和备份，在 `workspaces` 里隔离工作。v1 的 `.duorun-jobs` 和 `DuoRun-Projects` 只读，不迁移、不删除。
- 工作树的 Git 排除文件是原仓库共享文件。关联工作树内使用局部 `.duorun/.gitignore`，独立副本才修改自己的 `.git/info/exclude`。跨助手上下文和附件不进入变更清单。
- 差异先限定子目录和变更清单，再与原项目当前文件比较。预览后校验版本及两侧指纹，回写前备份，撤销遇到冲突整批拒绝。回写不提交 Git。删除记录会移除撤销备份，默认保留工作区。
- 流式输出按记录脱敏后再写入事件。前端令牌只取地址片段并立即清除，用请求头访问接口。不要把真实 URL、附件、密钥、个人目录、运行数据或截图加入仓库。
- 前端模块目录的 package.json 只声明 ES 模块类型，便于 Node 直接测试，无第三方包和构建步骤。保留 [BoardUI 归属](BOARDUI.md)、原始图标和光桥。
- Antigravity 在 [model-menu.js](../app/ui/modules/model-menu.js) 按模型合并思考档位。[composer.js](../app/ui/modules/composer.js) 单聊和接力共用同一份映射。型号已包含档位时只传目录中的原始 ID，避免重复传 `--effort`。原生 `efforts` 仍独立传递。没有基础型号时将「默认思考」自动映射到该族默认档位（优先 `medium`，其次 `high`/`low`）对应的原始 ID，与 Codex 默认体验保持一致；刷新后缺失的型号或档位仍需重选。回归见 [ui-models.test.js](../tests/v2/ui-models.test.js)。
- 全站 `<select>` 已通过 [select-menu.js](../app/ui/modules/select-menu.js) 升级为 `document.body` 视口碰撞感知 Portal 玻璃菜单，消除原生弹窗遮挡输入区与设置面板裁切问题；聊天时间线内嵌失败/停止状态面板、骨架等待态、结构化协作过程手风琴、增强安全 Markdown、浮动回到底部按钮与集成式开关胶囊，并统一了 Windows 兼容的 Spring 动效曲线与 z-index 层级。
- v2.0.1 移除了 Antigravity 思考档位选项的中文解释前缀（与 Codex 保持一致，统一显示 `low`/`medium`/`high`/`xhigh` 等原始档位标识），并筛查修复了全站多处 UI 不对称问题（占位项隐藏、双核接力配置控件背景与圆角统一、侧栏无数据文案与检测加载态统一、模型失效后缀与双引擎惰性加载对称、快捷键排版与状态徽章边框对齐）。
- v2.1.0 新增可选「直连原目录」模式（默认仍为隔离工作区，详见 [设计稿](superpowers/specs/2026-12-19-direct-workspace-and-open-dir-design.md)）、修复 Windows `openExplorer` `windowsHide: true` 与静默吞错、对话顶栏支持展示与分别打开原目录/工作区，并合入 Antigravity 同族「默认思考」自动映射修复。
- v2.1.1 优化 [markdown.js](../app/ui/modules/markdown.js) 与 [chat.css](../app/ui/styles/chat.css)，支持解析 `file:///` 本地链接与 `**...**` 等嵌套行内样式，将冗长路径折叠为可悬停查看、点击复制的紧凑文件胶囊（`.md-file-ref`）。
- v2.2.0 落地省额度优化与增量交接（详见 [设计稿](superpowers/specs/2026-12-19-quota-saving-and-incremental-handoff-design.md)）：同助手续聊跳过重复交接、跨助手按 `meta.seenSeq` 做增量交接并排除本轮消息、`resolveFallbackHandoff` 兜底续聊失败/无续聊能力场景、交接预算上限 `16,000` 字符；新增 [usage.js](../app/server/shared/usage.js) 与 [app/ui/modules/usage.js](../app/ui/modules/usage.js) 在回复底部及 `relay.completed` 胶囊展示归一化用量；双核接力默认返修上限调为 `1` 并实时提示预计轮次。
- v2.3.0 离线单文件集成 [motiondivision/motion](MOTION.md)（`motion@15.0.3` Vanilla ESM -> [app/ui/vendor/motion.js](../app/ui/vendor/motion.js)，MIT 许可，静态服务放行 `vendor/`），新增 [app/ui/modules/motion.js](../app/ui/modules/motion.js) 封装可中断物理弹簧动效与手势交互，全面升级下拉菜单、设置浮层、模态弹窗、命令面板、差异抽屉、窄屏侧栏、Toast、回到底部胶囊、新消息/审批卡、附件标签、欢迎页卡片、额度条与按钮按压触感，并完整保留液态丝绸光桥、主题圆形涟漪与点阵波浪。
- v2.4.0 遵循 Apple HIG Layout 重构空间与自适应布局（详见 [设计稿](superpowers/specs/2026-12-24-apple-hig-layout-design.md)）：建立 4px/8px 空间与同心圆角令牌、主阅读列 `780px` 对齐对话顶栏 `.chat-head-inner` 与 `.head-util-group` 次级分组、侧栏 Inset Grouped 会话区、`.chat-pane` 命名 `@container` 容器查询适配 Split View / 差异抽屉展开、安全区 `viewport-fit=cover` + `env(safe-area-inset-*)`、`text-wrap: balance/pretty` 及 `pointer: coarse` 44px 触控热区。
- v2.5.0 落地启动与对话连接全链路提速（详见 [设计稿](superpowers/specs/2026-12-25-fast-connect-swr-cache-design.md) 与 [实施计划](superpowers/plans/2026-12-25-fast-connect-swr-cache.md)）：`proc.js` 缓存可执行路径与 `fileFingerprint` + Store 版 Codex `WindowsApps` 边界预填，`cli.js` 全并发探测与同指纹单子进程轻量复核，新增 `providers/cache.js` 原子持久化 `provider-cache.json`（`0o600`，`GET /api/providers` 剥离 `bin`/`fingerprint`，离线/测试不落盘），`registry.js` 支持 `probeOne(id)` 单引擎解耦、24h SWR 水合与 `warmup()` 后台预热；空白工作区跳过 `git init` 并在 `copy-store.js` 复用纯 Node `buildAddedFileDiff` 保留行内差异预览；新增协议级瞬态 `turn.ready` / `turn.stage`（不写入 `events.jsonl`、不破坏前端 `seq` 去重）与 `turn.completed` `timing` 耗时统计，前端错峰刷额度并在回复底部轻量展示 `首字 X.Xs` 及悬停明细。

## v2.0.0 历史验收

最终复跑各阶段指定命令，Phase 1 为 22/22（包含原项目手改与跨片段脱敏两项补测），Phase 2 为 9/9，Phase 3 为 5/5。Phase 4 全套 53/53，零失败、零跳过，Start.cmd 通过 ASCII 和 CRLF 检查。两端以临时 Node 子进程替身验证标准输入、中文工作目录、权限参数与续聊标识。

验收期间修复 Antigravity 选择器后，完整离线测试 57/57，零跳过。隔离 Chrome 用 19 行模拟目录验证 7 个模型、单聊、接力、窄屏及刷新时档位失效和恢复。Windows CRLF 和 LF 均已验证。未调用真实模型。

## 当前离线验收

在根目录打开独立 PowerShell 窗口，执行完整测试。版本与结构检查、隔离启动、快捷方式、模拟 CLI、工作树、回写和恢复均包含在内。

~~~powershell
$env:DUORUN_OFFLINE='1'
$env:DUORUN_NO_OPEN='1'
node --test tests/v2/*.test.js tests/launch.test.js
~~~

隔离手测请在另一个新窗口执行，使用临时项目。窗口中显示的带令牌地址仅限本机打开。

~~~powershell
$demo = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$env:USERPROFILE = $env:HOME = $demo.FullName
$env:DUORUN_DATA_DIR = Join-Path $demo.FullName '.duorun'
$env:DUORUN_OFFLINE = '1'
$env:DUORUN_NO_OPEN = '1'
.\Start.cmd
~~~

v2.5.1 在 Windows 完整离线测试 100/100 通过，零跳过。隔离 Chrome 和 Edge 核对了过期预览、新预览回写与撤销、直连保护、会话切换和停止。启动测试使用真实 Start.cmd 和临时快捷方式，浏览器调用由本机鉴权探测替代。未登录真实账号或调用模型，未验证线上额度和真实 CLI 沙箱行为。

旧版实现与原交接可从 Git 基线 `4585bf5` 和 [历史版本记录](../CHANGELOG.md) 查阅。
