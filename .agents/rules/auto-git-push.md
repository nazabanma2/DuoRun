---
trigger: always_on
---

# DuoRun 项目自动发版与推送规则

在任何对话中，只要修改了 `C:\Users\oobe\Desktop\DuoRun` 目录内的文件（无论是否将其设为当前工作区），均须在完成修改后自动执行以下发版、提交与推送流程：

1. **自动递增版本号（方案 1）**：
   - 当本次修改涉及功能新增、行为变更或 Bug 修复时，按语义化版本号自动递增：
     - Bug 修复递增修订号（`+0.0.1`）
     - 新增向后兼容功能递增次版本号（`+0.1.0`）
     - 重大或破坏性变更递增主版本号（`+1.0.0`）
   - 同步更新以下 5 处版本信息：
     1. `core.js` 中的 `const VERSION='x.y.z';`
     2. `CHANGELOG.md`（新增或整理对应的 `## [x.y.z] - YYYY-MM-DD` 更新说明章节）
     3. `README.txt` 中的版本号
     4. `Start.cmd` 中的 `title DuoRun vx.y.z`（保持纯 ASCII 与 CRLF 换行）
     5. `index.html` 中的标题与页面徽章版本号
   - 若仅修改文档、规则、脚本或 CI 配置且不涉及 `DuoRun` 程序本身变更，可仅提交推送而不递增版本号。
2. **测试与安全检查**：
   - 修改源码或测试文件后，先运行测试（如 `node --test` 或 `node selftest.js`）确认全部通过。
   - 运行 `git -C "C:\Users\oobe\Desktop\DuoRun" status` 与 `git -C "C:\Users\oobe\Desktop\DuoRun" diff --stat`，确保没有误将 `.env`、真实密钥、凭证或 `.auto-sync.log` / `.auto-sync.lock` 等临时文件纳入提交。
3. **自动提交与推送（触发 GitHub Release）**：
   - 执行 `git -C "C:\Users\oobe\Desktop\DuoRun" add -A`
   - 若存在待提交变更，执行 `git -C "C:\Users\oobe\Desktop\DuoRun" commit -m "<type>: <summary>"`
   - 执行 `git -C "C:\Users\oobe\Desktop\DuoRun" push origin main`（若远端领先，先执行 `git -C "C:\Users\oobe\Desktop\DuoRun" pull --rebase --autostash origin main` 再推送）
   - 推送包含新版本号的提交后，GitHub Actions（`.github/workflows/auto-release.yml`）会自动创建对应 Tag 与 GitHub Release。
4. **最终汇报**：在向用户回复时，明确汇报版本号（若已递增）、commit 摘要及推送状态。
