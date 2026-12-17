户口切换 AccountHop（Windows 版）

非官方工具，与 OpenAI 没有任何关系。请只用来切换你自己的账号，并遵守 OpenAI 的使用条款。
本软件按 MIT 许可证（见 LICENSE.txt）“原样”提供，不提供任何担保。

在官方 ChatGPT 桌面版（含 Codex）里切换多个账号，不用重新登录。同一时间只运行一个账号。
所有账号共用同一份 Codex 对话记录（%USERPROFILE%\.codex），只换登录。

安装
  1. 把压缩包完整解压（右键 → 全部解压缩）。
  2. 双击 install.cmd。它会把程序复制到 %LOCALAPPDATA%\Programs\AccountHop 并打开。
  3. 以后在开始菜单里搜“户口切换 AccountHop”。
  双击 install.cmd 时 Windows 可能会先问一次“是否运行”或提示“已保护你的电脑”：
  点“运行”或“更多信息”→“仍要运行”（程序没有购买代码签名证书）。

第一次使用
  - 现在 ChatGPT 里登录着的账号就是“默认户口”。
  - 输入名字点“添加”，切过去，在 ChatGPT 里登录另一个账号。之后就可以来回切换了。

它是怎么切换的
  - 切换时会先正常关闭 ChatGPT（等它保存好），再把 ChatGPT 的数据文件夹整个换成另一个户口的，
    同时换掉 %USERPROFILE%\.codex\auth.json 里的登录，然后重新打开 ChatGPT。
  - 所以之后从开始菜单直接打开官方 ChatGPT，用的也是最后切换到的户口。
  - ChatGPT 关闭时如果只是缩到任务栏右下角、没有真正退出，切换器等 10 秒后会问你要不要强制结束。
  - VS Code 的 Codex 插件或终端里的 codex 开着时不会切换（它们在用同一个登录），会提示你先关掉。

注意
  - 每个户口的登录只保存一份（登录令牌会自动更新，复制出来的旧副本会失效），请不要手动复制这些文件。
  - Codex 的设置里如果把登录存到了系统凭据（cli_auth_credentials_store 不是 "file"），切换器会提示，没法切换登录。
  - 切换不正常时：设置 → 诊断信息 → 复制，把内容发给帮你排查的人（只有路径和进程状态，不含登录内容）。

卸载
  - 先退出切换器（任务栏右下角图标右键 → 退出切换器），再双击 uninstall.cmd。
  - 其他户口的登录和数据保存在 %APPDATA%\AccountHop，卸载不会删除；确定不要了再手动删。

界面语言：跟随系统（中文系统显示中文，其他显示英文），可以在 设置 → 语言 / Language 里改。

==============================================================================
AccountHop (Windows)

Unofficial tool, not affiliated with OpenAI. Use it only for your own accounts and follow OpenAI's terms of use.
Provided "as is" under the MIT license (see LICENSE.txt), without warranty.

Switch between accounts in the official ChatGPT desktop app (with Codex) without logging in again.
One account runs at a time. All accounts share the same Codex history (%USERPROFILE%\.codex); only the login is swapped.
The interface follows your system language (Chinese or English); change it in Settings → 语言 / Language.

Install
  1. Unzip the whole package (right-click → Extract All).
  2. Double-click install.cmd. It copies AccountHop to %LOCALAPPDATA%\Programs\AccountHop and opens it.
  3. Later, search "AccountHop" in the Start menu.
  Windows may ask whether to run install.cmd or say "Windows protected your PC":
  click "Run", or "More info" → "Run anyway" (the program has no paid code-signing certificate).

First use
  - The account currently logged in to ChatGPT becomes the "Default account".
  - Type a name and click "Add", switch to it, and log in to another account in ChatGPT. Then switch back and forth.

How switching works
  - ChatGPT is closed normally first (so it can save), then ChatGPT's data folder is swapped for the other
    account's copy and the login in %USERPROFILE%\.codex\auth.json is swapped, then ChatGPT is opened again.
  - So opening the official ChatGPT from the Start menu uses the account you switched to last.
  - If ChatGPT only hides in the notification area instead of quitting, AccountHop waits 10 seconds, then asks whether to force it closed.
  - It will not switch while the VS Code Codex extension or codex in a terminal is open (they use the same login).

Notes
  - Each account's login is kept in exactly one place (login tokens refresh, so copied files go stale). Do not copy them by hand.
  - If Codex stores its login in the system credential store (cli_auth_credentials_store is not "file"), AccountHop cannot swap logins and tells you so.
  - If switching misbehaves: Settings → Diagnostics → Copy, and send it to whoever helps you (paths and process state only, no login data).

Uninstall
  - Quit AccountHop (right-click its notification area icon → Quit AccountHop), then double-click uninstall.cmd.
  - Other accounts' logins and data stay in %APPDATA%\AccountHop and are not deleted; delete it by hand once you are sure.
