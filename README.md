# 户口切换 AccountHop

[English](README.en.md)

在 **ChatGPT 桌面版**（含 Codex）里切换**你自己的**多个账号（户口），点一下就换，不用退出重新登录。支持 Ubuntu、macOS（Apple 芯片 / Intel）和 Windows 10/11。

> **非官方工具。** 本项目与 OpenAI 没有任何关系，也没有得到 OpenAI 的认可或支持。ChatGPT、Codex 是 OpenAI 的商标，这里只用来说明本工具适用于哪个软件。
> 请只用来切换**你自己的**账号，并遵守 OpenAI 的使用条款（不要共享账号，不要用来规避用量限制）。

## 下载与安装

到本仓库的 **Releases** 页面下载对应的包：

| 包 | 给谁 | 安装 |
|---|---|---|
| `AccountHop-linux-x64.tar.gz` | Ubuntu（官方 deb 版 ChatGPT） | 见下面「Ubuntu」 |
| `AccountHop-mac-arm64.zip` | Apple 芯片（M1/M2/M3/M4…）的 Mac | 解压，在「终端」运行 `bash install-mac.sh` |
| `AccountHop-mac-x64.zip` | Intel 芯片的 Mac | 同上 |
| `AccountHop-windows-x64.zip` | Windows 10/11（Microsoft Store 版 ChatGPT） | 解压，双击 `install.cmd` |

`SHA256SUMS.txt` 里有每个包的校验值。

**关于“无法验证开发者”的提示：** 安装包目前没有 Apple 公证和 Windows 代码签名。
- Mac：用 `install-mac.sh` 安装，它会去掉下载带来的隔离标记，并在本机签名。
- Windows：如果出现“已保护你的电脑”，点「更多信息」→「仍要运行」。

### Ubuntu

```bash
mkdir -p ~/.local/share && tar -xzf AccountHop-linux-x64.tar.gz -C ~/.local/share
cd ~/.local/share/accounthop && ./install-desktop.sh
```

之后在应用菜单搜索「户口切换」或「AccountHop」。安装后不要再挪动这个文件夹（菜单图标指向它）。

Ubuntu 24.04 默认禁止非特权 user namespace，这时安装脚本会用 sudo 写入一个 AppArmor 配置（和官方 ChatGPT 包自带的一样），否则从菜单打开时 Electron 会直接退出；系统没禁止时不需要 sudo。

### 第一次使用

- 界面有中文和英文：默认跟随系统语言（中文系统显示中文，其他显示英文），可以在 设置 → 语言 / Language 里改。从旧版本升级上来的保持中文。

- 现在 ChatGPT 里登录着的账号就是「默认户口」。
- 输入名字点「+ 添加」，切过去，在 ChatGPT 里登录另一个账号。之后就可以来回切换了。

## 原理

- **对话记录共用**：所有户口都用同一个 Codex 目录 `~/.codex`（对话记录、项目、设置、记忆都在这里），切到哪个户口都看得到。
- **只换登录**：每个户口的登录分开保存。切换时先正常关闭当前的 ChatGPT，把它的登录收好，再放入目标户口的登录，然后重新打开。
- 每个户口的登录在任何时候都只有一份（只移动，不复制），避免令牌刷新后互相作废。
- Ubuntu 上每个户口还有自己的 ChatGPT 窗口数据目录（`--user-data-dir`）；Mac / Windows 的做法见下面「Mac / Windows 版的区别」。**默认户口**就是你原来的 ChatGPT（`~/.config/Codex`）。
- 同一时间只运行一个户口。

## 用法

| 操作 | 怎么做 |
|---|---|
| 添加户口 | 在上方输入名字，点「+ 添加」，会询问是否马上切过去。新户口第一次打开时在 ChatGPT 里登录一次即可 |
| 切换 | 点户口，在弹窗里点「切换」（或直接按回车）。点当前正在运行的户口不会弹窗，只会把窗口带到前面 |
| 改名 | 鼠标移到户口上，点 ✎ |
| 删除 | 鼠标移到户口上，点 ×，二次确认后删除。默认户口不能删 |
| 快捷键（切换器窗口内） | `Ctrl+1`…`Ctrl+9` 切换（同样会弹确认）；`Ctrl+R` 重启当前户口；`Esc` 关闭弹窗/面板 |
| 呼出切换器 | 全局快捷键，默认 `Ctrl+Alt+C`，可在设置里改或关掉 |
| 顶栏图标 | 关掉窗口后切换器留在顶栏（需要 GNOME 的 AppIndicator 扩展，Ubuntu 自带）。图标上的小圆点是当前户口的颜色，菜单里能直接切换、看额度 |
| 额度 | 每个户口显示 5 小时 / 每周额度用了多少、什么时候重置。当前户口是实时的，其他户口是切走时的记录 |
| 跑完再切 | Codex 正在执行任务时切换，可以选「跑完再切」：任务结束、安静 5 秒后自动切换 |
| 搜索对话 | 🔍：在所有户口的对话里搜标题、项目、分支，看是哪个户口建的 |
| 复制对话摘要 | 搜索结果里点「接力」：把这个对话最近的几轮整理成文字复制出来，可以粘贴到别处（例如另一个户口的新对话）参考 |
| 用量统计 | 最近 7 天各项目用了多少 token，按户口分颜色 |
| 提醒 | 额度到了重置时间、某个户口 14 天没刷新登录（快过期了）时发通知 |
| 开机启动 | 设置里打开后，开机自动在顶栏启动 |
| 接管官方图标 | 设置里打开后，从官方 ChatGPT 图标或链接打开时也会用对的户口的登录 |
| 命令行 | `accounthop --list` 列出户口和额度；`accounthop 2`（或户口名字）弹出切换确认；加 `--yes` 直接切（有任务在跑时不会切） |

