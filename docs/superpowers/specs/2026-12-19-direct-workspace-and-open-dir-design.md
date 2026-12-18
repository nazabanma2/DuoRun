# DuoRun 直连原目录模式与打开工作区修复设计

日期：2026-12-19
状态：已批准（按推荐方案定稿）

## 1. 背景与意图

在 DuoRun v2 中，用户选择桌面「新建文件夹」创建会话并生成图片后，发现两类问题：

1. **产物未落在所选原目录**：所有非 Git 目录默认创建 `copy` 隔离副本（位于 `~/.duorun/workspaces/<sessionId>/project`），AI 的 `cwd` 指向隔离副本，产物不会直接出现在用户选中的目录中；界面又隐藏了原目录信息，造成“路径绑定出错”的强烈困惑。
2. **点击「工作区」按钮无响应**：
   - `app/server/platform/desktop.js` 的 `openExplorer(dir)` 传入 `windowsHide: true`（而同文件 `openDesktopApp` 对 `agy` 使用 `windowsHide: false`），在隐藏托盘进程（`launch.ps1` `CreateNoWindow = true` + `CreateShortcut.ps1` `WindowStyle = 7`）下可能导致 Windows 资源管理器被隐藏或无法弹出前台。
   - `child.on('error', () => {})` 吞掉启动异常，HTTP 路由立即返回 `{ ok: true }`，前端没有任何成功或失败提示。
   - 会话标题下方 `#workspace-label` 仅为静态 `<span>`，未提供点击打开或原目录展示。

用户明确选择了**方案二**：保留隔离工作区作为默认值，同时允许在新建会话时显式选择「直连原目录」模式，并修复打开工作区目录的 Bug。

## 2. 目标、非目标与反目标

### 目标
- **新建会话可选工作区模式**：默认仍为「隔离工作区」（Git → Worktree，普通目录 → `copy` 副本）；当填写了合法 `sourceDir` 时，用户可显式切换为「直连原目录」（`type: 'direct'`），AI 直接在 `sourceDir` 内读写与生成产物。
- **零污染与安全底线**：
  - `direct` 模式仍须通过全部 `validateSource()` 校验（拒绝用户主目录、桌面/下载/文档根目录、系统目录、DuoRun 自身目录、`DATA_ROOT` 及符号链接/联接）。
  - `direct` 模式**不得**在用户目录内初始化 `.git`，也**不得**写入 `.duorun/handoff.md` 或 `.duorun/plan.md`；仅当用户主动上传需要给 AI 在沙箱内读取的二进制/图片附件时，才按需写入 `sourceDir/.duorun/attachments/`（文本类小附件优先内联提示词）。
  - 删除 `direct` 会话时**绝对禁止**删除 `sourceDir` 或操作其 Git 分支；禁止在 `direct` 会话上调用 `apply`/`rollback`。
- **修复打开目录 Bug 与路径可见性**：
  - 修复 `openExplorer(dir)` 在 Windows 下的拉起方式与错误上报，前端给予明确成功/失败 Toast 反馈。
  - 在对话顶栏清晰区分并展示原目录与工作区状态；隔离会话支持分别打开「工作区」与「原目录」，`direct` 会话打开即为原目录。

### 非目标
- 不自动迁移或改变既有 `worktree`/`copy`/`empty` 会话的类型。
- 不在本期修改 `diff-drawer` 为二进制图片增加缩略图预览（留作后续独立体验改进）。
- 不允许对空白会话启用 `direct` 模式。

### 反目标（即便能跑通也视为失败）
- 任何情况下删除会话或异常清理误删用户的 `sourceDir`。
- 在用户未选择的目录或直连的桌面空文件夹中留下 `.git/`、`.duorun/` 等隐藏内部文件。
- 点击「打开工作区」或「打开原目录」后静默无反应、不报错、无反馈。

## 3. 约束条件

- 遵守零第三方依赖、零构建步骤、原生 ES 模块与 `app/ui/modules/*.js` 严禁 `.innerHTML =`。
- 遵守 [AGENTS.md](../../../AGENTS.md) 分层边界：`shared` 无业务依赖，`platform`/`providers`/`workspace` 仅依赖 `shared` 与本层，`session` 经注入编排，`http` 负责传输。
- 保留现有本地未提交的 `model-menu.js` 默认思考修复（不覆盖、不混杂）。
- 同步更新 `AGENTS.md`（注明经用户授权的新建会话可选直连模式，默认仍为隔离）、`README.txt` 及交接记录。
- 本期不擅自调用真实模型，使用隔离临时目录与离线回归验证。

