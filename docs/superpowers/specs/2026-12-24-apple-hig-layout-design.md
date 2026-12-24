# DuoRun Apple HIG Layout 前端布局重构设计文档

- **日期**：2026-12-24
- **状态**：已获用户批准
- **目标版本**：`v2.4.0`
- **参考标准**：[Apple Human Interface Guidelines — Layout](https://developer.apple.com/design/human-interface-guidelines/layout) & Modern Web Guidance (`form-factor-adaptation`, `responsive-design`)

## 1. 目标

在不破坏 DuoRun 现有功能标识、BoardUI 双主题色板、v1.5.20 液态丝绸光桥与 v2.3.0 Motion 物理弹簧动效的前提下，围绕 Apple HIG Layout 五大核心准则全面重塑桌面与自适应布局：

1. **统一空间节律与同心圆角（Spacing & Concentric Radius）**：在 `tokens.css` 建立 4px/8px 空间刻度与同心圆角令牌，消除零散像素值。
2. **视觉层级与可读宽度对齐（Visual Hierarchy & Readable Width）**：将主阅读列收敛至 `780px`，让对话顶栏内部 `.chat-head-inner` 与下方对话流、输入区保持同一条垂直参考线；将「原目录 / 工作区 / 桌面端」收敛为柔和次级辅助组 `.head-util-group`，突出「产物与差异」主操作入口；侧栏会话区呈现清晰的 Inset Grouped 分组质感。
3. **容器驱动自适应（Adaptivity / Container Queries）**：在 `.chat-pane` 建立命名容器 `chat-pane`，当窗口变窄或展开右侧 430px 差异抽屉挤压空间时，通过 `@container chat-pane` 自动重排欢迎页卡片、顶栏次级按钮文案与设置浮层网格，避免挤压错乱。
4. **排版与柔和滚动层次**：短标题启用 `text-wrap: balance`，正文与列表启用 `text-wrap: pretty`，拉大消息卡片间负空间（`20px`），并在对话滚动区底部添加不遮挡焦点的柔和羽化过渡层。
5. **安全区与 44px 触控热区（Safe Area & Touch Targets）**：启用 `viewport-fit=cover` 与 `env(safe-area-inset-*)` 适配顶栏、工作区、底栏输入区、抽屉与 Toast；配置 `scroll-padding` 防止焦点遮挡；在 `@media (pointer: coarse)` 下将交互控件最小热区提升至 `44px`。
