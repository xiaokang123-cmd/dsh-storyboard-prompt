# 上架清单（dsh-storyboard-prompt）

本地已完成：

- `package.json`：包名 `dsh-storyboard-prompt`，版本 `0.7.1`，补齐 `repository` / `homepage` / `bugs` / `author` / `keywords`（含 `dsh-plugin`），`files` 含全部运行时文件、双语文案、截图与 LICENSE；无安装脚本，仅有两个可选静态 FFmpeg 依赖（不装也能运行）。
- `screenshots.json`：声明 `docs/screenshots/overview.png`、`prompt-output.png`、`html-board.png`。
- 中英文 README 与 DETAIL 文档已同步 14 个工具、新建会话要求、分块转写、角色一致性包、便携 HTML 与「一份完整提示词 Markdown」交付，语言收敛为 zh/en。
- `.github/workflows/ci.yml`：push/PR 自动跑语法检查、YAML 锚点校验、`test-smoke.mjs`、`test-regression.mjs` 与 `npm pack --dry-run`。
- `npm pack --dry-run` 通过（v0.7.1，14 个模式内工具，中英双语，已移除 `bundle.js`、ZIP 动作与 `remix.js`；persona 不含 `{{...}}`，避免与 DSH 提示词变量语法冲突）。
- 本地 profile 的 link 依赖与 bundle 已从 `@local/dsh-storyboard-preset` 切成 `dsh-storyboard-prompt`。

待完成（需要你本人凭据，二选一或全部）：

## 1. GitHub 公开仓库

```sh
git remote add origin https://github.com/xiaokang123-cmd/dsh-storyboard-prompt.git
git push -u origin main
```

建仓时勾选 Public，并在仓库 **Settings → Topics** 添加 `dsh-plugin`。仓库年龄需 ≥ 1 天后才能通过 awesome-dsh-plugin CI。

## 2. npm 发布

```sh
npm login
npm publish
```

注意：刚发布的新版本默认有约 24 小时 pnpm 最低发布等待期。

## 3. 提交收录 PR

Fork `awesome-dsh-plugin/awesome-dsh-plugin`，把本目录的
`awesome-dsh-plugin/data/plugins/xiaokang123-cmd__dsh-storyboard-prompt.yml`
放到 fork 的 `data/plugins/xiaokang123-cmd__dsh-storyboard-prompt.yml`，提 PR 到上游 `main`。
合并后会同步到 awesome-dsh-plugin.com、dsh-market 与官方「发现」索引；截图按 `screenshots.json` 自动读取，无需改目录仓库的共享文件。

参考：[dsh-market 发布指南](https://dshmarket.com/zh/guides/publish-a-plugin/) · [awesome-dsh-plugin 投稿约定](https://github.com/SunsetRNE/dsh-session-relay/blob/9a80dca28543552220f14dd64ae4dec7001b30d2/docs/awesome-dsh-plugin-submission.md)
