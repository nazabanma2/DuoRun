# BoardUI 原生组件移植说明

DuoRun 在 [index.html](../app/ui/index.html) 与 [原生模块](../app/ui/modules/)及[样式](../app/ui/styles/) 中移植了 [BoardUI 免费组件](https://github.com/BoardUI/boardui/tree/8190cb4318307e7c3ed193e2a6bc6c18fcc73517/components/base) 的设计 Token、布局、样式与交互规范。固定提交为 `8190cb4318307e7c3ed193e2a6bc6c18fcc73517`。版权所有 © 2026 Mertcan Dundar Esmergul (BoardUI)。随附未改动的 [MIT 许可](../BOARDUI-LICENSE.txt)。

v2 沿用双主题变量、圆角、阴影、状态灯与顶部外观切换器。会话列表、对话区和差异抽屉使用新的原生 DOM 模块。下表保留 v1 移植记录，旧选择器仅用于追溯来源。

| 上游源码（相对仓库根目录） | DuoRun v1 中的实现 |
| --- | --- |
| styles/theme.css & styles/globals.css | 浅色 / 深色双套语义 Token（iOS 生态色板）、层级阴影（`--shadow-sidebar`、`--shadow-card`、`--shadow-dropdown`）、`.agent-progress-loading-text` AI 流光文字与 View Transition 圆形主题切换。 |
| components/base/buttons/button.tsx & icon-button.tsx | Primary 蓝色渐变高光按钮、Secondary 细边卡片按钮、Danger 红色按钮及按压缩放动效，适配中文宽度与紧凑操作区。 |
| components/base/badges/chip.tsx, counter.tsx & status-dot.tsx | `.board-chip` 状态胶囊（运行中/排队中/已暂停/需处理）、计数器徽章及 `.status-dot` 12×12 光晕连接指示灯。 |
| components/base/switch/switch.tsx | `.board-switch` 移植胶囊拨动开关的轨道、圆角滑块、内高光阴影及弹性平移动画，作用于 `#confirm` 原生复选框。 |
| components/base/segmented-control/segmented-control.tsx | `#theme-switch` 顶部外观切换器（浅色 / 深色 / 自动）与 `.workflow` 协作阶段分段条，保留键盘焦点与 `aria-checked` 语义。 |
| components/base/input/input.tsx & textarea/textarea.tsx | 柔和填充输入框与文本域容器，支持系统蓝聚焦环（`:focus-visible`）及字数统计。 |
| components/base/select/select.tsx & dropdown/menu-styles.ts | `.workspace select` 与 `.job-actions` 弹出菜单采用毛玻璃表面、同心圆角（`14px` 面板 / `10px` 选项行）、缩放淡入动效及原生键盘导航。 |
| components/base/progress/progress.tsx | `.board-rail` 与 `#stage-fill` 使用 6px 圆角轨道、弹性平移动画，支持减少动态效果，原生 `progress` 提供可访问语义。 |
| components/base/accordion/accordion.tsx | `#recycle`（归档室）、`#changes`（文件变更）、`#help`（首次配置说明）与命令记录 `<details>` 采用分组折叠卡片与柔和分隔线。 |
| components/application/agent-log/agent-log.tsx | `.event` 与 `.event.live` 实时协作事件时间线，带脉冲指示灯与流光进行态标题。 |

颜色与圆角规范结合 iOS Human Interface Guidelines（浅色默认 `#F2F2F7` 画布 / `#FFFFFF` 分组卡片 / `#007AFF` 系统蓝；深色 `#000000` 画布 / `#1C1C1E` 卡片 / `#0A84FF` 系统蓝）。任务导航、工作区分区及响应式排列为 DuoRun 自行实现。没有引入上游 React、Tailwind、聊天示例或运行时依赖。源码通过 GitHub 固定提交的文件对象校验，未执行上游脚本。
