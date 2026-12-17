#!/usr/bin/env bash
# 安装到应用菜单和桌面，并为本应用的 Electron 写入 AppArmor 配置（Ubuntu 24.04+ 需要）
set -e
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
ELECTRON="$APP_DIR/node_modules/electron/dist/electron"
if [ ! -x "$ELECTRON" ]; then
  echo "找不到 Electron，请先在 $APP_DIR 里运行: npm install"
  echo "Electron not found. Run npm install in $APP_DIR first."
  exit 1
fi

# 1. 应用菜单
DESKTOP_FILE="$HOME/.local/share/applications/accounthop.desktop"
mkdir -p "$(dirname "$DESKTOP_FILE")"
sed "s|__APP_DIR__|$APP_DIR|g" "$APP_DIR/accounthop.desktop" > "$DESKTOP_FILE"
chmod +x "$DESKTOP_FILE"
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
echo "✔ 已加入应用菜单 / Added to the app menu: $DESKTOP_FILE"

# 2. 桌面图标
DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
if [ -d "$DESKTOP_DIR" ]; then
  cp "$DESKTOP_FILE" "$DESKTOP_DIR/"
  gio set "$DESKTOP_DIR/accounthop.desktop" metadata::trusted true 2>/dev/null || true
  echo "✔ 已放到桌面 / Added to the desktop: $DESKTOP_DIR/accounthop.desktop"
fi

# 3. 命令行：accounthop
mkdir -p "$HOME/.local/bin"
chmod +x "$APP_DIR/accounthop.sh" "$APP_DIR/open-chatgpt.sh"
ln -sfn "$APP_DIR/accounthop.sh" "$HOME/.local/bin/accounthop"
echo "✔ 命令行 / Command line: accounthop --list（如果提示找不到命令，重新打开终端 / if the command is not found, open a new terminal）"

# 4. AppArmor：Ubuntu 24.04 默认禁止非特权 user namespace，从菜单/图标启动时 Electron 沙箱会启动失败。
#    给本应用自带的 electron 放行（和官方 ChatGPT 包的 /etc/apparmor.d/chatgpt 一样），需要 sudo。
#    不能用 unshare 实测：从已有放行配置的程序（终端、编辑器等）里运行时会测成"可用"。
if grep -qsF "\"$ELECTRON\"" /etc/apparmor.d/accounthop; then
  echo "✔ AppArmor 配置已经有了 / AppArmor profile already present"
elif [ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null)" = "1" ]; then
  echo "需要 sudo 为 $ELECTRON 写入 AppArmor 配置："
  echo "sudo is needed to add an AppArmor profile for $ELECTRON:"
  sudo tee /etc/apparmor.d/accounthop >/dev/null <<PROFILE
abi <abi/4.0>,
include <tunables/global>

profile accounthop "$ELECTRON" flags=(unconfined) {
  userns,
  include if exists <local/accounthop>
}
PROFILE
  sudo apparmor_parser -r /etc/apparmor.d/accounthop
  echo "✔ AppArmor 配置已加载 / AppArmor profile loaded"
fi
echo "完成。在应用菜单搜索「户口切换 AccountHop」，或双击桌面图标启动。"
echo "Done. Search for \"AccountHop\" in the app menu, or double-click the desktop icon."
