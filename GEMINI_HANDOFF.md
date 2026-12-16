# Gemini 交接 · DuoRun 1.2.0

先读 [AGENTS.md](AGENTS.md) 和 [操作说明](README.txt)。Windows 自动同步保持暂停。下一个修复版为 1.2.1。

## 从哪里接手

- jobs.js 与 server.js 管理本地任务和串行队列。点击历史只查看，暂停后等待阶段保存，重启手动继续，仅重做未完成阶段。额度不足时队列等待，不自动重试、换模型或继续调用另一方。
- catalog.js 查询本机 agy models 和 Codex app-server 的 model/list。两边模型与思考程度独立，空值沿用 CLI 设置。保留旧 ID，仅使用目录支持的档位，Antigravity 提交精确变体，Codex 仅设置本次运行。目录不保证授权或额度。
- index.html、ui.js 采用 [BoardUI 原生移植](BOARDUI.md)，原 Logo 不变。cleanup.js 核验清理范围。归档可撤销，彻底删除经预览及两次确认，仅清理任务记录与可证实独占的副本、日志及成果。原项目、共享或归属不明文件保留，危险链接拒绝处理。

## 离线验收

在新的 PowerShell 窗口进入仓库，执行以下命令。演示结束后关闭该临时窗口，勿将地址中的访问令牌写入报告。

~~~powershell
$demo = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$env:USERPROFILE = $env:HOME = $demo.FullName
$env:DUORUN_OFFLINE = '1'
$env:DUORUN_NO_OPEN = '1'
.\Start.cmd
~~~

打开启动窗口给出的完整本机地址。用模拟演示检查排队、暂停、重启后继续（同一窗口沿用临时目录）。用任务右侧「⋯」检查归档、默认折叠的归档室、取消归档和红色删除项。运行或排队时检查禁用说明。只在模拟数据上测试删除。

1.2.0 的 [完整离线命令](AGENTS.md) 共 63 项通过。隔离 Start.cmd 已检查桌面与窄屏菜单、键盘、归档和恢复。Gemini 额度受限，未做真实 CLI 目录或双模型联调。待用户授权且额度充足后，先分别刷新目录核对模型和档位，再另行验证真实生成。
