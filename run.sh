#!/bin/bash
# 启动 THREE 待办面板（macOS 原生 AppKit 后端：拖动/按钮/⌘Q 走系统原生路径，跟手无延迟）
NSH="$HOME/.local/bin/nsh"
if [ ! -x "$NSH" ]; then
  NSH="$(command -v nsh)"
fi
exec "$NSH" run "$(dirname "$0")" --target macos --window-size 420x520
