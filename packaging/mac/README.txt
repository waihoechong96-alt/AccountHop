户口切换 AccountHop（Mac 版）

非官方工具，与 OpenAI 没有任何关系。请只用来切换你自己的账号，并遵守 OpenAI 的使用条款。
本软件按 MIT 许可证（见 LICENSE.txt）“原样”提供，不提供任何担保。

在官方 ChatGPT 桌面版（含 Codex）里切换多个账号，不用重新登录。同一时间只运行一个账号。
所有账号共用同一份 Codex 对话记录（~/.codex），只换登录。

选对版本
  - Apple 芯片（M1/M2/M3/M4…）：AccountHop-mac-arm64
  - Intel 芯片：AccountHop-mac-x64
  （苹果菜单 → 关于本机，“芯片”写 Apple M… 就是 Apple 芯片，写 Intel 就是 Intel）

安装
  1. 双击压缩包解压。
  2. 打开「终端」，输入 bash 和一个空格，把解压出来的文件夹里的 install-mac.sh 拖进终端窗口，按回车。
     它会把切换器复制到「应用程序」，在本机签名（这个程序没有经过 Apple 公证），然后打开它。
  3. 以后在启动台或 Spotlight 里搜“AccountHop”。顶部菜单栏会有它的图标。

第一次使用
  - 现在 ChatGPT 里登录着的账号就是“默认户口”。
  - 输入名字点“添加”，切过去，在 ChatGPT 里登录另一个账号。之后就可以来回切换了。

它是怎么切换的
  - 切换时会先正常关闭 ChatGPT（等它保存好），再把 ~/Library/Application Support/Codex 整个换成另一个户口的，
    同时换掉 ~/.codex/auth.json 里的登录，然后重新打开 ChatGPT。
  - 所以之后从 Dock 或启动台直接打开官方 ChatGPT，用的也是最后切换到的户口。
  - VS Code 的 Codex 插件或终端里的 codex 开着时不会切换（它们在用同一个登录），会提示你先关掉。

命令行（安装时会装好）
  accounthop --list      列出户口和额度
  accounthop 2           弹出切换到第 2 个户口的确认
  accounthop --doctor    诊断信息

注意
  - 每个户口的登录只保存一份（登录令牌会自动更新，复制出来的旧副本会失效），请不要手动复制这些文件。
  - Codex 的设置里如果把登录存到了钥匙串（cli_auth_credentials_store 不是 "file"），切换器会提示，没法切换登录。
  - 切换不正常时：设置 → 诊断信息 → 复制，把内容发给帮你排查的人（只有路径和进程状态，不含登录内容）。

卸载
  - 先退出切换器（菜单栏图标 → 退出切换器），把「应用程序」里的 AccountHop 拖到废纸篓。
  - 其他户口的登录和数据保存在 ~/Library/Application Support/AccountHop，确定不要了再手动删。

界面语言：跟随系统（中文系统显示中文，其他显示英文），可以在 设置 → 语言 / Language 里改。

==============================================================================
AccountHop (Mac)

Unofficial tool, not affiliated with OpenAI. Use it only for your own accounts and follow OpenAI's terms of use.
Provided "as is" under the MIT license (see LICENSE.txt), without warranty.

Switch between accounts in the official ChatGPT desktop app (with Codex) without logging in again.
One account runs at a time. All accounts share the same Codex history (~/.codex); only the login is swapped.
The interface follows your system language (Chinese or English); change it in Settings → 语言 / Language.

Pick the right package
  - Apple silicon (M1/M2/M3/M4…): AccountHop-mac-arm64
  - Intel: AccountHop-mac-x64
  (Apple menu → About This Mac: "Chip Apple M…" means Apple silicon, "Intel" means Intel)

Install
  1. Double-click the zip to unpack it.
  2. Open Terminal, type "bash " (with a space), drag install-mac.sh from the unpacked folder into the window, press Return.
     It copies AccountHop to Applications, signs it locally (it is not notarized by Apple) and opens it.
  3. Later, search "AccountHop" in Launchpad or Spotlight. Its icon sits in the menu bar.

First use
  - The account currently logged in to ChatGPT becomes the "Default account".
  - Type a name and click "Add", switch to it, and log in to another account in ChatGPT. Then switch back and forth.

How switching works
  - ChatGPT is closed normally first (so it can save), then ~/Library/Application Support/Codex is swapped for the
    other account's copy and the login in ~/.codex/auth.json is swapped, then ChatGPT is opened again.
  - So opening the official ChatGPT from the Dock or Launchpad uses the account you switched to last.
  - It will not switch while the VS Code Codex extension or codex in a terminal is open (they use the same login).

Command line (installed by the script)
  accounthop --list      list accounts and quota
  accounthop 2           ask to switch to account 2
  accounthop --doctor    diagnostics

Notes
  - Each account's login is kept in exactly one place (login tokens refresh, so copied files go stale). Do not copy them by hand.
  - If Codex stores its login in the keychain (cli_auth_credentials_store is not "file"), AccountHop cannot swap logins and tells you so.
  - If switching misbehaves: Settings → Diagnostics → Copy, and send it to whoever helps you (paths and process state only, no login data).

Uninstall
  - Quit AccountHop (menu bar icon → Quit AccountHop) and drag AccountHop from Applications to the Trash.
  - Other accounts' logins and data stay in ~/Library/Application Support/AccountHop; delete it by hand once you are sure.