## 4. 方案对比（Approaches）

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| 方案一 | 维持强制隔离，仅增强原目录显示、图片预览与一键回写引导 | 安全性最高，但每次生成图片/简单文件到临时目录仍需多步回写 | 用户未选 |
| **方案二（已选）** | 默认保持隔离（Worktree/Copy），新建会话显式提供「直连原目录」（`direct`）选项；同时修复 `openExplorer` 与路径展示 | 兼顾代码仓安全隔离与非代码/临时目录直出产物体验；须严防误删原目录与内部文件污染 | **用户选定** |

## 5. 具体设计

### 5.1 后端：`workspace` 层（`app/server/workspace/manager.js`）
- `provision({ sessionId, sourceDir = '', bringDirty = false, workspaceMode = 'isolated', signal })`：
  - 校验 `workspaceMode` 仅接受 `'isolated'` 或 `'direct'`（默认 `'isolated'`）。
  - 若 `workspaceMode === 'direct'` 且 `!src`，抛出 `直连原目录模式需要选择本机项目文件夹`。
  - 当 `workspaceMode === 'direct'`：
    - 仍执行 `validateSource(src)` 与 `inside(src, dir) || inside(dir, src)` 重叠检测。
    - 创建 `container(sessionId)/internal` 目录（不创建 `project/`、不复制文件、不执行 `git init` 或 `worktree add`）。
    - 返回 `{ sessionId, type: 'direct', sourceDir: src, repoRoot: '', subPath: '', isDirty: false, bringDirty: false, branchName: '', createdAt: Date.now(), wtRoot: src, workDir: src, hasGitBaseline: false }`。
    - （Builder 自行决定是否保留只读 `repoRoot` 探测字段；默认留空避免触发额外 Git 副作用，除非需要。）
- `validate(ws)`：
  - 若 `ws.type === 'direct'`：校验 `ws.sourceDir` 非空、`validateSource(ws.sourceDir) === ws.sourceDir`、`path.relative(ws.sourceDir, ws.wtRoot) === ''`、`path.relative(ws.sourceDir, ws.workDir) === ''`，并校验 `safeDirectory(ws.workDir)` 与 `safeDirectory(container(ws.sessionId))`（若存在 internal 目录）。
  - 其余类型（`worktree` / `copy` / `empty`）保持原有严格校验不变。
- `getDiff(ws, opts)`：
  - 若 `ws.type === 'direct'`：直接执行 `validate(ws)` 并返回 `{ files: [], summary: { total: 0, added: 0, modified: 0, deleted: 0 }, direct: true }`。
- `apply(ws, ...)` 与 `rollback(ws, ...)`：
  - 若 `ws.type === 'direct'`：立即抛出 `直连原目录模式不支持回写或撤销`。
- `cleanup(ws, { mode = 'keep' })`：
  - 若 `ws.type === 'direct'`：无论 `mode` 是否为 `'delete'`，**绝不碰 `ws.sourceDir`**；仅当 `mode === 'delete'` 且内部容器目录存在时安全清理 `DATA_ROOT/workspaces/<sessionId>`（通过 `removeCopyWorkspace(dir, workspacesDir)`），返回 `{ cleaned: false, protected: true }`。
- `syncInternalFile(ws, name, content, opts = {})`：
  - 若 `ws.type === 'direct'`：默认（如 `handoff.md`、`plan.md`）写入 `resolveSubPath(ensureDirectory(resolveSubPath(container(ws.sessionId), 'internal')), name)`；仅当显式传入 `{ inWorkDir: true }`（用户上传的沙箱必需附件）时，才写入 `resolveSubPath(ensureDirectory(resolveSubPath(ws.workDir, '.duorun')), name)`。
  - 其余类型保持写入 `ws.workDir/.duorun/<name>`。
- `buildEnv(ws, env)`：
  - `direct` 模式下校验 `ws` 后直接返回 `{ ...env }`（不重复注入自身 `node_modules`）。
