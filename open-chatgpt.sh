#!/bin/sh
# 接管官方 ChatGPT 图标/链接：交给切换器，用对的户口打开。
# 切换器起不来时不自己打开 ChatGPT（那样可能用错户口的登录），只提示。
D="$(dirname "$(readlink -f "$0")")"
E="$D/node_modules/electron/dist/electron"
if [ ! -x "$E" ]; then
  command -v notify-send >/dev/null 2>&1 && notify-send -i "$D/icon.png" "户口切换 AccountHop" "切换器的程序文件不见了，所以没有打开 ChatGPT。可以重新安装切换器，或直接运行 /usr/lib/chatgpt/ChatGPT。 / AccountHop's files are missing, so ChatGPT was not opened. Reinstall AccountHop, or run /usr/lib/chatgpt/ChatGPT directly."
  exit 1
fi
n=$#
for a in "$@"; do set -- "$@" "--open-arg=$a"; done  # 每个参数单独编码，Chromium 会打乱位置参数的顺序
shift $n
# 切换器可能就此常驻托盘（退出码与这次打开无关），所以直接交给它，不再判断退出码
exec "$E" "$D" --open-chatgpt "$@" >/dev/null 2>&1
