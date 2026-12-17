# AccountHop 2.1.0

## 中文

- **界面有中文和英文了。** 默认跟随系统语言：中文系统显示中文，其他系统显示英文。可以在 设置 → 语言 / Language 里选「跟随系统」「中文」或「English」，马上生效，不用重启。
- 从旧版本升级上来的保持中文，不会突然变成英文。
- 顶栏菜单、通知、确认框、命令行（`accounthop --list` 等）、诊断信息都会跟着语言变。
- 安装脚本和安装包里的说明同时有中文和英文。
- 户口名字不会被翻译；只有自带的「默认户口」会跟着语言显示成 “Default account”。
- v2.0.0 的发布页没有附上安装包，请直接下载这个版本。

## English

- **The interface is now in English and Chinese.** It follows your system language: Chinese on a Chinese system, English everywhere else. Change it any time in Settings → 语言 / Language (System / 中文 / English); it applies immediately, no restart needed.
- Anyone upgrading from an older version keeps Chinese.
- The tray menu, notifications, dialogs, command line (`accounthop --list` and so on) and diagnostics all follow the chosen language.
- Install scripts and the README inside each package are in both languages.
- Your account names are never translated; only the built-in "默认户口" shows as "Default account" in English.
- The v2.0.0 release page had no packages attached; download this version instead.

### Downloads

| Package | For |
|---|---|
| `AccountHop-linux-x64.tar.gz` | Ubuntu (official ChatGPT .deb) |
| `AccountHop-mac-arm64.zip` | Apple silicon Mac |
| `AccountHop-mac-x64.zip` | Intel Mac |
| `AccountHop-windows-x64.zip` | Windows 10/11 (Microsoft Store ChatGPT) |

Install steps: [README (English)](https://github.com/waihoechong96-alt/AccountHop/blob/main/README.en.md) · [README（中文）](https://github.com/waihoechong96-alt/AccountHop#下载与安装). Checksums: `SHA256SUMS.txt`.

Known limits: the packages are not notarized (macOS) or code-signed (Windows), so the system warns the first time (see the README). The Mac and Windows versions have not been widely tested on real machines yet; please report problems in Issues with Settings → Diagnostics attached.

Unofficial: not affiliated with OpenAI. Use it only for your own accounts and follow OpenAI's terms of use.

---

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
- Mac 和 Windows 版是第一次发布，还没在真机上大范围测试过；遇到问题请到 Issues 反馈，附上「设置 → 诊断信息」。

## 非官方声明

本项目与 OpenAI 没有任何关系。请只用来切换你自己的账号，并遵守 OpenAI 的使用条款。
