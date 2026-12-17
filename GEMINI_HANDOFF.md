# Gemini 交接 · DuoRun 1.5.5

先读 [AGENTS.md](AGENTS.md) 和 [操作说明](README.txt)。当前基线为 `v1.5.5`（提交 `19fa11c`），Windows 自动同步（`DuoRunAutoSync`）保持暂停。下一个补丁版为 `1.5.6`。

## 从哪里接手

- `core.js`、`jobs.js` 与 `server.js` 管理本机状态、任务持久化与串行队列：
  - 点击历史只查看，暂停后等待当前阶段保存，重启手动继续，仅重做未完成阶段；额度不足时队列等待，不自动重试、换模型或继续调用另一方。
  - `/pick` 在 Windows 上优先调用现代 `IFileOpenDialog`（`FOS_PICKFOLDERS`）并保留 `FolderBrowserDialog` 回退；项目路径框支持直接粘贴带引号的目录地址。
  - 支持「复制项目」（250 MiB / 10000 条目上限）与**「引用原项目（只读）」**两种工作模式：`copySelectedAsync`、`listSource`、`POST /list-source` 支持按需带入初始文件到独立工作目录；`refReadOnly` 能力门禁要求 Antigravity 支持 `--mode`/`--sandbox`/`--settings`、Codex 支持 Windows 受限令牌沙箱且不向其传入 `--add-dir`，缺失能力时明确禁用该模式而不静默降级。
- `catalog.js` 与 `quota.js` 负责只读元数据与额度探测：
  - `catalog.js` 查询本机 `agy models` 和 Codex `app-server` 的 `model/list`，两边模型与思考程度独立，空值沿用 CLI 设置，保留旧 ID，不发起生成。
  - `quota.js` 与 `POST /quota` 聚合 Antigravity（`agy usage`）和 Codex（本地 `.codex/sessions` 只读扫描）剩余额度，带令牌校验且不消耗模型额度。
- `index.html`、`ui.js` 与 [BoardUI 原生移植](BOARDUI.md) 负责前端交互：
  - 保留原生 HTML/CSS/JS 零依赖架构与原 DuoRun Logo、favicon；侧栏「本机连接」已替换为抠图优化后的内嵌 `64×64` 透明 PNG（Gemini 与 Codex）。
  - 顶部三阶段协作条支持规划→开发→审查流动光效、返修双向回传与 `#flow-narration` 实时旁白；协作记录采用纯 DOM `renderMarkdown` 渲染（禁用 `innerHTML`）与命令失败计数折叠；支持 4 个高频任务预设与 `Ctrl+K` / `⌘K` 快捷命令面板。
  - `#bg-wave` 独立于鼠标交互以舒缓流速运行（已移除 `prefers-reduced-motion: reduce` 提前退出，兼容 Windows `MinAnimate=0` 环境，后台标签页自动降载）；全局 `#cursor-glow`（`240px`，浅/深色 `--spot-color` 透明度 `0.14`）全屏响应鼠标泛光，离开窗口自动淡出。
- `cleanup.js` 核验归档与彻底删除范围：归档可撤销，彻底删除经预览及两次确认，仅清理任务记录与可证实独占的副本、日志及成果，绝不改动原始项目、共享或归属不明文件，危险链接拒绝处理。

## 离线验收

在新的 PowerShell 窗口进入仓库，执行以下命令。演示结束后关闭该临时窗口，勿将地址中的访问令牌写入报告：

~~~powershell
$demo = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$env:USERPROFILE = $env:HOME = $demo.FullName
$env:DUORUN_OFFLINE = '1'
$env:DUORUN_NO_OPEN = '1'
.\Start.cmd
~~~

打开启动窗口给出的完整本机地址。用模拟演示检查排队、暂停、重启后继续、引用原项目（只读）按需带入、Markdown 日志折叠、额度展示与 `Ctrl+K` 面板；用任务右侧「⋯」检查归档、默认折叠的归档室、取消归档和红色删除项（仅在模拟数据上测试删除）。

当前 `v1.5.5` 的[完整离线回归](AGENTS.md)（`selftest.js`、`tests/regression.test.js`、`tests/offline.test.js`、`tests/ui.test.js`）**共 73 项全部通过**。未验证项：本机真实浏览器窗口尚未对 `v1.5.3`–`v1.5.5` 的点阵流速与全屏泛光做实屏截图复核；未经用户明确授权，未调用真实 CLI 或消耗模型额度。
