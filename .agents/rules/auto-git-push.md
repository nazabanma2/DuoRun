---
trigger: always_on
---

# DuoRun 自动提交与推送规则

在 `C:\Users\oobe\Desktop\DuoRun` 项目中完成任何代码、文档或配置更新后，必须自动执行 Git 提交与 GitHub 推送：

1. **验证测试**：如果修改了源码或测试文件，先运行相关测试（如 `node --test`）确认全部通过。
2. **检查变更与敏感信息**：运行 `git status` 与 `git diff --stat`，确认没有误将 `.env`、真实密钥、凭证或临时文件（如 `.auto-sync.log`、`.auto-sync.lock`）纳入提交。
3. **自动提交与推送**：
   - 执行 `git add -A`
   - 若存在待提交变更，使用简明规范的 commit message 执行 `git commit -m "<type>: <summary>"`
   - 执行 `git push origin main`（若远端领先，先执行 `git pull --rebase --autostash origin main` 再推送）
4. **最终汇报**：在向用户回复时，简要说明已提交的 commit 摘要与推送状态。
5. **发版提示**：当需要发布新版本时，同步更新 `core.js` 中的 `VERSION` 常量以及 `CHANGELOG.md`（按 `## [版本号] - YYYY-MM-DD` 格式）、`README.txt`、`Start.cmd`、`index.html` 中的版本号；推送到 `main` 分支后，GitHub Actions（`.github/workflows/auto-release.yml`）会自动检测新版本号并创建对应的 Tag 与 GitHub Release。
