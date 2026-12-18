# DuoRun 开发与发布要求

所有开发代理（包括 Gemini 和 Codex）先读本文件、[交接记录](docs/GEMINI_HANDOFF.md)和 [README](README.txt)。从仓库根目录工作，优先遵守用户明确的操作范围。

## 开始和验证

1. 先核对 Git 状态、分支与远端。保留用户改动，不重置、批量清理或覆盖冲突。保持 Windows 的 DuoRunAutoSync 暂停，勿自行启用。
2. 保护原项目和用户记录。保留本机鉴权、审批、路径与链接检查。不同会话独立并行，单会话回合串行，同仓回写和撤销互斥。默认使用隔离工作区（Git 独立 Worktree，其他目录隔离副本）；仅当用户新建会话时显式选择「直连原目录」才在所选目录内直接读写（仍须通过路径校验，禁止在删除会话时删原目录，未明确要求禁止自动提交）。隔离模式回写必须先预览和明确确认，不自动提交原项目。v1 数据只读。沿用原 Logo 和 favicon，保留 [BoardUI 来源](docs/BOARDUI.md)及许可。
3. 为改动补离线回归，用隔离数据走 Start.cmd 验收。未经明确授权，不登录、不调用真实模型或消耗 Gemini 额度。完整测试在 PowerShell 中执行：

~~~powershell
$env:DUORUN_OFFLINE='1'
$env:DUORUN_NO_OPEN='1'
node --test tests/v2/*.test.js tests/launch.test.js
~~~

v2 的服务入口是 app/server/server.js，装配在 app/server/index.js。shared 不依赖业务，platform、providers、workspace 各自只依赖 shared 和本层，session 经注入编排，http 负责传输。前端使用 app/ui/modules 原生模块和 app/ui/styles 样式，无构建步骤。禁止将本机访问令牌放入查询串或日志。运行数据与临时浏览器配置须留在仓库外。

## 每次完整改进或修复的交付

- 每次完整改进或 bug 修复均须在测试通过后提交对应改动，推送 GitHub，并同步版本标签和正式 GitHub Release。修复递增补丁号，例如 2.0.0 → 2.0.1 → 2.0.2。兼容功能按次版本规划，重大变更另行计划。纯文档维护无需单独升版。
- 同步 app/server/shared/constants.js 的 VERSION、README.txt、Start.cmd（ASCII、CRLF）、app/ui/index.html 标题和徽章。在 CHANGELOG.md 顶部写入 `## [x.y.z] - YYYY-MM-DD` 和用户可读的发布说明，必要时更新交接。测试失败先修复再回归。
- 审查 diff 和暂存区，只按文件暂存本次内容。排除个人路径、密钥、配置、任务、日志、缓存和本机产物。核对 origin/main 与目标标签，无损处理远端变动，禁止强推。
- 推送 main 会触发 [Auto Release](.github/workflows/auto-release.yml)，由它读取版本和更新日志创建标签及 Release。先检查运行结果，避免重复发布。核对远端分支和 vX.Y.Z 对应同一提交、正式版已公开发布且非草稿，并报告链接、测试与未验证范围。禁止重写旧标签、历史 Release 或覆盖已有附件。权限不足或冲突无法安全解决时，保留现场并说明未完成步骤。
