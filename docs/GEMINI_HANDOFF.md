# Gemini 交接 · DuoRun 1.5.20

先读 [AGENTS.md](../AGENTS.md) 和 [操作说明](../README.txt)。当前基线为 `v1.5.20`，Windows 自动同步（`DuoRunAutoSync`）保持暂停。下一个补丁版为 `1.5.21`。

## 本次已发布改动（v1.5.20）

- 推翻重设计侧栏「本机连接」传输动效：彻底移除偏置单柱机械关节与右侧冗余胶囊遥测框，改用全宽居中对称「液态丝绸光桥」（极光柔雾 + 上下边缘因果光脊 + 5 条 1:1 对称羽化贝塞尔光丝 + 居中通透玻璃微核与呼吸涟漪），并将卡片右上角活跃指示由 3 条竖杠升级为 3 颗液态微光珠，同步柔化活跃卡双段流光边框高光。

## 此前已发布改动（v1.5.19）

- 彻底重构侧栏「本机连接」UI 与连接动效：移除原包裹双引擎的 RGB 外框与左侧竖条，改为内嵌机架托盘 + 独立双节点模块化卡片（仅活跃节点带单色 GPU 同心 1.5px 流光边），并在双图标正中轴（`x=30px`）物理对接 1:1 硅光三通道总线、端口焊盘、旋转分划环中继核与右侧 11 柱行波遥测槽。

## 此前已发布改动（v1.5.18）

- 修复 Windows `MinAnimate=0` + 深色模式下 `.flow-step.active .flow-copy b` 因 `background: none` 重置 `background-clip: text` 出现白蓝矩形色块的问题，并解除流程条标题流光、状态点呼吸与连接轨流光粒子的动画冻结。

## 此前已发布改动（v1.5.17）

- 深化浅/深双主题差异化设计：浅色保持清透陶瓷风格，深色升级为黑曜自发光光学体系（深黑曜聚光卡片 + `darkCardSheen` 玻璃扫光、高亮白尖流光徽标与外缘霓虹辉光、矢量图标/激光线自发光、光纤辉光连接轨及全局卡片顶边高光脊）。

## 此前已发布改动（v1.5.16）

- 为顶部「方案规划 / 开发与测试 / 独立审查」三阶段定制各自独立的语义色板、流光边框速度与 SVG 图标微动效：规划为蓝青罗盘流光 + 叠层悬浮，开发为紫蓝双彗星高速流光 + 终端提示符/光标闪烁，审查为翡翠雷达流光 + 盾牌激光纵扫与勾选描边。

## 此前已发布改动（v1.5.15）

- 修复任务状态栏阶段徽标边框动效在 Windows `MinAnimate=0` 环境下静止不动的问题：改用 `overflow: hidden` + GPU `ringSpin` 同心内盖板流光环，并从 `prefers-reduced-motion: reduce` 的 `animation: none` 列表中移除阶段徽标边框动画。

## 此前已发布改动（v1.5.14）

- 增强顶部协作阶段徽标边框动效：进行态升级为 2px 双彗星贴边流光 + 同步外缘光学柔光晕（`2.4s linear infinite`），暂停态新增柔和琥珀呼吸边框，悬停态增加细微边框泛光，减少动态效果模式下自动收敛为静态清晰高亮边框。

## 此前已发布改动（v1.5.13）

- 重设计顶部三阶段协作流程条的 `.flow-badge` 与 `.flow-tag`：改用柔和光学玻璃徽标 + `@property --conn-angle` 贴边流光（消除原方形 `ringSpin` 旋转抖动与彩虹色违和感），重绘统一 1.75px 笔画的方案规划（层叠架构）/ 开发与测试（终端提示符）/ 独立审查（盾牌勾选）矢量图标，并统一完成态与进行态标签视觉语言。

## 此前已发布改动（v1.5.12）

- 侧栏「本机连接」额度 UI 拆分为 `5h` 与 `周` 两条独立并排进度条（`.quota-grid` + `renderQuotaDual`），各自独立着色并附带重置时间悬停提示；离线或异常时自动合并为单栏状态展示。

## 此前已发布改动（v1.5.11）

