# DuoRun Motion 物理弹簧动效与交互优化设计文档

- **日期**：2026-12-24
- **状态**：已获用户批准
- **目标版本**：`v2.3.0`

## 1. 意图与目标

引入 `motiondivision/motion`（`motion@15.0.3`，MIT 协议）官方 Vanilla JS 动效引擎，在**保持 DuoRun 零构建、免 `npm install`、完全离线解压即用**的前提下，将全站僵硬的线性过渡与瞬间闪灭交互升级为可中断物理弹簧动效与触感手势。

## 2. 备选方案与取舍

- **方案 1（已选定）：本地离线单文件 Vendor 集成**
  - 从官方 npm 包 `motion@15.0.3` 提取 Vanilla JS 核心导出（`animate`、`spring`、`stagger`、`hover`、`press`，不含 React），打包为单文件浏览器 ESM `app/ui/vendor/motion.js`，配合 `docs/MOTION.md` 与 `docs/MOTION-LICENSE.txt` 归属说明，在 `app/server/http/server.js` 放行 `vendor/[\w-]+\.js`。
  - 优点：零 `node_modules` 体积负担、完全离线运行、严格维持解压即用体验。
- **方案 2：仓库根目录 `npm install motion` + 运行时解析 `node_modules`**
  - 缺点：引入约 17 MB 依赖（含大量 React/Remix 导出）且破坏 DuoRun 免安装定位，放弃。

## 3. 核心设计

### 3.1 静态资源与归属
- 新增 `app/ui/vendor/motion.js`（由官方 `motion@15.0.3` 打包生成的原生 ESM，仅包含 Vanilla 引擎，不改第三方逻辑）。
- 新增 `docs/MOTION.md` 与 `docs/MOTION-LICENSE.txt` 记录上游仓库、版本号与 MIT 许可证。
- `app/server/http/server.js` 静态白名单扩展为允许 `vendor/[\w-]+\.js`。

### 3.2 统一物理动效封装层（`app/ui/modules/motion.js`）
- 从 `../vendor/motion.js` 导入 `animate`、`spring`、`stagger`、`hover`、`press`，维护一套统一的物理弹簧预设（`SPRING_SNAPPY`、`SPRING_POPOVER`、`SPRING_DRAWER`、`SPRING_GENTLE`、`SPRING_PRESS`）。
- 为同一元素追踪活动动画句柄，新动画触发时平滑打断旧动画（可中断物理过渡），避免竞态闪烁。
- 提供高层原语：
  - `animateEnter` / `animateExit`（菜单、浮层、抽屉、Toast 弹簧出入场，带超时兜底确保永不卡死）
  - `openDialogAnimated` / `closeDialogAnimated`（`<dialog>` 弹簧入场 + 平滑退场后调用 `.close()`，同时拦截 `cancel` 事件以支持 `Esc` 平滑关闭）
  - `animateStaggerIn`（选项列表、欢迎页快捷卡片交错入场）
  - `bindPressFeedback`（事件委托或指定集合绑定 `press()` 物理微缩与释放回弹）
  - `animateMeterWidth` / `pulseBadge`（侧栏额度进度条弹簧插值、差异计数徽章弹性脉冲）
- **无障碍与运行环境降级**：
  - 遵循 Modern Web Guidance：所有动画仅操作 GPU 合成属性（`transform`/`opacity`），并在 `prefers-reduced-motion: reduce` 时收敛为极短柔和淡入淡出（取消位移缩放，保留明确终态，绝不遗留 `opacity: 0`）。
  - 在无完整浏览器 WAAPI 的 Node 测试环境中安全空操作降级，不抛异常。

### 3.3 升级触点与保留项
- **保留不动**：侧栏「本机连接」液态丝绸光桥（`connections.css`）、主题圆形 View Transition 涟漪（`theme.js`）、背景点阵波浪（`ambient.js`）。
- **升级触点**：
  1. `select-menu.js`：玻璃下拉菜单弹簧弹出/收起（可中断）+ 选项微幅 `stagger` 入场 + 选中态平滑响应。
  2. `composer.js`：底部模型/接力设置浮层 `#settings` 弹簧入场与平滑退场、附件芯片 `#chips` 弹性出现与删除淡缩。
  3. `main.js` & `sidebar.js`：`<dialog>`（新建会话、删除确认、`Ctrl+K` 命令面板）弹簧入场与平滑退场；顶部 `#toast` 可中断弹簧升降；窄屏侧栏弹簧滑入滑出；侧栏额度条与按钮触感增强。
  4. `diff-drawer.js`：右侧「产物与差异」抽屉弹簧滑入滑出 + 列表项轻交错 + `#diff-count` 变化弹性脉冲。
  5. `chat-view.js`：新消息卡片、方案审批卡（`gate-card`）、报错/系统提示胶囊、`#scroll-bottom` 悬浮按钮弹簧出入场，欢迎页 3 张快捷卡交错弹簧入场。
  6. 全站主要交互按钮与卡片绑定 `press()` 触感反馈，替代生硬的瞬态 CSS `:active`。
