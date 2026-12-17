#!/bin/sh
# 命令行切换户口：accounthop [序号|名字] [--yes] | --list | --doctor | --help
D="$(dirname "$(readlink -f "$0")")"
E="$D/node_modules/electron/dist/electron"
n=$#
ro=""
for a in "$@"; do
  case "$a" in
    --list|-l|--doctor|--help|-h) ro=1; set -- "$@" "$a" ;;
    -*) set -- "$@" "$a" ;;
    *) set -- "$@" "--target=$a" ;;  # Chromium 会打乱位置参数的顺序
  esac
done
shift $n
# 只读的命令在终端里输出结果；其他的交给切换器后台去做（它可能会常驻顶栏，不能占着终端）
if [ -n "$ro" ]; then exec "$E" "$D" --cli "$@" 2>/dev/null; fi
setsid -f "$E" "$D" --cli "$@" >/dev/null 2>&1 < /dev/null
echo "已交给切换器处理（结果会弹出通知）。 / Handed over to AccountHop (the result appears as a notification)."
