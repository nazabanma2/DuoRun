# DuoRun Motion 物理弹簧动效实施计划

**Goal:** 将 `motiondivision/motion@15.0.3` Vanilla 引擎离线单文件集成到 DuoRun 前端，并用真实物理弹簧与手势系统升级全站交互动效，发布 `v2.3.0`。

**Architecture:** `app/ui/vendor/motion.js` 提供官方 Vanilla ESM 核心；`app/ui/modules/motion.js` 封装统一物理预设、可中断动画句柄、对话框平滑退场与 `prefers-reduced-motion` 降级；各 UI 模块按职责接入，零第三方构建步骤，严禁 `.innerHTML =`。

**Spec:** [2026-12-24-motion-physics-ui-design.md](../specs/2026-12-24-motion-physics-ui-design.md)

## Tasks

### Task 1: 离线打包官方 `motion@15.0.3` Vanilla 引擎与静态服务放行
- 在系统临时目录安装 `motion@15.0.3`，抽取 `animate`、`spring`、`stagger`、`hover`、`press` 并用 `esbuild` 打包为浏览器原生 ESM `app/ui/vendor/motion.js`。
- 写入 `docs/MOTION.md` 与 `docs/MOTION-LICENSE.txt`（提取自官方 `motion` 包内 `LICENSE.md`）。
- 更新 `app/server/http/server.js` 静态路由白名单放行 `vendor/[\w-]+\.js`。

### Task 2: 创建 `app/ui/modules/motion.js` 动效封装层
- 定义弹簧物理预设与统一中断句柄管理器（`WeakMap` 追踪并 stop 旧动画）。
- 实现 `animateEnter`、`animateExit`、`openDialogAnimated`、`closeDialogAnimated`、`animateStaggerIn`、`bindPressFeedback`、`animateMeterWidth`、`pulseBadge`、`animateScrollPill`。
- 实现 `prefers-reduced-motion` 柔和淡化策略与安全超时兜底。

### Task 3: 全站 6 大交互触点接入 Motion 物理动效
- `app/ui/modules/select-menu.js`：菜单弹簧弹出/可中断平滑关闭 + 选项轻交错。
- `app/ui/modules/composer.js`：设置浮层 `#settings` 弹簧开关 + 附件芯片增删弹性动效。
- `app/ui/modules/main.js`：Toast 可中断弹簧通知、命令面板 `#palette` 与全站 `<dialog>` 弹簧开关、全局按钮/卡片 `press()` 手势委托、欢迎页快捷卡片交错入场。
- `app/ui/modules/sidebar.js`：新建/删除弹窗平滑开关、窄屏侧栏弹簧滑入滑出、额度条弹簧过渡。
- `app/ui/modules/diff-drawer.js`：右侧差异抽屉弹簧滑入滑出 + 文件行轻交错 + `#diff-count` 弹性脉冲。
- `app/ui/modules/chat-view.js`：新消息/审批卡/提醒胶囊弹性入场、`#scroll-bottom` 弹簧显隐、`#diff-count` 脉冲、欢迎页显示交错入场。
- `app/ui/styles/tokens.css` / `layout.css` / `chat.css`：移除会与 Motion 冲突的重复 CSS `animation`/`transform` 规则，保留 `connections.css`、`theme.js`、`ambient.js` 原样。

### Task 4: 回归测试、浏览器验收与 `v2.3.0` 发布
- 补齐 `tests/v2/http-api.test.js`（校验 `/vendor/motion.js` 200 返回）与 `tests/v2/ui-structure.test.js`（校验 Motion 集成、许可证文档、动效模块导出及关键保留项）。
- 同步 `v2.3.0` 版本信息（`constants.js`、`README.txt`、`Start.cmd`、`app/ui/index.html`、`CHANGELOG.md`、`docs/GEMINI_HANDOFF.md`、`tests/v2/shared.test.js`）。
- 运行完整离线回归测试 `node --test tests/v2/*.test.js tests/launch.test.js`，并用隔离离线服务 + 浏览器子代理全项视觉与交互验收，最后按文件提交推送并核验 `v2.3.0` GitHub Release。