- 导出 `validate` 供路由层直接调用校验，无需借用 `buildEnv`。

### 5.2 后端：`session` 与 `providers` 层（`handoff.js`、`manager.js`、`runtime.js`、`permissions.js`）
- `createSession({ title, sourceDir, bringDirty, workspaceMode, defaultAgent, defaultMode })`：透传 `workspaceMode` 至 `wm.provision`。
- `writeHandoffFile(manager, ws, payload)`：
  - `isolated` 模式保持写入 `.duorun/handoff.md` 并返回 `{ relPath: '.duorun/handoff.md', summary: ... }`。
  - `direct` 模式将完整脱敏内容写入隔离 `internal/handoff.md`，不写入 `sourceDir/.duorun/`，并将脱敏交接内容直接内联进 `summary`（合理上限内，如 20,000 字符，超长保留最新上下文并注明截取），同时返回 `relPath: ''`，避免沙箱拒绝读取 `workDir` 外部文件。
- `syncSessionAttachments(manager, ws, store, id, ids)`：
  - `isolated` 模式不变（写入 `.duorun/attachments/<safeName>`）。
  - `direct` 模式：
    - 仅对**文本类小附件**（如 `text/*`、`application/json`、`application/xml`、`application/javascript`、`.md/.txt/.csv/.log/.js/.ts/.py/.json` 等且大小 `<= 32 KiB`）直接脱敏后通过 `inlineText` 随提示词内联传入，不往用户原目录写文件。
    - 对图片/二进制或较大附件，调用 `manager.syncInternalFile(ws, rel, bytes, { inWorkDir: true })` 写入 `sourceDir/.duorun/attachments/<safeName>` 并返回 `relPath: '.duorun/' + rel`，保证 Codex 非图片附件与 Antigravity 全部附件在沙箱内均可正常读取，且用户未上传附件时绝不产生 `.duorun/`。
    - `session/manager.js` 的 `saveAttachment` 在 `direct` 模式下仅对需要写入工作区的文件执行同步，不在无必要时创建 `.duorun/`；在 `runtime.js` 发起回合时按同一规则决定 `inlineText` 与 `relPath`/`absPath`。
- `providers/permissions.js` 的 `buildSystemPrompt(req)`：
  - `runtime.js` 向 `provider.runTurn` 的 `req` 中显式透传 `workspaceType: ws.type`。
  - 当 `req.workspaceType === 'direct'` 且 `dev` 模式时，系统提示词改为：`仅在当前绑定的项目目录内编辑、执行命令和测试。禁止越界修改其他目录及共享依赖，未经用户明确要求禁止提交。`
  - 当 `req.attachments` 某项包含 `inlineText` 时直接附带脱敏文本块，其余项保持 `'附件 ' + a.relPath`。
- `session/manager.js` `deleteSession`：保持调用 `wm.cleanup(meta.workspace, { mode })`，由 `workspace/manager.js` 强保证 `direct` 不删原目录。

### 5.3 后端：`platform` 与 `http` 层
- `app/server/platform/desktop.js`：
  - 修复 `openExplorer(dir)`：
    - `safeDirectory(dir)` 校验不变。
    - 改为 `windowsHide: false`，返回一个 `Promise`：监听 `child.once('error', reject)` 与 `child.once('spawn', () => { child.unref(); resolve(); })`，确保启动失败时能真实返回 HTTP 错误给前端提示。
  - `openDesktopApp(kind, dir)` 保持现有逻辑，仅将 `spawn` 错误上报风险显式规避（不改同步调用协议以保持兼容）。
- `app/server/http/routes-meta.js`：
  - `POST /api/legacy/open` 中 `else await desktop.openExplorer(dir);`。
- `app/server/http/routes-workspace.js`：
  - `open-desktop` / `open-dir` 路由支持可选 `body.target`：`'source' | 'work'`（默认 `'work'`）。
    - 当 `target === 'source'` 且 `ws.sourceDir` 存在时，打开 `safeDirectory(ws.sourceDir)`；否则打开 `safeDirectory(ws.workDir)`。
    - 当 `target === 'source'` 但 `!ws.sourceDir`（空白工作区）时返回明确错误 `空白工作区没有关联的原目录`。
  - `await desktop.openExplorer(dir)`，返回 `{ ok: true, dir, target }` 供前端 Toast 反馈真实打开的路径。
  - 移除无意义的 `workspaceManager.buildEnv(ws, {})`，改用 `workspaceManager.validate(ws)`。
