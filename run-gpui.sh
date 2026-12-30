#!/bin/bash
# 备选：GPUI 后端启动（嵌入 GPUI/GPUI Kit 场景用；输入经引擎线程一跳，交互有轻微延迟）
NSH="$HOME/.local/bin/nsh"
if [ ! -x "$NSH" ]; then
  NSH="$(command -v nsh)"
fi
exec "$NSH" run "$(dirname "$0")" --target gpui --window-size 420x520
