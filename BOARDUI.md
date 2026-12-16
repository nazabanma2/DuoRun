# BoardUI 原生组件移植说明

DuoRun 在 index.html 与 ui.js 中移植了 [BoardUI 免费组件](https://github.com/BoardUI/boardui/tree/8190cb4318307e7c3ed193e2a6bc6c18fcc73517/components/base) 的部分布局、样式与动画。固定提交为 `8190cb4318307e7c3ed193e2a6bc6c18fcc73517`。版权所有 © 2026 Mertcan Dundar Esmergul (BoardUI)。随附未改动的 [MIT 许可](BOARDUI-LICENSE.txt)。

| 上游源码（相对仓库根目录） | DuoRun 中的实现 |
| --- | --- |
| components/base/badges/chip.tsx | .board-chip 移植 Caption 的行高、字距、内边距、圆角及语义色对，应用于队列模式与任务状态。 |
| components/base/buttons/button.tsx | 新建、主要操作及辅助按钮移植 medium/small 的内联对齐、尺寸、阴影和键盘焦点环，适配中文宽度。 |
| components/base/select/select.tsx | 选择框采用触发器边框、阴影、焦点、禁用和过渡样式，保留浏览器原生选项和键盘交互。 |
| components/base/progress/progress.tsx | .board-rail 和 #stage-fill 使用 6px 轨道、圆角裁切及 500ms 平移动画，支持减少动态效果，原生 progress 提供可访问语义。 |

颜色映射到 DuoRun 深色主题。任务导航、工作区分区及响应式排列为 DuoRun 自行实现。没有引入上游 React、Tailwind、聊天示例或运行时依赖。源码通过 GitHub 固定提交的文件对象哈希校验，未执行上游脚本。
