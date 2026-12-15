DuoRun 1.1.1  |  Windows 双 AI 桌面编程协作台

版本信息
• 当前版本：v1.1.1（更新日志见同目录 CHANGELOG.md）
• 核心定位：联动本机 Antigravity 桌面端/CLI 与 ChatGPT (Codex) 桌面端/CLI，对同一任务自动完成“规划 → 开发与测试 → 独立审查 → 按需返修”，并一键在两款桌面端中打开成品继续协作。

第一次使用
1. 将整个文件夹放在独立目录（不要放在待处理的业务项目内部），双击 Start.cmd。
   如果提示缺少 Node.js，请从 https://nodejs.org/en/download 安装 Windows LTS 版（18+）。
   控制台由 Node.js 在本机启动并自动打开默认浏览器，运行期间请保留命令行窗口。
   如浏览器未自动弹出，请复制启动窗口中含 # 的完整本机地址到浏览器地址栏（切勿外传）。
2. 点击“模拟演示”可离线体验完整流式进度、文件变更统计与一次自动返修，无需登录，不消耗额度。
3. 正式协作需要两边的官方 CLI（若已安装 Microsoft Store 版 Codex/ChatGPT 桌面端，DuoRun 也可自动识别其内置 CLI）：
   在 PowerShell 中分别检查（注意：Windows PowerShell 默认脚本策略可能拦截 .ps1，建议用 codex.cmd）：
      node --version
      codex.cmd --version
      agy --version
   若缺少工具，请参考官方说明安装后重新打开 Start.cmd：
      Codex CLI    https://developers.openai.com/codex/cli/
      Antigravity  https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli
   DuoRun v1.1.1 会自动检测两边 CLI 的登录状态（不读取密钥、不记录个人邮箱）。
   若界面提示“未登录”，请在终端分别运行 agy login 与 codex.cmd login 完成授权后点击“重新检测”。
4. 首次建议使用空项目点击“填入示例”，勾选授权确认后点“开始协作”。
   已有项目可点“浏览”选择目录，或粘贴完整路径。切换项目或成功提交正式任务后需重新勾选授权。
   可设置 0～5 轮自动返修与 10、20、30、45 分钟单阶段超时。
   “阶段后暂停”会等待当前阶段完成，在下一次调用前暂停。点“继续”恢复。最后一个阶段结束后任务直接结束。
   “停止”会取消当前任务，并尝试终止 CLI 进程树。它不会撤销已写入副本的修改。复制中断时，未完成的 preparing 目录不会作为历史成果出现。
5. 协作完成后：
   • 可直接点击页面上的“Antigravity 打开”或“Codex 打开”，一键在对应本地桌面客户端中打开本次产出的 project 目录。
   • 也可点击“以此结果继续”或从左侧“最近协作成果”中选择历史副本，基于上一次成果无缝发起新任务（每次任务均创建新副本，互不覆盖）。
   • 结果目录中会自动生成《运行记录.txt》《已跳过.txt》《变更清单.txt》及结构化的《任务报告.md》。

分工与验收机制
• Antigravity 使用规划模式和终端沙箱（--mode=plan --sandbox）。规划或审查后如发现受跟踪的项目文件变化，流程会停止并提示人工核查。
• Codex 使用工作区写入沙箱（--sandbox workspace-write）开发和测试。--ask-for-approval never 禁止请求额外授权，受限操作会失败。
• Antigravity 再次在只读模式下核对实际文件变更、规划验收项及测试命令输出，给出 PASS 或 FIX 返修意见。
• 双端通过标准输入（stdin）接收任务，标准输出返回 JSON 事件流。界面展示工具、命令、进度预览及用量。
• 审查通过需同时满足 Codex 末行报告 TESTED、最近一次识别出的有效测试命令退出码为 0、Antigravity 审查末行输出 PASS。
  最后一次修改后请单独运行测试，如 node --test、npm test、python -m pytest 或 go test ./...。支持常见 PowerShell、cmd、bash 外层命令。
  查看文件、打印命令、语法检查、仅收集用例、版本查询和复合命令均不能作为通过证据。会检查常见零用例与失败摘要。遇到未识别的运行器，请核对原始测试结果。
  命令名与输出无法证明测试质量或覆盖率，尤其是自定义脚本。请结合运行记录、变更清单和成品做最终验收。

数据与安全边界
• 只选可信的单个项目子目录，不要以管理员身份运行。开始前请先备份并移除私钥、真实密码和隐私数据。
• 复制时跳过 .git、.env、.env.local、.envrc、常见凭证与证书、node_modules、虚拟环境、缓存和嵌套链接。保留 .env.example 等模板以及 auth/、auth.js、tokens.css 等业务源码。请核对《已跳过.txt》，并检查模板和源码里是否含有真实秘密。
• 请使用普通本机目录。源目录和副本根目录不能是符号链接或 NTFS 联接。每次任务创建新副本，历史接力也不会复用旧目录。默认输出位置为 %USERPROFILE%\DuoRun-Projects。
• 日志、预览、报告与历史摘要会遮盖常见凭证和邮箱。无法识别任意格式的隐私信息，也不会改写原有历史文件。正式协作会把任务原文交给 CLI，服务端的脱敏不适用于第三方 CLI 自己的日志。
• 副本、CLI 沙箱和文件快照不能替代系统级隔离。快照不跟踪被忽略的依赖和缓存目录，无法证明项目之外没有读写。不要运行不可信项目或脚本。
• 项目上限为 10000 个条目、总大小 250 MiB。调度服务仅绑定本机 127.0.0.1 随机端口并校验随机访问令牌与同源请求头，请勿映射到公网。
• 本项目无第三方依赖，无需 npm install。

离线验证
• 在 DuoRun 目录运行原有自检
   node --test selftest.js
• 运行全套自检、回归、模拟联调和前端逻辑测试
   node --test selftest.js tests/regression.test.js tests/offline.test.js tests/ui.test.js
  自检启动的服务会跳过真实工具探测。联调用临时目录和本地 CLI 替身，执行临时项目里的 Node.js 测试，不使用真实账号或付费模型。需要本机回环连接和临时目录联接权限。
• 仅体验离线演示时，可在 PowerShell 当前窗口运行
   $env:DUORUN_OFFLINE='1'
   node server.js
  此模式不探测 CLI，不允许正式协作。按 Ctrl+C 停止后，关闭该 PowerShell 窗口即可恢复常规启动。
