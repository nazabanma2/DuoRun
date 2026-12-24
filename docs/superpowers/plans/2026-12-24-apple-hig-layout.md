# DuoRun Apple HIG Layout 实施计划

**Goal:** 按 Apple HIG Layout 五大原则重构 DuoRun 空间刻度、同心圆角、可读宽度对齐、容器查询自适应、Inset Grouped 分组与安全区/触控热区，发布 `v2.4.0`。

**Spec:** [2026-12-24-apple-hig-layout-design.md](../specs/2026-12-24-apple-hig-layout-design.md)

## Tasks

### Task 1: 升级 HTML 结构与安全区 Viewport
- `app/ui/index.html`：添加 `viewport-fit=cover`；对话顶栏新增 `.chat-head-inner` 与 `.head-util-group` 分组容器（所有既有 ID 保持不变）；同步 `v2.4.0` 标题与徽章。

### Task 2: 重构空间网格、同心圆角、容器查询与安全区样式
- `app/ui/styles/tokens.css`：定义 `--space-1..6`、`--radius-*`、`--readable-width: 780px`、`--target-min`（触屏 `44px`）、`text-wrap: balance / pretty`、安全区 `scroll-padding` 及同心菜单圆角。
- `app/ui/styles/layout.css`：侧栏 Inset Grouped 会话分组；`.chat-pane` 开启 `container: chat-pane / inline-size` 与 `@container chat-pane` 响应式重排；对话顶栏与主阅读列对齐；次级动作组样式；滚动容器底部柔和羽化；安全区留白与抽屉/弹窗同心节律。
- `app/ui/styles/chat.css`：统一 `#composer` / `#settings` / `.message` 同心圆角与 20px 负空间节律；`@container chat-pane` 下 `.model-row` 与 `.relay-grid` 自动换行；触屏 `pointer: coarse` 增大控件热区。

### Task 3: 回归测试、版本同步、多视口浏览器验收与 `v2.4.0` 发布
- `tests/v2/ui-structure.test.js`：补充 HIG Layout 关键特性断言。
- 同步 `constants.js`、`README.txt`、`Start.cmd`（ASCII+CRLF）、`CHANGELOG.md`、`docs/GEMINI_HANDOFF.md`、`tests/v2/shared.test.js` 到 `v2.4.0`。
- 运行全量离线测试 `node --test tests/v2/*.test.js tests/launch.test.js`，并通过浏览器子代理验收宽屏对齐、宽屏+抽屉联动（容器查询重排）、窄屏自适应与深浅双主题表现，最后提交推送并核验 `v2.4.0` 正式 Release。
