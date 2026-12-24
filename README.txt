DuoRun 2.4.0  |  Windows 双 AI 对话工作台

快速开始
1. 准备 Windows PowerShell 5.1、Node.js 18+ 和 Git 2.x。完整解压项目到独立目录。无需 npm install 或管理员权限。
2. 双击根目录 Start.cmd，保留启动窗口。日常使用可双击 scripts\CreateShortcut.cmd 在桌面创建 DuoRun 快捷方式。移动项目后请重新创建。
3. 快捷方式启动时打开默认浏览器，服务由托盘管理。再次双击会复用同一用户、同一模式的实例。关闭网页不会退出服务。停止运行中的会话后，用托盘菜单退出或在 Start.cmd 窗口按 Ctrl+C。不注册开机启动项或 Windows 服务。
4. 正式对话使用本机 Antigravity CLI 和 Codex CLI。请按官方流程安装并授权，确认 agy --version 和 codex.cmd --version 正常。点击「重新检测」核对可用能力。实际对话会使用对应账号的额度。
   Node.js       https://nodejs.org/en/download
   Codex CLI     https://developers.openai.com/codex/cli/
   Antigravity   https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli

离线演示
在根目录新开 PowerShell 窗口执行以下两行。助手回复与测试结果均为模拟，不消耗额度。附件、回写和删除等文件操作仍会真实生效，请用临时项目。
   $env:DUORUN_OFFLINE='1'
   .\Start.cmd
按 Ctrl+C 后关闭此窗口即可结束。已有正常实例时两种模式不会混用。隔离演示方法见 docs/GEMINI_HANDOFF.md。

开始对话
• 点击「新建会话」选择本机项目。直接在空白页发送消息会自动建立空白会话。Ctrl+K 搜索会话和命令，Ctrl+Enter 发送。浏览器可能优先处理 Ctrl+N，此时请点「新建会话」。
• 不同会话可并行，每个会话同时只执行一个回合。同一会话可多轮追问、切换助手。回答下的实施和审查按钮会填入交接草稿，核对后发送。
• 消息上限 50,000 字符。可选择、拖放或粘贴附件，每个最多 5 MiB，每个会话累计 20 个。附件上传后保存在会话目录和独立工作区，移除草稿标签只取消本次引用。
• 打开「设置」，左侧下拉框选择 Antigravity 或 Codex 模型，右侧默认采用「默认思考」（也可手动切换该模型支持的思考档位）。选「沿用 CLI」可继续使用本机配置。刷新模型后，已失效的选择需要重新指定。
• 只读调研和独立审查使用只读限制，开发执行可在独立工作区编辑和测试。MCP 和安装依赖默认关闭。开启 MCP 可能允许访问外部工具。安装开关会改变任务指令，联网仍受本机 CLI 和沙箱限制。缺少必要的只读或 MCP 限制能力时拒绝执行。
• 双核接力默认由 Antigravity 规划和审查，Codex 实施。可在设置中互换角色。方案生成后等待批准、批注修改或取消。返修上限默认 1 轮（可调 0–5 轮），界面实时提示当前配置预计轮次。可选无门禁、自动测试或人工确认。自动测试核对命令、退出码及失败摘要，不能证明测试质量。审查结论不明确、人工验收或达到返修上限时等待你决定。同助手续聊不再重复附带历史交接，跨助手切换仅发送增量交接记录，并在回复底部和接力完成胶囊中展示真实 token 用量。
• 停止会中断当前调用，保留工作区现状。重启后保留消息和待审批状态，不自动重跑中断的回合。可以在回合间自行编辑工作区。

项目与交付
• Git 仓库默认从 HEAD 创建 duorun/<会话编号> 分支和独立 Worktree，可选带入未提交的普通文件；普通目录默认使用独立副本。新建会话时若已选择本机项目目录，也可显式切换为「直连原目录」模式（助手直接在原目录读写生成产物，无撤销备份，删除会话不会删除原文件夹）。
• 选中 Git 仓库子目录时，差异与回写仅限该子目录。工作树会检出整个仓库并共享 Git 元数据。请只打开可信仓库。对话顶栏可点击工作区标签或右上角按钮直接打开隔离工作区与原项目目录。
• 非 Git 目录使用独立副本，过滤依赖、常见凭证和链接，上限 10,000 个条目、250 MiB。副本使用临时 Git 基线追踪变化。没有 Git 时降级为文件清单。空白工作区可打开文件夹查看成果，无回写目标。
• 通过 NODE_PATH、PATH、VIRTUAL_ENV 引用已存在的依赖，不自动复制 node_modules 或虚拟环境。部分工具仍需在隔离目录安装依赖。避免对共享依赖执行写操作。
• 「产物与差异」显示对照原项目当前内容的文件变化。大文件需展开加载，二进制文件应另行核对。勾选并明确确认后才会回写。回写按文件替换或删除，先保存备份，不自动提交或移除工作树。预览过期需重新核对。
• 「撤销上次安全回写」会先校验整批文件的 SHA-256。如果回写后有人改过原文件，整批撤销会停止并列出冲突，请保留备份并手动核对。
• 删除会话默认保留工作区和 Git 分支。明确选择彻底删除并再次确认才会清理独立工作区和相应分支。删除记录会移除该会话附件和回写备份，请先保存需要的内容。
• 「旧版历史」只读查看 %USERPROFILE%\.duorun-jobs 和 %USERPROFILE%\DuoRun-Projects 的旧记录和成果，不迁移或清理。

本机数据和安全
• 新数据默认放在 %USERPROFILE%\.duorun。sessions\<id> 存放 meta.json、events.jsonl、attachments 和 backups，workspaces\<id>\project 存放工作区。可用 DUORUN_DATA_DIR 指定独立数据根目录。
• 仅绑定 127.0.0.1 随机端口。不要映射到公网或转发含 # 的访问地址。令牌在页面打开后从地址栏移除。事件流用带 X-DuoRun 请求头的 fetch 接收，断开后按事件序号补读。
• 记录在本地明文保存。日志过滤常见凭证及邮箱，无法识别所有秘密。源码、附件和备份按原始字节保存。请先备份并移除私钥及隐私信息。工作区、环境变量和 CLI 参数不能替代系统级隔离。

排障
• 双击没有反应时运行 Start.cmd 查看提示，检查 Node.js、脚本执行策略和默认浏览器。可复制启动窗口中的完整本机地址到浏览器，切勿外传。启动失败日志在 %LOCALAPPDATA%\DuoRun\startup.log。脚本加载前的错误可能没有日志。
• 未能复用实例时检查旧版窗口、托盘或离线模式。无需结束占用网络端口的其他程序。浏览器显示连接失效时请重新从启动入口打开。

开发与验证
• 开发要求见 AGENTS.md，接手见 docs/GEMINI_HANDOFF.md，设计与计划见 docs/superpowers，界面来源见 docs/BOARDUI.md 和 BOARDUI-LICENSE.txt，版本说明见 CHANGELOG.md。
• app/server 按职责分层，app/ui 使用原生 ES 模块和 CSS。scripts 放 Windows 脚本，tests/v2 放离线回归。PowerShell 验收命令如下，旧版 Node 可用 Get-ChildItem 展开文件名。
   $env:DUORUN_OFFLINE='1'
   $env:DUORUN_NO_OPEN='1'
   node --test tests/v2/*.test.js tests/launch.test.js
