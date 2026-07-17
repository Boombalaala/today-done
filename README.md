# Today, Done.

> 别靠记忆写日报，让证据替你回想。

Today, Done. 是一个本地优先的工作总结工具。它从你明确授权的飞书、Git 仓库和工作文档目录中收集当天活动，整理成一份有证据、可修改、不会自动发送的日报草稿。

> 当前版本：`v0.2.0-beta.1`。macOS 已验证，Windows 和 Linux 支持处于开发预览阶段。

## 项目预览

![Today, Done. 项目效果：从飞书、Git 和工作文档生成有证据的今日工作草稿](docs/today-done-preview.png)

## 它会生成什么

日报固定分为五部分：

```text
今天完成
关键产出
会议与协作
问题与阻塞
明天继续
```

每一项都可以展开查看证据和可信度。工具还会自动生成一句“今天主要推进了……”的总览，最终内容由你确认、修改和复制。

点击页面右上角日期可以查看最近 30 天的本地日报，在不同日期之间切换、继续编辑、复制或删除。超过 30 天的草稿会在下次打开页面时自动清理。

首次打开时，“运行环境”自检会检查本地数据助手、Node.js、Go、Git、飞书 CLI、飞书授权和目录选择器。发现问题时会提供可复制的修复命令，但不会自动安装软件或扩大权限。

## 当前数据源

| 数据源 | 读取范围 |
| --- | --- |
| 飞书 | 当天日历、未完成任务、实际参会记录和可读取的会议纪要状态 |
| Git | 仅扫描你主动添加的仓库，读取当天提交、diff、分支和未提交改动 |
| 工作文档 | 仅扫描你主动添加的目录，读取当天创建或修改的文档元数据 |

当前不会读取私聊、邮件正文、浏览器历史或屏幕内容。工作文档默认只使用文件名、路径和修改时间，不把完整正文交给 AI。

## 环境要求

- macOS
- Windows 10 或更高版本（开发预览）
- Linux 桌面环境（开发预览；图形目录选择需要 `zenity`）
- Node.js `>=22.13.0`
- Go `>=1.23`
- Git
- 可选：飞书官方 [`@larksuite/cli`](https://github.com/larksuite/cli)

## 本地运行

安装依赖：

```bash
npm install
```

同时启动网页和本地数据助手：

```bash
npm run dev:all
```

然后打开：

```text
http://localhost:17616
```

也可以分别启动：

```bash
npm run companion
npm run dev
```

本地数据助手运行在 `http://localhost:17619`，只接受来自本地 Today, Done. 页面的数据请求。macOS、Windows 和 Linux 使用同一组 npm 启动命令。

## 连接飞书

飞书是可选数据源。先安装官方 CLI：

```bash
npx @larksuite/cli@latest install
```

首次使用时配置应用并完成最小只读授权：

```bash
lark-cli config init
lark-cli auth login --scope "calendar:calendar.event:read,task:task:read,vc:meeting.search:read,vc:meeting:readonly,vc:note:read"
```

授权成功后回到页面，在“飞书”数据源中确认连接。每位使用者都需要使用自己的飞书账号完成授权。

## 连接 Git 和工作文档

1. 打开页面顶部的数据源管理。
2. 选择一个 Git 仓库或工作文档目录。
3. 确认页面显示“你已经成功链接”。
4. 点击“生成今日总结”。

授权只保存在当前设备的 `work/companion-state.json`。`work/` 已被 Git 忽略，不会随代码提交。

## 隐私边界

- 仅访问你主动添加的数据源和目录。
- 本地授权状态和日报草稿不会提交到仓库。
- 生成结果只是一份草稿，不会自动发送到飞书或其他平台。
- 你可以随时移除单个目录，或撤销整个数据源授权。
- 最近 30 天的草稿保存在当前浏览器设备中，可从右上角日期入口查看和删除；超过 30 天后自动清理。

## 验证

```bash
npm test
npm run test:companion
```

## 项目结构

```text
app/          网页界面与日报生成逻辑
companion/    本地只读数据助手
tests/        网页构建与渲染测试
work/         本地授权状态，默认不进入 Git
```

## 当前限制

- macOS 使用系统目录选择器，Windows 使用 PowerShell，Linux 优先使用 `zenity`；图形选择器不可用时需要手动输入绝对路径。
- Windows 和 Linux 当前只有自动化测试与交叉编译验证，仍需要更多真实设备反馈。
- 网页与本地数据助手需要同时运行。
- 当前只生成草稿，不自动发送日报。
- 飞书能力依赖使用者本机的官方 `lark-cli` 配置与授权。

## License

[MIT](LICENSE)
