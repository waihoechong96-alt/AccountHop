# AccountHop 2.0.0

第一个公开版本。在 ChatGPT 桌面版（含 Codex）里切换你自己的多个账号，不用重新登录。

## 下载

| 包 | 给谁 |
|---|---|
| `AccountHop-linux-x64.tar.gz` | Ubuntu（官方 deb 版 ChatGPT） |
| `AccountHop-mac-arm64.zip` | Apple 芯片的 Mac |
| `AccountHop-mac-x64.zip` | Intel 芯片的 Mac |
| `AccountHop-windows-x64.zip` | Windows 10/11（Microsoft Store 版 ChatGPT） |

安装方法见 [README](README.md#下载与安装)。校验值见 `SHA256SUMS.txt`。

## 功能

- 添加、改名、删除户口；切换前确认；Ctrl+1…9 快捷切换
- 所有户口共用对话记录，只换登录；每个登录只保存一份
- 顶栏 / 菜单栏 / 任务栏图标，显示当前户口和额度
- 各户口的 5 小时 / 每周额度和重置时间
- Codex 正在跑任务时可以「跑完再切」
- 搜索所有户口的对话、用量统计、额度重置和登录快过期提醒
- 开机启动、命令行（Ubuntu / Mac）
- 设置 → 诊断信息（不含登录内容）

## 已知限制

- 安装包没有 Apple 公证和 Windows 代码签名，第一次打开时系统会提示，按 README 放行。
- Windows：如果官方 ChatGPT 关窗口时只是缩到托盘，切换会等 10 秒后问你要不要强制结束。
- Windows：如果同时发现两个 ChatGPT 数据目录，为了不串号会拒绝切换，请把诊断信息发到 Issues。
- 界面目前只有中文。
- Mac 和 Windows 版是第一次发布，还没在真机上大范围测试过；遇到问题请到 Issues 反馈，附上「设置 → 诊断信息」。

## 非官方声明

本项目与 OpenAI 没有任何关系。请只用来切换你自己的账号，并遵守 OpenAI 的使用条款。
