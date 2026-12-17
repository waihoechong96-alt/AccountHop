#!/bin/bash
# 把「AccountHop.app」装进「应用程序」。在「终端」里运行：bash install-mac.sh
set -euo pipefail
cd "$(dirname "$0")"
APP="AccountHop.app"
ID="com.accounthop.app"
[ -d "$APP" ] || { echo "找不到 $APP：请在解压出来的文件夹里运行。"; echo "$APP not found: run this inside the unzipped folder."; exit 1; }

# 装到 /Applications；没有写权限就装到 ~/Applications
DEST=/Applications
[ -w "$DEST" ] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
TARGET="$DEST/$APP"

if pgrep -f "$APP/Contents/MacOS/" >/dev/null 2>&1; then
  echo "切换器正在运行：请先点菜单栏的切换器图标 → 退出切换器，再运行安装。"
  echo "AccountHop is running: click its menu bar icon → Quit AccountHop, then run the installer again."
  exit 1
fi
# 只替换我们自己的旧版本，别的同名程序不动
if [ -e "$TARGET" ]; then
  if [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$TARGET/Contents/Info.plist" 2>/dev/null)" != "$ID" ]; then
    echo "$TARGET 已经存在，而且不是这个切换器，没有覆盖它。"
    echo "$TARGET already exists and is not AccountHop, so it was not overwritten."
    exit 1
  fi
  rm -rf "$TARGET"
fi

echo "复制到 / Copying to $TARGET …"
ditto "$APP" "$TARGET"
# 这个程序没有经过 Apple 公证：去掉下载带来的“隔离”标记，macOS 才允许打开
xattr -cr "$TARGET"
# 再在本机重新签名（改过 Info.plist，原来的签名对不上了）。没装开发者工具的 Mac 可能签不了：
# 不影响使用（隔离标记已经去掉），只提示一下，不中断安装
echo "在本机签名 / Signing locally …"
if xcode-select -p >/dev/null 2>&1; then
  if ! codesign --force --deep --sign - "$TARGET"; then
    echo "（签名没成功，一般不影响打开。如果打不开，把上面的错误发给帮你排查的人。）"
    echo "(Signing failed; this usually does not stop it from opening. If it will not open, send the error above to whoever helps you.)"
  fi
else
  echo "（这台 Mac 没装开发者工具，跳过签名。一般不影响打开；如果打不开，运行 xcode-select --install 装好后再运行一次本脚本。）"
  echo "(No developer tools on this Mac, so signing was skipped. This usually does not matter; if it will not open, run xcode-select --install and then this script again.)"
fi

# 命令行：accounthop
BIN=""
for d in /usr/local/bin /opt/homebrew/bin "$HOME/.local/bin"; do
  if [ -d "$d" ] && [ -w "$d" ]; then BIN="$d"; break; fi
done
if [ -z "$BIN" ]; then BIN="$HOME/.local/bin"; mkdir -p "$BIN"; fi
cp accounthop "$BIN/accounthop"
chmod +x "$BIN/accounthop"
case ":$PATH:" in *":$BIN:"*) echo "命令行 / Command line: accounthop --list" ;; *) echo "命令行 / Command line: $BIN/accounthop --list（$BIN 不在 PATH 里 / not in PATH）" ;; esac

echo "完成。以后在「启动台」或 Spotlight 里搜「AccountHop」打开。"
echo "Done. Open it later by searching \"AccountHop\" in Launchpad or Spotlight."
open "$TARGET"
