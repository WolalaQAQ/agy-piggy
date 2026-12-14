# 变更记录

中文 | [English](CHANGELOG.en.md)

## [0.2.0] - 2026-12-14

### Features
- 完整适配新一代 Rust 原生桌面端 [piggy](https://github.com/CLICGGER-TYPES/piggy)（v0.1.3+）：默认发现优先读取 `$DSH_HOME/dsh-piggy/desktop-app.json`（及 `~/.dsh/dsh-piggy/desktop-app.json`）并新增 Windows `%LOCALAPPDATA%/Piggy` 目录，便携版 `save-data/` 与安装版均可免配置连通。
- 自动剥离 Windows 下 Rust 规范化路径中的 `\\?\` 与 `\\?\UNC\` 扩展前缀，避免路径解析错位。
- 支持批量工作事件投递（`POST /events/batch`，单批最多 256 条，旧版自动回退单条）、兼容新版 Rust `piggy` 单条 `POST /events` 响应（`accepted`/`duplicate`），以及 O(1) 待发探测、后台投递锁续租和超时事件移入 `expired/` 隔离。
- Windows `endpoint.json` 私有权限校验兼容新版用户目录继承 ACL（仅允许当前用户、`NT AUTHORITY\SYSTEM` 与 `BUILTIN\Administrators`）及旧版单用户保护 DACL。
- 修复 `npx agy-piggy@latest` 原地升级已通过 `agy plugin install` 安装的旧版时的冲突问题，并在升级时自动保留自定义 `config.json`。

### Design Rationale
- 将 `desktop-app.json` 提升至默认自动发现首位，可以在不改动用户配置的情况下优先连上当前运行的 Rust `piggy` 便携或默认实例，同时保留旧版 `dsh-piggy`（含完整档）回退。
- 批量提交、锁续租与 `expired/` 隔离降低了离线积压补投时的磁盘写入放大与扫描开销，同时保持同步 Hook 极速退出与零上下文占用。

### Notes & Caveats
- 从 `0.1.1` 升级可直接运行 `npx agy-piggy@latest` 或 `agy plugin install ./agy-piggy`，本地事件队列与游标保留不变。
- `npm publish` 时只发布 `npm run pack:plugin` 生成的 `dist/agy-piggy-0.2.0.tgz`，仓库根目录保留 `"private": true`。

## [0.1.1] - 2026-11-21

### Features
- 新增 npm 包分发与 `npx agy-piggy@latest` 一键安装器（`bin/agy-piggy.mjs`），支持直接安装、更新与 `--uninstall` 卸载。
- 安装器调用 `agy plugin install` 前先暂存只包含运行时文件的纯净 `agy-piggy/` 目录，避免将 `.git`、`dist`、开发脚本或 npm 元数据写入全局插件目录。
- 调整 `npm run pack:plugin` 生成的 `.tgz` 为 npm 标准 `package/` 顶层结构（含去除了私有标记与开发脚本的公开 `package.json` 及 LF/0755 `bin` 入口），确保 GitHub Release `.tgz` 与 npm 发布包完全一致；`.zip` 保持纯插件结构。

### Design Rationale
- Antigravity 原生 `agy plugin install` 目前不直接从 npm 拉取包，通过提供轻量 `bin` 入口封装暂存目录与原生安装命令，让用户可以用一行 `npx agy-piggy@latest` 获得与 OpenCode 插件一致的安装体验。

### Notes & Caveats
- 从 `0.1.0` 升级时直接运行 `npx agy-piggy@latest` 即可原地替换安装，已保存的事件队列保留不变。
- `npm publish` 时只发布 `npm run pack:plugin` 生成的 `dist/agy-piggy-0.1.1.tgz`，仓库根目录保留 `"private": true`。

## [0.1.0] - 2026-11-21

### Features
- 新增自包含 Antigravity 插件 `agy-piggy`，通过 `hooks.json` 监听 `PreInvocation`、`PostToolUse` 与 `Stop`，分别映射为 `message`、`tool`/`toolError` 与 `turn`/`agentError`，以 `source: "antigravity"` 投递至 dsh-piggy 官方工作事件接口。
- 新增持久发件箱与单实例后台投递进程（`--flush`）：Hook 主进程仅做本地原子落盘并按需派生分离后台进程，支持离线积压自动补投、HTTP `429` 按 `Retry-After` 退避以及超过 7 天接收窗口的事件现场保留。
- 原生支持新版桌面端独立完整档发现契约：自动只读识别 `owner-archive-selection.json` 指向的 `<ownerDocumentPath>.work-events`，并向后兼容默认 `work-endpoint`、桌面标记文件及旧版配置目录。
- 支持 Antigravity 原生 CLI 校验与安装（`agy plugin validate --strict`、`agy plugin install`），并提供自包含 `.zip` 与 `.tgz` 离线发布包。

### Design Rationale
- Antigravity Hooks 在执行循环中同步阻塞运行，将文件 ACL 校验指纹化、HTTP 投递剥离到独立 `--flush` 后台进程，既保证断网或游戏关闭时不丢事件，又避免阻塞对话交互。
- 插件不提供任何 `rules/`、`skills/` 或 `mcp_config.json`，让模型上下文保持零额外占用。

### Notes & Caveats
- 需要本机安装 Node.js 22.0 或以上，且 dsh-piggy 已开启工作事件接口（桌面设置开启「外部连接」或以 `--work-events` 启动）。
- 插件按 `conversationId` 与步骤锚点对 `PreInvocation` 和 `Stop` 去重；不保存或上传任何会话正文与工具参数。
