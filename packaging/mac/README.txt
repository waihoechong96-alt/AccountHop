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
  - 点“添加户口”，起个名字，切过去，在 ChatGPT 里登录另一个账号。之后就可以来回切换了。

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