- `app/server/http/routes-sessions.js`：`POST /api/sessions` 透传 `body.workspaceMode`（已有透传整个 `body`）。

### 5.4 前端 UI（`app/ui/index.html`、`sidebar.js`、`chat-view.js`、`diff-drawer.js`、`layout.css`）
- **新建会话弹窗（`#new-session`）**：
  - 在「本机项目」下方新增「工作区模式」单选卡片组（复用 `.radio-card` 视觉风格）：
    - `isolated`（默认选中）：**隔离工作区（推荐）** — Git 使用独立 Worktree，普通目录使用过滤副本，回写须预览确认。
    - `direct`：**直连原目录** — 直接在所选文件夹内读写与生成产物（无撤销备份，请仅用于临时或已备份目录）。
  - `#source` 为空时禁用 `direct` 选项并自动回退选中 `isolated`；选中 `direct` 时禁用/隐藏 `#bring-dirty`。
- **对话顶栏（`chat-view.js`）**：
  - `#workspace-label` 升级为可展示原目录且可点击（直接打开当前主目录：`direct` 开原目录，`isolated` 开工作区并在 hover `title` 同时列出 `原目录` 与 `工作区`）。
    - `direct`: `直连原目录 · <目录名>`（温和琥珀色提示态）
    - `worktree`: `Worktree · <branchName>（原目录：<目录名>）`
    - `copy`: `独立副本（原目录：<目录名>）`
    - `empty`: `空白工作区`
  - 右上角按钮：
    - 保留 `工作区`（`#open-dir`）按钮，点击后调用 `POST /api/sessions/:id/open-desktop`（`{ kind: 'explorer', target: 'work' }`），成功后 Toast 显示 `已打开：<dir>`，失败显示错误 Toast。
    - 当 `ws.sourceDir && ws.type !== 'direct'` 时，额外提供 `原目录` 轻量按钮（`#open-source`），一键打开桌面的「新建文件夹」等原项目目录。
- **删除会话弹窗（`#delete-dialog`）**：
  - 当会话 `workspaceType === 'direct'` 时，禁用/隐藏「同时永久删除工作区和分支」选项，明确提示：`此会话直连原目录，删除记录不会删除你的原文件夹。`
- **产物与差异抽屉（`diff-drawer.js`）**：
  - 当 `ws.type === 'direct'` 时，禁用 `diff-all`/`apply`/`rollback`，在列表区展示空态说明：`直连原目录模式：助手改动已直接写入原文件夹，无需回写。`

## 6. 留给实施者的细节（Builder's Calls）

- `direct` 模式下 `handoffSummary` 的安全长度上限（例如控制在 12,000–24,000 字符内，超出部分提示路径或截断保留最新轮次）。
- `openExplorer` 在 Windows 上若实测发现 `windowsHide: false` 仍无法被托盘后台进程拉到前台，可采用 `explorer.exe` + `cmd`/Windows API 仅限标准自带命令确保置顶，并在离线/非 Windows 环境下保留可单测的注入接口。
- 回归测试覆盖：`direct` 会话创建/校验/不污染 `.git` 与 `.duorun`、拒绝 `apply`/`rollback`、删除 `mode: 'delete'` 绝不删除 `sourceDir`、`openExplorer` 异步 spawn 契约与 `target: 'source' | 'work'` 路由校验、UI 开关与弹窗保护逻辑。

## 7. 已确认决策

- **直连模式附件策略**：文本类小附件（`<= 32 KiB`）内联提示词，二进制/图片或大附件按需写入 `sourceDir/.duorun/attachments/`，交接文档 `handoff.md`/`plan.md` 始终不污染原目录。
- **直连模式提交规则**：`buildSystemPrompt` 改为「仅在当前绑定的项目目录内编辑、执行命令和测试。禁止越界修改其他目录及共享依赖，未经用户明确要求禁止提交。」
- **发版策略**：将本地未提交的 `model-menu.js` 默认思考修复与本次直连原目录 + 打开目录修复一并合并发布为 **`v2.1.0`**。