## 注意

- 切换会关闭当前户口的 ChatGPT 窗口。检测到 Codex 正在执行任务时会先提醒你，可以选「跑完再切」或「仍然切换」。
- 如果旧窗口 10 秒内没有退出（比如有未完成的任务），会提示你选择「强制结束并继续」或「取消」。
- 关掉切换器不会关掉 ChatGPT。
- 删除户口会永久删除它在本机的登录和它自己的窗口数据，无法恢复。共用的对话记录不会被删。
- 终端里的 `codex` 命令行、VS Code 的 Codex 插件也读 `~/.codex/auth.json`，会跟着切换到当前户口。它们开着的时候切换器会拒绝换登录并提示你先关掉（否则它们刷新令牌时可能把旧户口的登录写回去）。
- 同一个邮箱的个人工作区和 Team 工作区算两个不同的登录，可以分成两个户口。
- 直接用官方图标或 `codex://` 链接打开 ChatGPT 时，用的是最后一次切换到的那个户口的登录。如果和窗口对不上，切换器会提示，点一下那个户口就能换回来。打开设置里的「接管官方图标」可以避免这种情况。
- 额度、任务、搜索、统计都是只读本机 `~/.codex` 里的会话记录和对话数据库得到的，不联网、不改动这些文件。
- 对话记录都在同一个数据库里，但 ChatGPT 自己会按账号或工作区筛选“最近”列表；置顶的对话所有户口都看得到。
- 从旧版本（每个户口独立 Codex 目录）升级：第一次切换到某个户口时，会自动把它的登录搬过来；没切换到的户口保持原样。

## 数据放在哪

- 户口列表：`~/.config/AccountHop/accounts.json`
- 正在用的户口的登录：`~/.codex/auth.json`
- 其他户口的登录：`~/.config/AccountHop/profiles/<户口ID>/auth.json`（默认户口的 ID 是 `default`）
- 各户口的窗口数据：`~/.config/AccountHop/profiles/<户口ID>/user-data/`

## Mac / Windows 版的区别

- 登录的切换和 Ubuntu 一样：只换 `~/.codex/auth.json`（Windows 是 `%USERPROFILE%\.codex\auth.json`），对话记录共用。
- 窗口数据不用 `--user-data-dir`，而是切换时把官方数据目录整个换掉（Mac：`~/Library/Application Support/Codex`；Windows：`%APPDATA%\Codex`，或 Store 版的虚拟化位置，切换器会自动找）。目录里有一个 `.accounthop-account` 标记文件，记录它属于哪个户口，中途断电也能认回来。
- 所以在 Mac / Windows 上，直接从 Dock、启动台或开始菜单打开官方 ChatGPT，用的也是最后切换到的户口；不需要「接管官方图标」。
- 认不出属于谁的数据目录不会算到任何户口头上，会另存为 `user-data-unknown-<时间>`，并在界面上提示。
- 遇到问题：设置 → 诊断信息 → 复制（只有路径和进程状态，没有登录内容）。

## 隐私和安全

- **不联网。** 切换器不会把任何数据发到任何地方：没有服务器、没有统计、没有自动更新。
- **登录只在本机移动。** 切换时只是把 `~/.codex/auth.json` 移进移出切换器自己的数据目录（`profiles/<户口ID>/auth.json`），权限设为只有你能读。每个户口的登录任何时候都只有一份，从不复制。
- **只读你的对话数据。** 额度、任务、搜索、统计都是只读本机 `~/.codex` 里的记录得到的，不会改动它们。
- **诊断信息不含登录内容。** 设置 → 诊断信息里只有路径和进程状态，可以放心发给别人帮你排查。
- 源码都在这个仓库里，可以自己检查或从源码打包。

## 卸载

先在切换器的设置里关掉「开机自动启动」和「接管官方图标」（会删掉它们写的两个文件），然后：

```bash
rm ~/.local/share/applications/accounthop.desktop "$(xdg-user-dir DESKTOP)/accounthop.desktop" ~/.local/bin/accounthop
```

如果没先关设置，再手动删这两个（只在它们含有 `X-AccountHop=1` 时才是切换器写的）：

```bash
rm ~/.config/autostart/accounthop.desktop ~/.local/share/applications/chatgpt.desktop
```

如果安装时写过 AppArmor 配置：

```bash
sudo rm /etc/apparmor.d/accounthop
```

最后删除 app 文件夹本身（例如 `~/.local/share/accounthop`）。如果连户口数据也不要了，再删除 `~/.config/AccountHop`。

## 从源码运行和打包

```bash
npm install
npx electron --no-sandbox .     # 直接运行（Linux）
```

测试：

```bash
cd test && ELECTRON_RUN_AS_NODE=1 ../node_modules/electron/dist/electron --test platform.test.js codex-data.test.js
test/e2e/run-e2e.sh             # 端到端：假的 ChatGPT + 虚拟显示器，需要 gcc、xvfb-run、dbus-run-session
```

打包三个平台（在 Linux 上）：先把 Electron 官方发布的 `electron-v<版本>-{linux-x64,darwin-arm64,darwin-x64,win32-x64}.zip` 下载到一个目录，然后

```bash
python3 packaging/build.py <那个目录>
```

它会核对官方校验值，输出到 `dist/`。

## 许可证

[MIT](LICENSE)。本软件按“原样”提供，不提供任何担保；使用它切换账号造成的任何后果（包括需要重新登录、数据丢失、账号受限）由使用者自行承担。
