#!/bin/sh
# 跑端到端测试：假 ChatGPT + 虚拟显示器，每次都用新的临时目录。swap 模式（Mac/Windows 的方式）和 Linux 的方式各跑一遍
set -e
D="$(cd "$(dirname "$0")" && pwd)"
APP="$(cd "$D/../.." && pwd)"
gcc -O2 -o "$D/ChatGPT" "$D/fake-chatgpt.c"
run() { # $1 = 测试文件，$2 = SWITCHER_DATA_MODE，$3 = 系统语言（默认用当前的）
  R="$(mktemp -d)"
  mkdir -p "$R/codex" "$R/config" "$R/data"
  echo "== $1（测试目录 $R）"
  LANG="${3:-$LANG}" LANGUAGE= LC_ALL= LC_MESSAGES= E2E_ROOT="$R" CHATGPT_BIN="$D/ChatGPT" SWITCHER_DATA_MODE="$2" STOP_TIMEOUT_MS=3000 START_TIMEOUT_MS=5000 \
    CODEX_HOME="$R/codex" XDG_CONFIG_HOME="$R/config" XDG_DATA_HOME="$R/data" \
    xvfb-run -a dbus-run-session -- timeout 300 "$APP/node_modules/electron/dist/electron" --no-sandbox "$D/$1" 2>/dev/null | grep '^\[E2E\]'
}
run swap.e2e.js swap
run arg.e2e.js arg
run lang.e2e.js arg en_US.UTF-8
