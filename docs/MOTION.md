# Motion 物理动效引擎集成说明

DuoRun 前端在 [app/ui/vendor/motion.js](../app/ui/vendor/motion.js) 中离线集成了 [motiondivision/motion](https://github.com/motiondivision/motion)（npm 包 `motion@15.0.3`）的原生 Vanilla JS 动效引擎核心。

- **上游仓库**：https://github.com/motiondivision/motion
- **固定版本**：`motion@15.0.3`（底层 `framer-motion@15.0.3` / `motion-dom@15.0.3` / `motion-utils@15.0.0`）
- **许可证**：MIT License，完整文本见 [MOTION-LICENSE.txt](MOTION-LICENSE.txt)
- **导出子集**：仅包含原生浏览器可用的 `animate`、`spring`、`stagger`、`hover`、`press`，不含 React / Remix / Three 等框架适配器。
- **封装位置**：DuoRun 业务动效预设、可中断动画管理、弹窗/抽屉平滑出入场与无障碍减动策略统一封装在 [app/ui/modules/motion.js](../app/ui/modules/motion.js)。

通过离线单文件 ES Module 方式集成，DuoRun 继续保持「零构建、无需 `npm install`、解压即用、完全离线运行」的桌面工作台特性。