- 修复 Codex 余额显示不准确且刷新无效的问题：`app/server/quota.js` 改为优先通过 `codex app-server` 的只读 `account/rateLimits/read` RPC 实时读取 5 小时/周剩余额度，失败时回退扫描 `.codex/sessions/*.jsonl` 并校验 `resets_at` 过期自动归位；前端 `app/ui/ui.js` 同步展示 `5h` 与 `周` 额度并为「刷新额度」补充加载态。

## 此前已发布改动（v1.5.10）

- 依据 `ui-ux-pro-max` 规范系统优化前端界面：全面提升浅/深色主题文本与语义色对比度（含深色模式 Gemini 紫色标签与静音文字），新增 `scroll-padding-top` 避免吸顶顶栏遮挡键盘焦点，完善外观切换器方向键导航与 `Ctrl+K` 命令面板的无障碍属性、空结果提示及焦点还原。
- 优化视觉层级与微交互：用矢量 SVG 替换源目录浏览器的文件夹 Emoji，修复模型设置卡片纵向拉伸留白，增强任务历史选中态、协作日志卡片化与命令分组折叠样式，补充预设按钮激活态与字数阈值提醒。
- 新增前端可访问性与交互反馈离线回归测试，全套离线测试通过。

## 此前已发布改动（v1.5.7）

- 根目录 Start.cmd 和 scripts/CreateShortcut.cmd 生成的快捷方式共用 scripts/launch.ps1。桌面模式使用托盘及私有标准输入退出，app/server/instance.js 沿用原用户队列管道，只请求已有服务自行打开浏览器。
- 「本机连接」重构为一体化光学玻璃引擎舱（运行态流体光学边框、活跃核心状态刃与微频谱、3 条对称贝塞尔光波导 + 矢量光珠 + 双箭头玻璃光核），并修复了任务历史/归档室/日志区滚动容器边框裁切与按钮粘连问题。
- 完整离线测试 78 项通过。

## 从哪里接手

服务源码位于 app/server/，界面位于 app/ui/。从根目录执行 Start.cmd 和 tests/ 下的测试。

- `core.js`、`jobs.js` 与 `server.js` 管理本机状态、任务持久化与串行队列：
  - 点击历史只查看，暂停后等待当前阶段保存，重启手动继续，仅重做未完成阶段；额度不足时队列等待，不自动重试、换模型或继续调用另一方。
  - `/pick` 在 Windows 上优先调用现代 `IFileOpenDialog`（`FOS_PICKFOLDERS`）并保留 `FolderBrowserDialog` 回退；项目路径框支持直接粘贴带引号的目录地址。
  - 支持「复制项目」（250 MiB / 10000 条目上限）与**「引用原项目（只读）」**两种工作模式：`copySelectedAsync`、`listSource`、`POST /list-source` 支持按需带入初始文件到独立工作目录；`refReadOnly` 能力门禁要求 Antigravity 支持 `--mode`/`--sandbox`/`--settings`、Codex 支持 Windows 受限令牌沙箱且不向其传入 `--add-dir`，缺失能力时明确禁用该模式而不静默降级。
- `catalog.js` 与 `quota.js` 负责只读元数据与额度探测：
  - `catalog.js` 查询本机 `agy models` 和 Codex `app-server` 的 `model/list`，两边模型与思考程度独立，空值沿用 CLI 设置，保留旧 ID，不发起生成。
  - `quota.js` 与 `POST /quota` 聚合 Antigravity（`agy usage`）和 Codex（本地 `.codex/sessions` 只读扫描）剩余额度，带令牌校验且不消耗模型额度。
- `index.html`、`ui.js` 与 [BoardUI 原生移植](BOARDUI.md) 负责前端交互：
  - 保留原生 HTML/CSS/JS 零依赖架构与原 DuoRun Logo、favicon；侧栏「本机连接」已替换为抠图优化后的内嵌 `64×64` 透明 PNG（Gemini 与 Codex）。
  - 任务中心跟随页面滚动，长任务历史局部滚动。本机连接根据串行队列中实际运行的阶段显示助手高亮与交接方向，查看历史不改变指示。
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

此前的 `v1.5.6` 界面验收使用隔离的 Start.cmd 演示检查了侧栏随页面滚动及深色模式下的规划、返修、空闲状态。最后调整的方向箭头和减少动态效果模式尚未实屏复核。离线验收未调用真实模型。
